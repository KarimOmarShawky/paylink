import { describe, it, expect, beforeEach } from '@jest/globals';
import { BillerService } from './biller.service';
import {
  Biller,
  BillerProtocol,
  BillerStatus,
  Service,
  InputField,
} from './biller.model';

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

  beforeEach(() => {
    repo = new FakeBillerRepository();
    service = new BillerService(repo as never);
  });

  it('rejects duplicate biller codes', async () => {
    await expect(
      service.createBiller({
        code: 'ELECTRO',
        name: 'Duplicate',
        protocol: BillerProtocol.RestJson,
        timeout_seconds: 10,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('creates a service only for an existing biller', async () => {
    const created = await service.createService({
      biller_id: 'b1',
      service_type: 'electricity',
      name: 'Electricity',
      min_amount: '5.00',
      max_amount: '10000.00',
    });

    expect(created.biller_id).toBe('b1');

    await expect(
      service.createService({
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
      service.updateService('s1', {
        max_amount: '4.00',
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('creates an input field only for an existing service', async () => {
    const created = await service.createInputField({
      service_id: 's1',
      field_name: 'meter_number',
      label: 'Meter Number',
      is_required: true,
    });

    expect(created.service_id).toBe('s1');

    await expect(
      service.createInputField({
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

  // Minimal review fix (Karim's team): UNIQUE violations must be 409, not 500.
  it('maps duplicate service/input-field unique violations to 409', async () => {
    const dup = Object.assign(new Error('duplicate key'), { code: '23505' });
    repo.createService = async () => { throw dup; };
    await expect(
      service.createService({
        biller_id: 'b1', service_type: 'electricity', name: 'Electricity',
        min_amount: '5.00', max_amount: '10000.00',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    repo.createInputField = async () => { throw dup; };
    await expect(
      service.createInputField({
        service_id: 's1', field_name: 'meter_number', label: 'Meter Number',
        is_required: true,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
