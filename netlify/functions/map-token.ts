import type { Config } from '@netlify/functions';
import type { Auth } from 'firebase-admin/auth';
import { verifyFirebaseIdToken } from './_shared/firebaseAuth';
import { EnvironmentReader, getAdminAuth } from './_shared/firebaseAdmin';
import { confirmJoinAuthUser, isInactiveAuthAccountError } from './_shared/joinEndpoint';

// Lo llama solo la app nativa, así que no manda cabeceras CORS: una página web
// no puede usarlo desde el navegador.
const json = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const bearerToken = (request: Request): string => {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') || '');
  return match?.[1] || '';
};

interface MapTokenDependencies {
  readEnvironment: EnvironmentReader;
  verifyToken: (token: string) => Promise<{ sub: string }>;
  getAuth: (readEnvironment: EnvironmentReader) => Auth;
  getAuthUser: (adminAuth: Auth, uid: string) => Promise<void>;
}

/**
 * Token de ingreso para abrir el Mapa del reparto dentro de la app con la
 * cuenta que ya tiene la sesión iniciada. Siempre es para esa misma cuenta.
 */
export const createMapTokenHandler = (dependencies: MapTokenDependencies) =>
  async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return json(405, { status: 'error' });

    let uid: string;
    try {
      uid = (await dependencies.verifyToken(bearerToken(request))).sub;
    } catch {
      return json(401, { status: 'error' });
    }

    try {
      const adminAuth = dependencies.getAuth(dependencies.readEnvironment);
      await dependencies.getAuthUser(adminAuth, uid);
      return json(200, { status: 'ok', token: await adminAuth.createCustomToken(uid) });
    } catch (error) {
      if (isInactiveAuthAccountError(error)) return json(401, { status: 'error' });
      console.error('map-token error:', error instanceof Error ? error.name : 'unknown');
      return json(500, { status: 'error' });
    }
  };

export default createMapTokenHandler({
  readEnvironment: (name) => Netlify.env.get(name) || undefined,
  verifyToken: verifyFirebaseIdToken,
  getAuth: getAdminAuth,
  getAuthUser: confirmJoinAuthUser,
});

export const config: Config = {
  path: '/api/map-token',
};
