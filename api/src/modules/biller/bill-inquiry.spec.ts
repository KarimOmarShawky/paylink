import { describe, expect, it, jest } from '@jest/globals';
import { BillerAdapterFactory } from '../biller_integration/biller-adapter.factory';
import { BillerAdapterRegistry } from '../biller_integration/biller-adapter.registry';
import { BillerTimeoutError } from '../biller_integration/integration.errors';
import { BillerAdapter } from '../biller_integration/integration.types';
import { BillInquiryService } from './bill-inquiry.service';
import {
  Biller,
  BillerProtocol,
  BillerStatus,
  InputField,
  Service,
} from './biller.model';
import { BillerRepository } from './biller.repository';

const biller: Biller = {
  id: 'b1',
  code: 'ELECTROCO',
  name: 'ElectroCo',
  protocol: BillerProtocol.RestJson,
  status: BillerStatus.Active,
  timeout_seconds: 10,
  created_at: new Date(),
};

const serviceRow: Service = {
  id: 's1',
  biller_id: 'b1',
  service_type: 'electricity',
  name: 'Electricity Bill',
  min_amount: '5.00',
  max_amount: '10000.00',
  is_active: true,
};

const meterField: InputField = {
  id: 'f1',
  service_id: 's1',
  field_name: 'meter_number',
  label: 'Meter Number',
  validation_regex: '^[0-9]{5,20}$',
  is_required: true,
};

function build(options: {
  billerRow?: Biller | null;
  service?: Service | null;
  amountEgp?: string;
  inquiryError?: Error;
  feeAmount?: string;
} = {}) {
  const repo = {
    findByCode: jest.fn(async () =>
      options.billerRow === undefined ? biller : options.billerRow),
    findActiveServiceByType: jest.fn(async () =>
      options.service === undefined ? serviceRow : options.service),
    findInputFieldsByServiceId: jest.fn(async () => [meterField]),
  };
  const adapter: BillerAdapter = {
    code: 'ELECTROCO',
    inquire: jest.fn(async () => {
      if (options.inquiryError) throw options.inquiryError;
      return {
        billerCode: 'ELECTROCO' as const,
        billReference: 'ELEC-BILL-12345',
        amountEgp: options.amountEgp ?? '350.00',
        currency: 'EGP' as const,
        dueDate: '2026-12-31',
        rawStatus: 'open',
      };
    }),
    pay: jest.fn(async () => {
      throw new Error('inquiry must not pay');
    }),
    queryStatus: jest.fn(async () => {
      throw new Error('not used');
    }),
  };
  const registry = new BillerAdapterRegistry();
  registry.register(adapter);
  const quoteFee = jest.fn(async () => ({ feeAmount: options.feeAmount ?? '2.50' }));
  const inquiry = new BillInquiryService(
    repo as unknown as BillerRepository,
    new BillerAdapterFactory(registry),
    quoteFee,
  );
  return { inquiry, repo, adapter, quoteFee };
}

const request = {
  billerCode: 'electroco',
  serviceType: 'Electricity',
  accountReference: '12345',
};

describe('bill inquiry (FR-8)', () => {
  it('shows amount, fee and total before paying (brief example)', async () => {
    const { inquiry, quoteFee } = build();
    const result = await inquiry.inquire(request);
    expect(result).toMatchObject({
      billerCode: 'ELECTROCO',
      serviceType: 'electricity',
      billReference: 'ELEC-BILL-12345',
      amount: '350.00',
      feeAmount: '2.50',
      totalAmount: '352.50',
      currency: 'EGP',
    });
    expect(quoteFee).toHaveBeenCalledWith({
      serviceType: 'electricity',
      billerCode: 'ELECTROCO',
      amount: '350.00',
    });
  });

  it('adds fee and amount exactly, never with floats', async () => {
    const { inquiry } = build({ amountEgp: '0.10', feeAmount: '0.20' });
    const result = await inquiry.inquire(request);
    expect(result.totalAmount).toBe('0.30');
  });

  it('a zero bill has zero fee and does not ask the fee rules', async () => {
    const { inquiry, quoteFee } = build({ amountEgp: '0.00' });
    const result = await inquiry.inquire(request);
    expect(result).toMatchObject({ amount: '0.00', feeAmount: '0.00', totalAmount: '0.00' });
    expect(quoteFee).not.toHaveBeenCalled();
  });

  it('rejects an unknown or disabled biller and a disabled service', async () => {
    await expect(build({ billerRow: null }).inquiry.inquire(request))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(build({
      billerRow: { ...biller, status: BillerStatus.Disabled },
    }).inquiry.inquire(request)).rejects.toMatchObject({ statusCode: 422 });
    await expect(build({ service: null }).inquiry.inquire(request))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it('validates the catalog input field format before calling the biller', async () => {
    const { inquiry, adapter } = build();
    await expect(inquiry.inquire({ ...request, accountReference: 'abc' }))
      .rejects.toMatchObject({ statusCode: 422 });
    expect(adapter.inquire).not.toHaveBeenCalled();
  });

  it('a silent biller on inquiry is a 504 the customer can retry', async () => {
    const { inquiry } = build({ inquiryError: new BillerTimeoutError() });
    await expect(inquiry.inquire(request)).rejects.toMatchObject({ statusCode: 504 });
  });
});
