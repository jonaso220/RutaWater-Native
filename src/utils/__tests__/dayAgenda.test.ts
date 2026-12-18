import {
  broadcastRecipients, clientsDueOn, isClientDueOn, numericProducts, planDayCopy,
} from '../dayAgenda';
import { Client } from '../../types';

// Viernes 2026-12-18 10:00 hora local.
const FAKE_NOW = new Date(2026, 11, 18, 10, 0, 0, 0);

beforeEach(() => {
  jest.useFakeTimers({ now: FAKE_NOW.getTime() });
});

afterEach(() => {
  jest.useRealTimers();
});

const makeClient = (over: Partial<Client> = {}): Client =>
  ({
    id: 'c1',
    name: 'Test',
    phone: '099123456',
    freq: 'weekly',
    visitDay: 'Viernes',
    visitDays: ['Viernes'],
    specificDate: '',
    lastVisited: null,
    ...over,
  } as Client);

describe('isClientDueOn', () => {
  test('semanal: toca hoy y todos los viernes siguientes', () => {
    const c = makeClient();
    expect(isClientDueOn(c, '2026-12-18')).toBe(true);
    expect(isClientDueOn(c, '2026-12-25')).toBe(true);
    expect(isClientDueOn(c, '2027-01-01')).toBe(true);
  });

  test('no toca un día de semana que no es el suyo', () => {
    expect(isClientDueOn(makeClient(), '2026-12-21')).toBe(false);
  });

  test('quincenal ya entregado hoy: toca el 1/1 y no el 25/12', () => {
    const c = makeClient({
      freq: 'biweekly',
      lastVisited: new Date(2026, 11, 18, 9, 0) as any,
      doneFor: '2026-12-18',
    });
    expect(isClientDueOn(c, '2026-12-25')).toBe(false);
    expect(isClientDueOn(c, '2027-01-01')).toBe(true);
    expect(isClientDueOn(c, '2027-01-15')).toBe(true);
  });

  test('semanal ya entregado hoy: toca el 25/12', () => {
    const c = makeClient({
      lastVisited: new Date(2026, 11, 18, 9, 0) as any,
      doneFor: '2026-12-18',
    });
    expect(isClientDueOn(c, '2026-12-18')).toBe(false);
    expect(isClientDueOn(c, '2026-12-25')).toBe(true);
  });

  test('pedido de una vez: solo su fecha', () => {
    const c = makeClient({ freq: 'once', specificDate: '2026-12-25' });
    expect(isClientDueOn(c, '2026-12-25')).toBe(true);
    expect(isClientDueOn(c, '2027-01-01')).toBe(false);
  });

  test('varios días de visita: cada día por separado', () => {
    const c = makeClient({ visitDay: 'Lunes', visitDays: ['Lunes', 'Viernes'] });
    expect(isClientDueOn(c, '2026-12-25')).toBe(true);
    expect(isClientDueOn(c, '2026-12-21')).toBe(true);
    expect(isClientDueOn(c, '2026-12-22')).toBe(false);
  });

  test('notas, directorio y completados no cuentan', () => {
    expect(isClientDueOn(makeClient({ isNote: true }), '2026-12-25')).toBe(false);
    expect(isClientDueOn(makeClient({ freq: 'on_demand' }), '2026-12-25')).toBe(false);
    expect(isClientDueOn(makeClient({ isCompleted: true }), '2026-12-25')).toBe(false);
  });

  test('fecha de inicio futura: no toca antes', () => {
    const c = makeClient({ specificDate: '2027-01-01' });
    expect(isClientDueOn(c, '2026-12-25')).toBe(false);
    expect(isClientDueOn(c, '2027-01-01')).toBe(true);
  });
});

describe('isClientDueOn — otros ritmos', () => {
  test('mensual: cada 4 semanas desde su próxima visita', () => {
    const c = makeClient({ freq: 'monthly' });
    expect(isClientDueOn(c, '2026-12-18')).toBe(true);
    expect(isClientDueOn(c, '2026-12-25')).toBe(false);
    expect(isClientDueOn(c, '2027-01-15')).toBe(true);
  });

  test('cliente de jueves sin entregas: toca el jueves que viene, no mañana', () => {
    const c = makeClient({ visitDay: 'Jueves', visitDays: ['Jueves'] });
    expect(isClientDueOn(c, '2026-12-24')).toBe(true);
    expect(isClientDueOn(c, '2026-12-19')).toBe(false);
  });

  test('pedido de una vez vencido: sigue en hoy si es su día de semana', () => {
    const c = makeClient({ freq: 'once', specificDate: '2026-12-11' });
    expect(isClientDueOn(c, '2026-12-18')).toBe(true);
    expect(isClientDueOn(c, '2026-12-25')).toBe(false);
    const thursday = makeClient({ freq: 'once', specificDate: '2026-12-17', visitDay: 'Jueves', visitDays: ['Jueves'] });
    expect(isClientDueOn(thursday, '2026-12-18')).toBe(false);
  });

  test('fecha mal escrita: nadie', () => {
    expect(isClientDueOn(makeClient(), '')).toBe(false);
    expect(isClientDueOn(makeClient(), '25/12/2026')).toBe(false);
  });
});

describe('planDayCopy', () => {
  const a = makeClient({ id: 'a', name: 'A' });
  const b = makeClient({ id: 'b', name: 'B' });

  test('copia a todos en el orden recibido', () => {
    const plan = planDayCopy([a, b], [a, b], '2026-12-28');
    expect(plan.toCopy.map((c) => c.id)).toEqual(['a', 'b']);
    expect(plan.alreadyThere).toEqual([]);
  });

  test('saltea a quien ya tiene un pedido de una vez en el destino', () => {
    const extra = makeClient({
      id: 'x', customerId: 'a', freq: 'once', specificDate: '2026-12-28', visitDay: 'Lunes', visitDays: ['Lunes'],
    });
    const plan = planDayCopy([a, b], [a, b, extra], '2026-12-28');
    expect(plan.toCopy.map((c) => c.id)).toEqual(['b']);
    expect(plan.alreadyThere.map((c) => c.id)).toEqual(['a']);
  });

  test('dos fichas del mismo cliente en el día: una sola copia', () => {
    const once = makeClient({ id: 'a2', customerId: 'a', freq: 'once', specificDate: '2026-12-25' });
    const plan = planDayCopy([a, once, b], [a, once, b], '2026-12-28');
    expect(plan.toCopy.map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('clientsDueOn / broadcastRecipients', () => {
  test('filtra la lista del día y agrupa por teléfono', () => {
    const a = makeClient({ id: 'a', phone: '099 111 222' });
    const same = makeClient({ id: 'b', phone: '099111222' });
    const noPhone = makeClient({ id: 'c', phone: '' });
    const other = makeClient({ id: 'd', freq: 'once', specificDate: '2027-01-01' });
    const due = clientsDueOn([a, same, noPhone, other], '2026-12-25');
    expect(due.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    const { recipients, withoutPhone } = broadcastRecipients(due);
    expect(recipients.map((c) => c.id)).toEqual(['a']);
    expect(withoutPhone.map((c) => c.id)).toEqual(['c']);
  });
});

describe('numericProducts', () => {
  test('deja solo cantidades positivas como número', () => {
    expect(numericProducts({ b20: '2', soda: 0, x: '', y: 3 })).toEqual({ b20: 2, y: 3 });
  });
});
