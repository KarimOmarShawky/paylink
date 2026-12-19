import { describe, expect, it, vi } from 'vitest';

describe('login API contract', () => {
  it('returns accessToken from the backend login response', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      accessToken: 'test-access-token',
      user: { id: 'user-1', email: 'user@example.com', role: 'customer' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const { api } = await import('./api');
    const result = await api.login('user@example.com', 'password');

    expect(result.accessToken).toBe('test-access-token');
    expect(result.user.id).toBe('user-1');
  });
});
