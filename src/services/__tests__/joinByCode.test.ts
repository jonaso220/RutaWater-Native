const mockGetIdToken = jest.fn(async () => 'token');

jest.mock('@react-native-firebase/auth', () => () => ({
  currentUser: { uid: 'guest', getIdToken: mockGetIdToken },
}));
jest.mock('../../config/api', () => ({
  API_ENDPOINTS: { joinProfile: '/join-profile', joinGroup: '/join-group' },
}));
jest.mock('../../lib/crashReporting', () => ({ reportError: jest.fn() }));

import { joinByCode } from '../joinByCode';

const answers: Record<string, { status: number; body?: string }> = {};
const fetchMock = jest.fn(async (url: string) => {
  const answer = answers[url];
  if (!answer) throw new Error('offline');
  return {
    status: answer.status,
    ok: answer.status === 200,
    json: async () => ({ status: answer.body }),
  };
});

const answer = (profile?: [number, string?], group?: [number, string?]) => {
  delete answers['/join-profile'];
  delete answers['/join-group'];
  if (profile) answers['/join-profile'] = { status: profile[0], body: profile[1] };
  if (group) answers['/join-group'] = { status: group[0], body: group[1] };
};

describe('joinByCode', () => {
  beforeEach(() => {
    fetchMock.mockClear();
    (globalThis as { fetch: unknown }).fetch = fetchMock;
  });

  it('joins an additional route without touching the main one', async () => {
    answer([200, 'ok']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'joined', route: 'profile' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tries the main route code when it is not an additional route', async () => {
    answer([200, 'not_found'], [200, 'ok']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'joined', route: 'primary' });
    answer([200, 'not_found'], [200, 'not_found']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'not_found' });
  });

  it('says when the person was already in', async () => {
    answer([200, 'already']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'already', route: 'profile' });
    answer([200, 'not_found'], [200, 'already']);
    await expect(joinByCode('ABC234', true)).resolves.toEqual({ status: 'already', route: 'primary' });
  });

  it('explains each refusal', async () => {
    answer([403, 'error']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'premium_required' });
    answer([200, 'not_found'], [200, 'has_personal_data']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'has_personal_data' });
    answer([200, 'not_found'], [200, 'error']);
    await expect(joinByCode('ABC234', true)).resolves.toEqual({ status: 'in_other_group' });
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'error' });
  });

  it('never asks to leave a group because of a server problem', async () => {
    answer([200, 'not_found'], [429, 'error']);
    await expect(joinByCode('ABC234', true)).resolves.toEqual({ status: 'too_many' });
    answer([200, 'not_found'], [500, 'error']);
    await expect(joinByCode('ABC234', true)).resolves.toEqual({ status: 'error' });
    answer([200, 'not_found'], [401, 'error']);
    await expect(joinByCode('ABC234', true)).resolves.toEqual({ status: 'error' });
  });

  it('does not try the second code when the first request failed', async () => {
    answer([500, 'error'], [200, 'ok']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'error' });
    answer(undefined, [200, 'ok']);
    await expect(joinByCode('ABC234', false)).resolves.toEqual({ status: 'offline' });
  });
});
