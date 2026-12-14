import { NextFunction, Request, Response } from 'express';
import { z, ZodType } from 'zod';
import { AppError } from '../../lib/error/error';
import {
  CreateBillerDTO,
  UpdateBillerDTO,
  CreateServiceDTO,
  UpdateServiceDTO,
  CreateInputFieldDTO,
  UpdateInputFieldDTO,
} from './biller.dto';
import { BillerService } from './biller.service';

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

// Minimal review fix (Karim's team): path params were passed to Postgres
// unvalidated, so a non-UUID id raised 22P02 -> 500 instead of 422.
function parseId(value: string): string {
  const result = z.string().uuid('Invalid id').safeParse(value);
  if (!result.success) {
    throw new AppError('Invalid id', 422);
  }
  return result.data;
}

export class BillerController {
  constructor(private readonly billerService: BillerService) {}

  createBiller = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(201).json(await this.billerService.createBiller(parseBody(CreateBillerDTO, req.body)));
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
    try { res.status(200).json(await this.billerService.getBillerById(parseId(String(req.params.id)))); }
    catch (err) { next(err); }
  };

  updateBiller = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json(await this.billerService.updateBiller(
        parseId(String(req.params.id)), parseBody(UpdateBillerDTO, req.body),
      ));
    } catch (err) { next(err); }
  };

  createService = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(201).json(await this.billerService.createService(parseBody(CreateServiceDTO, req.body))); }
    catch (err) { next(err); }
  };

  getServices = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getServicesByBillerId(parseId(String(req.params.billerId)))); }
    catch (err) { next(err); }
  };

  updateService = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json(await this.billerService.updateService(
        parseId(String(req.params.id)), parseBody(UpdateServiceDTO, req.body),
      ));
    } catch (err) { next(err); }
  };

  createInputField = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(201).json(await this.billerService.createInputField(parseBody(CreateInputFieldDTO, req.body))); }
    catch (err) { next(err); }
  };

  getInputFields = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { res.status(200).json(await this.billerService.getInputFieldsByServiceId(parseId(String(req.params.serviceId)))); }
    catch (err) { next(err); }
  };

  updateInputField = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json(await this.billerService.updateInputField(
        parseId(String(req.params.id)), parseBody(UpdateInputFieldDTO, req.body),
      ));
    } catch (err) { next(err); }
  };
}
