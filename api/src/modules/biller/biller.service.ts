import { AppError } from '../../lib/error/error';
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

// Minimal review fix (Karim's team): duplicate service/input-field hit the
// UNIQUE constraints in 004_biller_catalog.sql and surfaced as 500.
async function mapUniqueViolation<T>(run: () => Promise<T>, message: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
      throw new AppError(message, 409);
    }
    throw err;
  }
}

export interface CatalogBiller extends Biller {
  services: Array<Service & { input_fields: InputField[] }>;
}

export class BillerService {
  constructor(private readonly billerRepository: BillerRepository) {}

  async createBiller(data: CreateBillerDTOType): Promise<Biller> {
    const existing = await this.billerRepository.findByCode(data.code);
    if (existing) throw new AppError('Biller code already exists', 409);

    try {
      return await this.billerRepository.createBiller(data);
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

  async updateBiller(id: string, data: UpdateBillerDTOType): Promise<Biller> {
    await this.getBillerById(id);
    const updated = await this.billerRepository.updateBiller(id, data);
    if (!updated) throw new AppError('Biller could not be updated', 409);
    return updated;
  }

  async createService(data: CreateServiceDTOType): Promise<Service> {
    await this.getBillerById(data.biller_id);
    return mapUniqueViolation(
      () => this.billerRepository.createService(data),
      'Service already exists for this biller',
    );
  }

  async getServicesByBillerId(billerId: string): Promise<Service[]> {
    await this.getBillerById(billerId);
    return this.billerRepository.findServicesByBillerId(billerId);
  }

  async updateService(id: string, data: UpdateServiceDTOType): Promise<Service> {
    const current = await this.billerRepository.findServiceById(id);
    if (!current) throw new AppError('Service not found', 404);

    const min = data.min_amount ?? current.min_amount;
    const max = data.max_amount ?? current.max_amount;
    if (amountToPiastres(max) < amountToPiastres(min)) {
      throw new AppError('Maximum amount must be greater than or equal to minimum amount', 422);
    }

    const updated = await this.billerRepository.updateService(id, data);
    if (!updated) throw new AppError('Service could not be updated', 409);
    return updated;
  }

  async createInputField(data: CreateInputFieldDTOType): Promise<InputField> {
    const service = await this.billerRepository.findServiceById(data.service_id);
    if (!service) throw new AppError('Service not found', 404);

    return mapUniqueViolation(
      () =>
        this.billerRepository.createInputField({
          ...data,
          validation_regex: data.validation_regex ?? null,
          is_required: data.is_required ?? true,
        }),
      'Input field already exists for this service',
    );
  }

  async getInputFieldsByServiceId(serviceId: string): Promise<InputField[]> {
    const service = await this.billerRepository.findServiceById(serviceId);
    if (!service) throw new AppError('Service not found', 404);
    return this.billerRepository.findInputFieldsByServiceId(serviceId);
  }

  async updateInputField(
    id: string,
    data: UpdateInputFieldDTOType,
  ): Promise<InputField> {
    const current = await this.billerRepository.findInputFieldById(id);
    if (!current) throw new AppError('Input field not found', 404);
    const updated = await mapUniqueViolation(
      () => this.billerRepository.updateInputField(id, data),
      'Input field already exists for this service',
    );
    if (!updated) throw new AppError('Input field could not be updated', 409);
    return updated;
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
