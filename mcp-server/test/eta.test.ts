// Hora estimada de pasada: manejo por calles + atención por parada, sin red.
import {
  arrivalWindow, drivingLegs, estimateArrival, plannedStart, requestedArrival, requestedUntil, SERVICE_MINUTES, START_MINUTES, withRequestedArrival,
} from '../src/eta';

const at = (n: number) => ({ lat: -34.8 - n * 0.01, lng: -55.9 });
const stops = [0, 1, 2, 3].map((n) => ({ id: `c${n}`, name: `Cliente ${n}`, point: at(n) }));

// Cada tramo: 10 min y 5 km, salvo que se pida otra cosa.
const streets = (seconds = 600) => (async (_url: string, init: any) => {
  const points = JSON.parse(init.body).coordinates.length;
  return {
    ok: true,
    json: async () => ({ routes: [{ segments: Array.from({ length: points - 1 }, () => ({ duration: seconds, distance: 5000 })) }] }),
  };
}) as unknown as typeof fetch;
const down = (async () => { throw new Error('sin red'); }) as unknown as typeof fetch;

describe('hora estimada de pasada', () => {
  test('antes del reparto: desde el primer cliente, manejo + atención', async () => {
    const result = await estimateArrival(stops, 'c3', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: streets() });
    // 7:50 + 3 tramos de 10 min + 3 paradas de atención.
    expect(result).toMatchObject({
      paradas_antes: 3, minutos_manejo: 30, km_manejo: 15, minutos_atencion: 3 * SERVICE_MINUTES,
      llegada_estimada: '08:29', franja: { desde: '08:00', hasta: '09:00' }, calculo: 'calles', sin_coordenadas: [],
    });
    expect(result.texto).toBe('Calculamos pasar entre las 8 y las 9, más o menos');
  });

  test('el primero del día no suma nada', async () => {
    const result = await estimateArrival(stops, 'c0', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: down });
    expect(result).toMatchObject({ paradas_antes: 0, minutos_manejo: 0, llegada_estimada: '07:50', calculo: 'calles' });
  });

  test('durante el reparto: desde el último Listo, y si viene atrasado, desde ahora', async () => {
    const start = { minutes: 600, point: at(-1), nowMinutes: 605 };
    const onTime = await estimateArrival(stops, 'c1', start, { key: 'k', fetchImpl: streets() });
    // 10:00 + 2 tramos + 1 atención = 10:23.
    expect(onTime.llegada_estimada).toBe('10:23');
    expect(onTime.franja).toEqual({ desde: '10:00', hasta: '11:00' });
    const late = await estimateArrival(stops, 'c1', { ...start, nowMinutes: 640 }, { key: 'k', fetchImpl: streets() });
    // A las 10:40 todavía no marcó la primera (tocaba 10:10): 30 min de atraso.
    expect(late.llegada_estimada).toBe('10:53');
  });

  test('sin servicio de calles calcula en línea recta y lo dice', async () => {
    const result = await estimateArrival(stops, 'c2', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: down });
    expect(result.calculo).toBe('linea_recta');
    expect(result.problema_calles).toBe('sin red');
    expect(result.minutos_manejo).toBeGreaterThan(4);
    const noKey = await estimateArrival(stops, 'c2', { minutes: 470, point: null, nowMinutes: null }, { key: '', fetchImpl: streets() });
    expect(noKey).toMatchObject({ calculo: 'linea_recta', problema_calles: 'falta la clave de OpenRouteService' });
  });

  test('una parada sin coordenadas suma su atención y queda avisada', async () => {
    const holed = stops.map((stop, i) => (i === 1 ? { ...stop, point: null } : stop));
    const result = await estimateArrival(holed, 'c3', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: streets() });
    expect(result).toMatchObject({ paradas_antes: 3, minutos_manejo: 20, minutos_atencion: 9, sin_coordenadas: [{ id: 'c1', nombre: 'Cliente 1' }] });
  });

  test('más de 50 puntos van en tandas; dos paradas en el mismo lugar no manejan', async () => {
    const calls: number[] = [];
    const counting = (async (_url: string, init: any) => {
      const points = JSON.parse(init.body).coordinates.length;
      calls.push(points);
      return { ok: true, json: async () => ({ routes: [{ segments: Array.from({ length: points - 1 }, () => ({ duration: 60, distance: 500 })) }] }) };
    }) as unknown as typeof fetch;
    const many = Array.from({ length: 120 }, (_, n) => at(n));
    many.splice(10, 0, many[10]);
    const { legs, method } = await drivingLegs(many, 'k', counting);
    expect(calls).toEqual([50, 50, 22]);
    expect(legs).toHaveLength(120);
    expect(legs[10]).toEqual({ seconds: 0, meters: 0 });
    expect(legs.reduce((sum, leg) => sum + leg.seconds, 0)).toBe(119 * 60);
    expect(method).toBe('calles');
  });

  test('franja de una hora: media hora antes y media después, sin empezar en el pasado', () => {
    expect(arrivalWindow(9 * 60, null)).toEqual({ from: 510, to: 570 });
    expect(arrivalWindow(11 * 60 + 40, 8 * 60)).toEqual({ from: 660, to: 720 });
    expect(arrivalWindow(10 * 60 + 20, 10 * 60 + 5)).toEqual({ from: 600, to: 660 });
    expect(arrivalWindow(10 * 60 + 12, 10 * 60 + 10)).toEqual({ from: 600, to: 660 });
  });

  test('hora de inicio por día, del mapa: primer cliente o salida de la base', async () => {
    const mapStart = { times: { Martes: '08:15', Jueves: '6:40' }, from: 'base', depot: { lat: -34.79, lng: -55.9 } };
    expect(plannedStart(mapStart, 'Martes')).toEqual({ minutes: 495, point: { lat: -34.79, lng: -55.9 }, fromMap: true });
    // Hora mal escrita o día sin hora: la de fábrica.
    expect(plannedStart(mapStart, 'Jueves')).toMatchObject({ minutes: START_MINUTES, fromMap: false });
    expect(plannedStart(mapStart, 'Lunes')).toMatchObject({ minutes: START_MINUTES, fromMap: false });
    expect(plannedStart({ times: { Martes: '08:15' }, from: 'first', depot: { lat: -34.79, lng: -55.9 } }, 'Martes'))
      .toEqual({ minutes: 495, point: null, fromMap: true });
    expect(plannedStart({ times: { Martes: '08:15' }, from: 'base' }, 'Martes').point).toBeNull();
    expect(plannedStart(undefined, 'Martes')).toEqual({ minutes: START_MINUTES, point: null, fromMap: false });
    // Saliendo de la base a las 8:15: manejo hasta el primero (10 min) y de ahí lo de siempre.
    const planned = plannedStart(mapStart, 'Martes');
    const result = await estimateArrival(stops, 'c1', { minutes: planned.minutes, point: planned.point, nowMinutes: null }, { key: 'k', fetchImpl: streets() });
    expect(result).toMatchObject({ paradas_antes: 1, minutos_manejo: 20, llegada_estimada: '08:38' });
  });

  test('hora pedida en el mapa: la franja va alrededor de esa hora', async () => {
    const mapStart = { arriveBy: { Martes: { c3: '11:00', c1: 'mal' } } };
    expect(requestedArrival(mapStart, 'Martes', 'c3')).toBe(660);
    expect(requestedArrival(mapStart, 'Martes', 'c1')).toBeNull();
    expect(requestedArrival(mapStart, 'Jueves', 'c3')).toBeNull();
    expect(requestedArrival(undefined, 'Martes', 'c3')).toBeNull();
    const byRoute = await estimateArrival(stops, 'c3', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: streets() });
    const result = withRequestedArrival(byRoute, 660, null);
    expect(result).toMatchObject({
      llegada_estimada: '08:29', hora_pedida: '11:00', desvio_minutos: -151,
      franja: { desde: '10:30', hasta: '11:30' }, texto: 'Calculamos pasar entre las 10:30 y las 11:30, más o menos',
    });
  });

  test('franja pedida en el mapa: se contesta esa franja', async () => {
    const mapStart = {
      arriveBy: { Martes: { c3: '09:00', c2: '10:00', c1: '10:00' } },
      arriveUntil: { Martes: { c3: '10:00', c2: '09:00', c0: '12:00' } },
    };
    expect(requestedUntil(mapStart, 'Martes', 'c3')).toBe(600);
    expect(requestedUntil(mapStart, 'Martes', 'c2')).toBeNull(); // hasta anterior al desde
    expect(requestedUntil(mapStart, 'Martes', 'c1')).toBeNull(); // hora exacta
    expect(requestedUntil(mapStart, 'Martes', 'c0')).toBeNull(); // hasta sin desde
    const byRoute = await estimateArrival(stops, 'c3', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: streets() });
    expect(withRequestedArrival(byRoute, 540, null, 600)).toMatchObject({
      llegada_estimada: '08:29', hora_pedida: '09:00', hora_pedida_hasta: '10:00', desvio_minutos: -31,
      franja: { desde: '09:00', hasta: '10:00' }, texto: 'Calculamos pasar entre las 9 y las 10, más o menos',
    });
    // Llegada dentro de la franja: sin desvío. Hoy, ya pasadas las 9:40, la franja arranca a las 9:30.
    expect(withRequestedArrival(byRoute, 480, null, 540).desvio_minutos).toBe(0);
    expect(withRequestedArrival(byRoute, 540, 580, 600).franja).toEqual({ desde: '09:30', hasta: '10:00' });
  });

  test('si el cliente no está entre las pendientes, falla', async () => {
    await expect(estimateArrival(stops, 'otro', { minutes: 470, point: null, nowMinutes: null }, { key: 'k', fetchImpl: streets() }))
      .rejects.toThrow('no está entre las visitas pendientes');
  });
});
