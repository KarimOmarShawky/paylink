import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { BillInquiryService } from './bill-inquiry.service';
import { BillerIntegrationError, BillerTimeoutError } from '../biller_integration';
import { BillerService } from './biller.service';
import {
  Biller,
  BillerProtocol,
  BillerStatus,
  Service,
  InputField,
} from './biller.model';
const admin = { id: 'admin-1', role: 'admin' };
class FakeAudit {
  entries: Array<Record<string, unknown>> = [];
  async record(_client: unknown, entry: Record<string, unknown>) {
    this.entries.push(entry);
  }
}
const fakeDatabase = {
  transaction: async <T,>(work: (client: never) => Promise<T>): Promise<T> =>
    work(undefined as never),
};


const biller: Biller = {
  id: 'b1',
  code: 'ELECTRO',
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
  name: 'Electricity',
  min_amount: '5.00',
  max_amount: '10000.00',
  is_active: true,
};

const fieldRow: InputField = {
  id: 'f1',
  service_id: 's1',
  field_name: 'account_number',
  label: 'Account Number',
  validation_regex: '^\\d{8}$',
  is_required: true,
};

class FakeBillerRepository {
  billers = [biller];
  services = [serviceRow];
  fields = [fieldRow];

  async findByCode(code: string) {
    return this.billers.find((b) => b.code === code) ?? null;
  }

  async createBiller(data: Partial<Biller>) {
    const created = { ...biller, ...data, id: 'b2' } as Biller;
    this.billers.push(created);
    return created;
  }

  async findAll() {
    return this.billers;
  }

  async findById(id: string) {
    return this.billers.find((b) => b.id === id) ?? null;
  }

  async updateBiller(id: string, data: Partial<Biller>) {
    const current = await this.findById(id);
    if (!current) return null;
    Object.assign(current, data);
    return current;
  }

  async createService(data: Partial<Service>) {
    const created = { ...serviceRow, ...data, id: 's2' } as Service;
    this.services.push(created);
    return created;
  }

  async findServicesByBillerId(id: string) {
    return this.services.filter((s) => s.biller_id === id);
  }

  async findServiceById(id: string) {
    return this.services.find((s) => s.id === id) ?? null;
  }

  async updateService(id: string, data: Partial<Service>) {
    const current = await this.findServiceById(id);
    if (!current) return null;
    Object.assign(current, data);
    return current;
  }

  async createInputField(data: Partial<InputField>) {
    const created = { ...fieldRow, ...data, id: 'f2' } as InputField;
    this.fields.push(created);
    return created;
  }

  async findInputFieldsByServiceId(id: string) {
    return this.fields.filter((f) => f.service_id === id);
  }

  async findInputFieldById(id: string) {
    return this.fields.find((f) => f.id === id) ?? null;
  }

  async updateInputField(id: string, data: Partial<InputField>) {
    const current = await this.findInputFieldById(id);
    if (!current) return null;
    Object.assign(current, data);
    return current;
  }

  async findActiveBillers() {
    return this.billers.filter(
      (b) => b.status === BillerStatus.Active,
    );
  }

  async findActiveServicesByBillerId(id: string) {
    return this.services.filter(
      (s) => s.biller_id === id && s.is_active,
    );
  }

  // New bulk methods used by getActiveCatalog().
  async findActiveServicesByBillerIds(ids: string[]) {
    return this.services.filter(
      (s) => ids.includes(s.biller_id) && s.is_active,
    );
  }

  async findInputFieldsByServiceIds(ids: string[]) {
    return this.fields.filter(
      (f) => ids.includes(f.service_id),
    );
  }
}

describe('BillerService catalog', () => {
  let repo: FakeBillerRepository;
  let service: BillerService;
  let audit: FakeAudit;

  beforeEach(() => {
    repo = new FakeBillerRepository();
    audit = new FakeAudit();
    service = new BillerService(repo as never, fakeDatabase as never, audit as never);
  });

  it('rejects duplicate biller codes', async () => {
    await expect(
      service.createBiller(admin, {
        code: 'ELECTRO',
        name: 'Duplicate',
        protocol: BillerProtocol.RestJson,
        timeout_seconds: 10,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('creates a service only for an existing biller', async () => {
    const created = await service.createService(admin, {
      biller_id: 'b1',
      service_type: 'electricity',
      name: 'Electricity',
      min_amount: '5.00',
      max_amount: '10000.00',
    });

    expect(created.biller_id).toBe('b1');
    expect(audit.entries).toContainEqual(expect.objectContaining({ actorId: 'admin-1', action: 'biller_service.created' }));

    await expect(
      service.createService(admin, {
        biller_id: 'missing',
        service_type: 'x',
        name: 'x',
        min_amount: '1',
        max_amount: '2',
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects service amount ranges where max is below min', async () => {
    await expect(
      service.updateService(admin, 's1', {
        max_amount: '4.00',
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('creates an input field only for an existing service', async () => {
    const created = await service.createInputField(admin, {
      service_id: 's1',
      field_name: 'meter_number',
      label: 'Meter Number',
      is_required: true,
    });

    expect(created.service_id).toBe('s1');

    await expect(
      service.createInputField(admin, {
        service_id: 'missing',
        field_name: 'x',
        label: 'x',
        is_required: true,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('returns only active billers and active services in the customer catalog', async () => {
    repo.billers.push({
      ...biller,
      id: 'b3',
      code: 'OFF',
      status: BillerStatus.Disabled,
    });

    repo.services.push({
      ...serviceRow,
      id: 's3',
      is_active: false,
    });

    const catalog = await service.getActiveCatalog();

    expect(catalog).toHaveLength(1);
    expect(catalog[0].services).toHaveLength(1);
    expect(catalog[0].services[0].input_fields).toHaveLength(1);
  });
});

// Additional cases merged from the coverage pass; existing tests above are unchanged.
describe('BillerService and BillInquiryService additional coverage', () => {
const actor = { id: 'admin-1', role: 'admin' };
const biller = {
  id: 'biller-1', code: 'ELECTROCO', name: 'ElectroCo',
  protocol: BillerProtocol.RestJson, status: BillerStatus.Active,
  timeout_seconds: 10, created_at: new Date(),
};
const serviceRow = {
  id: 'service-1', biller_id: 'biller-1', service_type: 'electricity',
  name: 'Electricity Bill', min_amount: '1.00', max_amount: '10000.00', is_active: true,
};
const fieldRow = {
  id: 'field-1', service_id: 'service-1', field_name: 'meter_number',
  label: 'Meter number', validation_regex: '^\\d{6}$', is_required: true,
};

function make() {
  const repo = {
    findByCode: jest.fn(), createBiller: jest.fn(), findAll: jest.fn(),
    findById: jest.fn(), updateBiller: jest.fn(), createService: jest.fn(),
    findServicesByBillerId: jest.fn(), findServiceById: jest.fn(),
    updateService: jest.fn(), createInputField: jest.fn(),
    findInputFieldsByServiceId: jest.fn(), findInputFieldById: jest.fn(),
    updateInputField: jest.fn(), findActiveBillers: jest.fn(),
    findActiveServicesByBillerIds: jest.fn(), findInputFieldsByServiceIds: jest.fn(),
    findActiveServiceByType: jest.fn(),
  };
  const client = {};
  const database = {
    transaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  return {
    service: new BillerService(repo as never, database as never, audit as never),
    repo, audit,
  };
}


  function makeInquiry() {
    const { repo } = make();
    repo.findByCode.mockResolvedValue(biller);
    repo.findActiveServiceByType.mockResolvedValue(serviceRow);
    repo.findInputFieldsByServiceId.mockResolvedValue([fieldRow]);
    const adapter = {
      inquire: jest.fn().mockResolvedValue({
        billReference: 'BILL-1', amountEgp: '100.00', rawStatus: 'due', dueDate: '2026-12-25',
      }),
    };
    const factory = { getAdapter: jest.fn().mockReturnValue(adapter) };
    const quoteFee = jest.fn().mockResolvedValue({ feeAmount: '2.50' });
    return {
      service: new BillInquiryService(repo as never, factory as never, quoteFee),
      repo, adapter, quoteFee,
    };
  }

  const data = {
    billerCode: 'ELECTROCO', serviceType: 'Electricity', accountReference: '123456',
  } as never;


  it('creates a biller and audits; duplicate code is 409 before and during insert', async () => {
    const { service, repo, audit } = make();
    repo.findByCode.mockResolvedValue(null);
    repo.createBiller.mockResolvedValue(biller);
    await expect(service.createBiller(actor, { code: 'ELECTROCO' } as never)).resolves.toEqual(biller);
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ action: 'biller.created' }),
    );

    repo.findByCode.mockResolvedValue(biller);
    await expect(service.createBiller(actor, { code: 'ELECTROCO' } as never))
      .rejects.toMatchObject({ statusCode: 409 });

    repo.findByCode.mockResolvedValue(null);
    repo.createBiller.mockRejectedValue(Object.assign(new Error('dup'), { code: '23505' }));
    await expect(service.createBiller(actor, { code: 'ELECTROCO' } as never))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('getAll/getById/update biller with 404 and 409 paths', async () => {
    const { service, repo } = make();
    repo.findAll.mockResolvedValue([biller]);
    await expect(service.getAllBillers()).resolves.toEqual([biller]);
    repo.findById.mockResolvedValue(biller);
    await expect(service.getBillerById('biller-1')).resolves.toEqual(biller);
    repo.updateBiller.mockResolvedValue({ ...biller, name: 'ElectroCo v2' });
    await expect(service.updateBiller(actor, 'biller-1', { name: 'ElectroCo v2' } as never))
      .resolves.toMatchObject({ name: 'ElectroCo v2' });
    repo.updateBiller.mockResolvedValue(null);
    await expect(service.updateBiller(actor, 'biller-1', {} as never))
      .rejects.toMatchObject({ statusCode: 409 });
    repo.findById.mockResolvedValue(null);
    await expect(service.getBillerById('nope')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('creates and lists services; update validates min <= max in piasters', async () => {
    const { service, repo } = make();
    repo.findById.mockResolvedValue(biller);
    repo.createService.mockResolvedValue(serviceRow);
    await expect(service.createService(actor, { biller_id: 'biller-1' } as never))
      .resolves.toEqual(serviceRow);
    repo.findServicesByBillerId.mockResolvedValue([serviceRow]);
    await expect(service.getServicesByBillerId('biller-1')).resolves.toEqual([serviceRow]);

    repo.findServiceById.mockResolvedValue(serviceRow);
    await expect(service.updateService(actor, 'service-1', { min_amount: '20000.00' } as never))
      .rejects.toMatchObject({ statusCode: 422 });
    repo.updateService.mockResolvedValue({ ...serviceRow, max_amount: '20000.00' });
    await expect(service.updateService(actor, 'service-1', { max_amount: '20000.00' } as never))
      .resolves.toMatchObject({ max_amount: '20000.00' });
    repo.findServiceById.mockResolvedValue(null);
    await expect(service.updateService(actor, 'nope', {} as never))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it('input fields: defaults applied, 404 paths, update', async () => {
    const { service, repo } = make();
    repo.findServiceById.mockResolvedValue(serviceRow);
    repo.createInputField.mockImplementation(async (data: Record<string, unknown>) => ({
      ...fieldRow, ...data,
    }));
    const created = await service.createInputField(actor, {
      service_id: 'service-1', field_name: 'meter_number', label: 'Meter number',
    } as never);
    expect(created.is_required).toBe(true);
    expect(created.validation_regex).toBeNull();

    repo.findInputFieldsByServiceId.mockResolvedValue([fieldRow]);
    await expect(service.getInputFieldsByServiceId('service-1')).resolves.toEqual([fieldRow]);

    repo.findInputFieldById.mockResolvedValue(fieldRow);
    repo.updateInputField.mockResolvedValue({ ...fieldRow, label: 'Meter' });
    await expect(service.updateInputField(actor, 'field-1', { label: 'Meter' } as never))
      .resolves.toMatchObject({ label: 'Meter' });

    repo.findServiceById.mockResolvedValue(null);
    await expect(service.createInputField(actor, { service_id: 'nope' } as never))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(service.getInputFieldsByServiceId('nope'))
      .rejects.toMatchObject({ statusCode: 404 });
    repo.findInputFieldById.mockResolvedValue(null);
    await expect(service.updateInputField(actor, 'nope', {} as never))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it('admin writes fail closed without audit wiring', async () => {
    const { repo } = make();
    const bare = new BillerService(repo as never);
    await expect(bare.createBiller(actor, { code: 'X' } as never))
      .rejects.toMatchObject({ statusCode: 500 });
  });

  it('returns amount, fee and total before paying', async () => {
    const { service, quoteFee } = makeInquiry();
    const res = await service.inquire(data);
    expect(res).toMatchObject({
      amount: '100.00', feeAmount: '2.50', totalAmount: '102.50', currency: 'EGP',
    });
    expect(quoteFee).toHaveBeenCalledWith({
      serviceType: 'electricity', billerCode: 'ELECTROCO', amount: '100.00',
    });
  });

  it('zero bill charges no fee and never asks the fee rules', async () => {
    const { service, adapter, quoteFee } = makeInquiry();
    adapter.inquire.mockResolvedValue({ billReference: 'BILL-0', amountEgp: '0.00', rawStatus: 'paid' });
    const res = await service.inquire(data);
    expect(res.feeAmount).toBe('0.00');
    expect(res.totalAmount).toBe('0.00');
    expect(quoteFee).not.toHaveBeenCalled();
  });

  it('404 unknown biller, 422 disabled biller, 404 disabled service', async () => {
    const a = makeInquiry();
    a.repo.findByCode.mockResolvedValue(null);
    await expect(a.service.inquire(data)).rejects.toMatchObject({ statusCode: 404 });

    const b = makeInquiry();
    b.repo.findByCode.mockResolvedValue({ ...biller, status: BillerStatus.Disabled });
    await expect(b.service.inquire(data)).rejects.toMatchObject({ statusCode: 422 });

    const c = makeInquiry();
    c.repo.findActiveServiceByType.mockResolvedValue(null);
    await expect(c.service.inquire(data)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('validates required catalog inputs and their format', async () => {
    const { service } = makeInquiry();
    await expect(service.inquire({ ...(data as object), accountReference: 'abc' } as never))
      .rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('invalid format') });
    await expect(service.inquire({ ...(data as object), accountReference: ' ' } as never))
      .rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('required') });
  });

  it('maps biller timeout to 504 and integration failure to 502', async () => {
    const a = makeInquiry();
    a.adapter.inquire.mockRejectedValue(new BillerTimeoutError('slow'));
    await expect(a.service.inquire(data)).rejects.toMatchObject({ statusCode: 504 });

    const b = makeInquiry();
    b.adapter.inquire.mockRejectedValue(new BillerIntegrationError('boom'));
    await expect(b.service.inquire(data)).rejects.toMatchObject({ statusCode: 502 });
  });

  it('rejects an invalid amount returned by the biller', async () => {
    const { service, adapter } = makeInquiry();
    adapter.inquire.mockResolvedValue({ billReference: 'B', amountEgp: 'not-money', rawStatus: 'due' });
    await expect(service.inquire(data)).rejects.toMatchObject({ statusCode: 502 });
  });
});
