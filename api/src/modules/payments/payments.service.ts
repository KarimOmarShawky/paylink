
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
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
} from './payments.ports';
import { PaymentsRepository } from './payments.repo';
import {
  simulatedBiller,
  simulatedBillerStatusQuery,
} from './payments.simulated-biller';
import { isValidIdempotencyKey } from '../../lib/idempotency/idempotency-key';
import { RetryCommand } from './retry.command';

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
  ) {}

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

    const calculatedFee = await this.calculateFee(data);
    if (!/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/.test(calculatedFee)) {
      throw new AppError(
        'Fee calculation returned an invalid amount',
        500,
        false,
      );
    }
    const feeAmount = fromPiasters(toPiasters(calculatedFee));
    const totalAmount = fromPiasters(
      toPiasters(data.amount) + toPiasters(feeAmount),
    );

    let held: {
      payment: Payment;
      balance: WalletBalance;
      shouldExecute: boolean;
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
          return { payment: rejected, balance, shouldExecute: false };
        }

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
        };
      });
    } catch (error) {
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
      return this.toDTO(held.payment, held.balance);
    }

    let outcome: BillerOutcome;
    try {
      outcome = await this.withBillerTimeout(
        this.executeAtBiller(held.payment),
      );
    } catch (error) {
      logger.error(error instanceof Error ? error : new Error(String(error)), {
        reference: held.payment.reference,
        userId: authUser.id,
      });
      outcome = 'unknown';
    }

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

      if (payment.status !== PaymentStatus.SentToBiller) {
        return {
          payment,
          balance: await this.ledgerRepository.getBalance(wallet.id, client),
        };
      }

      const current = await this.settleOutcome(
        client,
        wallet.id,
        payment,
        outcome,
      );
      return {
        payment: current,
        balance: await this.ledgerRepository.getBalance(wallet.id, client),
      };
    });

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
    return this.settleResolved(reference, outcome);
  }

  private async settleResolved(
    reference: string,
    outcome: 'completed' | 'failed',
  ): Promise<PaymentResponseDTO> {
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
        };
      }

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

      const resolvable =
        payment.status === PaymentStatus.FundsHeld
          ? await this.move(
              client,
              payment,
              PaymentStatus.Unknown,
              'Recovered stuck payment before resolution',
            )
          : payment;

      const current = await this.settleOutcome(
        client,
        wallet.id,
        resolvable,
        outcome,
      );
      return {
        payment: current,
        balance: await this.ledgerRepository.getBalance(wallet.id, client),
      };
    });

    return this.toDTO(settled.payment, settled.balance);
  }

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

  async processDueUnknownRequeries(now: Date = new Date()): Promise<number> {
    const due = await this.paymentsRepository.findDueUnknownRequeries(now, 100);
    let processed = 0;

    for (const payment of due) {
      let outcome: BillerOutcome;

      try {
        outcome = await new RetryCommand<BillerOutcome>(
          {
            execute: () =>
              this.withBillerTimeout(this.queryBillerStatus(payment)),
          },
          3,
          100,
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

  async runRecoverySweep(now: Date = new Date()): Promise<{
    recovered: number;
    requeried: number;
  }> {
    const recovered = await this.recoverStuckPayments(now);
    const requeried = await this.processDueUnknownRequeries(now);
    return { recovered, requeried };
  }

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
  ): Promise<Payment> {
    if (outcome === 'completed') {
      await this.ledgerRepository.insertEntry(client, {
        wallet_id: walletId,
        type: LedgerEntryType.Charge,
        bucket: BalanceBucket.Held,
        amount: negateMoney(payment.total_amount),
        reference: payment.reference,
      });
      return this.move(client, payment, PaymentStatus.Completed, null);
    }

    if (outcome === 'failed') {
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

    return this.move(
      client,
      payment,
      PaymentStatus.Unknown,
      'No answer from the biller within the timeout',
    );
  }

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

    if (toPiasters(amount) < toPiasters(this.config.minAmount)) {
      return `Amount is below the minimum of ${this.config.minAmount} EGP`;
    }
    if (toPiasters(amount) > toPiasters(this.config.maxAmount)) {
      return `Amount is above the maximum of ${this.config.maxAmount} EGP`;
    }

    const dailyLimit =
      payer.verification_level === 'verified'
        ? this.config.verifiedDailyLimit
        : this.config.basicDailyLimit;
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
      totalAmount: payment.total_amount,
      status: payment.status,
      failureReason: payment.failure_reason,
      balance,
      createdAt: payment.created_at,
      updatedAt: payment.updated_at,
    };
  }
}

