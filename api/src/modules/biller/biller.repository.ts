import { Pool } from 'pg';
import { DbExecutor } from '../../lib/db';
import {
  Biller,
  BillerProtocol,
  BillerStatus,
  Service,
  InputField,
} from './biller.model';

const BILLER_COLUMNS = `
  id,
  code,
  name,
  protocol,
  status,
  timeout_seconds,
  created_at
`;

export class BillerRepository {
  constructor(private readonly db: Pool) {}

  // ==================== BILLER ====================

  async createBiller(data: {
    code: string;
    name: string;
    protocol: BillerProtocol;
    timeout_seconds: number;
  }, executor: DbExecutor = this.db): Promise<Biller> {
    const query = `
      INSERT INTO billers (
        code, name, protocol, timeout_seconds
      )
      VALUES ($1, $2, $3, $4)
      RETURNING ${BILLER_COLUMNS}
    `;

    const values = [
      data.code,
      data.name,
      data.protocol,
      data.timeout_seconds,
    ];

    const result = await executor.query<Biller>(query, values);
    const biller = result.rows[0];

    if (!biller) {
      throw new Error('Failed to create biller');
    }

    return biller;
  }

  async findById(id: string): Promise<Biller | null> {
    const query = `
      SELECT ${BILLER_COLUMNS}
      FROM billers
      WHERE id = $1
      LIMIT 1
    `;

    const result = await this.db.query<Biller>(query, [id]);
    return result.rows[0] ?? null;
  }

  async findByCode(code: string): Promise<Biller | null> {
    const query = `
      SELECT ${BILLER_COLUMNS}
      FROM billers
      WHERE upper(code) = upper($1)
      LIMIT 1
    `;

    const result = await this.db.query<Biller>(query, [code]);
    return result.rows[0] ?? null;
  }

  async findAll(): Promise<Biller[]> {
    const query = `
      SELECT ${BILLER_COLUMNS}
      FROM billers
      ORDER BY created_at DESC
    `;

    const result = await this.db.query<Biller>(query);
    return result.rows;
  }

  async updateBiller(
    id: string,
    data: {
      name?: string;
      protocol?: BillerProtocol;
      status?: BillerStatus;
      timeout_seconds?: number;
    },
    executor: DbExecutor = this.db,
  ): Promise<Biller | null> {
    const query = `
      UPDATE billers
      SET
        name = COALESCE($1, name),
        protocol = COALESCE($2, protocol),
        status = COALESCE($3, status),
        timeout_seconds = COALESCE($4, timeout_seconds)
      WHERE id = $5
      RETURNING ${BILLER_COLUMNS}
    `;

    const values = [
      data.name ?? null,
      data.protocol ?? null,
      data.status ?? null,
      data.timeout_seconds ?? null,
      id,
    ];

    const result = await executor.query<Biller>(query, values);
    return result.rows[0] ?? null;
  }

  // ==================== SERVICE ====================

  async createService(data: {
    biller_id: string;
    service_type: string;
    name: string;
    min_amount: string;
    max_amount: string;
  }, executor: DbExecutor = this.db): Promise<Service> {
    const query = `
      INSERT INTO services (
        biller_id,
        service_type,
        name,
        min_amount,
        max_amount
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING
        id, biller_id, service_type, name,
        min_amount, max_amount, is_active
    `;

    const values = [
      data.biller_id,
      data.service_type,
      data.name,
      data.min_amount,
      data.max_amount,
    ];

    const result = await executor.query<Service>(query, values);
    const service = result.rows[0];

    if (!service) {
      throw new Error('Failed to create service');
    }

    return service;
  }

  async findServicesByBillerId(
    billerId: string,
  ): Promise<Service[]> {
    const query = `
      SELECT
        id, biller_id, service_type, name,
        min_amount, max_amount, is_active
      FROM services
      WHERE biller_id = $1
      ORDER BY name
    `;

    const result = await this.db.query<Service>(query, [billerId]);
    return result.rows;
  }

  async updateService(
    id: string,
    data: {
      name?: string;
      min_amount?: string;
      max_amount?: string;
      is_active?: boolean;
    },
    executor: DbExecutor = this.db,
  ): Promise<Service | null> {
    const query = `
      UPDATE services
      SET
        name = COALESCE($1, name),
        min_amount = COALESCE($2, min_amount),
        max_amount = COALESCE($3, max_amount),
        is_active = COALESCE($4, is_active)
      WHERE id = $5
      RETURNING
        id, biller_id, service_type, name,
        min_amount, max_amount, is_active
    `;

    const values = [
      data.name ?? null,
      data.min_amount ?? null,
      data.max_amount ?? null,
      data.is_active ?? null,
      id,
    ];

    const result = await executor.query<Service>(query, values);
    return result.rows[0] ?? null;
  }

  // ==================== INPUT FIELD ====================

  async createInputField(data: {
    service_id: string;
    field_name: string;
    label: string;
    validation_regex: string | null;
    is_required: boolean;
  }, executor: DbExecutor = this.db): Promise<InputField> {
    const query = `
      INSERT INTO input_fields (
        service_id,
        field_name,
        label,
        validation_regex,
        is_required
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING
        id, service_id, field_name, label,
        validation_regex, is_required
    `;

    const values = [
      data.service_id,
      data.field_name,
      data.label,
      data.validation_regex,
      data.is_required,
    ];

    const result = await executor.query<InputField>(query, values);
    const inputField = result.rows[0];

    if (!inputField) {
      throw new Error('Failed to create input field');
    }

    return inputField;
  }

  async findInputFieldsByServiceId(
    serviceId: string,
  ): Promise<InputField[]> {
    const query = `
      SELECT
        id, service_id, field_name, label,
        validation_regex, is_required
      FROM input_fields
      WHERE service_id = $1
      ORDER BY field_name
    `;

    const result = await this.db.query<InputField>(query, [serviceId]);
    return result.rows;
  }

  async findActiveBillers(): Promise<Biller[]> {
    const query = `
      SELECT ${BILLER_COLUMNS}
      FROM billers
      WHERE status = 'active'
      ORDER BY name
    `;
    const result = await this.db.query<Biller>(query);
    return result.rows;
  }

  async findServiceById(id: string): Promise<Service | null> {
    const result = await this.db.query<Service>(
      `SELECT id, biller_id, service_type, name, min_amount, max_amount, is_active
       FROM services WHERE id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async findActiveServicesByBillerId(billerId: string): Promise<Service[]> {
    const result = await this.db.query<Service>(
      `SELECT id, biller_id, service_type, name, min_amount, max_amount, is_active
       FROM services WHERE biller_id = $1 AND is_active = TRUE
       ORDER BY name`,
      [billerId],
    );
    return result.rows;
  }

  async findInputFieldById(id: string): Promise<InputField | null> {
    const result = await this.db.query<InputField>(
      `SELECT id, service_id, field_name, label, validation_regex, is_required
       FROM input_fields WHERE id = $1 LIMIT 1`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async updateInputField(
    id: string,
    data: {
      field_name?: string;
      label?: string;
      validation_regex?: string | null;
      is_required?: boolean;
    },
    executor: DbExecutor = this.db,
  ): Promise<InputField | null> {
    const result = await executor.query<InputField>(
      `UPDATE input_fields
       SET field_name = COALESCE($1, field_name),
           label = COALESCE($2, label),
           validation_regex = CASE WHEN $3::boolean THEN $4 ELSE validation_regex END,
           is_required = COALESCE($5, is_required)
       WHERE id = $6
       RETURNING id, service_id, field_name, label, validation_regex, is_required`,
      [
        data.field_name ?? null,
        data.label ?? null,
        Object.prototype.hasOwnProperty.call(data, 'validation_regex'),
        data.validation_regex ?? null,
        data.is_required ?? null,
        id,
      ],
    );
    return result.rows[0] ?? null;
  }

  // Fetch active services for multiple billers in one query.
  async findActiveServicesByBillerIds(
    billerIds: string[],
  ): Promise<Service[]> {
    if (billerIds.length === 0) return [];

    const query = `
      SELECT
        id, biller_id, service_type, name,
        min_amount, max_amount, is_active
      FROM services
      WHERE biller_id = ANY($1::uuid[])
        AND is_active = TRUE
      ORDER BY name
    `;

    const result = await this.db.query<Service>(query, [billerIds]);
    return result.rows;
  }

  // Fetch input fields for multiple services in one query.
  async findInputFieldsByServiceIds(
    serviceIds: string[],
  ): Promise<InputField[]> {
    if (serviceIds.length === 0) return [];

    const query = `
      SELECT
        id, service_id, field_name, label,
        validation_regex, is_required
      FROM input_fields
      WHERE service_id = ANY($1::uuid[])
      ORDER BY field_name
    `;

    const result = await this.db.query<InputField>(query, [serviceIds]);
    return result.rows;
  }

  // One active service of a biller, for bill inquiry (FR-8). Disabled
  // services and services of disabled billers are not inquirable; the
  // caller checks the biller status separately for a clearer error.
  async findActiveServiceByType(
    billerId: string,
    serviceType: string,
  ): Promise<Service | null> {
    const result = await this.db.query<Service>(
      `SELECT id, biller_id, service_type, name, min_amount, max_amount, is_active
       FROM services
       WHERE biller_id = $1 AND lower(service_type) = lower($2) AND is_active = TRUE
       LIMIT 1`,
      [billerId, serviceType],
    );
    return result.rows[0] ?? null;
  }
}
