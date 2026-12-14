export enum FeeModel {
  Fixed = 'fixed',
  Percentage = 'percentage',
  Tiered = 'tiered',
}

export enum ServiceType {
  Electricity = 'electricity',
  Water = 'water',
  MobileTopUp = 'mobile_topup',
  Internet = 'internet',
}

// Money and rate fields stay strings so they never pass through floating-point math.
export interface FeeRule {
  id: string;
  service_type: string;
  biller_code: string | null;
  fee_model: FeeModel;
  fixed_amount: string | null;
  percentage_rate: string | null;
  min_fee: string | null;
  tier_threshold: string | null;
  lower_tier_fee: string | null;
  upper_tier_fee: string | null;
  commission_rate: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface FeePromotion {
  id: string;
  biller_code: string;
  service_type: string | null;
  start_at: Date;
  end_at: Date;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}
