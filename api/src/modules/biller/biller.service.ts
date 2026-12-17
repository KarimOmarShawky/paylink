import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import {
  CreateBillerDTOType,
  UpdateBillerDTOType,
  CreateServiceDTOType,
  UpdateServiceDTOType,
  CreateInputFieldDTOType,
  UpdateInputFieldDTOType,
} from './biller.dto';
import { Biller, Service, InputField } from './biller.model';
import { BillerRepository } from './biller.repository';

const UNIQUE_VIOLATION = '23505';

function amountToPiastres(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export interface CatalogBiller extends Biller {
  services: Array<Service & { input_fields: InputField[] }>;
}

export class BillerService {
  constructor(
    private readonly billerRepository: BillerRepository,
    private readonly database?: Pick<Database, 'transaction'>,
    private readonly auditWriter?: AuditWriter,
  ) {}

  private requireAudit(): {
    database: Pick<Database, 'transaction'>;
    auditWriter: AuditWriter;
  } {
    if (!this.database || !this.auditWriter) {
      throw new AppError('Audit log is not configured', 500, false);
    }
    return { database: this.database, auditWriter: this.auditWriter };
  }

  async createBiller(
    actor: { id: string; role: string },
    data: CreateBillerDTOType,
  ): Promise<Biller> {
    const { database, auditWriter } = this.requireAudit();
    const existing = await this.billerRepository.findByCode(data.code);
    if (existing) throw new AppError('Biller code already exists', 409);
    try {
      return await database.transaction(async (client) => {
        const created = await this.billerRepository.createBiller(data, client);
        await auditWriter.record(client, {
          actorId: actor.id, actorRole: actor.role,
          action: AuditAction.BillerCreated, entityType: 'biller',
          entityReference: created.id, amount: null, reason: null,
          metadata: { code: created.code, name: created.name, protocol: created.protocol, status: created.status, timeoutSeconds: created.timeout_seconds },
        });
        return created;
      });
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new AppError('Biller code already exists', 409);
      }
      throw err;
    }
  }

  async getAllBillers(): Promise<Biller[]> {
    return this.billerRepository.findAll();
  }

  async getBillerById(id: string): Promise<Biller> {
    const biller = await this.billerRepository.findById(id);
    if (!biller) throw new AppError('Biller not found', 404);
    return biller;
  }

  async updateBiller(
    actor: { id: string; role: string },
    id: string,
    data: UpdateBillerDTOType,
  ): Promise<Biller> {
    const { database, auditWriter } = this.requireAudit();
    const before = await this.getBillerById(id);
    return database.transaction(async (client) => {
      const updated = await this.billerRepository.updateBiller(id, data, client);
      if (!updated) throw new AppError('Biller could not be updated', 409);
      await auditWriter.record(client, {
        actorId: actor.id, actorRole: actor.role,
        action: AuditAction.BillerUpdated, entityType: 'biller',
        entityReference: id, amount: null, reason: null,
        metadata: { before, after: updated },
      });
      return updated;
    });
  }

  async createService(
    actor: { id: string; role: string },
    data: CreateServiceDTOType,
  ): Promise<Service> {
    const { database, auditWriter } = this.requireAudit();
    await this.getBillerById(data.biller_id);
    return database.transaction(async (client) => {
      const created = await this.billerRepository.createService(data, client);
      await auditWriter.record(client, {
        actorId: actor.id, actorRole: actor.role,
        action: AuditAction.BillerServiceCreated, entityType: 'biller_service',
        entityReference: created.id, amount: null, reason: null,
        metadata: { billerId: created.biller_id, serviceType: created.service_type, name: created.name, minAmount: created.min_amount, maxAmount: created.max_amount, isActive: created.is_active },
      });
      return created;
    });
  }

  async getServicesByBillerId(billerId: string): Promise<Service[]> {
    await this.getBillerById(billerId);
    return this.billerRepository.findServicesByBillerId(billerId);
  }

  async updateService(
    actor: { id: string; role: string },
    id: string,
    data: UpdateServiceDTOType,
  ): Promise<Service> {
    const { database, auditWriter } = this.requireAudit();
    const current = await this.billerRepository.findServiceById(id);
    if (!current) throw new AppError('Service not found', 404);
    const min = data.min_amount ?? current.min_amount;
    const max = data.max_amount ?? current.max_amount;
    if (amountToPiastres(max) < amountToPiastres(min)) {
      throw new AppError('Maximum amount must be greater than or equal to minimum amount', 422);
    }
    return database.transaction(async (client) => {
      const updated = await this.billerRepository.updateService(id, data, client);
      if (!updated) throw new AppError('Service could not be updated', 409);
      await auditWriter.record(client, {
        actorId: actor.id, actorRole: actor.role,
        action: AuditAction.BillerServiceUpdated, entityType: 'biller_service',
        entityReference: id, amount: null, reason: null,
        metadata: { before: current, after: updated },
      });
      return updated;
    });
  }

  async createInputField(
    actor: { id: string; role: string },
    data: CreateInputFieldDTOType,
  ): Promise<InputField> {
    const { database, auditWriter } = this.requireAudit();
    const service = await this.billerRepository.findServiceById(data.service_id);
    if (!service) throw new AppError('Service not found', 404);
    return database.transaction(async (client) => {
      const created = await this.billerRepository.createInputField({
        ...data,
        validation_regex: data.validation_regex ?? null,
        is_required: data.is_required ?? true,
      }, client);
      await auditWriter.record(client, {
        actorId: actor.id, actorRole: actor.role,
        action: AuditAction.BillerInputFieldCreated, entityType: 'biller_input_field',
        entityReference: created.id, amount: null, reason: null,
        metadata: { serviceId: created.service_id, fieldName: created.field_name, label: created.label, validationRegex: created.validation_regex, isRequired: created.is_required },
      });
      return created;
    });
  }

  async getInputFieldsByServiceId(serviceId: string): Promise<InputField[]> {
    const service = await this.billerRepository.findServiceById(serviceId);
    if (!service) throw new AppError('Service not found', 404);
    return this.billerRepository.findInputFieldsByServiceId(serviceId);
  }

  async updateInputField(
    actor: { id: string; role: string },
    id: string,
    data: UpdateInputFieldDTOType,
  ): Promise<InputField> {
    const { database, auditWriter } = this.requireAudit();
    const current = await this.billerRepository.findInputFieldById(id);
    if (!current) throw new AppError('Input field not found', 404);
    return database.transaction(async (client) => {
      const updated = await this.billerRepository.updateInputField(id, data, client);
      if (!updated) throw new AppError('Input field could not be updated', 409);
      await auditWriter.record(client, {
        actorId: actor.id, actorRole: actor.role,
        action: AuditAction.BillerInputFieldUpdated, entityType: 'biller_input_field',
        entityReference: id, amount: null, reason: null,
        metadata: { before: current, after: updated },
      });
      return updated;
    });
  }

  // Customer-facing catalog contains only active billers and active services.
 
  // Customer-facing catalog contains only active billers and active services.
  async getActiveCatalog(): Promise<CatalogBiller[]> {
    const billers = await this.billerRepository.findActiveBillers();

    if (billers.length === 0) return [];

    const billerIds = billers.map((biller) => biller.id);

    const services =
      await this.billerRepository.findActiveServicesByBillerIds(billerIds);

    if (services.length === 0) {
      return billers.map((biller) => ({
        ...biller,
        services: [],
      }));
    }

    const serviceIds = services.map((service) => service.id);

    const inputFields =
      await this.billerRepository.findInputFieldsByServiceIds(serviceIds);

    const fieldsByService = new Map<string, InputField[]>();

    for (const field of inputFields) {
      const existing = fieldsByService.get(field.service_id) ?? [];
      existing.push(field);
      fieldsByService.set(field.service_id, existing);
    }

    const servicesByBiller = new Map<
      string,
      Array<Service & { input_fields: InputField[] }>
    >();

    for (const service of services) {
      const existing = servicesByBiller.get(service.biller_id) ?? [];

      existing.push({
        ...service,
        input_fields: fieldsByService.get(service.id) ?? [],
      });

      servicesByBiller.set(service.biller_id, existing);
    }

    return billers.map((biller) => ({
      ...biller,
      services: servicesByBiller.get(biller.id) ?? [],
    }));
  }

}