// Quién toca en una fecha concreta y cómo pasar ese día entero a otra fecha.
// Funciones puras: las usan «Pasar un día a otra fecha» y «Comunicado general».

import { Client } from '../types';
import { weekdayOfDateKey } from './clientAddresses';
import { clientVisitDays } from './clientDays';
import {
  getNextVisitDate, intervalWeeksForFreq, normalizePhoneForComparison, toLocalDateString,
} from './helpers';

const DAY_MS = 86400000;

/** Días enteros desde 1970: restar fechas sin horas ni cambios de horario. */
const dayNumberOf = (dateKey: string): number => (
  Date.UTC(Number(dateKey.slice(0, 4)), Number(dateKey.slice(5, 7)) - 1, Number(dateKey.slice(8, 10))) / DAY_MS
);

interface NextVisit {
  todayKey: string;
  dateKey: string; // Vacío si ese día no le toca nunca.
  dayNumber: number;
}

// La próxima visita de cada ficha por día de semana. El calendario pregunta por
// los mismos clientes en cada semana de cada mes, y la cuenta es siempre igual
// mientras no cambien la ficha (que llega como objeto nuevo) ni el día de hoy.
const nextVisitCache = new WeakMap<Client, Record<string, NextVisit>>();

const nextVisitOn = (client: Client, day: string, todayKey: string): NextVisit => {
  let byDay = nextVisitCache.get(client);
  if (!byDay) {
    byDay = {};
    nextVisitCache.set(client, byDay);
  }
  const saved = byDay[day];
  if (saved && saved.todayKey === todayKey) return saved;
  const next = clientVisitDays(client).includes(day) ? getNextVisitDate(client, day) : null;
  const dateKey = next ? toLocalDateString(next) : '';
  byDay[day] = { todayKey, dateKey, dayNumber: dateKey ? dayNumberOf(dateKey) : 0 };
  return byDay[day];
};

/**
 * Si la ficha (cliente o nota) cae en `dateKey` (aaaa-mm-dd): un pedido de una
 * vez con esa fecha, o una frecuencia a la que esa fecha le toca en su ciclo
 * (próxima visita + N ciclos). Lo atrasado cuenta para hoy, igual que en
 * Inicio: es la misma lista que muestra la agenda de ese día.
 */
export const isScheduledOn = (client: Client, dateKey: string): boolean => (
  scheduledOn(dateKey, toLocalDateString(new Date()))(client)
);

/** `isScheduledOn` para preguntar por muchas fichas en la misma fecha. */
export const scheduledOn = (dateKey: string, todayKey: string): ((client: Client) => boolean) => {
  const day = weekdayOfDateKey(dateKey);
  if (!day) return () => false;
  const isToday = dateKey === todayKey;
  const dayNumber = dayNumberOf(dateKey);
  return (client) => {
    if (client.isCompleted || client.freq === 'on_demand') return false;
    if (client.freq === 'once') {
      if (client.specificDate === dateKey) return true;
      // Un pedido de una vez vencido, o sin fecha, sigue pendiente en «Hoy» de
      // su día de semana.
      return isToday && (!client.specificDate || client.specificDate < dateKey) && client.visitDay === day;
    }
    const next = nextVisitOn(client, day, todayKey);
    if (!next.dateKey || next.dateKey > dateKey) return false;
    // Una visita atrasada sigue pendiente y se muestra en «Hoy».
    if (next.dateKey === dateKey || isToday) return true;
    return (dayNumber - next.dayNumber) % (intervalWeeksForFreq(client.freq) * 7) === 0;
  };
};

/** Si el cliente tiene visita agendada en `dateKey`. Las notas no son visitas. */
export const isClientDueOn = (client: Client, dateKey: string): boolean =>
  !client.isNote && isScheduledOn(client, dateKey);

/** De una lista ya ordenada (la del día de semana), los que tocan en la fecha. */
export const clientsDueOn = (dayClients: Client[], dateKey: string): Client[] =>
  dayClients.filter((client) => isClientDueOn(client, dateKey));

const customerKey = (client: Client): string => client.customerId || client.id;

export interface DayCopyPlan {
  // Fichas a copiar como pedido de una vez, en el orden del recorrido.
  toCopy: Client[];
  // Clientes que ya tienen un pedido de una vez en la fecha de destino.
  alreadyThere: Client[];
}

/**
 * Qué copiar al pasar un día a `targetDate`: una copia por cliente (aunque ese
 * día tenga dos fichas) y ninguna para quien ya tiene un pedido de una vez en
 * el destino, así repetir la operación no duplica.
 */
export const planDayCopy = (
  dueClients: Client[], allClients: Client[], targetDate: string,
): DayCopyPlan => {
  const inTarget = new Set(
    allClients
      .filter((c) => !c.isNote && !c.isCompleted && c.freq === 'once' && c.specificDate === targetDate)
      .map(customerKey),
  );
  const seen = new Set<string>();
  const plan: DayCopyPlan = { toCopy: [], alreadyThere: [] };
  dueClients.forEach((client) => {
    const key = customerKey(client);
    if (seen.has(key)) return;
    seen.add(key);
    (inTarget.has(key) ? plan.alreadyThere : plan.toCopy).push(client);
  });
  return plan;
};

export interface BroadcastRecipients {
  // Un destinatario por teléfono: dos fichas del mismo número reciben un mensaje.
  recipients: Client[];
  withoutPhone: Client[];
}

export const broadcastRecipients = (dueClients: Client[]): BroadcastRecipients => {
  const seen = new Set<string>();
  const result: BroadcastRecipients = { recipients: [], withoutPhone: [] };
  dueClients.forEach((client) => {
    const phone = normalizePhoneForComparison(client.phone || '');
    if (!phone) {
      result.withoutPhone.push(client);
      return;
    }
    if (seen.has(phone)) return;
    seen.add(phone);
    result.recipients.push(client);
  });
  return result;
};

/** Cantidades de la tarjeta como números positivos, para un pedido nuevo. */
export const numericProducts = (products: Record<string, string | number>): Record<string, number> => {
  const clean: Record<string, number> = {};
  Object.entries(products || {}).forEach(([key, value]) => {
    const qty = parseInt(String(value), 10);
    if (qty > 0) clean[key] = qty;
  });
  return clean;
};
