import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { RetryCommand } from '../../lib/command/retry.command';
import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import { fromPiasters, negateMoney, toPiasters } from '../../lib/money';
import {
  BalanceBucket,
  LedgerEntryType,
  WalletBalance,
} from '../ledger/ledger.model';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import {
  CreatePaymentDTOType,
  PaymentDetailsDTO,
  PaymentResponseDTO,
} from './payments.dto';
import { Payment, PaymentStatus } from './payments.model';
import { PaymentContext } from './payments.state';
import { PAYMENT_CONFIG, PaymentConfig } from './payments.config';
import {
  BillerExecutor,
  BillerOutcome,
  BillerStatusQuery,
  FeeCalculator,
  LimitsReader,
  PaymentLimits,
} from './payments.ports';
import { PaymentsRepository } from './payments.repo';
import {
  simulatedBiller,
  simulatedBillerStatusQuery,
} from './payments.simulated-biller';
import { isValidIdempotencyKey } from '../../lib/idempotency/idempotency-key';
import {
  paymentEvents,
  publishPaymentSettledFromPayment,
} from '../notification/notification.payment-events';
import type { PublishOptions } from '../../lib/events/event-bus';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import type { VelocityService } from '../fraud/velocity.service';

// Optional cross-cutting hooks (FR-19 velocity, FR-25 audit, FR-22 event
// publishing). The routes wire the real implementations; unit tests that
// construct the service without them keep testing the payment flow alone.
export type PaymentSettledPublisher = (
  payment: Payment,
  options?: PublishOptions,
) => Promise<boolean | void>;

export interface PaymentsHooks {
  velocity?: VelocityService;
  audit?: AuditWriter;
  publishPaymentSettled?: PaymentSettledPublisher;
  getLimits?: LimitsReader;
}

type AuditActor = { id: string | null; role: string };

export interface ReconciliationResolutionResult {
  payment: Payment;
  settledNow: boolean;
  alreadyFinal: boolean;
  outcomeMatches: boolean;
  blockedReason:
    | 'biller_mismatch'
    | 'amount_mismatch'
    | 'not_unknown'
    | null;
}
const SYSTEM_ACTOR: AuditActor = { id: null, role: 'system' };

// Lock order rule for every transaction that touches both rows:
// wallet first, then payment. settle, resolveUnknown, the recovery
// sweep and the re-query sweep all follow it, so two of them running
// at the same moment queue instead of deadlocking.

export class PaymentsService {
  constructor(
    private readonly paymentsRepository: PaymentsRepository,
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly calculateFee: FeeCalculator = () => '0.00',
    private readonly executeAtBiller: BillerExecutor = simulatedBiller,
    private readonly queryBillerStatus: BillerStatusQuery = simulatedBillerStatusQuery,
    private readonly config: PaymentConfig = PAYMENT_CONFIG,
    private readonly hooks: PaymentsHooks = {},
    private readonly publishPaymentSettled: (
      payment: Payment,
      options?: PublishOptions,
    ) => Promise<boolean | void> = (payment, options) =>
      publishPaymentSettledFromPayment(payment, paymentEvents, options),
  ) { }

  async createPayment(
    authUser: AuthenticatedUser,
    idempotencyKey: string,
    data: CreatePaymentDTOType,
  ): Promise<PaymentResponseDTO> {
    if (!idempotencyKey.trim()) {
      throw new AppError('Idempotency-Key header is required', 400);
    }
    if (!isValidIdempotencyKey(idempotencyKey)) {
      throw new AppError(
        'Idempotency-Key header is too long (maximum 128 characters)',
        400,
      );
    }

    // A repeated key returns the original payment before any new fee is
    // calculated, so a changed or failing fee calculation cannot affect it.
    const existingPayment = await this.paymentsRepository.findByIdempotencyKey(
      authUser.id,
      idempotencyKey,
    );
    if (existingPayment) {
      this.assertSameRequest(existingPayment, data);
      const balance = await this.ledgerRepository.getBalance(
        existingPayment.wallet_id,
      );
      return this.toDTO(existingPayment, balance);
    }

    const calculation = await this.calculateFee(data, authUser);
    const calculatedFee =
      typeof calculation === 'string' ? calculation : calculation.feeAmount;
    const calculatedCommission =
      typeof calculation === 'string' ? '0.00' : calculation.commissionAmount;
    const moneyPattern = /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/;
    if (
      !moneyPattern.test(calculatedFee) ||
      !moneyPattern.test(calculatedCommission)
    ) {
      throw new AppError(
        'Fee calculation returned an invalid amount',
        500,
        false,
      );
    }
    const feeAmount = fromPiasters(toPiasters(calculatedFee));
    // FR-17 / brief 2.6: only an agent-assisted payment earns commission
    // (40% of the fee, calculated by the Fees module). Snapshot it on the
    // payment now; it is credited when the payment completes, never on
    // hold, failure or unknown. A commission above the fee is a bug in
    // the calculator, so refuse instead of inventing money.
    const isAgent = authUser.role === 'agent';
    const commissionAmount = isAgent
      ? fromPiasters(toPiasters(calculatedCommission))
      : '0.00';
    if (toPiasters(commissionAmount) > toPiasters(feeAmount)) {
      throw new AppError(
        'Commission calculation returned more than the fee',
        500,
        false,
      );
    }
    const totalAmount = fromPiasters(
      toPiasters(data.amount) + toPiasters(feeAmount),
    );

    // Step 1, one transaction: lock the wallet, check the rules, hold
    // the money. The wallet lock is what makes two payments at the same
    // moment run one after the other instead of both seeing one balance.
    let held: {
      payment: Payment;
      balance: WalletBalance;
      shouldExecute: boolean;
      shouldPublish: boolean;
    };
    try {
      held = await this.database.transaction(async (client) => {
        const wallet = await this.walletRepository.findByUserIdForUpdate(
          authUser.id,
          client,
        );
        if (!wallet) {
          throw new AppError('Wallet not found', 404);
        }

        // Same key again: return the original payment, charge nothing.
        const existing = await this.paymentsRepository.findByIdempotencyKey(
          authUser.id,
          idempotencyKey,
          client,
        );
        if (existing) {
          this.assertSameRequest(existing, data);
          return {
            payment: existing,
            balance: await this.ledgerRepository.getBalance(wallet.id, client),
            shouldExecute: false,
            shouldPublish: false,
          };
        }

        const payer = await this.paymentsRepository.getPayerForUpdate(
          authUser.id,
          client,
        );
        if (!payer) {
          throw new AppError('User not found', 404);
        }

        const payment = await this.paymentsRepository.create(client, {
          reference: `pay_${randomUUID()}`,
          user_id: authUser.id,
          wallet_id: wallet.id,
          biller_code: data.billerCode,
          service_code: data.serviceCode,
          bill_reference: data.billReference,
          amount: data.amount,
          fee_amount: feeAmount,
          agent_id: isAgent ? authUser.id : null,
          commission_amount: commissionAmount,
          total_amount: totalAmount,
          idempotency_key: idempotencyKey,
        });
        await this.recordChange(
          client,
          payment,
          null,
          PaymentStatus.Initiated,
          null,
        );

        // FR-19 velocity, inside the wallet-locked transaction so
        // concurrent payments are counted one by one. On breach the
        // account is blocked for the configured minutes and this
        // payment is rejected without holding any money.
        const velocity = await this.hooks.velocity?.checkAndBlock(
          client,
          authUser.id,
          payment.id,
        );
        if (velocity?.blocked && velocity.reason) {
          await this.audit(client, authUser, {
            action: AuditAction.AccountVelocityBlocked,
            entityType: 'user',
            entityReference: authUser.id,
            amount: null,
            reason: velocity.reason,
            metadata: {
              recentCount: velocity.recentCount,
              blockedUntil: velocity.blockedUntil?.toISOString() ?? null,
              paymentReference: payment.reference,
            },
          });
          const rejected = await this.move(
            client,
            payment,
            PaymentStatus.Rejected,
            velocity.reason,
          );
          return {
            payment: rejected,
            balance: await this.ledgerRepository.getBalance(
              wallet.id,
              client,
            ),
            shouldExecute: false,
            shouldPublish: true,
          };
        }

        const balance = await this.ledgerRepository.getBalance(
          wallet.id,
          client,
        );
        const rejection = await this.rejectionReason(
          client,
          payment.id,
          payer,
          data.amount,
          totalAmount,
          balance,
        );

        if (rejection) {
          const rejected = await this.move(
            client,
            payment,
            PaymentStatus.Rejected,
            rejection,
          );
          await this.audit(client, authUser, {
            action: AuditAction.PaymentRejected,
            entityType: 'payment',
            entityReference: payment.reference,
            amount: totalAmount,
            reason: rejection,
          });
          return {
            payment: rejected,
            balance,
            shouldExecute: false,
            shouldPublish: true,
          };
        }

        // Hold: available goes down, held goes up, same total. The money
        // has not left the wallet yet; it is only reserved.
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: wallet.id,
          type: LedgerEntryType.Hold,
          bucket: BalanceBucket.Available,
          amount: negateMoney(totalAmount),
          reference: payment.reference,
        });
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: wallet.id,
          type: LedgerEntryType.Hold,
          bucket: BalanceBucket.Held,
          amount: totalAmount,
          reference: payment.reference,
        });

        // FR-25: the hold is a money movement, audited in the same
        // transaction as its ledger entries.
        await this.audit(client, authUser, {
          action: AuditAction.PaymentHeld,
          entityType: 'payment',
          entityReference: payment.reference,
          amount: totalAmount,
          reason: 'Funds held before calling the biller',
          metadata: {
            amount: data.amount,
            feeAmount,
            billerCode: data.billerCode,
            serviceCode: data.serviceCode,
          },
        });

        let current = await this.move(
          client,
          payment,
          PaymentStatus.FundsHeld,
          null,
        );
        current = await this.move(
          client,
          current,
          PaymentStatus.SentToBiller,
          null,
        );

        return {
          payment: current,
          balance: await this.ledgerRepository.getBalance(wallet.id, client),
          shouldExecute: true,
          shouldPublish: false,
        };
      });
    } catch (error) {
      // Postgres 23505: a concurrent request with the same user +
      // idempotency key won the insert race. Return its payment
      // instead of a 500; money still moves exactly once.
      if ((error as { code?: string }).code !== '23505') {
        throw error;
      }
      const winner = await this.paymentsRepository.findByIdempotencyKey(
        authUser.id,
        idempotencyKey,
      );
      if (!winner) {
        throw error;
      }
      this.assertSameRequest(winner, data);
      const balance = await this.ledgerRepository.getBalance(winner.wallet_id);
      return this.toDTO(winner, balance);
    }

    if (!held.shouldExecute) {
      // FR-22: notify after the transaction committed, never inside it,
      // so a notification failure can never roll back money.
      if (held.shouldPublish) {
        await this.notifyPaymentSettled(held.payment);
      }
      return this.toDTO(held.payment, held.balance);
    }

    // Step 2: call the biller with no transaction and no lock held, so a
    // slow biller never blocks the wallet.
    let outcome: BillerOutcome;
    try {
      outcome = await this.withBillerTimeout(
        this.executeAtBiller(held.payment),
      );
    } catch (error) {
      // An executor failure is not proof that the biller refused or never
      // received the payment, so the safe result is Unknown with funds held.
      logger.error(error instanceof Error ? error : new Error(String(error)), {
        reference: held.payment.reference,
        userId: authUser.id,
      });
      outcome = 'unknown';
    }

    // Step 3, one transaction: settle according to the biller's answer.
    const settled = await this.database.transaction(async (client) => {
      const wallet = await this.walletRepository.findByUserIdForUpdate(
        authUser.id,
        client,
      );
      if (!wallet) {
        throw new AppError('Wallet not found', 404);
      }

      const payment = await this.paymentsRepository.findByReferenceForUpdate(
        held.payment.reference,
        client,
      );
      if (!payment) {
        throw new AppError('Payment not found', 404);
      }

      // Already settled by someone else: do not move money twice.
      if (payment.status !== PaymentStatus.SentToBiller) {
        return {
          payment,
          balance: await this.ledgerRepository.getBalance(wallet.id, client),
          settledNow: false,
        };
      }

      const current = await this.settleOutcome(
        client,
        wallet.id,
        payment,
        outcome,
        authUser,
      );
      return {
        payment: current,
        balance: await this.ledgerRepository.getBalance(wallet.id, client),
        settledNow: true,
      };
    });

    if (
      settled.settledNow &&
      settled.payment.status !== PaymentStatus.Unknown
    ) {
      await this.notifyPaymentSettled(settled.payment);
    }

    logger.info('Payment processed', {
      reference: settled.payment.reference,
      userId: authUser.id,
      status: settled.payment.status,
      amount: settled.payment.amount,
      feeAmount: settled.payment.fee_amount,
      totalAmount: settled.payment.total_amount,
    });

    return this.toDTO(settled.payment, settled.balance);
  }

  // Settle a payment that was left Unknown (or stuck in
  // sent_to_biller) once a definite answer arrives. Moving money by
  // hand is a support/admin action, never the customer's. Repeating
  // the same resolution after a final state moves no money again.
  async resolveUnknown(
    authUser: AuthenticatedUser,
    reference: string,
    outcome: 'completed' | 'failed',
  ): Promise<PaymentResponseDTO> {
    if (authUser.role !== 'support' && authUser.role !== 'admin') {
      throw new AppError(
        'Only support or admin can resolve an unknown payment',
        403,
      );
    }
    return this.settleResolved(reference, outcome, authUser);
  }

  // Shared settle path for manual resolution and the re-query sweep.
  // Lock order: wallet first, then payment (see the rule at the top).
  private async settleResolved(
    reference: string,
    outcome: 'completed' | 'failed',
    actor: AuditActor = SYSTEM_ACTOR,
  ): Promise<PaymentResponseDTO> {
    // Read without a lock first only to learn whose wallet to lock.
    const known = await this.paymentsRepository.findByReference(reference);
    if (!known) {
      throw new AppError('Payment not found', 404);
    }

    const settled = await this.database.transaction(async (client) => {
      const wallet = await this.walletRepository.findByUserIdForUpdate(
        known.user_id,
        client,
      );
      if (!wallet || wallet.id !== known.wallet_id) {
        throw new AppError('Wallet not found', 404);
      }

      const payment = await this.paymentsRepository.findByReferenceForUpdate(
        reference,
        client,
      );
      if (!payment) {
        throw new AppError('Payment not found', 404);
      }

      if (
        payment.status === PaymentStatus.Completed ||
        payment.status === PaymentStatus.Refunded
      ) {
        return {
          payment,
          balance: await this.ledgerRepository.getBalance(wallet.id, client),
          alreadyFinal: true,
        };
      }
      // Unknown is the normal case; sent_to_biller/funds_held are the
      // stuck cases (process died between the two transactions), and
      // they must have a way out too or the hold is stranded forever.
      if (
        payment.status !== PaymentStatus.Unknown &&
        payment.status !== PaymentStatus.SentToBiller &&
        payment.status !== PaymentStatus.FundsHeld
      ) {
        throw new AppError(
          `Payment in state ${payment.status} cannot be resolved`,
          409,
        );
      }

      // funds_held never reached the biller in the state machine, so
      // pass through Unknown before settling.
      const resolvable =
        payment.status === PaymentStatus.FundsHeld
          ? await this.move(
            client,
            payment,
            PaymentStatus.Unknown,
            'Recovered stuck payment before resolution',
          )
          : payment;
      // FR-25: resolving by hand is an admin action; audit who did
      // it before the money moves, in the same transaction.
      if (actor.id !== null) {
        await this.audit(client, actor, {
          action: AuditAction.PaymentResolved,
          entityType: 'payment',
          entityReference: payment.reference,
          amount: payment.total_amount,
          reason: `Manually resolved as ${outcome}`,
          metadata: { fromStatus: payment.status, outcome },
        });
      }
      const current = await this.settleOutcome(
        client,
        wallet.id,
        resolvable,
        outcome,
        actor,
      );
      return {
        payment: current,
        balance: await this.ledgerRepository.getBalance(wallet.id, client),
        alreadyFinal: false,
      };
    });

    // Only notify when this call actually settled the payment. A repeat
    // resolution of an already-final payment must not re-notify, and a
    // payment refunded by an approved FR-27 refund must never get the
    // helper's biller-refused failure message.
    if (
      !settled.alreadyFinal &&
      settled.payment.status !== PaymentStatus.Unknown
    ) {
      await this.notifyPaymentSettled(settled.payment);
    }

    return this.toDTO(settled.payment, settled.balance);
  }

  // Reconciliation (brief 2.5/2.7, ADR-004): settle one Unknown payment
  // inside the caller's transaction, so the processed-event marker,
  // report, ledger movement, state change and audit rows commit or
  // roll back together. The caller notifies after commit only when
  // settledNow is true. Biller/amount are rechecked under the wallet
  // -> payment locks; a mismatch moves no money and is reported back
  // as a difference instead of aborting the whole settlement file.
  async resolveUnknownInTransaction(
    client: PoolClient,
    actor: { id: string; role: 'support' | 'admin' },
    reference: string,
    outcome: 'completed' | 'failed',
    expected: {
      billerCode: string;
      amount?: string;
      reason: string;
    },
  ): Promise<ReconciliationResolutionResult> {
    const known = await this.paymentsRepository.findByReference(
      reference,
      client,
    );
    if (!known) {
      throw new AppError('Payment not found', 404);
    }
    const wallet = await this.walletRepository.findByUserIdForUpdate(
      known.user_id,
      client,
    );
    if (!wallet || wallet.id !== known.wallet_id) {
      throw new AppError('Wallet not found', 404);
    }
    const payment = await this.paymentsRepository.findByReferenceForUpdate(
      reference,
      client,
    );
    if (!payment) {
      throw new AppError('Payment not found', 404);
    }
    if (
      payment.biller_code.toLowerCase() !==
      expected.billerCode.trim().toLowerCase()
    ) {
      return {
        payment,
        settledNow: false,
        alreadyFinal: false,
        outcomeMatches: false,
        blockedReason: 'biller_mismatch',
      };
    }
    if (
      expected.amount !== undefined &&
      toPiasters(payment.amount) !== toPiasters(expected.amount)
    ) {
      return {
        payment,
        settledNow: false,
        alreadyFinal: false,
        outcomeMatches: false,
        blockedReason: 'amount_mismatch',
      };
    }
    if (payment.status === PaymentStatus.Completed) {
      return {
        payment,
        settledNow: false,
        alreadyFinal: true,
        outcomeMatches: outcome === 'completed',
        blockedReason: null,
      };
    }
    if (payment.status === PaymentStatus.Refunded) {
      return {
        payment,
        settledNow: false,
        alreadyFinal: true,
        outcomeMatches: outcome === 'failed',
        blockedReason: null,
      };
    }
    if (payment.status !== PaymentStatus.Unknown) {
      return {
        payment,
        settledNow: false,
        alreadyFinal:
          payment.status === PaymentStatus.Rejected ||
          payment.status === PaymentStatus.Failed,
        outcomeMatches:
          payment.status === PaymentStatus.Failed && outcome === 'failed',
        blockedReason: 'not_unknown',
      };
    }
    await this.audit(client, actor, {
      action: AuditAction.PaymentResolved,
      entityType: 'payment',
      entityReference: payment.reference,
      amount: payment.total_amount,
      reason: expected.reason,
      metadata: {
        fromStatus: payment.status,
        outcome,
        source: 'reconciliation',
        billerCode: expected.billerCode,
      },
    });
    const settled = await this.settleOutcome(
      client,
      wallet.id,
      payment,
      outcome,
      actor,
    );
    return {
      payment: settled,
      settledNow: true,
      alreadyFinal: false,
      outcomeMatches: true,
      blockedReason: null,
    };
  }

  // Post-commit notification for a payment settled inside another
  // module's transaction. Unlike the normal payment path this throws
  // when the durable publish fails (Redis down, dispatch failure), so
  // reconciliation does not mark the resolution notified and its
  // recovery sweep retries it. Duplicate notification rows are
  // prevented by the notification module's unique index.
  async notifyReconciliationSettled(payment: Payment): Promise<void> {
    const publish =
      this.hooks.publishPaymentSettled ?? this.publishPaymentSettled;
    const published = await publish(payment, {
      durable: true,
    });
    if (published === false) {
      throw new Error(
        `Payment ${payment.reference} is not in a notifiable state (${payment.status})`,
      );
    }
  }

  async notifyReconciliationSettledByReference(
    reference: string,
  ): Promise<void> {
    const payment = await this.paymentsRepository.findByReference(reference);
    if (!payment) {
      throw new Error(`Payment ${reference} not found for notification`);
    }
    await this.notifyReconciliationSettled(payment);
  }

  // Recovery sweep (hard case 2): a payment still in
  // sent_to_biller/funds_held past the stuck threshold means the
  // process died or the biller call hung. Move it to Unknown with
  // the money still held and schedule the 1/5/15 re-queries; it is
  // never refunded automatically (FR-13).
  async recoverStuckPayments(now: Date = new Date()): Promise<number> {
    const stuckBefore = new Date(
      now.getTime() - this.config.stuckSentToBillerMs,
    );
    const stuck = await this.paymentsRepository.findStuckPayments(
      stuckBefore,
      100,
    );
    let recovered = 0;
    for (const candidate of stuck) {
      const moved = await this.database.transaction(async (client) => {
        const wallet = await this.walletRepository.findByUserIdForUpdate(
          candidate.user_id,
          client,
        );
        if (!wallet) return false;
        const payment = await this.paymentsRepository.findByReferenceForUpdate(
          candidate.reference,
          client,
        );
        if (
          !payment ||
          (payment.status !== PaymentStatus.SentToBiller &&
            payment.status !== PaymentStatus.FundsHeld) ||
          payment.updated_at > stuckBefore
        ) {
          return false;
        }
        await this.move(
          client,
          payment,
          PaymentStatus.Unknown,
          'Recovered: no biller answer and the payment was stuck',
        );
        return true;
      });
      if (moved) recovered += 1;
    }
    return recovered;
  }

  // Unknown re-queries after 1, 5 and 15 minutes from becoming
  // Unknown. A definite answer settles the payment; no answer bumps
  // the attempt counter and schedules the next delay. After the last
  // delay the payment stays Unknown for reconciliation.
  async processDueUnknownRequeries(now: Date = new Date()): Promise<number> {
    const due = await this.paymentsRepository.findDueUnknownRequeries(now, 100);
    let processed = 0;
    for (const payment of due) {
      let outcome: BillerOutcome;
      try {
        outcome = await new RetryCommand(
          {
            execute: () =>
              this.withBillerTimeout(this.queryBillerStatus(payment)),
          },
          this.config.statusRetryAttempts,
          this.config.statusRetryDelayMs,
          (error) => {
            if (!(error instanceof Error)) return false;

            const code = (error as NodeJS.ErrnoException).code;

            return (
              this.config.statusRetryableErrorCodes.includes(code ?? '') ||
              /temporary network error/i.test(error.message)
            );
          },
        ).execute();
      } catch (error) {
        logger.error(
          error instanceof Error ? error : new Error(String(error)),
          { reference: payment.reference, userId: payment.user_id },
        );
        outcome = 'unknown';
      }

      if (outcome === 'completed' || outcome === 'failed') {
        await this.settleResolved(payment.reference, outcome);
      } else {
        const attempts = payment.requery_attempts + 1;
        const nextDelay = this.config.unknownRequeryDelaysMinutes[attempts];
        const unknownSince = payment.unknown_since ?? payment.updated_at;
        await this.database.transaction(async (client) => {
          const wallet = await this.walletRepository.findByUserIdForUpdate(
            payment.user_id,
            client,
          );
          if (!wallet) return;
          const current =
            await this.paymentsRepository.findByReferenceForUpdate(
              payment.reference,
              client,
            );
          if (!current || current.status !== PaymentStatus.Unknown) return;
          await this.paymentsRepository.recordRequeryAttempt(
            client,
            current.id,
            attempts,
            nextDelay === undefined
              ? null
              : new Date(unknownSince.getTime() + nextDelay * 60_000),
          );
        });
      }
      processed += 1;
    }
    return processed;
  }

  // One sweep = recover stuck payments, then run due re-queries.
  // The scheduler in payments.scheduler.ts calls this on an interval.
  async runRecoverySweep(now: Date = new Date()): Promise<{
    recovered: number;
    requeried: number;
  }> {
    const recovered = await this.recoverStuckPayments(now);
    const requeried = await this.processDueUnknownRequeries(now);
    return { recovered, requeried };
  }

  // NFR-7: the biller call itself is bounded. A hang becomes
  // 'unknown' after the configured timeout instead of holding the
  // request (and the customer's money) forever.
  private async withBillerTimeout(
    call: Promise<BillerOutcome>,
  ): Promise<BillerOutcome> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        call,
        new Promise<BillerOutcome>((resolve) => {
          timer = setTimeout(
            () => resolve('unknown'),
            this.config.billerTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Same idempotency key, different request: a client bug. Reject
  // with 409 instead of silently returning the old payment.
  private assertSameRequest(
    existing: Payment,
    data: CreatePaymentDTOType,
  ): void {
    if (
      existing.biller_code !== data.billerCode ||
      existing.service_code !== data.serviceCode ||
      existing.bill_reference !== data.billReference ||
      toPiasters(existing.amount) !== toPiasters(data.amount)
    ) {
      throw new AppError(
        'Idempotency-Key was already used with a different request body',
        409,
      );
    }
  }

  private async settleOutcome(
    client: PoolClient,
    walletId: string,
    payment: Payment,
    outcome: BillerOutcome,
    actor: AuditActor = SYSTEM_ACTOR,
  ): Promise<Payment> {
    if (outcome === 'completed') {
      // The hold reserved total_amount (= amount + fee_amount) in the
      // held bucket. Settle it as two entries that sum to -total_amount:
      // charge is the bill amount only, fee is the fee only. Charging
      // -total_amount plus a -fee_amount entry would deduct the fee
      // twice; charging -total_amount plus a 0.00 fee entry (the old
      // behaviour) hid the fee from ledger sums by type.
      await this.ledgerRepository.insertEntry(client, {
        wallet_id: walletId,
        type: LedgerEntryType.Charge,
        bucket: BalanceBucket.Held,
        amount: negateMoney(payment.amount),
        reference: payment.reference,
      });

      if (toPiasters(payment.fee_amount) > 0n) {
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: walletId,
          type: LedgerEntryType.Fee,
          bucket: BalanceBucket.Held,
          amount: negateMoney(payment.fee_amount),
          reference: payment.reference,
        });
      }

      // FR-17: credit the agent's commission in the same transaction
      // that completes the payment, so completion and commission can
      // never split. Settle only runs from sent_to_biller/unknown and
      // the state guard in move() makes a repeat settle a no-op, so
      // the commission is credited exactly once. Zero commission
      // (promotion or plain customer payment) writes no entry, which
      // also respects the ledger CHECK amount <> 0.
      if (payment.agent_id && toPiasters(payment.commission_amount) > 0n) {
        const agentWallet = await this.walletRepository.findByUserIdForUpdate(
          payment.agent_id,
          client,
        );
        if (!agentWallet) {
          throw new AppError('Agent wallet not found', 404);
        }
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: agentWallet.id,
          type: LedgerEntryType.Commission,
          bucket: BalanceBucket.Available,
          amount: payment.commission_amount,
          reference: payment.reference,
        });
      }

      await this.audit(client, actor, {
        action: AuditAction.PaymentCharged,
        entityType: 'payment',
        entityReference: payment.reference,
        amount: payment.total_amount,
        reason: 'Biller confirmed; hold turned into a final charge',
        metadata: {
          amount: payment.amount,
          feeAmount: payment.fee_amount,
          agentId: payment.agent_id,
          commissionAmount: payment.commission_amount,
        },
      });
      return this.move(client, payment, PaymentStatus.Completed, null);
    }

    if (outcome === 'failed') {
      // Release: held money returns to available, then Refunded.
      await this.ledgerRepository.insertEntry(client, {
        wallet_id: walletId,
        type: LedgerEntryType.Release,
        bucket: BalanceBucket.Held,
        amount: negateMoney(payment.total_amount),
        reference: payment.reference,
      });
      await this.ledgerRepository.insertEntry(client, {
        wallet_id: walletId,
        type: LedgerEntryType.Release,
        bucket: BalanceBucket.Available,
        amount: payment.total_amount,
        reference: payment.reference,
      });
      await this.audit(client, actor, {
        action: AuditAction.PaymentReleasedRefunded,
        entityType: 'payment',
        entityReference: payment.reference,
        amount: payment.total_amount,
        reason: 'Biller refused; hold released back to available',
      });
      const failed = await this.move(
        client,
        payment,
        PaymentStatus.Failed,
        'Biller refused the payment',
      );
      return this.move(
        client,
        failed,
        PaymentStatus.Refunded,
        'Hold released to the wallet',
      );
    }

    // Unknown: no answer from the biller, so the money stays held.
    // It is never refunded automatically (FR-13).
    await this.audit(client, actor, {
      action: AuditAction.PaymentUnknown,
      entityType: 'payment',
      entityReference: payment.reference,
      amount: payment.total_amount,
      reason: 'No biller answer within the timeout; money stays held',
    });
    return this.move(
      client,
      payment,
      PaymentStatus.Unknown,
      'No answer from the biller within the timeout',
    );
  }

  // FR-20: the owner, support and admin can see a payment and its history.
  async getPayment(
    authUser: AuthenticatedUser,
    reference: string,
  ): Promise<PaymentDetailsDTO> {
    const payment = await this.paymentsRepository.findByReference(reference);
    if (!payment) {
      throw new AppError('Payment not found', 404);
    }
    if (
      payment.user_id !== authUser.id &&
      authUser.role !== 'support' &&
      authUser.role !== 'admin'
    ) {
      throw new AppError('You cannot access this payment', 403);
    }

    const [balance, history] = await Promise.all([
      this.ledgerRepository.getBalance(payment.wallet_id),
      this.paymentsRepository.listStateChanges(payment.id),
    ]);

    return {
      ...this.toDTO(payment, balance),
      history: history.map((change) => ({
        fromStatus: change.from_status,
        toStatus: change.to_status,
        reason: change.reason,
        createdAt: change.created_at,
      })),
    };
  }

  private async rejectionReason(
    client: PoolClient,
    paymentId: string,
    payer: {
      id: string;
      verification_level: string;
      status: string;
      blocked_until: Date | null;
    },
    amount: string,
    totalAmount: string,
    balance: WalletBalance,
  ): Promise<string | null> {
    const blocked =
      payer.status === 'blocked' &&
      (!payer.blocked_until || payer.blocked_until > new Date());
    if (blocked) {
      return 'Account is blocked';
    }

    const limits: PaymentLimits = (await this.hooks.getLimits?.(client)) ?? {
      minAmount: this.config.minAmount,
      maxAmount: this.config.maxAmount,
      basicDailyLimit: this.config.basicDailyLimit,
      verifiedDailyLimit: this.config.verifiedDailyLimit,
    };

    if (toPiasters(amount) < toPiasters(limits.minAmount)) {
      return `Amount is below the minimum of ${limits.minAmount} EGP`;
    }
    if (toPiasters(amount) > toPiasters(limits.maxAmount)) {
      return `Amount is above the maximum of ${limits.maxAmount} EGP`;
    }

    const dailyLimit =
      payer.verification_level === 'verified'
        ? limits.verifiedDailyLimit
        : limits.basicDailyLimit;
    const todayTotal = await this.paymentsRepository.sumToday(
      payer.id,
      client,
      paymentId,
    );
    if (toPiasters(todayTotal) + toPiasters(amount) > toPiasters(dailyLimit)) {
      return `Daily limit of ${dailyLimit} EGP would be exceeded`;
    }

    if (toPiasters(balance.available) < toPiasters(totalAmount)) {
      return 'Insufficient available balance';
    }

    return null;
  }

  private async move(
    client: PoolClient,
    payment: Payment,
    to: PaymentStatus,
    reason: string | null,
  ): Promise<Payment> {
    const context = new PaymentContext(payment.status);
    context.request(to);

    const unknownSchedule =
      to === PaymentStatus.Unknown
        ? (() => {
          const unknownSince = payment.unknown_since ?? new Date();
          const firstDelay = this.config.unknownRequeryDelaysMinutes[0];
          return {
            unknownSince,
            nextRequeryAt:
              firstDelay === undefined
                ? null
                : new Date(unknownSince.getTime() + firstDelay * 60_000),
          };
        })()
        : undefined;
    const updated = await this.paymentsRepository.updateStatus(
      client,
      payment.id,
      payment.status,
      to,
      to === PaymentStatus.Rejected || to === PaymentStatus.Failed
        ? reason
        : null,
      unknownSchedule,
    );
    if (!updated) {
      throw new AppError('Payment state changed while processing', 409);
    }

    await this.recordChange(client, updated, payment.status, to, reason);
    return updated;
  }

  private async recordChange(
    client: PoolClient,
    payment: Payment,
    from: PaymentStatus | null,
    to: PaymentStatus,
    reason: string | null,
  ): Promise<void> {
    await this.paymentsRepository.insertStateChange(client, {
      payment_id: payment.id,
      from_status: from,
      to_status: to,
      reason,
    });
  }

  // Publish terminal payment events outside DB transactions so notification
  // or broker failures can never roll back money or block payment responses
  // (FR-22, hard case 5).
  private async notifyPaymentSettled(payment: Payment): Promise<void> {
    const publish =
      this.hooks.publishPaymentSettled ?? this.publishPaymentSettled;
    try {
      await publish(payment);
    } catch (error) {
      logger.error('Failed to publish payment settled event', {
        reference: payment.reference,
        status: payment.status,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // FR-25 writer: same transaction as the money movement, so an
  // audit row can never describe a movement that rolled back.
  private async audit(
    client: PoolClient,
    actor: AuditActor,
    entry: {
      action: (typeof AuditAction)[keyof typeof AuditAction];
      entityType:
        | 'payment'
        | 'wallet'
        | 'user'
        | 'reconciliation_report'
        | 'refund_request';
      entityReference: string;
      amount: string | null;
      reason: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.hooks.audit?.record(client, {
      actorId: actor.id,
      actorRole: actor.role,
      ...entry,
    });
  }

  private toDTO(payment: Payment, balance: WalletBalance): PaymentResponseDTO {
    return {
      id: payment.id,
      reference: payment.reference,
      userId: payment.user_id,
      walletId: payment.wallet_id,
      billerCode: payment.biller_code,
      serviceCode: payment.service_code,
      billReference: payment.bill_reference,
      amount: payment.amount,
      feeAmount: payment.fee_amount,
      agentId: payment.agent_id,
      commissionAmount: payment.commission_amount,
      totalAmount: payment.total_amount,
      status: payment.status,
      failureReason: payment.failure_reason,
      balance,
      createdAt: payment.created_at,
      updatedAt: payment.updated_at,
    };
  }
}