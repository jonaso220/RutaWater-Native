let mockCurrentUser: { getIdToken: () => Promise<string> } | null = null;

jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  default: () => ({ currentUser: mockCurrentUser }),
}));
jest.mock('../../config/api', () => ({ API_ENDPOINTS: { mapToken: 'https://api.test/map-token' } }));

import { fetchMapToken, isRouteMapUrl } from '../mapSession';

describe('mapSession', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    (globalThis as any).fetch = fetchMock;
    mockCurrentUser = { getIdToken: async () => 'id-token' };
  });

  test('only trusts the published map', () => {
    expect(isRouteMapUrl('https://rutawater-mapa.web.app')).toBe(true);
    expect(isRouteMapUrl('https://rutawater-mapa.web.app/#x')).toBe(true);
    expect(isRouteMapUrl('http://rutawater-mapa.web.app/')).toBe(false);
    expect(isRouteMapUrl('https://rutawater-mapa.web.app.evil.test/')).toBe(false);
    expect(isRouteMapUrl('https://rutawater-mapa.web.app@evil.test/')).toBe(false);
  });

  test('exchanges the current session for a map token', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ status: 'ok', token: 'custom' }) });
    expect(await fetchMapToken()).toBe('custom');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer id-token');
  });

  test('returns null without a session, on rejection or without connection', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ status: 'error' }) });
    expect(await fetchMapToken()).toBeNull();
    fetchMock.mockRejectedValue(new Error('offline'));
    expect(await fetchMapToken()).toBeNull();
    mockCurrentUser = null;
    expect(await fetchMapToken()).toBeNull();
  });
});
