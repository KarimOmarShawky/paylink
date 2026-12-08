export type BillerCategory = 'electricity' | 'water' | 'mobile_topup' | 'internet';

export interface PromotionWindow {
    startDate: Date;
    endDate: Date;
}

export interface FeeConfig { // informations about fees from assignment
    utilityFixedFeeEgp: number; // e.g. 2.5 Water,Electricity
    topUpPercentage: number; // e.g. 1.5 mobile topup
    topUpMinFeeEgp: number; // e.g. 1 mobile topup
    internetLowTierMaxAmountEgp: number; // e.g. 200 internet
    internetLowTierFeeEgp: number; // e.g. 2 (minimum fee for internet <= 200)
    internetHighTierFeeEgp: number; // e.g. 4 (fee for internet > 200)
    agentCommissionRate: number; // e.g. 0.4 (40% of fee)
    promotionsByBiller?: Record<string, PromotionWindow>;
}

export interface CalculateFeeInput {
    amountEgp: number;
    billerCode: string;
    category: BillerCategory;
    at?: Date;
    hasAgent?: boolean;
    paymentCompleted?: boolean;
}

export interface FeeBreakdown {
    billAmountEgp: number;
    feeEgp: number;
    totalAmountEgp: number; // billAmountEgp + feeEgp
    agentCommissionEgp: number;
    promotionApplied: boolean;
}

export interface FeeStrategy {
    supports(category: BillerCategory): boolean;
    calculateFeeEgp(amountEgp: number, config: FeeConfig): number;
}