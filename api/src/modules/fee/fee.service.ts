import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { logger } from '../../lib/logger/logger';
import {
  CalculateFeeDTOType,
  CalculateFeeResponseDTO,
  CreatePromotionDTOType,
  FeePromotionDTO,
  FeeRuleDTO,
  UpdateFeeRuleDTOType,
} from './fee.dto';
import { FeeModel, FeePromotion, FeeRule } from './fee.model';
import { FeeRepository, UpdateFeeRuleRecord } from './fee.repo';

const MONEY_SCALE = 2;
const RATE_SCALE = 4;
const PERCENT_DIVISOR = 1_000_000n;
const FRACTION_DIVISOR = 10_000n;

function parseScaledDecimal(value: string, scale: number): bigint {
  const normalized = value.trim();
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    throw new AppError(`Invalid decimal value: ${value}`, 422);
  }

  const [intPart = '0', fracPart = ''] = normalized.split('.');
  if (fracPart.length > scale) {
    throw new AppError(`Decimal value ${value} exceeds ${scale} decimal places`,422,);
  }

  return (
    BigInt(intPart) * 10n ** BigInt(scale) +
    BigInt(fracPart.padEnd(scale, '0'))
  );
}

function parseMoneyToPiasters(value: string): bigint {
  return parseScaledDecimal(value, MONEY_SCALE);
}

function formatPiastersToMoney(piasters: bigint): string {
  const whole = piasters / 100n;
  const fraction = piasters % 100n;
  return `${whole}.${fraction.toString().padStart(2, '0')}`;
}

function multiplyAndRoundHalfUp(
  piasters: bigint,
  rateScaled: bigint,
  divisor: bigint,
): bigint {
  return (piasters * rateScaled + divisor / 2n) / divisor;
}

export interface FeeCalculationStrategy {
  calculateFeePiasters(amountPiasters: bigint): bigint;
}

export class FixedFeeStrategy implements FeeCalculationStrategy {
  constructor(private readonly fixedAmountPiasters: bigint) {}

  calculateFeePiasters(_amountPiasters: bigint): bigint {
    return this.fixedAmountPiasters;
  }
}

export class PercentageFeeStrategy implements FeeCalculationStrategy {
  constructor(
    private readonly percentageRateScaled: bigint,
    private readonly minFeePiasters: bigint,
  ) {}

  calculateFeePiasters(amountPiasters: bigint): bigint {
    const percentageFee = multiplyAndRoundHalfUp(
      amountPiasters,
      this.percentageRateScaled,
      PERCENT_DIVISOR,
    );

    return percentageFee < this.minFeePiasters
      ? this.minFeePiasters
      : percentageFee;
  }
}

export class TieredFeeStrategy implements FeeCalculationStrategy {
  constructor(
    private readonly thresholdPiasters: bigint,
    private readonly lowerTierFeePiasters: bigint,
    private readonly upperTierFeePiasters: bigint,
  ) {}

  calculateFeePiasters(amountPiasters: bigint): bigint {
    return amountPiasters <= this.thresholdPiasters
      ? this.lowerTierFeePiasters
      : this.upperTierFeePiasters;
  }
}

export class PromotionFeeStrategy implements FeeCalculationStrategy {
  constructor(
    private readonly baseStrategy: FeeCalculationStrategy,
    private readonly promotionActive: boolean,
  ) {}

  calculateFeePiasters(amountPiasters: bigint): bigint {
    if (this.promotionActive) {
      return 0n;
    }

    return this.baseStrategy.calculateFeePiasters(amountPiasters);
  }
}

export class FeeService {
  constructor(
    private readonly feeRepository: FeeRepository,
    private readonly database?: Pick<Database, 'transaction'>,
    private readonly auditWriter?: AuditWriter,
  ) {}

  private requireAudit(): {
    database: Pick<Database, 'transaction'>;
    auditWriter: AuditWriter;
  } {
    if (!this.database || !this.auditWriter) {
      throw new AppError('Audit log is not configured', 500, false);
    }
    return { database: this.database, auditWriter: this.auditWriter };
  }

  // Seeded rules use lowercase snake_case service types (electricity,
  // mobile_topup, ...). Normalize every entry point the same way so a
  // client sending 'Electricity' or 'mobile-topup' still matches the
  // FR-16 rule instead of getting a 404, and a promotion created with
  // a mixed-case service type still applies.
  private normalizeServiceType(serviceType: string): string {
    return serviceType.trim().toLowerCase().replace(/[\s-]+/g, '_');
  }

  private toFeeRuleDTO(rule: FeeRule): FeeRuleDTO {
    return {
      id: rule.id,
      serviceType: rule.service_type,
      billerCode: rule.biller_code,
      feeModel: rule.fee_model,
      fixedAmount: rule.fixed_amount,
      percentageRate: rule.percentage_rate,
      minFee: rule.min_fee,
      tierThreshold: rule.tier_threshold,
      lowerTierFee: rule.lower_tier_fee,
      upperTierFee: rule.upper_tier_fee,
      commissionRate: rule.commission_rate,
      isActive: rule.is_active,
      createdAt: rule.created_at,
      updatedAt: rule.updated_at,
    };
  }

  private toFeePromotionDTO(promotion: FeePromotion): FeePromotionDTO {
    return {
      id: promotion.id,
      billerCode: promotion.biller_code,
      serviceType: promotion.service_type,
      startAt: promotion.start_at,
      endAt: promotion.end_at,
      isActive: promotion.is_active,
      createdAt: promotion.created_at,
      updatedAt: promotion.updated_at,
    };
  }

  private buildStrategy(rule: FeeRule): FeeCalculationStrategy {
    switch (rule.fee_model) {
      case FeeModel.Fixed: {
        if (rule.fixed_amount === null) {
          throw new AppError('Fixed fee rule is missing fixedAmount', 422);
        }
        return new FixedFeeStrategy(parseMoneyToPiasters(rule.fixed_amount));
      }
      case FeeModel.Percentage: {
        if (rule.percentage_rate === null || rule.min_fee === null) {
          throw new AppError(
            'Percentage fee rule requires percentageRate and minFee',
            422,
          );
        }
        return new PercentageFeeStrategy(
          parseScaledDecimal(rule.percentage_rate, RATE_SCALE),
          parseMoneyToPiasters(rule.min_fee),
        );
      }
      case FeeModel.Tiered: {
        if (
          rule.tier_threshold === null ||
          rule.lower_tier_fee === null ||
          rule.upper_tier_fee === null
        ) {
          throw new AppError(
            'Tiered fee rule requires tierThreshold, lowerTierFee, and upperTierFee',
            422,
          );
        }
        return new TieredFeeStrategy(
          parseMoneyToPiasters(rule.tier_threshold),
          parseMoneyToPiasters(rule.lower_tier_fee),
          parseMoneyToPiasters(rule.upper_tier_fee),
        );
      }
    }
  }

  private validateMergedRule(rule: UpdateFeeRuleRecord): void {
    const dummyRule: FeeRule = {
      id: '',
      service_type: '',
      biller_code: null,
      ...rule,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.buildStrategy(dummyRule);
    parseScaledDecimal(rule.commission_rate, RATE_SCALE);
  }

  calculateAgentCommission(feeAmount: string, commissionRate: string): string {
    const feePiasters = parseMoneyToPiasters(feeAmount);
    const rateScaled = parseScaledDecimal(commissionRate, RATE_SCALE);
    const commissionPiasters = multiplyAndRoundHalfUp(
      feePiasters,
      rateScaled,
      FRACTION_DIVISOR,
    );

    return formatPiastersToMoney(commissionPiasters);
  }

  async calculateFee(
    data: CalculateFeeDTOType,
  ): Promise<CalculateFeeResponseDTO> {
    const billerCode = data.billerCode ?? null;
    const serviceType = this.normalizeServiceType(data.serviceType);
    const rule = await this.feeRepository.findActiveRule(
      serviceType,
      billerCode,
    );

    if (!rule) {
      throw new AppError('Fee rule not found for service type', 404);
    }

    const evaluatedAt = data.at ? new Date(data.at) : new Date();
    const promotion = billerCode
      ? await this.feeRepository.findActivePromotion(
          billerCode,
          serviceType,
          evaluatedAt,
        )
      : null;

    const baseStrategy = this.buildStrategy(rule);
    const promotionApplied = promotion !== null;
    const strategy = new PromotionFeeStrategy(baseStrategy, promotionApplied);

    const billAmountPiasters = parseMoneyToPiasters(data.amount);
    const feePiasters = strategy.calculateFeePiasters(billAmountPiasters);
    const totalPiasters = billAmountPiasters + feePiasters;

    const feeAmount = formatPiastersToMoney(feePiasters);
    const commissionAmount = data.isAgentAssisted
      ? this.calculateAgentCommission(feeAmount, rule.commission_rate)
      : '0.00';

    return {
      serviceType,
      billerCode,
      billAmount: formatPiastersToMoney(billAmountPiasters),
      feeAmount,
      totalAmount: formatPiastersToMoney(totalPiasters),
      commissionAmount,
      promotionApplied,
      feeModel: rule.fee_model,
    };
  }

  async listRules(): Promise<FeeRuleDTO[]> {
    const rules = await this.feeRepository.listRules();
    return rules.map((rule) => this.toFeeRuleDTO(rule));
  }

  async updateRule(
    actor: { id: string; role: string },
    id: string,
    data: UpdateFeeRuleDTOType,
    actorId?: string,
  ): Promise<FeeRuleDTO> {
    const { database, auditWriter } = this.requireAudit();
    const existing = await this.feeRepository.findRuleById(id);

    if (!existing) {
      throw new AppError('Fee rule not found', 404);
    }

    const merged: UpdateFeeRuleRecord = {
      fee_model: data.feeModel ?? existing.fee_model,
      fixed_amount:
        data.fixedAmount !== undefined
          ? data.fixedAmount
          : existing.fixed_amount,
      percentage_rate:
        data.percentageRate !== undefined
          ? data.percentageRate
          : existing.percentage_rate,
      min_fee: data.minFee !== undefined ? data.minFee : existing.min_fee,
      tier_threshold:
        data.tierThreshold !== undefined
          ? data.tierThreshold
          : existing.tier_threshold,
      lower_tier_fee:
        data.lowerTierFee !== undefined
          ? data.lowerTierFee
          : existing.lower_tier_fee,
      upper_tier_fee:
        data.upperTierFee !== undefined
          ? data.upperTierFee
          : existing.upper_tier_fee,
      commission_rate: data.commissionRate ?? existing.commission_rate,
      is_active: data.isActive ?? existing.is_active,
    };

    this.validateMergedRule(merged);

    let updated;
    try {
      updated = await database.transaction(async (client) => {
        const row = await this.feeRepository.updateRule(id, merged, client);
        if (!row) throw new AppError('Fee rule not found', 404);
        await auditWriter.record(client, {
          actorId: actor.id,
          actorRole: actor.role,
          action: AuditAction.FeeRuleUpdated,
          entityType: 'fee_rule',
          entityReference: row.id,
          amount: null,
          reason: null,
          metadata: {
            serviceType: row.service_type,
            billerCode: row.biller_code,
            before: {
              feeModel: existing.fee_model,
              fixedAmount: existing.fixed_amount,
              percentageRate: existing.percentage_rate,
              minFee: existing.min_fee,
              tierThreshold: existing.tier_threshold,
              lowerTierFee: existing.lower_tier_fee,
              upperTierFee: existing.upper_tier_fee,
              commissionRate: existing.commission_rate,
              isActive: existing.is_active,
            },
            after: {
              feeModel: row.fee_model,
              fixedAmount: row.fixed_amount,
              percentageRate: row.percentage_rate,
              minFee: row.min_fee,
              tierThreshold: row.tier_threshold,
              lowerTierFee: row.lower_tier_fee,
              upperTierFee: row.upper_tier_fee,
              commissionRate: row.commission_rate,
              isActive: row.is_active,
            },
          },
        });
        return row;
      });
    } catch (error) {
      // Activating a rule while another active rule already covers the
      // same service/biller hits the partial unique indexes in
      // 006_fee.sql. That is a conflict the admin can resolve, not a 500.
      if ((error as { code?: string }).code === '23505') {
        throw new AppError(
          'Another active fee rule already covers this service type and biller',
          409,
        );
      }
      throw error;
    }

    if (!updated) {
      throw new AppError('Fee rule not found', 404);
    }

    logger.info('Fee rule audit', {
      action: 'FEE_RULE_UPDATED',
      actorId: actorId ?? null,
      actorRole: actorId ? 'admin' : 'system',
      reason: 'Admin updated fee rule',
      timestamp: new Date().toISOString(),
      feeRuleId: updated.id,
      serviceType: updated.service_type,
      billerCode: updated.biller_code,
      before: {
        feeModel: existing.fee_model,
        fixedAmount: existing.fixed_amount,
        percentageRate: existing.percentage_rate,
        minFee: existing.min_fee,
        tierThreshold: existing.tier_threshold,
        lowerTierFee: existing.lower_tier_fee,
        upperTierFee: existing.upper_tier_fee,
        commissionRate: existing.commission_rate,
        isActive: existing.is_active,
      },
      after: {
        feeModel: updated.fee_model,
        fixedAmount: updated.fixed_amount,
        percentageRate: updated.percentage_rate,
        minFee: updated.min_fee,
        tierThreshold: updated.tier_threshold,
        lowerTierFee: updated.lower_tier_fee,
        upperTierFee: updated.upper_tier_fee,
        commissionRate: updated.commission_rate,
        isActive: updated.is_active,
      },
    });
    
    logger.info('Fee rule updated', {
      feeRuleId: updated.id,
      serviceType: updated.service_type,
      feeModel: updated.fee_model,
    });

    return this.toFeeRuleDTO(updated);
  }

  async listPromotions(): Promise<FeePromotionDTO[]> {
    const promotions = await this.feeRepository.listPromotions();
    return promotions.map((promotion) => this.toFeePromotionDTO(promotion));
  }

  async createPromotion(
    actor: { id: string; role: string },
    data: CreatePromotionDTOType,
    actorId?: string,
  ): Promise<FeePromotionDTO> {
    const { database, auditWriter } = this.requireAudit();
    const promotion = await database.transaction(async (client) => {
      const created = await this.feeRepository.createPromotion({
        biller_code: data.billerCode,
        service_type: data.serviceType
          ? this.normalizeServiceType(data.serviceType)
          : null,
        start_at: new Date(data.startAt),
        end_at: new Date(data.endAt),
      }, client);
      await auditWriter.record(client, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.FeePromotionCreated,
        entityType: 'fee_promotion',
        entityReference: created.id,
        amount: null,
        reason: null,
        metadata: {
          billerCode: created.biller_code,
          serviceType: created.service_type,
          startAt: created.start_at,
          endAt: created.end_at,
          isActive: created.is_active,
        },
      });
      return created;
    });

    logger.info('Fee promotion audit', {
      action: 'FEE_PROMOTION_CREATED',
      actorId: actorId ?? null,
      actorRole: actorId ? 'admin' : 'system',
      reason: 'Admin created fee promotion',
      timestamp: new Date().toISOString(),
      promotionId: promotion.id,
      billerCode: promotion.biller_code,
      serviceType: promotion.service_type,
      startAt: promotion.start_at,
      endAt: promotion.end_at,
      isActive: promotion.is_active,
    });

    logger.info('Fee promotion created', {
      promotionId: promotion.id,
      billerCode: promotion.biller_code,
      serviceType: promotion.service_type,
    });

    return this.toFeePromotionDTO(promotion);
  }
}
