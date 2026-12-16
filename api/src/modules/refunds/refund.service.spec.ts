import { PoolClient } from 'pg';
import { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { BalanceBucket, LedgerEntryType } from '../ledger/ledger.model';
import { RefundRequest, RefundRequestStatus } from './refund.model';
import { RefundRepository } from './refund.repo';
import { RefundService } from './refund.service';
import { WalletRepository } from '../wallet/wallet.repo';
import { LedgerRepository } from '../ledger/ledger.repo';
import type { AuditWriter } from '../audit/audit.service';

const customer: AuthenticatedUser = { id: 'customer-1', role: 'customer' };
const support: AuthenticatedUser = { id: 'support-1', role: 'support' };
const client = {} as PoolClient;

const pendingRequest: RefundRequest = {
  id: 'refund-1',
  payment_id: 'payment-1',
  user_id: customer.id,
  amount: '100.00',
  status: RefundRequestStatus.Pending,
  reason: 'charged twice',
  rejection_reason: null,
  reviewed_by: null,
  created_at: new Date(),
  reviewed_at: null,
};

describe('RefundService', () => {
  let refunds: jest.Mocked<RefundRepository>;
  let wallets: jest.Mocked<WalletRepository>;
  let ledger: jest.Mocked<LedgerRepository>;
  let database: Database;
  let audit: jest.Mocked<AuditWriter>;
  let service: RefundService;

  beforeEach(() => {
    refunds = {
      findPayment: jest.fn(),
      findPaymentForUpdate: jest.fn(),
      create: jest.fn(),
      findById: jest.fn(),
      findByIdForUpdate: jest.fn(),
      updateReview: jest.fn(),
      markPaymentRefunded: jest.fn(),
      listForUser: jest.fn(),
      listForSupport: jest.fn(),
    } as unknown as jest.Mocked<RefundRepository>;

    wallets = {
      findByUserIdForUpdate: jest.fn(),
    } as unknown as jest.Mocked<WalletRepository>;

    ledger = {
      insertEntry: jest.fn(),
    } as unknown as jest.Mocked<LedgerRepository>;

    database = {
      transaction: jest.fn(async (work: (tx: PoolClient) => Promise<unknown>) => work(client)),
    } as unknown as Database;

    refunds.findPayment.mockImplementation((id: string, c: PoolClient) => refunds.findPaymentForUpdate(id, c));
    refunds.findById.mockImplementation((id: string, c: PoolClient) => refunds.findByIdForUpdate(id, c));
    wallets.findByUserIdForUpdate.mockResolvedValue({ id: 'wallet-1', user_id: customer.id, created_at: new Date(), updated_at: new Date() });
    audit = { record: jest.fn() };
    service = new RefundService(refunds, wallets, ledger, database, audit);
  });

  it('creates a refund request for a completed payment using the bill amount only, keeping the service fee', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: customer.id,
      wallet_id: 'wallet-1',
      amount: '100.00', fee_amount: '2.50', total_amount: '102.50',
      status: 'completed',
    });
    refunds.create.mockResolvedValue(pendingRequest);

    await service.createRequest(customer, 'payment-1');

    expect(refunds.create).toHaveBeenCalledWith(client, {
      payment_id: 'payment-1',
      user_id: customer.id,
      amount: '100.00',
      reason: null,
    });
    expect(audit.record).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        action: 'refund.requested',
        entityType: 'refund_request',
        reason: 'not provided',
      }),
    );
  });

  it('rejects a refund request when the payment does not belong to the customer', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: 'another-user',
      wallet_id: 'wallet-1',
      amount: '100.00', fee_amount: '2.50', total_amount: '102.50',
      status: 'completed',
    });

    await expect(service.createRequest(customer, 'payment-1')).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(refunds.create).not.toHaveBeenCalled();
  });

  it('rejects a refund request unless the payment is completed', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: customer.id,
      wallet_id: 'wallet-1',
      amount: '100.00', fee_amount: '2.50', total_amount: '102.50',
      status: 'unknown',
    });

    await expect(service.createRequest(customer, 'payment-1')).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(refunds.create).not.toHaveBeenCalled();
  });

  it('converts a duplicate active or approved refund request into a conflict error', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: customer.id,
      wallet_id: 'wallet-1',
      amount: '100.00', fee_amount: '2.50', total_amount: '102.50',
      status: 'completed',
    });
    refunds.create.mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' }));

    await expect(service.createRequest(customer, 'payment-1')).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('credits the wallet through the refund ledger entry when support approves', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({ id: 'payment-1', user_id: customer.id, wallet_id: 'wallet-1', amount: '100.00', fee_amount: '2.50', total_amount: '102.50', status: 'completed' });
    refunds.findByIdForUpdate.mockResolvedValue(pendingRequest);
    wallets.findByUserIdForUpdate.mockResolvedValue({
      id: 'wallet-1',
      user_id: customer.id,
      created_at: new Date(),
      updated_at: new Date(),
    });
    refunds.updateReview.mockResolvedValue({
      ...pendingRequest,
      status: RefundRequestStatus.Approved,
      reviewed_by: support.id,
      reviewed_at: new Date(),
    });

    await service.reviewRequest(support, pendingRequest.id, { status: 'approved' });

    expect(ledger.insertEntry).toHaveBeenCalledWith(client, {
      wallet_id: 'wallet-1',
      type: LedgerEntryType.Refund,
      bucket: BalanceBucket.Available,
      amount: '100.00',
      reference: 'refund:refund-1',
    });
    expect(refunds.markPaymentRefunded).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        action: 'refund.approved',
        entityType: 'refund_request',
        reason: 'charged twice',
      }),
    );
    expect(refunds.updateReview).toHaveBeenCalledWith(
      client,
      pendingRequest.id,
      RefundRequestStatus.Approved,
      support.id,
      null,
    );
  });

  it('rejects a refund request without creating a ledger entry', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({ id: 'payment-1', user_id: customer.id, wallet_id: 'wallet-1', amount: '100.00', fee_amount: '2.50', total_amount: '102.50', status: 'completed' });
    refunds.findByIdForUpdate.mockResolvedValue(pendingRequest);
    refunds.updateReview.mockResolvedValue({
      ...pendingRequest,
      status: RefundRequestStatus.Rejected,
      rejection_reason: 'Not eligible',
      reviewed_by: support.id,
      reviewed_at: new Date(),
    });

    await service.reviewRequest(support, pendingRequest.id, {
      status: 'rejected',
      rejectionReason: 'Not eligible',
    });

    expect(ledger.insertEntry).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        action: 'refund.rejected',
        entityType: 'refund_request',
        reason: 'Not eligible',
      }),
    );
    expect(refunds.updateReview).toHaveBeenCalledWith(
      client,
      pendingRequest.id,
      RefundRequestStatus.Rejected,
      support.id,
      'Not eligible',
    );
  });

  it('does not process a request that has already been reviewed', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({ id: 'payment-1', user_id: customer.id, wallet_id: 'wallet-1', amount: '100.00', fee_amount: '2.50', total_amount: '102.50', status: 'refunded' });
    refunds.findByIdForUpdate.mockResolvedValue({
      ...pendingRequest,
      status: RefundRequestStatus.Approved,
    });

    await expect(
      service.reviewRequest(support, pendingRequest.id, { status: 'approved' }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(ledger.insertEntry).not.toHaveBeenCalled();
  });
  it('forbids self-review', async () => {
    refunds.findByIdForUpdate.mockResolvedValue({ ...pendingRequest, user_id: support.id });
    await expect(service.reviewRequest(support, pendingRequest.id, { status: 'approved' })).rejects.toMatchObject({ statusCode: 403 });
    expect(ledger.insertEntry).not.toHaveBeenCalled();
  });

  it('refuses to credit a wallet that is not the payment wallet', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({ id: 'payment-1', user_id: customer.id, wallet_id: 'other-wallet', amount: '100.00', fee_amount: '2.50', total_amount: '102.50', status: 'completed' });
    refunds.findByIdForUpdate.mockResolvedValue(pendingRequest);
    await expect(service.reviewRequest(support, pendingRequest.id, { status: 'approved' })).rejects.toMatchObject({ statusCode: 409 });
    expect(ledger.insertEntry).not.toHaveBeenCalled();
  });

  it('lists with pagination and status filter', async () => {
    refunds.listForSupport.mockResolvedValue([pendingRequest]);
    await service.listRequests(support, { limit: 10, offset: 20, status: 'pending' });
    expect(refunds.listForSupport).toHaveBeenCalledWith(10, 20, 'pending');
  });
});
