import type { Client } from '../../src/types';
import { getNextVisitDate, toLocalDateString } from '../../src/utils/helpers';
import type { NoRouteDate, SpecialDates } from './noticeFiles';
import type { SpecialDate } from './noticeList';
import { addDays, clientDays, dayList, weekdayOf } from './views';

// Feriados (Jonathan, 4/12/2026): un día sin reparto no se saltea a mano ficha
// por ficha. Las visitas que caen ahí pasan solas a la fecha que él eligió, y
// los pedidos de una vez de un reparto especial (el lunes que reemplaza a un
// viernes feriado) se ordenan como la lista de ese día de semana.

export interface HolidayMove { client: Client; de: string; a: string }

/** Fichas con agenda fija cuya próxima visita cae en un día sin reparto. */
export const holidayMoves = (clients: Client[], noRoute: NoRouteDate[], today: string) => {
  const moves: HolidayMove[] = [];
  const skipped: Array<{ client: Client; motivo: string }> = [];
  clients.forEach((client) => {
    if (client.isNote || client.isCompleted || client.freq === 'once' || client.freq === 'on_demand') return;
    const days = clientDays(client);
    // La fecha tal cual, sin llevar las atrasadas a hoy: una visita que quedó en el feriado se pasa igual al día siguiente.
    const lands = (entry: NoRouteDate) => {
      const next = getNextVisitDate(client, entry.dia);
      return !!next && toLocalDateString(next) === entry.fecha;
    };
    const rule = noRoute.find((entry) => entry.pasar_a > today && days.includes(entry.dia) && lands(entry));
    if (!rule) return;
    // Cambiar la fecha de un cliente con varios días le correría también los otros.
    if (days.length > 1) { skipped.push({ client, motivo: `va ${days.join(' y ')}: la fecha se cambia desde la app` }); return; }
    moves.push({ client, de: rule.fecha, a: rule.pasar_a });
  });
  return { moves, skipped };
};

/**
 * Orden que tiene que tener la lista del día de `date`: lo de siempre como
 * está y, al final, los pedidos de una vez de esa fecha de clientes de `like`
 * en el orden de la lista de ese día de semana.
 */
export const specialOrder = (clients: Client[], date: string, like: string): { actual: Client[]; buscado: Client[] } => {
  const list = dayList(clients, weekdayOf(date));
  const reference = new Map<string, number>();
  dayList(clients, like).forEach((client, index) => {
    if (client.freq === 'once') return;
    [client.id, client.customerId].filter(Boolean).forEach((id) => { if (!reference.has(id!)) reference.set(id!, index); });
  });
  const rank = (client: Client): number | undefined => reference.get(client.customerId || '') ?? reference.get(client.id);
  const special = (client: Client) => client.freq === 'once' && !client.isNote && client.specificDate === date && rank(client) !== undefined;
  const ordered = list.filter(special).sort((a, b) => rank(a)! - rank(b)!);
  return { actual: list, buscado: [...list.filter((client) => !special(client)), ...ordered] };
};

export interface NoticePlan { date: string; special?: SpecialDate; noRoute?: NoRouteDate; sendDay: boolean }

/**
 * Qué reparto se avisa `today` y si ese día toca mandar: de lunes a viernes, el
 * de mañana; un reparto especial con `enviar_el`, solo ese día (aunque sea
 * domingo). `noRoute` dice que ese reparto no existe: no se manda nada.
 */
export const noticePlan = (today: string, dates: SpecialDates, forced?: string): NoticePlan => {
  const date = forced || dates.especiales.find((entry) => entry.enviar_el === today)?.reparto || addDays(today, 1);
  const special = dates.especiales.find((entry) => entry.reparto === date);
  const weekday = new Date(`${today}T12:00:00`).getDay();
  const sendDay = special?.enviar_el ? special.enviar_el === today : weekday >= 1 && weekday <= 5 && date === addDays(today, 1);
  return { date, special, noRoute: dates.sin_reparto.find((entry) => entry.fecha === date), sendDay };
};
