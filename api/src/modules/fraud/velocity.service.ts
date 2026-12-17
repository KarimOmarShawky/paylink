import { PoolClient } from 'pg';

// FR-19 velocity rule (brief section 2.6): more than 5 payments in
// 60 seconds from one account blocks the account for 10 minutes.
// The numbers are configuration, not code (see payments.config.ts).
export interface VelocityConfig {
  maxPayments: number;
  windowSeconds: number;
  blockMinutes: number;
}

// Port implemented by PaymentsRepository. Both calls run on the
// payment transaction's client, while the wallet and user rows are
// locked, so concurrent payments cannot both slip under the limit.
export interface VelocityRepository {
  countRecentPayments(
    client: PoolClient,
    userId: string,
    excludePaymentId: string,
    since: Date,
  ): Promise<number>;
  blockUserForVelocity(
    client: PoolClient,
    userId: string,
    blockedUntil: Date,
    reason: string,
  ): Promise<void>;
}

export interface VelocityDecision {
  blocked: boolean;
  recentCount: number;
  blockedUntil: Date | null;
  reason: string | null;
}

export class VelocityService {
  constructor(
    private readonly repository: VelocityRepository,
    private readonly config: VelocityConfig,
  ) {}

  // Pure decision: the new payment is allowed while the account has
  // made at most maxPayments payments inside the window; the next
  // one (the 6th within 60s with the brief's numbers) blocks.
  evaluate(recentCount: number, now: Date): VelocityDecision {
    if (recentCount < this.config.maxPayments) {
      return {
        blocked: false,
        recentCount,
        blockedUntil: null,
        reason: null,
      };
    }
    const blockedUntil = new Date(
      now.getTime() + this.config.blockMinutes * 60_000,
    );
    return {
      blocked: true,
      recentCount,
      blockedUntil,
      reason:
        `Velocity limit: more than ${this.config.maxPayments} payments ` +
        `in ${this.config.windowSeconds} seconds; account blocked ` +
        `until ${blockedUntil.toISOString()}`,
    };
  }

  // Count this account's recent payments (excluding the one being
  // created and excluding rejected attempts, which never took
  // money) and, on breach, block the account in the same
  // transaction. The existing blocked-account check then rejects
  // further payments until blocked_until passes.
  async checkAndBlock(
    client: PoolClient,
    userId: string,
    excludePaymentId: string,
    now: Date = new Date(),
  ): Promise<VelocityDecision> {
    const since = new Date(
      now.getTime() - this.config.windowSeconds * 1000,
    );
    const recentCount = await this.repository.countRecentPayments(
      client,
      userId,
      excludePaymentId,
      since,
    );
    const decision = this.evaluate(recentCount, now);
    if (decision.blocked && decision.blockedUntil && decision.reason) {
      await this.repository.blockUserForVelocity(
        client,
        userId,
        decision.blockedUntil,
        decision.reason,
      );
    }
    return decision;
  }
}
