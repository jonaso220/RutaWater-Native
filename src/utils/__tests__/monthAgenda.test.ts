import { buildCalendarDay, buildCalendarMonth, paymentsDue } from '../monthAgenda';
import { readDayOrder } from '../clientOrder';
import { Client, Debt } from '../../types';

// Martes 2026-12-22 10:00 hora local.
const NOW = new Date(2026, 11, 22, 10, 0, 0, 0);
const TODAY = '2026-12-22';

beforeEach(() => { jest.useFakeTimers({ now: NOW.getTime() }); });
afterEach(() => { jest.useRealTimers(); });

const makeClient = (over: Partial<Client> = {}): Client => ({
  id: 'c1', name: 'Test', phone: '099123456', freq: 'weekly', visitDay: 'Martes', visitDays: ['Martes'],
  specificDate: '', lastVisited: null, products: {}, ...over,
} as Client);

const makeDebt = (over: Partial<Debt> = {}): Debt => ({
  id: 'd1', clientId: 'c1', clientName: 'Test', amount: 500, createdAt: new Date(2026, 11, 1) as any, userId: 'u', ...over,
} as Debt);

/** La lista de Inicio de ese día de semana. */
const dayClients = (clients: Client[]) => (day: string) => clients
  .filter((c) => c.freq !== 'on_demand' && !c.isCompleted && (c.visitDays.includes(day) || c.visitDay === day))
  .sort((a, b) => readDayOrder(a, day) - readDayOrder(b, day));

const countsOf = (clients: Client[], year: number, month: number): Record<number, number> => {
  const counts: Record<number, number> = {};
  buildCalendarMonth(year, month, TODAY, dayClients(clients), []).forEach((day) => {
    if (day.visits.length) counts[Number(day.dateKey.slice(8))] = day.visits.length;
  });
  return counts;
};

describe('buildCalendarMonth', () => {
  test('trae todos los días del mes', () => {
    expect(buildCalendarMonth(2027, 1, TODAY, () => [], [])).toHaveLength(28);
    expect(buildCalendarMonth(2028, 1, TODAY, () => [], [])).toHaveLength(29);
    const december = buildCalendarMonth(2026, 11, TODAY, () => [], []);
    expect([december[0].dateKey, december[30].dateKey]).toEqual(['2026-12-01', '2026-12-31']);
  });

  test('semanal: todos los martes desde hoy, sin llenar los días pasados', () => {
    expect(countsOf([makeClient()], 2026, 11)).toEqual({ 22: 1, 29: 1 });
    expect(countsOf([makeClient()], 2027, 0)).toEqual({ 5: 1, 12: 1, 19: 1, 26: 1 });
  });

  test('cada 2, 3 y 4 semanas: respeta el ciclo al cambiar de mes y de año', () => {
    const done = { lastVisited: NOW as any, doneFor: TODAY };
    expect(countsOf([makeClient({ freq: 'biweekly', ...done })], 2027, 0)).toEqual({ 5: 1, 19: 1 });
    expect(countsOf([makeClient({ freq: 'triweekly', ...done })], 2027, 0)).toEqual({ 12: 1 });
    expect(countsOf([makeClient({ freq: 'monthly', ...done })], 2027, 0)).toEqual({ 19: 1 });
    expect(countsOf([makeClient({ freq: 'monthly', ...done })], 2027, 1)).toEqual({ 16: 1 });
  });

  test('ya entregado hoy: no cuenta hoy y vuelve la semana que viene', () => {
    expect(countsOf([makeClient({ lastVisited: NOW as any, doneFor: TODAY })], 2026, 11)).toEqual({ 29: 1 });
  });

  test('cliente con varios días de visita: cuenta en cada uno', () => {
    expect(countsOf([makeClient({ visitDays: ['Martes', 'Jueves'] })], 2026, 11)).toEqual({ 22: 1, 24: 1, 29: 1, 31: 1 });
  });

  test('pedido de una vez: solo en su fecha', () => {
    const once = makeClient({ freq: 'once', specificDate: '2026-12-30', visitDay: 'Miércoles', visitDays: ['Miércoles'] });
    expect(countsOf([once], 2026, 11)).toEqual({ 30: 1 });
    expect(countsOf([once], 2027, 0)).toEqual({});
  });

  test('pedido de una vez sin fecha: pendiente hoy si es su día, como en Inicio', () => {
    const undated = { freq: 'once' as const, specificDate: '' };
    expect(countsOf([makeClient(undated)], 2026, 11)).toEqual({ 22: 1 });
    expect(countsOf([makeClient({ ...undated, visitDay: 'Jueves', visitDays: ['Jueves'] })], 2026, 11)).toEqual({});
  });

  test('sin día fijo y completados no aparecen', () => {
    expect(countsOf([makeClient({ freq: 'on_demand' }), makeClient({ id: 'c2', isCompleted: true })], 2026, 11)).toEqual({});
  });
});

describe('buildCalendarDay', () => {
  test('lo que quedó sin entregar ayer figura en su día', () => {
    const monday = makeClient({
      visitDay: 'Lunes', visitDays: ['Lunes'], lastVisited: new Date(2026, 11, 14, 9) as any, doneFor: '2026-12-14',
    });
    expect(countsOf([monday], 2026, 11)).toEqual({ 21: 1, 28: 1 });
  });

  test('con varios días, la visita que faltó ayer no se pierde porque hoy toque otra', () => {
    const client = makeClient({
      visitDays: ['Lunes', 'Martes'], visitDay: 'Lunes', lastVisited: new Date(2026, 11, 15, 9) as any, doneFor: '2026-12-15',
    });
    expect(countsOf([client], 2026, 11)).toEqual({ 21: 1, 22: 1, 28: 1, 29: 1 });
  });

  test('un pedido vencido que Inicio ya muestra en «Hoy» no se cuenta dos veces', () => {
    const late = makeClient({ freq: 'once', specificDate: '2026-12-15' });
    expect(countsOf([late], 2026, 11)).toEqual({ 22: 1 });
  });

  test('separa las notas de las visitas y respeta el orden del recorrido', () => {
    const clients = [
      makeClient({ id: 'b', listOrders: { Martes: 2 } }),
      makeClient({ id: 'a', listOrders: { Martes: 1 } }),
      makeClient({ id: 'n', isNote: true, freq: 'once', specificDate: '2026-12-29', listOrders: { Martes: 0 } }),
    ];
    const day = buildCalendarDay('2026-12-29', TODAY, dayClients(clients), []);
    expect(day.visits.map((c) => c.id)).toEqual(['a', 'b']);
    expect(day.notes.map((c) => c.id)).toEqual(['n']);
  });
});

describe('paymentsDue', () => {
  const paymentDays = (clients: Client[], debts: Debt[], year: number, month: number) => {
    const payments = paymentsDue(clients, debts, NOW);
    return buildCalendarMonth(year, month, TODAY, () => [], payments)
      .filter((day) => day.payments.length).map((day) => Number(day.dateKey.slice(8)));
  };

  test('una fecha: solo ese día, sumando todas las deudas', () => {
    const client = makeClient({ paymentSchedule: { kind: 'date', from: '2026-12-28', remind: false } });
    const debts = [makeDebt(), makeDebt({ id: 'd2', amount: 250 })];
    expect(paymentsDue([client], debts, NOW)).toMatchObject([{ total: 750, client: { id: 'c1' } }]);
    expect(paymentDays([client], debts, 2026, 11)).toEqual([28]);
  });

  test('todos los meses: el próximo período y no los siguientes', () => {
    const client = makeClient({ paymentSchedule: { kind: 'monthly', fromDay: 1, toDay: 3, remind: false } });
    const debts = [makeDebt({ createdAt: new Date(2026, 11, 10) as any })];
    expect(paymentDays([client], debts, 2026, 11)).toEqual([]);
    expect(paymentDays([client], debts, 2027, 0)).toEqual([1, 2, 3]);
    expect(paymentDays([client], debts, 2027, 1)).toEqual([]);
  });

  test('período abierto: desde hoy, sin marcar los días que ya pasaron', () => {
    const client = makeClient({ paymentSchedule: { kind: 'monthly', fromDay: 20, toDay: 24, remind: false } });
    expect(paymentDays([client], [makeDebt()], 2026, 11)).toEqual([22, 23, 24]);
  });

  test('vencido: figura hoy', () => {
    const client = makeClient({ paymentSchedule: { kind: 'date', from: '2026-12-18', remind: false } });
    expect(paymentDays([client], [makeDebt()], 2026, 11)).toEqual([22]);
  });

  test('sin deuda o sin fecha de cobro no aparece', () => {
    const dated = makeClient({ paymentSchedule: { kind: 'date', from: '2026-12-28', remind: false } });
    expect(paymentsDue([dated], [], NOW)).toEqual([]);
    expect(paymentsDue([makeClient()], [makeDebt()], NOW)).toEqual([]);
  });
});
