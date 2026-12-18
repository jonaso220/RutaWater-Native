import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Coordinates } from '../../src/utils/geo';

// Hora estimada de pasada (Jonathan, 14/12/2026): manejo por calles entre las
// paradas que faltan antes del cliente (OpenRouteService, perfil de auto) más
// unos minutos de atención en cada una. Reemplaza «20 clientes por hora», que
// no veía los días con mucha ruta entre zonas (el jueves).
//
// Medido contra la hora real de cada Listo de diez repartos (1 al 12/12/2026):
// «20 por hora» erraba 64 min en promedio; calles + 3 min por parada, 24 min
// (mediana 17), sin sesgo. Por eso la respuesta sigue siendo una franja, ahora
// de una hora.

/** Minutos de atención en cada parada. */
export const SERVICE_MINUTES = 3;
/** Hora a la que llega al primer cliente cuando el reparto todavía no empezó. */
export const START_MINUTES = 7 * 60 + 50;
/**
 * Hora de inicio que Jonathan carga en el Mapa del reparto (14/12/2026):
 * `settings/<cuenta>.mapStart` = { times: { Martes: '08:15' }, from: 'first' |
 * 'base', depot: { lat, lng } }. Una hora por día de semana; es la del primer
 * cliente o, con `from: 'base'` y la base fijada, la de salida de la base (y
 * entonces se suma el manejo hasta el primer cliente).
 */
export const MAP_START_FIELD = 'mapStart';

export interface PlannedStart {
  minutes: number;
  /** La base, si la hora es la de salida de la base; null si es la del primer cliente. */
  point: Coordinates | null;
  /** La hora salió del mapa para ese día (si no, es la de fábrica, 7:50). */
  fromMap: boolean;
}

export const plannedStart = (mapStart: unknown, weekday: string): PlannedStart => {
  const value = (mapStart && typeof mapStart === 'object' ? mapStart : {}) as Record<string, any>;
  const text = value.times && typeof value.times === 'object' ? value.times[weekday] : undefined;
  const match = typeof text === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  const depot = value.depot;
  const hasDepot = !!depot && Number.isFinite(depot.lat) && Number.isFinite(depot.lng)
    && Math.abs(depot.lat) <= 90 && Math.abs(depot.lng) <= 180;
  return {
    minutes: match ? Number(match[1]) * 60 + Number(match[2]) : START_MINUTES,
    point: value.from === 'base' && hasDepot ? { lat: depot.lat, lng: depot.lng } : null,
    fromMap: !!match,
  };
};

/**
 * Hora a la que Jonathan tiene que llegar a un cliente ese día de semana, si
 * la marcó en el mapa (`mapStart.arriveBy.<día>.<ficha>` = '10:00'); null si no.
 */
export const requestedArrival = (mapStart: unknown, weekday: string, clientId: string): number | null => {
  const value = (mapStart && typeof mapStart === 'object' ? mapStart : {}) as Record<string, any>;
  const text = value.arriveBy?.[weekday]?.[clientId];
  const match = typeof text === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/**
 * Hasta qué hora puede llegar, si lo que marcó en el mapa es una franja
 * («entre las 9 y las 10», 18/12/2026): el desde va en `arriveBy` y el hasta en
 * `mapStart.arriveUntil.<día>.<ficha>`. null si es una hora exacta o no hay.
 */
export const requestedUntil = (mapStart: unknown, weekday: string, clientId: string): number | null => {
  const from = requestedArrival(mapStart, weekday, clientId);
  const value = (mapStart && typeof mapStart === 'object' ? mapStart : {}) as Record<string, any>;
  const text = value.arriveUntil?.[weekday]?.[clientId];
  const match = typeof text === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  const until = match ? Number(match[1]) * 60 + Number(match[2]) : null;
  return from !== null && until !== null && until > from ? until : null;
};

/**
 * Con hora pedida, al cliente se le contesta alrededor de esa hora (es a la
 * que Jonathan se comprometió) y no de la que sale del recorrido; la del
 * recorrido queda en llegada_estimada y la diferencia en desvio_minutos.
 * Con una franja pedida (`until`) se le contesta esa franja tal cual, y
 * desvio_minutos es cuánto queda afuera la llegada del recorrido (0 adentro).
 * Hoy la franja no empieza antes de la media hora en curso.
 */
export const withRequestedArrival = (
  estimate: EtaResult, requested: number, nowMinutes: number | null, until: number | null = null,
) => {
  const [hours, mins] = estimate.llegada_estimada.split(':').map(Number);
  const eta = hours * 60 + mins;
  let window = arrivalWindow(requested, nowMinutes);
  if (until !== null) {
    const from = nowMinutes === null ? requested : Math.max(requested, Math.floor(nowMinutes / 30) * 30);
    window = { from, to: Math.max(until, from + 30) };
  }
  return {
    ...estimate,
    hora_pedida: clock(requested),
    ...(until !== null ? { hora_pedida_hasta: clock(until) } : {}),
    desvio_minutos: until === null ? eta - requested : eta < requested ? eta - requested : eta > until ? eta - until : 0,
    franja: { desde: clock(window.from), hasta: clock(window.to) },
    texto: `Calculamos pasar entre ${spoken(window.from)} y ${spoken(window.to)}, más o menos`,
  };
};

/** El plan gratis acepta hasta 50 puntos por pedido. */
const MAX_WAYPOINTS = 50;
const URL_DIRECTIONS = 'https://api.heigit.org/openrouteservice/v2/directions/driving-car/json';
// Sin servicio de calles: línea recta con un rodeo típico de ciudad, a 30 km/h.
const DETOUR = 1.35;
const FALLBACK_KMH = 30;

const env = (name: string): string => (process.env[name] || '').trim();
const keyFile = () => env('RUTAWATER_ORS_KEY_FILE') || join(homedir(), '.rutawater-mcp', 'ors.key');

/** Clave de OpenRouteService: RUTAWATER_ORS_KEY o ~/.rutawater-mcp/ors.key. Vacía si no hay. */
export const orsKey = (): string => {
  if (env('RUTAWATER_ORS_KEY')) return env('RUTAWATER_ORS_KEY');
  try {
    return existsSync(keyFile()) ? readFileSync(keyFile(), 'utf8').trim() : '';
  } catch {
    return '';
  }
};

export interface Leg { seconds: number; meters: number }

const haversineMeters = (a: Coordinates, b: Coordinates): number => {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
};

export const straightLeg = (a: Coordinates, b: Coordinates): Leg => {
  const meters = haversineMeters(a, b) * DETOUR;
  return { meters, seconds: meters / (FALLBACK_KMH / 3.6) };
};

const samePlace = (a: Coordinates, b: Coordinates): boolean =>
  a.lat.toFixed(5) === b.lat.toFixed(5) && a.lng.toFixed(5) === b.lng.toFixed(5);

const fetchLegs = async (points: Coordinates[], key: string, fetchImpl: typeof fetch): Promise<Leg[]> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchImpl(URL_DIRECTIONS, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      // Cada parada se engancha a la calle más cercana. Los tramos (segments)
      // solo vienen con instructions: true; el dibujo del camino no hace falta.
      body: JSON.stringify({
        coordinates: points.map((p) => [p.lng, p.lat]),
        radiuses: points.map(() => -1),
        instructions: true,
        geometry: false,
        preference: 'recommended',
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`OpenRouteService respondió ${response.status}`);
    const data: any = await response.json();
    const segments: any[] = data?.routes?.[0]?.segments ?? [];
    if (segments.length !== points.length - 1) throw new Error('OpenRouteService no devolvió todos los tramos');
    return segments.map((segment) => ({ seconds: Number(segment.duration) || 0, meters: Number(segment.distance) || 0 }));
  } finally {
    clearTimeout(timer);
  }
};

export interface DrivingResult {
  /** Un tramo por cada par de puntos consecutivos. */
  legs: Leg[];
  /** Cómo se calculó: todo por calles, todo en línea recta o parte y parte. */
  method: 'calles' | 'linea_recta' | 'mixto';
  /** Por qué no se usó el servicio de calles, si pasó. */
  problem?: string;
}

/**
 * Tiempo y distancia de manejo entre puntos consecutivos. Con más de 50 puntos
 * se pide en tandas que comparten el punto del corte. La tanda que falle (o
 * todo, si no hay clave) se calcula en línea recta y queda dicho en `method`.
 */
export const drivingLegs = async (
  points: Coordinates[], key: string = orsKey(), fetchImpl: typeof fetch = fetch,
): Promise<DrivingResult> => {
  if (points.length < 2) return { legs: [], method: 'calles' };
  // Paradas seguidas en el mismo lugar: tramo de 0 y el servicio no las recibe repetidas.
  const kept: number[] = [];
  points.forEach((point, i) => { if (i === 0 || !samePlace(point, points[i - 1])) kept.push(i); });
  const straight = (from: number, to: number) => straightLeg(points[kept[from]], points[kept[to]]);
  const keptLegs: Leg[] = [];
  let byStreet = 0;
  let problem: string | undefined;
  if (!key) problem = 'falta la clave de OpenRouteService';
  for (let start = 0; start < kept.length - 1; start += MAX_WAYPOINTS - 1) {
    const end = Math.min(start + MAX_WAYPOINTS - 1, kept.length - 1);
    let part: Leg[] | null = null;
    if (key) {
      try {
        part = await fetchLegs(kept.slice(start, end + 1).map((i) => points[i]), key, fetchImpl);
        byStreet += part.length;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
    }
    for (let i = start; i < end; i += 1) keptLegs.push(part ? part[i - start] : straight(i, i + 1));
  }
  const legs: Leg[] = [];
  let next = 0;
  for (let i = 1; i < points.length; i += 1) {
    legs.push(kept[next + 1] === i ? keptLegs[next++] : { seconds: 0, meters: 0 });
  }
  const method = byStreet === keptLegs.length ? 'calles' : byStreet ? 'mixto' : 'linea_recta';
  return { legs, method, ...(method === 'calles' ? {} : { problem }) };
};

export interface EtaStop { id: string; name: string; point: Coordinates | null }

export interface EtaStart {
  /** Minutos desde las 0:00 a los que el camión está en `point` (o llega a la primera parada). */
  minutes: number;
  /** Dónde está: el último cliente con Listo. Null: arranca en la primera parada pendiente. */
  point: Coordinates | null;
  /** Minutos desde las 0:00 de ahora, si la fecha es hoy: nadie llega antes de ahora. */
  nowMinutes: number | null;
}

export interface EtaResult {
  paradas_antes: number;
  minutos_manejo: number;
  km_manejo: number;
  minutos_atencion: number;
  llegada_estimada: string;
  franja: { desde: string; hasta: string };
  texto: string;
  calculo: DrivingResult['method'];
  problema_calles?: string;
  sin_coordenadas: Array<{ id: string; nombre: string }>;
}

const clock = (minutes: number): string => {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/** «10:30» → «las 10:30», «12:00» → «las 12», «13:00» → «las 13» (24 h, como el resto de los mensajes). */
const spoken = (minutes: number): string => {
  const [hours, mins] = clock(minutes).split(':').map(Number);
  return `${hours === 1 ? 'la' : 'las'} ${hours}${mins ? `:${String(mins).padStart(2, '0')}` : ''}`;
};

/**
 * Franja de una hora (Jonathan, 14/12/2026; antes 1 h 30): la llegada
 * estimada redondeada a media hora, media hora antes y media hora después
 * («pasamos a las 9» → entre 8:30 y 9:30). Hoy no empieza antes de la media
 * hora en curso.
 */
export const arrivalWindow = (eta: number, nowMinutes: number | null): { from: number; to: number } => {
  const centre = Math.round(eta / 30) * 30;
  const from = nowMinutes === null ? centre - 30 : Math.max(centre - 30, Math.floor(nowMinutes / 30) * 30);
  return { from, to: from + 60 };
};

/**
 * Llegada estimada a `targetId` recorriendo `stops` (las paradas pendientes de
 * la fecha, en el orden del reparto). Una parada sin coordenadas se toma como
 * si estuviera en el lugar de la anterior: suma su atención pero no su manejo.
 */
export const estimateArrival = async (
  stops: EtaStop[], targetId: string, start: EtaStart,
  options: { key?: string; fetchImpl?: typeof fetch } = {},
): Promise<EtaResult> => {
  const index = stops.findIndex((stop) => stop.id === targetId);
  if (index === -1) throw new Error('El cliente no está entre las visitas pendientes de esa fecha.');
  const route = stops.slice(0, index + 1);
  const missing = route.filter((stop) => !stop.point).map((stop) => ({ id: stop.id, nombre: stop.name }));
  const points: Coordinates[] = [];
  if (start.point) points.push(start.point);
  route.forEach((stop) => { if (stop.point) points.push(stop.point); });
  const driving = await drivingLegs(points, options.key ?? orsKey(), options.fetchImpl ?? fetch);
  const driveSeconds = driving.legs.reduce((sum, leg) => sum + leg.seconds, 0);
  const meters = driving.legs.reduce((sum, leg) => sum + leg.meters, 0);
  const service = index * SERVICE_MINUTES;
  let eta = start.minutes + driveSeconds / 60 + service;
  if (start.nowMinutes !== null) {
    // Si por la cuenta ya tendría que haber llegado a la primera pendiente y
    // todavía no la marcó, viene atrasado: todo se corre desde ahora.
    const firstLeg = start.point && route[0].point ? driving.legs[0].seconds / 60 : 0;
    const delay = start.nowMinutes - (start.minutes + firstLeg);
    if (delay > 0) eta += delay;
  }
  const window = arrivalWindow(eta, start.nowMinutes);
  return {
    paradas_antes: index,
    minutos_manejo: Math.round(driveSeconds / 60),
    km_manejo: Math.round(meters / 100) / 10,
    minutos_atencion: service,
    llegada_estimada: clock(eta),
    franja: { desde: clock(window.from), hasta: clock(window.to) },
    texto: `Calculamos pasar entre ${spoken(window.from)} y ${spoken(window.to)}, más o menos`,
    calculo: driving.method,
    ...(driving.problem ? { problema_calles: driving.problem } : {}),
    sin_coordenadas: missing,
  };
};
