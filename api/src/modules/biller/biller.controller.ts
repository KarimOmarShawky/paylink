import { NextFunction, Request, Response } from 'express';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { ZodType } from 'zod';
import { AppError } from '../../lib/error/error';
import {
  CreateBillerDTO,
  UpdateBillerDTO,
  CreateServiceDTO,
  UpdateServiceDTO,
  CreateInputFieldDTO,
  UpdateInputFieldDTO,
  BillInquiryDTO,
  TopUpNetCallbackDTO,
} from './biller.dto';
import { BillerService } from './biller.service';
import { BillInquiryService } from './bill-inquiry.service';
import { TopUpNetCallbackService } from '../biller_integration/topupnet-callback.service';

function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new AppError(
      result.error.issues[0]?.message ?? 'Invalid request body',
      422,
    );
  }
  return result.data;
}

export class BillerController {
  constructor(
    private readonly billerService: BillerService,
    private readonly billInquiryService?: BillInquiryService,
    private readonly topUpNetCallbackService?: TopUpNetCallbackService,
  ) {}

  createBiller = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(201).json(await this.billerService.createBiller(req.user, parseBody(CreateBillerDTO, req.body)));
    } catch (err) { next(err); }
  };

  getAllBillers = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getAllBillers()); }
    catch (err) { next(err); }
  };

  getActiveCatalog = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getActiveCatalog()); }
    catch (err) { next(err); }
  };

  getBiller = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getBillerById(String(req.params.id))); }
    catch (err) { next(err); }
  };

  updateBiller = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(200).json(await this.billerService.updateBiller(
        req.user, String(req.params.id), parseBody(UpdateBillerDTO, req.body),
      ));
    } catch (err) { next(err); }
  };

  createService = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try { if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(201).json(await this.billerService.createService(req.user, parseBody(CreateServiceDTO, req.body))); }
    catch (err) { next(err); }
  };

  getServices = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getServicesByBillerId(String(req.params.billerId))); }
    catch (err) { next(err); }
  };

  updateService = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(200).json(await this.billerService.updateService(
        req.user, String(req.params.id), parseBody(UpdateServiceDTO, req.body),
      ));
    } catch (err) { next(err); }
  };

  createInputField = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try { if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(201).json(await this.billerService.createInputField(req.user, parseBody(CreateInputFieldDTO, req.body))); }
    catch (err) { next(err); }
  };

  getInputFields = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getInputFieldsByServiceId(String(req.params.serviceId))); }
    catch (err) { next(err); }
  };

  updateInputField = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      res.status(200).json(await this.billerService.updateInputField(
        req.user, String(req.params.id), parseBody(UpdateInputFieldDTO, req.body),
      ));
    } catch (err) { next(err); }
  };
  // FR-8: amount + fee + total before paying. Authenticated customers.
  inquireBill = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.billInquiryService) throw new AppError('Bill inquiry is not configured', 500, false);
      res.status(200).json(
        await this.billInquiryService.inquire(parseBody(BillInquiryDTO, req.body)),
      );
    } catch (err) { next(err); }
  };

  // FR-14: TopUpNet calls this, not a logged-in user, so there is no
  // requireAuth here; the shared secret (when configured) is checked in
  // the service. Duplicates return 200 with ignored=true (hard case 6).
  topUpNetCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.topUpNetCallbackService) throw new AppError('Callback handling is not configured', 500, false);
      const callback = parseBody(TopUpNetCallbackDTO, req.body);
      const secret = req.headers['x-callback-secret'];
      res.status(200).json(await this.topUpNetCallbackService.handle(
        callback,
        typeof secret === 'string' ? secret : undefined,
        req.body,
      ));
    } catch (err) { next(err); }
  };
}
