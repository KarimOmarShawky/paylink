import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { logger } from '../../lib/logger/logger';
import {
  CalculateFeeDTO,
  CreatePromotionDTO,
  UpdateFeeRuleDTO,
} from './fee.dto';
import {
  FeeModel,
  FeePromotion,
  FeeRule,
  ServiceType,
} from './fee.model';
import {
  CreatePromotionRecord,
  UpdateFeeRuleRecord,
} from './fee.repo';
import { FeeService } from './fee.service';
const admin = { id: 'admin-1', role: 'admin' };
class FakeAudit {
  entries: Array<Record<string, unknown>> = [];
  async record(_client: unknown, entry: Record<string, unknown>) {
    this.entries.push(entry);
  }
}
const fakeDatabase = {
  transaction: async <T,>(work: (client: never) => Promise<T>): Promise<T> =>
    work(undefined as never),
};


const makeDefaultRules = (): FeeRule[] => [
  {
    id: 'rule-electricity',
    service_type: ServiceType.Electricity,
    biller_code: null,
    fee_model: FeeModel.Fixed,
    fixed_amount: '2.50',
    percentage_rate: null,
    min_fee: null,
    tier_threshold: null,
    lower_tier_fee: null,
    upper_tier_fee: null,
    commission_rate: '0.4000',
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 'rule-water',
    service_type: ServiceType.Water,
    biller_code: null,
    fee_model: FeeModel.Fixed,
    fixed_amount: '2.50',
    percentage_rate: null,
    min_fee: null,
    tier_threshold: null,
    lower_tier_fee: null,
    upper_tier_fee: null,
    commission_rate: '0.4000',
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 'rule-mobile',
    service_type: ServiceType.MobileTopUp,
    biller_code: null,
    fee_model: FeeModel.Percentage,
    fixed_amount: null,
    percentage_rate: '1.5000',
    min_fee: '1.00',
    tier_threshold: null,
    lower_tier_fee: null,
    upper_tier_fee: null,
    commission_rate: '0.4000',
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  },
  {
    id: 'rule-internet',
    service_type: ServiceType.Internet,
    biller_code: null,
    fee_model: FeeModel.Tiered,
    fixed_amount: null,
    percentage_rate: null,
    min_fee: null,
    tier_threshold: '200.00',
    lower_tier_fee: '2.00',
    upper_tier_fee: '4.00',
    commission_rate: '0.4000',
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  },
];

class FakeFeeRepo {
  rules: FeeRule[] = makeDefaultRules();
  promotions: FeePromotion[] = [];

  async findActiveRule(serviceType: string, billerCode: string | null = null) {
    const billerMatch = billerCode
      ? this.rules.find(
          (rule) =>
            rule.is_active &&
            rule.service_type === serviceType &&
            rule.biller_code?.toLowerCase() === billerCode.toLowerCase(),
        )
      : undefined;

    if (billerMatch) {
      return billerMatch;
    }

    return (
      this.rules.find(
        (rule) =>
          rule.is_active &&
          rule.service_type === serviceType &&
          rule.biller_code === null,
      ) ?? null
    );
  }

  async findRuleById(id: string) {
    return this.rules.find((rule) => rule.id === id) ?? null;
  }

  async listRules() {
    return [...this.rules];
  }

  failUpdateWithUniqueViolation = false;

  async updateRule(id: string, data: UpdateFeeRuleRecord) {
    if (this.failUpdateWithUniqueViolation) {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }
    const index = this.rules.findIndex((rule) => rule.id === id);
    if (index === -1) {
      return null;
    }

    const updated: FeeRule = {
      ...this.rules[index],
      ...data,
      updated_at: new Date(),
    };
    this.rules[index] = updated;
    return updated;
  }

  async findActivePromotion(
    billerCode: string,
    serviceType: string,
    at: Date,
  ) {
    return (
      this.promotions.find(
        (promo) =>
          promo.is_active &&
          promo.biller_code.toLowerCase() === billerCode.toLowerCase() &&
          (promo.service_type === null || promo.service_type === serviceType) &&
          promo.start_at.getTime() <= at.getTime() &&
          promo.end_at.getTime() >= at.getTime(),
      ) ?? null
    );
  }

  async createPromotion(data: CreatePromotionRecord) {
    const promotion: FeePromotion = {
      id: `promo-${this.promotions.length + 1}`,
      ...data,
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.promotions.push(promotion);
    return promotion;
  }

  async listPromotions() {
    return [...this.promotions];
  }
}

describe('FeeService', () => {
  let feeRepo: FakeFeeRepo;
  let feeService: FeeService;
  let audit: FakeAudit;

  beforeEach(() => {
    feeRepo = new FakeFeeRepo();
    audit = new FakeAudit();
    feeService = new FeeService(feeRepo as never, fakeDatabase as never, audit as never);
  });

  it('calculates fixed 2.50 EGP fee for electricity and water bills', async () => {
    const electricity = await feeService.calculateFee({
      serviceType: ServiceType.Electricity,
      billerCode: 'ElectroCo',
      amount: '350.00',
      isAgentAssisted: false,
    });

    expect(electricity).toMatchObject({
      serviceType: ServiceType.Electricity,
      billerCode: 'ElectroCo',
      billAmount: '350.00',
      feeAmount: '2.50',
      totalAmount: '352.50',
      commissionAmount: '0.00',
      promotionApplied: false,
      feeModel: FeeModel.Fixed,
    });

    const water = await feeService.calculateFee({
      serviceType: ServiceType.Water,
      billerCode: 'AquaCo',
      amount: '120.50',
      isAgentAssisted: false,
    });

    expect(water).toMatchObject({
      billAmount: '120.50',
      feeAmount: '2.50',
      totalAmount: '123.00',
      commissionAmount: '0.00',
    });
  });

  it('calculates mobile top-up percentage fee with 1.00 EGP minimum and half-up rounding', async () => {
    const normal = await feeService.calculateFee({
      serviceType: ServiceType.MobileTopUp,
      billerCode: 'TopUpNet',
      amount: '200.00',
      isAgentAssisted: false,
    });

    expect(normal).toMatchObject({
      billAmount: '200.00',
      feeAmount: '3.00',
      totalAmount: '203.00',
      feeModel: FeeModel.Percentage,
    });

    // 50.00 * 1.5% = 0.75 -> clamped to minimum 1.00 EGP
    const minimumApplied = await feeService.calculateFee({
      serviceType: ServiceType.MobileTopUp,
      billerCode: 'TopUpNet',
      amount: '50.00',
      isAgentAssisted: false,
    });

    expect(minimumApplied).toMatchObject({
      billAmount: '50.00',
      feeAmount: '1.00',
      totalAmount: '51.00',
    });

    // 101.00 * 1.5% = 1.515 -> rounded half-up to 1.52 EGP
    const roundedHalfUp = await feeService.calculateFee({
      serviceType: ServiceType.MobileTopUp,
      amount: '101.00',
      isAgentAssisted: false,
    });

    expect(roundedHalfUp).toMatchObject({
      billAmount: '101.00',
      feeAmount: '1.52',
      totalAmount: '102.52',
    });
  });

  it('calculates tiered internet fee at and above the 200.00 EGP threshold', async () => {
    const atThreshold = await feeService.calculateFee({
      serviceType: ServiceType.Internet,
      billerCode: 'NetCo',
      amount: '200.00',
      isAgentAssisted: false,
    });

    expect(atThreshold).toMatchObject({
      billAmount: '200.00',
      feeAmount: '2.00',
      totalAmount: '202.00',
      feeModel: FeeModel.Tiered,
    });

    const aboveThreshold = await feeService.calculateFee({
      serviceType: ServiceType.Internet,
      billerCode: 'NetCo',
      amount: '200.01',
      isAgentAssisted: false,
    });

    expect(aboveThreshold).toMatchObject({
      billAmount: '200.01',
      feeAmount: '4.00',
      totalAmount: '204.01',
      feeModel: FeeModel.Tiered,
    });
  });

  it('applies zero fee during a biller promotion window and normal fee outside it', async () => {
    await feeService.createPromotion(admin, {
      billerCode: 'ElectroCo',
      startAt: '2026-12-01T00:00:00.000Z',
      endAt: '2026-12-10T23:59:59.999Z',
    });

    const duringPromo = await feeService.calculateFee({
      serviceType: ServiceType.Electricity,
      billerCode: 'electroco',
      amount: '350.00',
      isAgentAssisted: true,
      at: '2026-12-05T12:00:00.000Z',
    });

    expect(duringPromo).toMatchObject({
      feeAmount: '0.00',
      totalAmount: '350.00',
      commissionAmount: '0.00',
      promotionApplied: true,
    });

    const outsidePromo = await feeService.calculateFee({
      serviceType: ServiceType.Electricity,
      billerCode: 'ElectroCo',
      amount: '350.00',
      isAgentAssisted: true,
      at: '2026-12-11T00:00:00.000Z',
    });

    expect(outsidePromo).toMatchObject({
      feeAmount: '2.50',
      totalAmount: '352.50',
      commissionAmount: '1.00',
      promotionApplied: false,
    });

    // Different biller is unaffected by ElectroCo promotion
    const otherBiller = await feeService.calculateFee({
      serviceType: ServiceType.Water,
      billerCode: 'AquaCo',
      amount: '100.00',
      isAgentAssisted: false,
      at: '2026-12-05T12:00:00.000Z',
    });

    expect(otherBiller).toMatchObject({
      feeAmount: '2.50',
      promotionApplied: false,
    });
  });

  it('calculates exact 40% agent commission without floating-point drift', async () => {
    const result = await feeService.calculateFee({
      serviceType: ServiceType.Electricity,
      amount: '350.00',
      isAgentAssisted: true,
    });

    expect(result.feeAmount).toBe('2.50');
    expect(result.commissionAmount).toBe('1.00');
    expect(feeService.calculateAgentCommission('1.01', '0.4000')).toBe('0.40');
    expect(feeService.calculateAgentCommission('1.02', '0.4000')).toBe('0.41');
  });

  it('allows admin to update fee rules dynamically and rejects invalid configs', async () => {
    const updated = await feeService.updateRule(admin, 'rule-electricity', {
      fixedAmount: '3.25',
    });

    expect(updated.fixedAmount).toBe('3.25');
    expect(audit.entries).toContainEqual(expect.objectContaining({ actorId: 'admin-1', action: 'fee_rule.updated', entityReference: 'rule-electricity' }));

    const recalculated = await feeService.calculateFee({
      serviceType: ServiceType.Electricity,
      amount: '100.00',
      isAgentAssisted: false,
    });
    expect(recalculated.feeAmount).toBe('3.25');
    expect(recalculated.totalAmount).toBe('103.25');

    // Switching to percentage without percentageRate / minFee must fail with 422
    // and keep the existing rule intact.
    await expect(
      feeService.updateRule(admin, 'rule-electricity', {
        feeModel: FeeModel.Percentage,
      }),
    ).rejects.toMatchObject({ statusCode: 422 });

    const rules = await feeService.listRules();
    const electricityRule = rules.find((r) => r.id === 'rule-electricity');
    expect(electricityRule).toMatchObject({
      feeModel: FeeModel.Fixed,
      fixedAmount: '3.25',
    });
  });

  it('returns 404 when service type rule or rule id is not found', async () => {
    await expect(
      feeService.calculateFee({
        serviceType: 'unknown_service',
        amount: '100.00',
        isAgentAssisted: false,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(
      feeService.updateRule(admin, 'missing-id', { fixedAmount: '5.00' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('matches FR-16 rules regardless of service type casing or separators', async () => {
    const electricity = await feeService.calculateFee({
      serviceType: ' Electricity ',
      amount: '350.00',
      isAgentAssisted: false,
    });
    expect(electricity).toMatchObject({
      serviceType: 'electricity',
      feeAmount: '2.50',
      totalAmount: '352.50',
    });

    const topUp = await feeService.calculateFee({
      serviceType: 'mobile-topup',
      amount: '100.00',
      isAgentAssisted: false,
    });
    expect(topUp.feeAmount).toBe('1.50');
  });

  it('applies a promotion created with a mixed-case service type', async () => {
    const now = Date.now();
    await feeService.createPromotion(admin, {
      billerCode: 'ElectroCo',
      serviceType: 'Electricity',
      startAt: new Date(now - 60_000).toISOString(),
      endAt: new Date(now + 60_000).toISOString(),
    });

    const result = await feeService.calculateFee({
      serviceType: 'electricity',
      billerCode: 'electroco',
      amount: '350.00',
      isAgentAssisted: false,
    });
    expect(result).toMatchObject({ feeAmount: '0.00', promotionApplied: true });
  });

  it('returns 409 instead of 500 when activating a duplicate active rule', async () => {
    feeRepo.failUpdateWithUniqueViolation = true;
    await expect(
      feeService.updateRule(admin, 'rule-electricity', { isActive: true }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('records fee admin actions once in the DB audit log, not a duplicate logger audit', async () => {
    const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => undefined);

    try {
      await feeService.updateRule(
        { id: 'admin-user-1', role: 'admin' },
        'rule-electricity',
        { fixedAmount: '3.00' },
      );
      await feeService.createPromotion(
        { id: 'admin-user-2', role: 'support' },
        {
          billerCode: 'ElectroCo',
          serviceType: 'electricity',
          startAt: '2026-12-01T00:00:00.000Z',
          endAt: '2026-12-02T00:00:00.000Z',
        },
      );

      expect(audit.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorId: 'admin-user-1',
            actorRole: 'admin',
            action: 'fee_rule.updated',
            entityReference: 'rule-electricity',
          }),
          expect.objectContaining({
            actorId: 'admin-user-2',
            actorRole: 'support',
            action: 'fee_promotion.created',
          }),
        ]),
      );
      expect(infoSpy).not.toHaveBeenCalledWith(
        'Fee rule audit',
        expect.anything(),
      );
      expect(infoSpy).not.toHaveBeenCalledWith(
        'Fee promotion audit',
        expect.anything(),
      );
      // Operational logs remain.
      expect(infoSpy).toHaveBeenCalledWith(
        'Fee rule updated',
        expect.objectContaining({ feeRuleId: 'rule-electricity' }),
      );
      expect(infoSpy).toHaveBeenCalledWith(
        'Fee promotion created',
        expect.objectContaining({ billerCode: 'ElectroCo' }),
      );
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('validates DTO inputs cleanly', () => {
    expect(
      CalculateFeeDTO.safeParse({
        serviceType: 'electricity',
        amount: '0.00',
      }).success,
    ).toBe(false);

    expect(
      CalculateFeeDTO.safeParse({
        serviceType: 'electricity',
        amount: '350.00',
      }).success,
    ).toBe(true);

    expect(
      UpdateFeeRuleDTO.safeParse({
        fixedAmount: '-1.00',
      }).success,
    ).toBe(false);

    expect(
      CreatePromotionDTO.safeParse({
        billerCode: 'ElectroCo',
        startAt: '2026-12-10T00:00:00.000Z',
        endAt: '2026-12-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});
