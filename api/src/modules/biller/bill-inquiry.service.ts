import { randomUUID } from 'node:crypto';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import {
  BillerAdapterFactory,
  BillerIntegrationError,
  BillerTimeoutError,
  addEgp,
  egpToPiastres,
  normalizeEgp,
  toIntegrationCode,
} from '../biller_integration';
import { BillInquiryDTOType } from './biller.dto';
import { BillerStatus } from './biller.model';
import { BillerRepository } from './biller.repository';

/**
 * Fee quote port: the Fees module (FeeService.calculateFee) satisfies
 * this through a one-line adapter in biller.routes.ts, so inquiry shows
 * exactly the fee the payment will charge (FR-8 + FR-16, promotions
 * included) without this module importing Fees internals.
 */
export type FeeQuoter = (input: {
  serviceType: string;
  billerCode: string;
  amount: string;
}) => Promise<{ feeAmount: string }>;

export interface BillInquiryResult {
  billerCode: string;
  serviceType: string;
  accountReference: string;
  billReference: string;
  /** Bill amount owed to the biller. */
  amount: string;
  /** PayLink service fee for this amount. */
  feeAmount: string;
  /** amount + feeAmount: what the wallet will be held for. */
  totalAmount: string;
  currency: 'EGP';
  dueDate?: string;
  rawStatus: string;
}

function normalizeServiceType(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * FR-8: a customer runs a bill inquiry and sees amount, fee and total
 * before paying. Read-only: no wallet, hold or payment is created.
 */
export class BillInquiryService {
  constructor(
    private readonly billerRepository: BillerRepository,
    private readonly adapterFactory: BillerAdapterFactory,
    private readonly quoteFee: FeeQuoter,
  ) {}

  async inquire(data: BillInquiryDTOType): Promise<BillInquiryResult> {
    const biller = await this.billerRepository.findByCode(data.billerCode.trim());
    if (!biller) throw new AppError('Biller not found', 404);
    if (biller.status !== BillerStatus.Active) {
      throw new AppError('Biller is disabled', 422);
    }

    const serviceType = normalizeServiceType(data.serviceType);
    const service = await this.billerRepository.findActiveServiceByType(
      biller.id,
      serviceType,
    );
    if (!service) throw new AppError('Service not found or disabled', 404);

    await this.validateInputs(service.id, data);

    const code = toIntegrationCode(biller.code);
    if (!code) {
      throw new AppError(`No integration adapter for biller ${biller.code}`, 422);
    }

    let inquiry;
    try {
      inquiry = await this.adapterFactory.getAdapter(code).inquire({
        accountReference: data.accountReference,
        serviceType: service.service_type,
        clientReference: randomUUID(),
        amountEgp: data.amount ? normalizeEgp(data.amount) : undefined,
      });
    } catch (error) {
      if (error instanceof BillerTimeoutError) {
        throw new AppError('Biller did not answer the inquiry in time; try again', 504);
      }
      if (error instanceof BillerIntegrationError) {
        logger.error(error, { billerCode: code, serviceType });
        throw new AppError('Biller inquiry failed', 502);
      }
      throw error;
    }

    let amount: string;
    try {
      amount = normalizeEgp(inquiry.amountEgp);
    } catch {
      throw new AppError('Biller returned an invalid bill amount', 502);
    }

    // A zero bill has nothing to pay and no fee; the fee rules require a
    // positive amount, so do not ask them.
    let feeAmount = '0.00';
    if (BigInt(egpToPiastres(amount)) > 0n) {
      const quote = await this.quoteFee({
        serviceType: service.service_type,
        billerCode: biller.code,
        amount,
      });
      try {
        feeAmount = normalizeEgp(quote.feeAmount);
      } catch {
        throw new AppError('Fee calculation returned an invalid amount', 500, false);
      }
    }

    return {
      billerCode: biller.code,
      serviceType: service.service_type,
      accountReference: data.accountReference,
      billReference: inquiry.billReference,
      amount,
      feeAmount,
      totalAmount: addEgp(amount, feeAmount),
      currency: 'EGP',
      dueDate: inquiry.dueDate,
      rawStatus: inquiry.rawStatus,
    };
  }

  /** Check the catalog input fields (FR-7) before calling the biller. */
  private async validateInputs(
    serviceId: string,
    data: BillInquiryDTOType,
  ): Promise<void> {
    const fields = await this.billerRepository.findInputFieldsByServiceId(serviceId);
    for (const field of fields) {
      // The single required field is the accountReference itself
      // (meter / account / phone number) unless inputs names it.
      const value = data.inputs?.[field.field_name] ?? data.accountReference;
      if (field.is_required && !value?.trim()) {
        throw new AppError(`${field.label} is required`, 422);
      }
      if (value && field.validation_regex) {
        let pattern: RegExp;
        try {
          pattern = new RegExp(field.validation_regex);
        } catch {
          logger.error('Invalid validation_regex in catalog', {
            serviceId,
            fieldName: field.field_name,
          });
          continue;
        }
        if (!pattern.test(value.trim())) {
          throw new AppError(`${field.label} has an invalid format`, 422);
        }
      }
    }
  }
}
