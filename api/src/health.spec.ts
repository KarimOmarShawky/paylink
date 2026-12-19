import request from 'supertest';
import { createApp } from './app';

describe('GET /health', () => {
  it('returns status ok', async () => {
    const res = await request(createApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('returns the root message', async () => {
    const res = await request(createApp()).get('/');
    expect(res.status).toBe(200);
  });

  it('serves the demo frontend', async () => {
    const res = await request(createApp()).get('/demo/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('PayLink Demo');
    expect(res.text).toContain('Pay ElectroCo bill');
  });
});
