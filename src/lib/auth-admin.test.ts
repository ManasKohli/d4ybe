import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthAdmin } from './auth-admin.js';

describe('auth admin invite', () => {
  afterEach(() => vi.unstubAllGlobals());

  const answer = (status: number, body: object = {}) => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('posts the invite with the secret key and the name', async () => {
    const fetch = answer(200);
    await expect(createAuthAdmin('http://auth.test', 'sb_secret_xxxxxxxxxxxxxxxx').invite('a@b.co', 'Ann')).resolves.toBe('sent');
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://auth.test/auth/v1/invite');
    expect(init.headers).toMatchObject({ apikey: 'sb_secret_xxxxxxxxxxxxxxxx' });
    expect(JSON.parse(init.body as string)).toEqual({ email: 'a@b.co', data: { full_name: 'Ann' } });
  });

  it('reports an existing account', async () => {
    answer(422, { error_code: 'email_exists' });
    await expect(createAuthAdmin('http://auth.test', 'sb_secret_xxxxxxxxxxxxxxxx').invite('a@b.co', null)).resolves.toBe('exists');
  });

  it('throws on anything else, without the response body', async () => {
    answer(500, { msg: 'a@b.co could not be sent' });
    await expect(createAuthAdmin('http://auth.test', 'sb_secret_xxxxxxxxxxxxxxxx').invite('a@b.co', null)).rejects.toThrow(
      'Supabase Auth refused the invite (500)',
    );
  });

  it('is off without a secret key', async () => {
    await expect(createAuthAdmin('http://auth.test', undefined).invite('a@b.co', null)).rejects.toThrow('SUPABASE_SECRET_KEY');
  });
});
