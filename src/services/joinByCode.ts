import auth from '@react-native-firebase/auth';
import { API_ENDPOINTS } from '../config/api';
import { reportError } from '../lib/crashReporting';

/**
 * Hay dos clases de código: el de un reparto adicional y el que comparte el
 * reparto principal. Quien lo recibe no tiene por qué saber cuál le pasaron,
 * así que se prueban los dos.
 */
export type JoinResult =
  | { status: 'joined' | 'already'; route: 'profile' | 'primary' }
  | {
    status:
      | 'not_found'
      | 'has_personal_data'
      | 'in_other_group'
      | 'premium_required'
      | 'too_many'
      | 'offline'
      | 'error';
  };

const REQUEST_TIMEOUT_MS = 25_000;

// 'refused': el servidor atendió el pedido y dijo que no. 'error': no lo atendió.
const requestJoin = async (endpoint: string, code: string): Promise<string> => {
  const currentUser = auth().currentUser;
  if (!currentUser) return 'error';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const token = await currentUser.getIdToken();
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code }),
      signal: controller.signal,
    });
    if (response.status === 403) return 'premium_required';
    if (response.status === 429) return 'too_many';
    const payload = await response.json().catch(() => ({})) as { status?: string };
    if (!response.ok || !payload.status) return 'error';
    return payload.status === 'error' ? 'refused' : payload.status;
  } catch (error) {
    reportError(error, 'Error joining by code');
    return 'offline';
  } finally {
    clearTimeout(timeout);
  }
};

export const joinByCode = async (code: string, isInGroup: boolean): Promise<JoinResult> => {
  const profile = await requestJoin(API_ENDPOINTS.joinProfile, code);
  if (profile === 'ok') return { status: 'joined', route: 'profile' };
  if (profile === 'already') return { status: 'already', route: 'profile' };
  if (profile === 'premium_required' || profile === 'too_many' || profile === 'offline') {
    return { status: profile };
  }
  if (profile !== 'not_found') return { status: 'error' };

  const primary = await requestJoin(API_ENDPOINTS.joinGroup, code);
  switch (primary) {
    case 'ok':
      return { status: 'joined', route: 'primary' };
    case 'already':
      return { status: 'already', route: 'primary' };
    case 'not_found':
    case 'has_personal_data':
    case 'premium_required':
    case 'too_many':
    case 'offline':
      return { status: primary };
    case 'refused':
      return { status: isInGroup ? 'in_other_group' : 'error' };
    default:
      return { status: 'error' };
  }
};
