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

// Additional cases merged from the coverage pass; existing tests above are unchanged.
describe('RefundService additional coverage', () => {
const customer = { id: 'user-1', role: 'customer' } as never;
const support = { id: 'support-1', role: 'support' } as never;

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    user_id: 'user-1',
    wallet_id: 'wallet-1',
    amount: '100.00',
    fee_amount: '2.50',
    total_amount: '102.50',
    status: 'completed',
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: 'refund-1',
    payment_id: 'pay-1',
    user_id: 'user-1',
    amount: '100.00',
    status: RefundRequestStatus.Pending,
    reason: 'wrong bill',
    rejection_reason: null,
    reviewed_by: null,
    created_at: new Date(),
    reviewed_at: null,
    ...overrides,
  };
}

function makeService() {
  const refundRepo = {
    findPayment: jest.fn(),
    findPaymentForUpdate: jest.fn(),
    create: jest.fn(),
    findById: jest.fn(),
    findByIdForUpdate: jest.fn(),
    markPaymentRefunded: jest.fn().mockResolvedValue(undefined),
    updateReview: jest.fn(),
    listForSupport: jest.fn().mockResolvedValue(['support-list']),
    listForUser: jest.fn().mockResolvedValue(['user-list']),
  };
  const walletRepo = {
    findByUserIdForUpdate: jest.fn().mockResolvedValue({ id: 'wallet-1', user_id: 'user-1' }),
  };
  const ledgerRepo = { insertEntry: jest.fn().mockResolvedValue(undefined) };
  const client = {};
  const database = {
    transaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new RefundService(
    refundRepo as never,
    walletRepo as never,
    ledgerRepo as never,
    database as never,
    audit as never,
  );
  return { service, refundRepo, walletRepo, ledgerRepo, audit };
}


  function setup() {
    const ctx = makeService();
    ctx.refundRepo.findById.mockResolvedValue(request());
    ctx.refundRepo.findPaymentForUpdate.mockResolvedValue(payment());
    ctx.refundRepo.findByIdForUpdate.mockResolvedValue(request());
    return ctx;
  }


  it('404s for a missing payment', async () => {
    const { service, refundRepo } = makeService();
    refundRepo.findPayment.mockResolvedValue(null);
    await expect(service.createRequest(customer, 'nope')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('404s for a missing request', async () => {
    const { service, refundRepo } = makeService();
    refundRepo.findById.mockResolvedValue(null);
    await expect(
      service.reviewRequest(support, 'nope', { status: 'approved' } as never),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('approval 409s if the payment is no longer completed', async () => {
    const { service, refundRepo, ledgerRepo } = setup();
    refundRepo.findPaymentForUpdate.mockResolvedValue(payment({ status: 'refunded' }));
    await expect(
      service.reviewRequest(support, 'refund-1', { status: 'approved' } as never),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(ledgerRepo.insertEntry).not.toHaveBeenCalled();
  });

  it('support and admin see the support list, customers only their own', async () => {
    const { service, refundRepo } = makeService();
    await expect(
      service.listRequests(support, { limit: 10, offset: 0 } as never),
    ).resolves.toEqual(['support-list']);
    await expect(
      service.listRequests({ id: 'admin-1', role: 'admin' } as never, { limit: 10, offset: 0 } as never),
    ).resolves.toEqual(['support-list']);
    await expect(
      service.listRequests(customer, { limit: 10, offset: 0, status: 'pending' } as never),
    ).resolves.toEqual(['user-list']);
    expect(refundRepo.listForUser).toHaveBeenCalledWith('user-1', 10, 0, 'pending');
  });
});
