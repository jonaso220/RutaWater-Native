// Feriados y repartos especiales: a quién le llega el mensaje, qué visitas se corren y cómo se ordena el reparto que los reemplaza.
import type { Client } from '../../src/types';
import { withDefaults } from '../../src/utils/clientDefaults';
import { buildNoticeList, NoticeRules, Progress, SpecialDate } from '../src/noticeList';
import { holidayMoves, noticePlan, specialOrder } from '../src/specialDates';
import { addDays, todayKey, weekdayOf } from '../src/views';

const FRIDAY = [0, 1, 2, 3, 4, 5, 6].map((days) => addDays(todayKey(), days)).find((date) => weekdayOf(date) === 'Viernes')!;
const MONDAY = addDays(FRIDAY, 3);
const TEMPLATE = 'Buenas 👋 Mañana andaremos por tu casa 🚛';
const SPECIAL_TEXT = 'Buenas 👋 Mañana lunes andaremos por tu casa 🚛 (feriado)';

const friday = (id: string, order: number, extra: Record<string, unknown> = {}): Client => withDefaults(id, {
  name: `Cliente ${id}`, address: `Calle ${id}`, phone: `09900000${order}`, freq: 'weekly', visitDay: 'Viernes', visitDays: ['Viernes'],
  listOrder: order, listOrders: { Viernes: order }, ...extra,
});
const once = (id: string, of: string, order: number, date = MONDAY): Client => withDefaults(id, {
  name: `Pedido ${id}`, customerId: of, phone: '099111111', freq: 'once', visitDay: 'Lunes', visitDays: ['Lunes'], specificDate: date,
  listOrder: order, listOrders: { Lunes: order },
});
const rules: NoticeRules = {
  excepciones: [
    { clave: 'fuera', nombre: 'fuera', fichas: ['b'], aviso: false, recordatorio: false },
    { clave: 'local', nombre: 'local', fichas: ['c'], aviso: true, recordatorio: true, reemplazo_por_tu_casa: 'por el local' },
    { clave: 'propio', nombre: 'propio', fichas: ['d'], aviso: true, recordatorio: true, texto_propio: 'saludo', texto_propio_dia: 'Viernes' },
  ],
  textos: { recordatorio: 'Recordatorio', propios: { saludo: ['Variante'] } },
};
const special = (extra: Partial<SpecialDate> = {}): SpecialDate => ({
  reparto: MONDAY, dia: 'Viernes', sin_exclusiones: true, con_estrella: true, aviso: SPECIAL_TEXT,
  recordatorio_extra: 'Acordate del feriado', propios: { saludo: 'Hola, mañana lunes pasamos' }, ...extra,
});
const sent = (ids: string[]): Progress => Object.fromEntries(ids.map((id) => [`r|r|${id}`, { status: 'sent', confirmed_at: `${addDays(MONDAY, -1)}T09:10:00-03:00` }]));
const ids = (items: Array<{ cliente_id: string }>) => items.map((item) => item.cliente_id);

describe('aviso de un reparto especial', () => {
  const clients = [friday('a', 1, { isStarred: true }), friday('b', 2), friday('c', 3), friday('d', 4), friday('e', 5), once('oe', 'e', -1)];

  it('a todos los clientes de ese día: con estrella, excluidos y sin frenar; no a quien ya tiene pedido ese día', () => {
    const list = buildNoticeList({ clients, date: MONDAY, kind: 'aviso', rules, template: TEMPLATE, special: special({ todos_los_del_dia: true }) });
    expect(ids(list.mandar)).toEqual(['a', 'b', 'c', 'd']);
    expect(list.mandar.every((item) => item.sin_frenar && !item.plantilla)).toBe(true);
    expect(list.mandar.map((item) => item.texto)).toEqual([
      SPECIAL_TEXT, SPECIAL_TEXT, SPECIAL_TEXT.replace('por tu casa', 'por el local'), 'Hola, mañana lunes pasamos',
    ]);
    expect(list.omitidos).toEqual([expect.objectContaining({ cliente_id: 'e', motivo: 'ya tiene pedido agendado para ese día' })]);
  });

  it('el recordatorio lleva la línea extra y no va a quien confirmó (tiene su pedido) ni a quien tiene estrella', () => {
    const list = buildNoticeList({
      clients, date: MONDAY, kind: 'recordatorio', rules, template: TEMPLATE, firstPass: sent(['a', 'b', 'c', 'd', 'e']), special: special({ todos_los_del_dia: true }),
    });
    expect(ids(list.mandar)).toEqual(['b', 'c', 'd']);
    expect(list.mandar[0]).toEqual(expect.objectContaining({ texto: 'Recordatorio\n\nAcordate del feriado', frenar_si_escribio_desde: `${addDays(MONDAY, -1)} 09:10` }));
    expect(list.mandar[0].plantilla).toBeUndefined();
  });

  it('sin «todos»: solo a los de la agenda de esa fecha, pero también con estrella y excluidos', () => {
    const list = buildNoticeList({ clients, date: FRIDAY, kind: 'aviso', rules, template: TEMPLATE, special: special({ reparto: FRIDAY }) });
    expect(ids(list.mandar)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(list.mandar[0].texto).toBe(SPECIAL_TEXT);
  });

  it('una fecha común no cambia', () => {
    const list = buildNoticeList({ clients, date: FRIDAY, kind: 'aviso', rules, template: TEMPLATE });
    expect(ids(list.mandar)).toEqual(['c', 'd', 'e']);
    expect(list.mandar.map((item) => [item.texto, item.plantilla, item.sin_frenar])).toEqual([
      [TEMPLATE.replace('por tu casa', 'por el local'), 'aviso_manana', undefined], ['Variante', undefined, undefined], [TEMPLATE, 'aviso_manana', undefined],
    ]);
  });
});

describe('holidayMoves', () => {
  it('pasa a la fecha elegida las visitas que caen en un día sin reparto', () => {
    const noRoute = [{ fecha: FRIDAY, dia: 'Viernes', pasar_a: addDays(FRIDAY, 14) }];
    const clients = [
      friday('a', 1), friday('b', 2, { freq: 'on_demand', visitDays: [] }), friday('n', 3, { isNote: true }),
      friday('m', 4, { visitDays: ['Martes', 'Viernes'] }), once('o', 'a', 1, FRIDAY),
      withDefaults('t', { name: 'Martes', freq: 'weekly', visitDay: 'Martes', visitDays: ['Martes'] }),
    ];
    const { moves, skipped } = holidayMoves(clients, noRoute, todayKey());
    expect(moves.map((move) => [move.client.id, move.de, move.a])).toEqual([['a', FRIDAY, addDays(FRIDAY, 14)]]);
    expect(skipped.every((item) => item.client.id === 'm')).toBe(true);
    expect(holidayMoves(clients, [{ fecha: FRIDAY, dia: 'Viernes', pasar_a: todayKey() }], todayKey()).moves).toEqual([]);
  });
});

describe('holidayMoves con la visita ya atrasada', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('el día después del feriado todavía pasa la visita que quedó ahí', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-26T12:00:00-03:00'));
    const noRoute = [{ fecha: '2026-12-25', dia: 'Viernes', pasar_a: '2027-01-08' }, { fecha: '2027-01-01', dia: 'Viernes', pasar_a: '2027-01-08' }];
    const visited = { lastVisited: '2026-12-18T15:00:00.000Z', doneFor: '2026-12-18' };
    const clients = [friday('a', 1, visited), friday('q', 2, { ...visited, freq: 'biweekly' }), friday('ya', 3, { lastVisited: '2026-12-25T15:00:00.000Z', doneFor: '2026-12-25', freq: 'biweekly' })];
    const { moves } = holidayMoves(clients, noRoute, '2026-12-26');
    expect(moves.map((move) => [move.client.id, move.de, move.a])).toEqual([['a', '2026-12-25', '2027-01-08'], ['q', '2027-01-01', '2027-01-08']]);
  });
});

describe('noticePlan: qué se manda cada día de las fiestas', () => {
  const dates = {
    sin_reparto: [{ fecha: '2026-12-25', dia: 'Viernes', pasar_a: '2027-01-08' }, { fecha: '2027-01-01', dia: 'Viernes', pasar_a: '2027-01-08' }],
    especiales: [special({ reparto: '2026-12-18' }), special({ reparto: '2026-12-28', enviar_el: '2026-12-27', todos_los_del_dia: true })],
  };
  const plan = (today: string) => {
    const { date, special: extra, noRoute, sendDay } = noticePlan(today, dates);
    return [date, sendDay ? (noRoute ? 'sin reparto' : extra ? 'especial' : 'común') : 'nada'];
  };

  it('jueves 17: aviso especial del viernes 18; los días comunes siguen igual', () => {
    expect(plan('2026-12-17')).toEqual(['2026-12-18', 'especial']);
    expect(plan('2026-12-18')).toEqual(['2026-12-19', 'común']);
    expect(plan('2026-12-23')).toEqual(['2026-12-24', 'común']);
    expect(plan('2027-01-07')).toEqual(['2027-01-08', 'común']);
  });

  it('jueves 24 y 31: no se manda nada porque el viernes no hay reparto', () => {
    expect(plan('2026-12-24')).toEqual(['2026-12-25', 'sin reparto']);
    expect(plan('2026-12-31')).toEqual(['2027-01-01', 'sin reparto']);
  });

  it('los viernes feriados salen los avisos del sábado; el sábado no sale nada', () => {
    expect(plan('2026-12-25')).toEqual(['2026-12-26', 'común']);
    expect(plan('2027-01-01')).toEqual(['2027-01-02', 'común']);
    expect(plan('2026-12-26')).toEqual(['2026-12-27', 'nada']);
  });

  it('domingo 27: sale el aviso especial del lunes 28, y solo ese domingo', () => {
    expect(plan('2026-12-27')).toEqual(['2026-12-28', 'especial']);
    expect(plan('2026-12-20')).toEqual(['2026-12-21', 'nada']);
    expect(plan('2026-12-28')).toEqual(['2026-12-29', 'común']);
    // Una corrida a mano con --fecha un día que no es el del envío no manda.
    expect(noticePlan('2026-12-26', dates, '2026-12-28').sendDay).toBe(false);
  });
});

describe('specialOrder', () => {
  it('deja lo de siempre como está y al final los pedidos del reparto especial, en el orden del otro día', () => {
    const regular = withDefaults('m1', { name: 'Lunes', freq: 'weekly', visitDay: 'Lunes', visitDays: ['Lunes'], listOrders: { Lunes: 1 } });
    const clients = [friday('a', 1), friday('b', 2), friday('c', 3), regular, once('oc', 'c', -3), once('oa', 'a', -2), once('ox', 'zz', -1), once('viejo', 'b', -4, addDays(MONDAY, 7))];
    const { actual, buscado } = specialOrder(clients, MONDAY, 'Viernes');
    expect(actual.map((client) => client.id)).toEqual(['viejo', 'oc', 'oa', 'ox', 'm1']);
    expect(buscado.map((client) => client.id)).toEqual(['viejo', 'ox', 'm1', 'oa', 'oc']);
  });
});
