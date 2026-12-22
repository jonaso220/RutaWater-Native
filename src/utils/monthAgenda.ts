// Qué hay en cada día del calendario: visitas, notas y cobros. Funciones puras.

import { Client, Debt, PaymentSchedule } from '../types';
import { weekdayOfDateKey } from './clientAddresses';
import {
  buildClientIdentityIndex, getRelatedRecordStableClientId,
  resolveClientForRelatedRecord, resolveClientForStableId,
} from './clientIdentity';
import { scheduledOn } from './dayAgenda';
import { parseDate } from './helpers';
import {
  comparePaymentStates, getPaymentScheduleState, isValidPaymentSchedule, PaymentScheduleState, toDateKey,
} from './paymentSchedule';

export interface PaymentDue {
  client: Client;
  total: number;
  schedule: PaymentSchedule;
  state: PaymentScheduleState;
}

export interface CalendarDay {
  dateKey: string;
  /**
   * En orden de recorrido. Hoy y después: las que faltan entregar. En un día
   * pasado: solo las que quedaron sin entregar y no figuran ya en «Hoy».
   */
  visits: Client[];
  notes: Client[];
  payments: PaymentDue[];
}

/**
 * Clientes que deben y tienen fecha de cobro, con el próximo período en que
 * pagan. Uno solo por cliente: más allá de ese cobro la deuda ya no se supone.
 */
export const paymentsDue = (clients: Client[], debts: Debt[], now: Date): PaymentDue[] => {
  const index = buildClientIdentityIndex(clients);
  const groups = new Map<string, {
    client: Client; total: number; schedule: PaymentSchedule | null; oldestMs: number;
  }>();
  debts.forEach((debt) => {
    const key = getRelatedRecordStableClientId(debt, index);
    const client = resolveClientForStableId(key, index) || resolveClientForRelatedRecord(debt, index);
    if (!client) return;
    const group = groups.get(key) || { client, total: 0, schedule: null, oldestMs: 0 };
    group.total += Number(debt.amount) || 0;
    if (!group.schedule && isValidPaymentSchedule(client.paymentSchedule)) group.schedule = client.paymentSchedule;
    const createdMs = parseDate(debt.createdAt)?.getTime() || 0;
    if (createdMs && (!group.oldestMs || createdMs < group.oldestMs)) group.oldestMs = createdMs;
    groups.set(key, group);
  });
  return Array.from(groups.values())
    .flatMap(({ client, total, schedule, oldestMs }) => (
      schedule && total > 0
        ? [{ client, total, schedule, state: getPaymentScheduleState(schedule, now, oldestMs ? new Date(oldestMs) : null) }]
        : []
    ))
    .sort((a, b) => comparePaymentStates(a.state, b.state) || b.total - a.total);
};

/** Un cobro vencido cuenta para hoy; el resto, para los días de su período que faltan. */
const isPaymentOn = ({ state }: PaymentDue, dateKey: string, todayKey: string): boolean => {
  if (dateKey < todayKey || !state.window) return false;
  if (state.status === 'overdue') return dateKey === todayKey;
  return toDateKey(state.window.start) <= dateKey && dateKey <= toDateKey(state.window.end);
};

export const buildCalendarDay = (
  dateKey: string,
  todayKey: string,
  // Fichas del día de semana ya ordenadas, como las muestra Inicio.
  getDayClients: (day: string) => Client[],
  payments: PaymentDue[],
): CalendarDay => {
  const isOn = scheduledOn(dateKey, todayKey);
  const isOnToday = scheduledOn(todayKey, todayKey);
  const scheduled = getDayClients(weekdayOfDateKey(dateKey)).filter((client) => (
    isOn(client)
    // Solo un pedido de una vez vencido pasa a «Hoy»: con frecuencia, la visita
    // de hoy es otra, y la que faltó sigue faltando.
    && (dateKey >= todayKey || client.freq !== 'once' || !isOnToday(client))
  ));
  return {
    dateKey,
    visits: scheduled.filter((client) => !client.isNote),
    notes: scheduled.filter((client) => client.isNote),
    payments: payments.filter((payment) => isPaymentOn(payment, dateKey, todayKey)),
  };
};

/** Los días de un mes (`month` de 0 a 11), del primero al último. */
export const buildCalendarMonth = (
  year: number,
  month: number,
  todayKey: string,
  getDayClients: (day: string) => Client[],
  payments: PaymentDue[],
): CalendarDay[] => {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: daysInMonth }, (_, i) => (
    buildCalendarDay(toDateKey(new Date(year, month, i + 1)), todayKey, getDayClients, payments)
  ));
};
