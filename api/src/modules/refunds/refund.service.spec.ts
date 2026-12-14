import { PoolClient } from 'pg';
import { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { BalanceBucket, LedgerEntryType } from '../ledger/ledger.model';
import { RefundRequest, RefundRequestStatus } from './refund.model';
import { RefundRepository } from './refund.repo';
import { RefundService } from './refund.service';
import { WalletRepository } from '../wallet/wallet.repo';
import { LedgerRepository } from '../ledger/ledger.repo';

const customer: AuthenticatedUser = { id: 'customer-1', role: 'customer' };
const support: AuthenticatedUser = { id: 'support-1', role: 'support' };
const client = {} as PoolClient;

const pendingRequest: RefundRequest = {
  id: 'refund-1',
  payment_id: 'payment-1',
  user_id: customer.id,
  amount: '102.50',
  status: RefundRequestStatus.Pending,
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
  let service: RefundService;

  beforeEach(() => {
    refunds = {
      findPaymentForUpdate: jest.fn(),
      create: jest.fn(),
      findByIdForUpdate: jest.fn(),
      updateReview: jest.fn(),
      listForUser: jest.fn(),
      listPending: jest.fn(),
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

    service = new RefundService(refunds, wallets, ledger, database);
  });

  it('creates a refund request for a completed payment using the full charged total', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: customer.id,
      wallet_id: 'wallet-1',
      total_amount: '102.50',
      status: 'completed',
    });
    refunds.create.mockResolvedValue(pendingRequest);

    await service.createRequest(customer, 'payment-1');

    expect(refunds.create).toHaveBeenCalledWith(client, {
      payment_id: 'payment-1',
      user_id: customer.id,
      amount: '102.50',
    });
  });

  it('rejects a refund request when the payment does not belong to the customer', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: 'another-user',
      wallet_id: 'wallet-1',
      total_amount: '102.50',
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
      total_amount: '102.50',
      status: 'unknown',
    });

    await expect(service.createRequest(customer, 'payment-1')).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(refunds.create).not.toHaveBeenCalled();
  });

  it('converts a duplicate payment refund request into a conflict error', async () => {
    refunds.findPaymentForUpdate.mockResolvedValue({
      id: 'payment-1',
      user_id: customer.id,
      wallet_id: 'wallet-1',
      total_amount: '102.50',
      status: 'completed',
    });
    refunds.create.mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' }));

    await expect(service.createRequest(customer, 'payment-1')).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('credits the wallet through the refund ledger entry when support approves', async () => {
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

    await service.reviewRequest(support, pendingRequest.id, { status: 'Approved' });

    expect(ledger.insertEntry).toHaveBeenCalledWith(client, {
      wallet_id: 'wallet-1',
      type: LedgerEntryType.Refund,
      bucket: BalanceBucket.Available,
      amount: '102.50',
      reference: 'refund:refund-1',
    });
    expect(refunds.updateReview).toHaveBeenCalledWith(
      client,
      pendingRequest.id,
      RefundRequestStatus.Approved,
      support.id,
      null,
    );
  });

  it('rejects a refund request without creating a ledger entry', async () => {
    refunds.findByIdForUpdate.mockResolvedValue(pendingRequest);
    refunds.updateReview.mockResolvedValue({
      ...pendingRequest,
      status: RefundRequestStatus.Rejected,
      rejection_reason: 'Not eligible',
      reviewed_by: support.id,
      reviewed_at: new Date(),
    });

    await service.reviewRequest(support, pendingRequest.id, {
      status: 'Rejected',
      rejectionReason: 'Not eligible',
    });

    expect(ledger.insertEntry).not.toHaveBeenCalled();
    expect(refunds.updateReview).toHaveBeenCalledWith(
      client,
      pendingRequest.id,
      RefundRequestStatus.Rejected,
      support.id,
      'Not eligible',
    );
  });

  it('does not process a request that has already been reviewed', async () => {
    refunds.findByIdForUpdate.mockResolvedValue({
      ...pendingRequest,
      status: RefundRequestStatus.Approved,
    });

    await expect(
      service.reviewRequest(support, pendingRequest.id, { status: 'Approved' }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(ledger.insertEntry).not.toHaveBeenCalled();
  });
});
