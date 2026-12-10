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
    return this.billerRepository.createService(data);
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

    return this.billerRepository.createInputField({
      ...data,
      validation_regex: data.validation_regex ?? null,
      is_required: data.is_required ?? true,
    });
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
    const updated = await this.billerRepository.updateInputField(id, data);
    if (!updated) throw new AppError('Input field could not be updated', 409);
    return updated;
  }

  // Customer-facing catalog contains only active billers and active services.
  async getActiveCatalog(): Promise<CatalogBiller[]> {
    const billers = await this.billerRepository.findActiveBillers();
    return Promise.all(billers.map(async (biller) => {
      const services = await this.billerRepository.findActiveServicesByBillerId(biller.id);
      const withFields = await Promise.all(services.map(async (service) => ({
        ...service,
        input_fields: await this.billerRepository.findInputFieldsByServiceId(service.id),
      })));
      return { ...biller, services: withFields };
    }));
  }
}