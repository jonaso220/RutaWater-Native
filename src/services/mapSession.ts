import auth from '@react-native-firebase/auth';
import { API_ENDPOINTS } from '../config/api';

export const ROUTE_MAP_URL = 'https://rutawater-mapa.web.app/';

const REQUEST_TIMEOUT_MS = 20000;

/** Solo la página del mapa puede pedir la sesión o quedarse dentro de la pantalla. */
export const isRouteMapUrl = (url: string): boolean => {
  const origin = ROUTE_MAP_URL.slice(0, -1);
  return url === origin || url.startsWith(ROUTE_MAP_URL);
};

/** Token para entrar al mapa con la cuenta abierta en la app; null si no se pudo. */
export const fetchMapToken = async (): Promise<string | null> => {
  const user = auth().currentUser;
  if (!user) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(API_ENDPOINTS.mapToken, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({})) as { token?: unknown };
    return response.ok && typeof payload.token === 'string' ? payload.token : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
