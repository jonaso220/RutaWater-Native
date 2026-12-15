import type { Auth } from 'firebase-admin/auth';
import { createMapTokenHandler } from '../map-token';

const request = (method: string, body: unknown = {}) =>
  new Request('https://rutawater-api.netlify.app/api/map-token', {
    method,
    headers: { Authorization: 'Bearer valid-token', 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

const makeHandler = (overrides: Record<string, any> = {}) => {
  const createCustomToken = jest.fn(async (uid: string) => `custom-${uid}`);
  const dependencies = {
    readEnvironment: jest.fn(() => undefined),
    verifyToken: jest.fn(async () => ({ sub: 'token-owner' })),
    getAuth: jest.fn(() => ({ createCustomToken }) as unknown as Auth),
    getAuthUser: jest.fn(async () => {}),
    ...overrides,
  };
  return { handler: createMapTokenHandler(dependencies), createCustomToken };
};

describe('map-token Netlify Function', () => {
  test('only accepts POST and never allows another site to read the answer', async () => {
    const { handler, createCustomToken } = makeHandler();
    expect((await handler(request('GET'))).status).toBe(405);
    const response = await handler(request('POST'));
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(createCustomToken).toHaveBeenCalledTimes(1);
  });

  test('signs in only the account of the verified token', async () => {
    const { handler, createCustomToken } = makeHandler();
    const response = await handler(request('POST', { uid: 'victim' }));
    expect(await response.json()).toEqual({ status: 'ok', token: 'custom-token-owner' });
    expect(createCustomToken).toHaveBeenCalledWith('token-owner');
  });

  test('rejects invalid tokens and deleted or disabled accounts', async () => {
    const invalid = makeHandler({ verifyToken: jest.fn(async () => { throw new Error('invalid'); }) });
    expect((await invalid.handler(request('POST'))).status).toBe(401);
    const disabled = makeHandler({
      getAuthUser: jest.fn(async () => { throw Object.assign(new Error('x'), { code: 'auth/user-disabled' }); }),
    });
    expect((await disabled.handler(request('POST'))).status).toBe(401);
    expect(invalid.createCustomToken).not.toHaveBeenCalled();
    expect(disabled.createCustomToken).not.toHaveBeenCalled();
  });

  test('does not expose backend failures', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { handler } = makeHandler({ getAuth: jest.fn(() => { throw new Error('private key detail'); }) });
    const response = await handler(request('POST'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ status: 'error' });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('private key detail');
    errorSpy.mockRestore();
  });
});
