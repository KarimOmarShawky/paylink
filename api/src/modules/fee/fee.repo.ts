import { Pool } from 'pg';
import { DbExecutor } from '../../lib/db';
import { FeeModel, FeePromotion, FeeRule } from './fee.model';

const FEE_RULE_COLUMNS = `
  id,service_type,biller_code,fee_model,
  fixed_amount::text AS fixed_amount,
  percentage_rate::text AS percentage_rate,
  min_fee::text AS min_fee,
  tier_threshold::text AS tier_threshold,
  lower_tier_fee::text AS lower_tier_fee,
  upper_tier_fee::text AS upper_tier_fee,
  commission_rate::text AS commission_rate,
  is_active,created_at,updated_at
`;

const FEE_PROMOTION_COLUMNS = `
  id,biller_code,service_type,
  start_at,end_at,is_active,
  created_at,updated_at
`;

export interface UpdateFeeRuleRecord {
  fee_model: FeeModel;
  fixed_amount: string | null;
  percentage_rate: string | null;
  min_fee: string | null;
  tier_threshold: string | null;
  lower_tier_fee: string | null;
  upper_tier_fee: string | null;
  commission_rate: string;
  is_active: boolean;
}

export interface CreatePromotionRecord {
  biller_code: string;
  service_type: string | null;
  start_at: Date;
  end_at: Date;
}

export class FeeRepository {
  constructor(private readonly db: Pool) {}

  // Prefer a biller-specific active rule when one exists; otherwise fall back
  // to the default active rule for the service type.
  
  async findActiveRule(
    serviceType: string,
    billerCode: string | null = null,
    executor: DbExecutor = this.db,
  ): Promise<FeeRule | null> {
    const result = await executor.query<FeeRule>(
      `
        SELECT ${FEE_RULE_COLUMNS}
        FROM fee_rules
        WHERE lower(service_type) = lower($1)
          AND is_active = true
          AND (
            ($2::text IS NOT NULL AND lower(biller_code) = lower($2))
            OR biller_code IS NULL
          )
        ORDER BY CASE WHEN biller_code IS NOT NULL THEN 0 ELSE 1 END
        LIMIT 1
      `,
      [serviceType, billerCode],
    );

    return result.rows[0] ?? null;
  }

  async findRuleById(
    id: string,
    executor: DbExecutor = this.db,
  ): Promise<FeeRule | null> {
    const result = await executor.query<FeeRule>(
      `
        SELECT ${FEE_RULE_COLUMNS}
        FROM fee_rules
        WHERE id = $1
        LIMIT 1
      `,
      [id],
    );

    return result.rows[0] ?? null;
  }

  async listRules(executor: DbExecutor = this.db): Promise<FeeRule[]> {
    const result = await executor.query<FeeRule>(
      `
        SELECT ${FEE_RULE_COLUMNS}
        FROM fee_rules
        ORDER BY service_type ASC, biller_code ASC NULLS FIRST, created_at ASC
      `,
    );

    return result.rows;
  }

  async updateRule(
    id: string,
    data: UpdateFeeRuleRecord,
    executor: DbExecutor = this.db,
  ): Promise<FeeRule | null> {
    const result = await executor.query<FeeRule>(
      `
        UPDATE fee_rules
        SET
          fee_model = $2, fixed_amount = $3,
          percentage_rate = $4, min_fee = $5,
          tier_threshold = $6, lower_tier_fee = $7, 
          upper_tier_fee = $8, commission_rate = $9,
          is_active = $10, updated_at = now()
        WHERE id = $1
        RETURNING ${FEE_RULE_COLUMNS}
      `,
      [
        id,
        data.fee_model,
        data.fixed_amount,
        data.percentage_rate,
        data.min_fee,
        data.tier_threshold,
        data.lower_tier_fee,
        data.upper_tier_fee,
        data.commission_rate,
        data.is_active,
      ],
    );

    return result.rows[0] ?? null;
  }

  async findActivePromotion(
    billerCode: string,
    serviceType: string,
    at: Date,
    executor: DbExecutor = this.db,
  ): Promise<FeePromotion | null> {
    const result = await executor.query<FeePromotion>(
      `
        SELECT ${FEE_PROMOTION_COLUMNS}
        FROM fee_promotions
        WHERE lower(biller_code) = lower($1)
          AND (service_type IS NULL OR lower(service_type) = lower($2))
          AND is_active = true
          AND start_at <= $3
          AND end_at >= $3
        ORDER BY CASE WHEN service_type IS NOT NULL THEN 0 ELSE 1 END, start_at DESC
        LIMIT 1
      `,
      [billerCode, serviceType, at],
    );

    return result.rows[0] ?? null;
  }

  async createPromotion(
    data: CreatePromotionRecord,
    executor: DbExecutor = this.db,
  ): Promise<FeePromotion> {
    const result = await executor.query<FeePromotion>(
      `
        INSERT INTO fee_promotions (
          biller_code,
          service_type,
          start_at,
          end_at
        )
        VALUES ($1, $2, $3, $4)
        RETURNING ${FEE_PROMOTION_COLUMNS}
      `,
      [data.biller_code, data.service_type, data.start_at, data.end_at],
    );

    const promotion = result.rows[0];

    if (!promotion) {
      throw new Error('Failed to create fee promotion');
    }

    return promotion;
  }

  async listPromotions(
    executor: DbExecutor = this.db,
  ): Promise<FeePromotion[]> {
    const result = await executor.query<FeePromotion>(
      `
        SELECT ${FEE_PROMOTION_COLUMNS}
        FROM fee_promotions
        ORDER BY start_at DESC, created_at DESC
      `,
    );

    return result.rows;
  }
}
