import {
    CalculateFeeInput,
    FeeBreakdown,
    FeeConfig,
    FeeStrategy,
} from './fee.types';

import {
    fromCents,
    InternetTieredFeeStrategy,
    roundHalfUpCents,
    toCents,
    TopUpFeeStrategy,
    UtilityFixedFeeStrategy,
} from './fee.strategies';

export const DEFAULT_FEE_CONFIG: FeeConfig = {
    utilityFixedFeeEgp: 2.5,
    topUpPercentage: 1.5,
    topUpMinFeeEgp: 1,
    internetLowTierMaxAmountEgp: 200,
    internetLowTierFeeEgp: 2,
    internetHighTierFeeEgp: 4,
    agentCommissionRate: 0.4,
    promotionsByBiller: {},
};

export class FeesService {
    private readonly strategies: FeeStrategy[];

    constructor(
        private readonly config: FeeConfig = DEFAULT_FEE_CONFIG,
        strategies?: FeeStrategy[],
    ) {
        this.strategies = strategies ?? [
            new UtilityFixedFeeStrategy(),
            new TopUpFeeStrategy(),
            new InternetTieredFeeStrategy(),
        ];
    }

    private isPromotionActive(billerCode: string, at: Date): boolean {
        const promo = this.config.promotionsByBiller?.[billerCode];
        if (!promo) return false;
        const time = at.getTime();
        return time >= promo.startDate.getTime() && time <= promo.endDate.getTime();
    }

    calculate(input: CalculateFeeInput): FeeBreakdown {
        if (input.amountEgp <= 0) {
            throw new Error('Amount must be greater than zero');
        }

        const strategy = this.strategies.find((s) => s.supports(input.category));
        if (!strategy) {
            throw new Error(`No fee strategy found for category: ${input.category}`);
        }

        const at = input.at ?? new Date();
        const promotionApplied = this.isPromotionActive(input.billerCode, at);

        const feeCents = promotionApplied ? 0 : toCents(strategy.calculateFeeEgp(input.amountEgp, this.config));

        const billCents = toCents(input.amountEgp);
        const totalCents = billCents + feeCents;

        const shouldPayCommission = Boolean(input.hasAgent) && Boolean(input.paymentCompleted) && feeCents > 0;

        const commissionCents = shouldPayCommission
            ? roundHalfUpCents(feeCents * this.config.agentCommissionRate) : 0;

        return {
            billAmountEgp: fromCents(billCents),
            feeEgp: fromCents(feeCents),
            totalAmountEgp: fromCents(totalCents),
            agentCommissionEgp: fromCents(commissionCents),
            promotionApplied,
        };
    }
}