import { describe, expect, it, jest } from '@jest/globals';
import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../lib/auth/auth.middleware';
import { FeeController } from './fee.controller';
import { FeeModel } from './fee.model';
import type { FeeService } from './fee.service';

function makeResponse(): Response {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      res.body = payload;
      return res;
    }),
  };
  return res as unknown as Response;
}

describe('FeeController', () => {
  it('ignores client-supplied at timestamp in calculateFee', async () => {
    const calculateFee = jest.fn(async () => ({
      serviceType: 'electricity',
      billerCode: 'ElectroCo',
      billAmount: '100.00',
      feeAmount: '2.50',
      totalAmount: '102.50',
      commissionAmount: '0.00',
      promotionApplied: false,
      feeModel: FeeModel.Fixed,
    }));
    const controller = new FeeController({
      calculateFee,
    } as unknown as FeeService);

    const res = makeResponse();
    const next = jest.fn() as unknown as NextFunction;
    await controller.calculateFee(
      {
        body: {
          serviceType: 'electricity',
          billerCode: 'ElectroCo',
          amount: '100.00',
          at: '2020-01-01T00:00:00.000Z',
        },
      } as unknown as AuthRequest,
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(calculateFee).toHaveBeenCalledTimes(1);
    const passed = (calculateFee.mock.calls[0] as unknown[])[0] as {
      at: string;
    };
    expect(passed.at).not.toBe('2020-01-01T00:00:00.000Z');
  });

  it('omits commissionRate from listRules for non-admin users and preserves it for admins', async () => {
    const rule = {
      id: '11111111-1111-4111-8111-111111111111',
      serviceType: 'electricity',
      billerCode: null,
      feeModel: FeeModel.Fixed,
      fixedAmount: '2.50',
      percentageRate: null,
      minFee: null,
      tierThreshold: null,
      lowerTierFee: null,
      upperTierFee: null,
      commissionRate: '0.4000',
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const controller = new FeeController({
      listRules: jest.fn(async () => [rule]),
    } as unknown as FeeService);

    const customerRes = makeResponse();
    await controller.listRules(
      { user: { id: 'u1', role: 'customer' } } as unknown as AuthRequest,
      customerRes,
      jest.fn() as unknown as NextFunction,
    );
    expect(
      (customerRes.json as jest.Mock).mock.calls[0]?.[0],
    ).toEqual([
      expect.not.objectContaining({ commissionRate: '0.4000' }),
    ]);

    const adminRes = makeResponse();
    await controller.listRules(
      { user: { id: 'a1', role: 'admin' } } as unknown as AuthRequest,
      adminRes,
      jest.fn() as unknown as NextFunction,
    );
    expect(
      (adminRes.json as jest.Mock).mock.calls[0]?.[0],
    ).toEqual([
      expect.objectContaining({ commissionRate: '0.4000' }),
    ]);
  });

  it('forwards authenticated actor to updateRule and createPromotion for audit_log', async () => {
    const updateRule = jest.fn(async () => ({ id: 'r1' }));
    const createPromotion = jest.fn(async () => ({ id: 'p1' }));
    const controller = new FeeController({
      updateRule,
      createPromotion,
    } as unknown as FeeService);

    const actor = { id: 'admin-1', role: 'admin' };
    const ruleId = '11111111-1111-4111-8111-111111111111';
    await controller.updateRule(
      {
        user: actor,
        params: { id: ruleId },
        body: { fixedAmount: '3.00' },
      } as unknown as AuthRequest,
      makeResponse(),
      jest.fn() as unknown as NextFunction,
    );
    expect(updateRule).toHaveBeenCalledWith(actor, ruleId, {
      fixedAmount: '3.00',
    });

    const promoBody = {
      billerCode: 'ElectroCo',
      startAt: '2026-12-01T00:00:00.000Z',
      endAt: '2026-12-10T00:00:00.000Z',
    };
    await controller.createPromotion(
      { user: actor, body: promoBody } as unknown as AuthRequest,
      makeResponse(),
      jest.fn() as unknown as NextFunction,
    );
    expect(createPromotion).toHaveBeenCalledWith(actor, promoBody);
  });
});
