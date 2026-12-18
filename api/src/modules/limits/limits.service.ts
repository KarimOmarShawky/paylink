import type { Database, DbExecutor } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import { fromPiasters, toPiasters } from '../../lib/money';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { PAYMENT_CONFIG } from '../payments/payments.config';
import { UpdateLimitsDTOType } from './limits.dto';
import {
  TransactionLimitsDTO,
  TransactionLimitsRow,
  TransactionLimitsSnapshot,
} from './limits.model';
import { LimitsRepository } from './limits.repo';

const MONEY_REGEX = /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/;

function normalizePositiveMoney(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!MONEY_REGEX.test(trimmed)) {
    throw new AppError(`${fieldName} must be a valid decimal`, 422);
  }
  const piasters = toPiasters(trimmed);
  if (piasters <= 0n) {
    throw new AppError(`${fieldName} must be greater than zero`, 422);
  }
  return fromPiasters(piasters);
}

export class LimitsService {
  constructor(
    private readonly limitsRepository: LimitsRepository,
    private readonly database?: Pick<Database, 'transaction'>,
    private readonly auditWriter?: AuditWriter,
    private readonly defaults: TransactionLimitsSnapshot = {
      minAmount: PAYMENT_CONFIG.minAmount,
      maxAmount: PAYMENT_CONFIG.maxAmount,
      basicDailyLimit: PAYMENT_CONFIG.basicDailyLimit,
      verifiedDailyLimit: PAYMENT_CONFIG.verifiedDailyLimit,
    },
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

  private toDTO(row: TransactionLimitsRow): TransactionLimitsDTO {
    return {
      minAmount: fromPiasters(toPiasters(row.min_amount)),
      maxAmount: fromPiasters(toPiasters(row.max_amount)),
      basicDailyLimit: fromPiasters(toPiasters(row.basic_daily_limit)),
      verifiedDailyLimit: fromPiasters(toPiasters(row.verified_daily_limit)),
      updatedAt: row.updated_at,
    };
  }

  private normalizeSnapshot(
    snapshot: TransactionLimitsSnapshot,
  ): TransactionLimitsSnapshot {
    const minAmount = normalizePositiveMoney(snapshot.minAmount, 'minAmount');
    const maxAmount = normalizePositiveMoney(snapshot.maxAmount, 'maxAmount');
    const basicDailyLimit = normalizePositiveMoney(
      snapshot.basicDailyLimit,
      'basicDailyLimit',
    );
    const verifiedDailyLimit = normalizePositiveMoney(
      snapshot.verifiedDailyLimit,
      'verifiedDailyLimit',
    );

    if (toPiasters(maxAmount) < toPiasters(minAmount)) {
      throw new AppError(
        'maxAmount must be greater than or equal to minAmount',
        422,
      );
    }
    if (toPiasters(verifiedDailyLimit) < toPiasters(basicDailyLimit)) {
      throw new AppError(
        'verifiedDailyLimit must be greater than or equal to basicDailyLimit',
        422,
      );
    }

    return {
      minAmount,
      maxAmount,
      basicDailyLimit,
      verifiedDailyLimit,
    };
  }

  async getLimits(executor?: DbExecutor): Promise<TransactionLimitsDTO> {
    const row = await this.limitsRepository.findGlobal(executor);
    if (row) {
      return this.toDTO(row);
    }

    const fallback = this.normalizeSnapshot(this.defaults);
    return {
      ...fallback,
      updatedAt: new Date(0),
    };
  }

  async updateLimits(
    actor: { id: string; role: string },
    data: UpdateLimitsDTOType,
  ): Promise<TransactionLimitsDTO> {
    const { database, auditWriter } = this.requireAudit();

    if (
      data.minAmount === undefined &&
      data.maxAmount === undefined &&
      data.basicDailyLimit === undefined &&
      data.verifiedDailyLimit === undefined
    ) {
      throw new AppError('At least one field must be provided to update', 422);
    }

    const updated = await database.transaction(async (client) => {
      const existingRow = await this.limitsRepository.findGlobalForUpdate(client);
      const before = existingRow
        ? {
            minAmount: fromPiasters(toPiasters(existingRow.min_amount)),
            maxAmount: fromPiasters(toPiasters(existingRow.max_amount)),
            basicDailyLimit: fromPiasters(
              toPiasters(existingRow.basic_daily_limit),
            ),
            verifiedDailyLimit: fromPiasters(
              toPiasters(existingRow.verified_daily_limit),
            ),
          }
        : this.normalizeSnapshot(this.defaults);

      const merged = this.normalizeSnapshot({
        minAmount: data.minAmount ?? before.minAmount,
        maxAmount: data.maxAmount ?? before.maxAmount,
        basicDailyLimit: data.basicDailyLimit ?? before.basicDailyLimit,
        verifiedDailyLimit:
          data.verifiedDailyLimit ?? before.verifiedDailyLimit,
      });

      const saved = await this.limitsRepository.upsertGlobal(
        {
          min_amount: merged.minAmount,
          max_amount: merged.maxAmount,
          basic_daily_limit: merged.basicDailyLimit,
          verified_daily_limit: merged.verifiedDailyLimit,
        },
        client,
      );

      const after = {
        minAmount: fromPiasters(toPiasters(saved.min_amount)),
        maxAmount: fromPiasters(toPiasters(saved.max_amount)),
        basicDailyLimit: fromPiasters(toPiasters(saved.basic_daily_limit)),
        verifiedDailyLimit: fromPiasters(
          toPiasters(saved.verified_daily_limit),
        ),
      };

      await auditWriter.record(client, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.LimitsUpdated,
        entityType: 'transaction_limits',
        entityReference: saved.id,
        amount: null,
        reason: null,
        metadata: {
          before,
          after,
        },
      });

      return this.toDTO(saved);
    });

    logger.info('Transaction limits updated', {
      minAmount: updated.minAmount,
      maxAmount: updated.maxAmount,
      basicDailyLimit: updated.basicDailyLimit,
      verifiedDailyLimit: updated.verifiedDailyLimit,
    });

    return updated;
  }
}
