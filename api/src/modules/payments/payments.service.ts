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
import { PAYMENT_LIMITS } from './payments.config';
import {
  BillerExecutor,
  BillerOutcome,
  FeeCalculator,
} from './payments.ports';
import { PaymentsRepository } from './payments.repo';
import { simulatedBiller } from './payments.simulated-biller';

export class PaymentsService {
  constructor(
    private readonly paymentsRepository: PaymentsRepository,
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly calculateFee: FeeCalculator = () => '0.00',
    private readonly executeAtBiller: BillerExecutor = simulatedBiller,
  ) {}

  async createPayment(
    authUser: AuthenticatedUser,
    idempotencyKey: string,
    data: CreatePaymentDTOType,
  ): Promise<PaymentResponseDTO> {
    if (!idempotencyKey.trim()) {
      throw new AppError('Idempotency-Key header is required', 400);
    }

    // A repeated key returns the original payment before any new fee is
    // calculated, so a changed or failing fee calculation cannot affect it.
    const existingPayment = await this.paymentsRepository.findByIdempotencyKey(
      authUser.id,
      idempotencyKey,
    );
    if (existingPayment) {
      const balance = await this.ledgerRepository.getBalance(
        existingPayment.wallet_id,
      );
      return this.toDTO(existingPayment, balance);
    }

    const calculatedFee = await this.calculateFee(data);
    if (!/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/.test(calculatedFee)) {
      throw new AppError('Fee calculation returned an invalid amount', 500, false);
    }
    const feeAmount = fromPiasters(toPiasters(calculatedFee));
    const totalAmount = fromPiasters(toPiasters(data.amount) + toPiasters(feeAmount));

    // Step 1, one transaction: lock the wallet, check the rules, hold
    // the money. The wallet lock is what makes two payments at the same
    // moment run one after the other instead of both seeing one balance.
    const held = await this.database.transaction(async (client) => {
      const wallet = await this.walletRepository.findByUserIdForUpdate(
        authUser.id,
        client,
      );
      if (!wallet) {
        throw new AppError('Wallet not found', 404);
      }

      // Same key again: return the original payment, charge nothing.
      const existing =
        await this.paymentsRepository.findByIdempotencyKey(
          authUser.id,
          idempotencyKey,
          client,
        );
      if (existing) {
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
      await this.recordChange(client, payment, null, PaymentStatus.Initiated, null);

      const balance = await this.ledgerRepository.getBalance(wallet.id, client);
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

    if (!held.shouldExecute) {
      return this.toDTO(held.payment, held.balance);
    }

    // Step 2: call the biller with no transaction and no lock held, so a
    // slow biller never blocks the wallet.
    let outcome: BillerOutcome;
    try {
      outcome = await this.executeAtBiller(held.payment);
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

      const payment =
        await this.paymentsRepository.findByReferenceForUpdate(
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

  // Settle a payment that was left Unknown once a definite answer arrives.
  // Repeating the same resolution after a final state moves no money again.
  async resolveUnknown(
    reference: string,
    outcome: 'completed' | 'failed',
  ): Promise<PaymentResponseDTO> {
    const settled = await this.database.transaction(async (client) => {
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
          balance: await this.ledgerRepository.getBalance(
            payment.wallet_id,
            client,
          ),
        };
      }
      if (payment.status !== PaymentStatus.Unknown) {
        throw new AppError('Payment is not unknown', 409);
      }

      const wallet = await this.walletRepository.findByUserIdForUpdate(
        payment.user_id,
        client,
      );
      if (!wallet || wallet.id !== payment.wallet_id) {
        throw new AppError('Wallet not found', 404);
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

    return this.toDTO(settled.payment, settled.balance);
  }

  private async settleOutcome(
    client: PoolClient,
    walletId: string,
    payment: Payment,
    outcome: BillerOutcome,
  ): Promise<Payment> {
    if (outcome === 'completed') {
      // Charge: the held money leaves for good.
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

    if (toPiasters(amount) < toPiasters(PAYMENT_LIMITS.minAmount)) {
      return `Amount is below the minimum of ${PAYMENT_LIMITS.minAmount} EGP`;
    }
    if (toPiasters(amount) > toPiasters(PAYMENT_LIMITS.maxAmount)) {
      return `Amount is above the maximum of ${PAYMENT_LIMITS.maxAmount} EGP`;
    }

    const dailyLimit =
      payer.verification_level === 'verified'
        ? PAYMENT_LIMITS.verifiedDailyLimit
        : PAYMENT_LIMITS.basicDailyLimit;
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

    const updated = await this.paymentsRepository.updateStatus(
      client,
      payment.id,
      payment.status,
      to,
      to === PaymentStatus.Rejected || to === PaymentStatus.Failed
        ? reason
        : null,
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

  private toDTO(
    payment: Payment,
    balance: WalletBalance,
  ): PaymentResponseDTO {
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
