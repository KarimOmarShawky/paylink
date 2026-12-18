import express from 'express';
import request from 'supertest';
import { signAccessToken } from '../../lib/auth/jwt';
import { globalErrorHandler } from '../../lib/error/error.handler';
import { createAdminRoutes } from './admin.routes';
import { DailyTotals } from './daily-totals.model';
import { DailyTotalsRepository } from './daily-totals.repo';
import { cairoDate, DailyTotalsService } from './daily-totals.service';

const emptyTotals = (date: string): DailyTotals => ({
  date,
  timeZone: 'Africa/Cairo',
  payments: { count: 0, amount: '0.00' },
  feesEarned: '0.00',
  commissionsPaid: '0.00',
  failuresByBiller: [],
});

function appWith(service: DailyTotalsService) {
  const app = express();
  app.use('/admin', createAdminRoutes(service));
  app.use(globalErrorHandler);
  return app;
}

function token(role: string): string {
  return signAccessToken({ id: '00000000-0000-4000-8000-000000000001', role });
}

describe('FR-28 admin daily totals', () => {
  it('returns totals to an admin for the requested Cairo date', async () => {
    const repository = {
      getDailyTotals: jest.fn(async (date: string) => ({
        ...emptyTotals(date),
        payments: { count: 2, amount: '530.50' },
        feesEarned: '5.00',
        commissionsPaid: '1.00',
        failuresByBiller: [{ billerCode: 'AQUACO', count: 1 }],
      })),
    };
    const app = appWith(new DailyTotalsService(repository));

    const response = await request(app)
      .get('/admin/daily-totals?date=2026-12-17')
      .set('Authorization', `Bearer ${token('admin')}`)
      .expect(200);

    expect(response.body).toEqual({
      date: '2026-12-17',
      timeZone: 'Africa/Cairo',
      payments: { count: 2, amount: '530.50' },
      feesEarned: '5.00',
      commissionsPaid: '1.00',
      failuresByBiller: [{ billerCode: 'AQUACO', count: 1 }],
    });
    expect(repository.getDailyTotals).toHaveBeenCalledWith('2026-12-17');
  });

  it.each(['customer', 'agent', 'support'])(
    'forbids the %s role',
    async (role) => {
      const repository = { getDailyTotals: jest.fn() };
      const app = appWith(new DailyTotalsService(repository));

      await request(app)
        .get('/admin/daily-totals')
        .set('Authorization', `Bearer ${token(role)}`)
        .expect(403);
      expect(repository.getDailyTotals).not.toHaveBeenCalled();
    },
  );

  it('requires authentication', async () => {
    const repository = { getDailyTotals: jest.fn() };
    const app = appWith(new DailyTotalsService(repository));

    await request(app).get('/admin/daily-totals').expect(401);
    expect(repository.getDailyTotals).not.toHaveBeenCalled();
  });

  it('defaults to today in Africa/Cairo, not the server date', async () => {
    const repository = {
      getDailyTotals: jest.fn(async (date: string) => emptyTotals(date)),
    };
    // 22:30 UTC is already 00:30 on the next day in Cairo (UTC+2).
    const service = new DailyTotalsService(
      repository,
      () => new Date('2026-12-17T22:30:00.000Z'),
    );

    await expect(service.getDailyTotals()).resolves.toEqual(
      emptyTotals('2026-12-18'),
    );
    expect(cairoDate(new Date('2026-12-17T21:59:59.000Z'))).toBe(
      '2026-12-17',
    );
  });

  it.each(['2026-02-30', '17-12-2026', '2026-12-17T00:00:00Z'])(
    'rejects invalid date %s',
    async (date) => {
      const repository = { getDailyTotals: jest.fn() };
      const service = new DailyTotalsService(repository);

      await expect(service.getDailyTotals(date)).rejects.toMatchObject({
        statusCode: 422,
      });
      expect(repository.getDailyTotals).not.toHaveBeenCalled();
    },
  );

  it('queries completed/failed transitions and ledger money in a Cairo half-open day', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            payment_count: 1,
            payment_amount: '350.00',
            fees_earned: '2.50',
            commissions_paid: '1.00',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ biller_code: 'AQUACO', failure_count: 2 }],
      });
    const repository = new DailyTotalsRepository({ query } as never);

    await expect(repository.getDailyTotals('2026-12-17')).resolves.toEqual({
      date: '2026-12-17',
      timeZone: 'Africa/Cairo',
      payments: { count: 1, amount: '350.00' },
      feesEarned: '2.50',
      commissionsPaid: '1.00',
      failuresByBiller: [{ billerCode: 'AQUACO', count: 2 }],
    });

    const totalsSql = query.mock.calls[0][0] as string;
    const failuresSql = query.mock.calls[1][0] as string;
    expect(totalsSql).toContain("AT TIME ZONE 'Africa/Cairo'");
    expect(totalsSql).toContain('psc.created_at >= day_range.starts_at');
    expect(totalsSql).toContain('psc.created_at < day_range.ends_at');
    expect(totalsSql).toContain("psc.to_status = 'completed'");
    expect(totalsSql).toContain("le.type = 'fee'");
    expect(totalsSql).toContain("le.type = 'commission'");
    expect(totalsSql).not.toContain("'rejected'");
    expect(totalsSql).not.toContain("'unknown'");
    expect(failuresSql).toContain("psc.to_status = 'failed'");
    expect(failuresSql).not.toContain("'rejected'");
    expect(query.mock.calls[0][1]).toEqual(['2026-12-17']);
    expect(query.mock.calls[1][1]).toEqual(['2026-12-17']);
  });

  it('returns zeroes and no failure groups for an empty day', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            payment_count: 0,
            payment_amount: '0.00',
            fees_earned: '0.00',
            commissions_paid: '0.00',
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const repository = new DailyTotalsRepository({ query } as never);

    await expect(repository.getDailyTotals('2026-12-17')).resolves.toEqual(
      emptyTotals('2026-12-17'),
    );
  });
});
