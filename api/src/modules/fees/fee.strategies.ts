import { BillerCategory, FeeConfig, FeeStrategy } from './fee.types';

export function toCents(amountEgp: number): number {
    return Math.round((amountEgp + Number.EPSILON) * 100);
}

export function fromCents(cents: number): number {
    return Number((cents / 100).toFixed(2));
}

export function roundHalfUpCents(exactCents: number): number {
    return Math.floor(exactCents + 0.5);
}

export class UtilityFixedFeeStrategy implements FeeStrategy {
    supports(category: BillerCategory): boolean {
        return category === 'electricity' || category === 'water';
    }

    calculateFeeEgp(_amountEgp: number, config: FeeConfig): number {
        return fromCents(toCents(config.utilityFixedFeeEgp));
    }
}

export class TopUpFeeStrategy implements FeeStrategy {
    supports(category: BillerCategory): boolean {
        return category === 'mobile_topup';
    }

    calculateFeeEgp(amountEgp: number, config: FeeConfig): number {
        const amountCents = toCents(amountEgp);
        const calculatedCents = roundHalfUpCents((amountCents * config.topUpPercentage) / 100);
        const minCents = toCents(config.topUpMinFeeEgp);
        return fromCents(Math.max(calculatedCents, minCents));
    }
}

export class InternetTieredFeeStrategy implements FeeStrategy {
    supports(category: BillerCategory): boolean {
        return category === 'internet';
    }

    calculateFeeEgp(amountEgp: number, config: FeeConfig): number {
        const amountCents = toCents(amountEgp);
        const thresholdCents = toCents(config.internetLowTierMaxAmountEgp);
        const feeEgp = amountCents <= thresholdCents ? config.internetLowTierFeeEgp : config.internetHighTierFeeEgp;
        return fromCents(toCents(feeEgp));
    }
}