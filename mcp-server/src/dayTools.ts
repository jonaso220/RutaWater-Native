import type { Firestore } from 'firebase-admin/firestore';
import type { Client } from '../../src/types';
import { getClientProductsForDay } from '../../src/utils/clientDays';
import { getStableClientId } from '../../src/utils/clientIdentity';
import { normalizePhoneForComparison } from '../../src/utils/helpers';
import type { Account, Route } from './routes';
import {
  agendaFor, CatalogProduct, dayList, isValidIsoDate, quantity, todayKey, weekdayOf, whatsappOf,
} from './views';
import { cycleFallsOn, projectPending, scheduleOnce, WriteError } from './writes';

// Las dos herramientas de Ajustes de la app que trabajan sobre todos los
// clientes de una fecha (Jonathan, 18/12/2026): «Pasar un día a otra fecha»
// (src/components/DayToolsModals.tsx → MoveDayModal) y «Comunicado general»
// (BroadcastModal). La regla de «a quién le toca» es la de src/utils/dayAgenda.ts.

/**
 * Fichas con visita en esa fecha exacta, en el orden del reparto: los pedidos
 * de una vez de ese día y los periódicos cuyo ciclo cae ahí (la próxima visita
 * o una posterior). Sin notas, directorio ni completados. Una visita atrasada
 * que Inicio todavía muestra hoy no cuenta: su fecha es otra.
 */
export const dueOn = (clients: Client[], date: string): Client[] => {
  const pending = clients
    .map((client) => projectPending(client))
    .filter((client): client is Client => !!client && !client.isNote);
  const onDate = new Set(agendaFor(pending, date).filter((entry) => !entry.overdue).map((entry) => entry.client.id));
  return dayList(pending, weekdayOf(date)).filter((client) => onDate.has(client.id) || cycleFallsOn(client, date));
};

/** Una ficha por persona: un cliente con dos fichas ese día se copia una sola vez. */
const onePerPerson = (clients: Client[]): Client[] => {
  const seen = new Set<string>();
  return clients.filter((client) => {
    const id = getStableClientId(client);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const productsOf = (client: Client, day: string, catalog: CatalogProduct[]): Record<string, number> => {
  const own = getClientProductsForDay(client, day) as Record<string, unknown>;
  const result: Record<string, number> = {};
  catalog.forEach(({ id }) => {
    const amount = Math.floor(quantity(own?.[id]));
    if (amount > 0) result[id] = Math.min(amount, 9999);
  });
  return result;
};

export interface CopyDayOptions {
  origen: string; destino: string; copiarProductos: boolean; aplicar: boolean;
  /** Empieza copias nuevas solo durante este tiempo; lo que falta sale en otra llamada. */
  budgetMs?: number;
}

/**
 * «Pasar un día a otra fecha»: a cada cliente de `origen` le agrega un pedido de
 * una vez en `destino` (scheduleOnce, la misma escritura que agendar_una_vez),
 * sin tocar su día habitual. Quien ya tiene visita en `destino` se saltea, así
 * que repetir la llamada no duplica. Cada pedido de una vez entra primero en la
 * lista: se copia del último al primero para que quede el orden del recorrido.
 */
export const copyDay = async (
  db: Firestore, account: Account, route: Route, clients: Client[], catalog: CatalogProduct[], options: CopyDayOptions,
) => {
  const { origen, destino, copiarProductos, aplicar } = options;
  const today = todayKey();
  if (!isValidIsoDate(origen) || !isValidIsoDate(destino)) throw new WriteError('Fechas inválidas: usá aaaa-mm-dd.');
  if (origen === destino) throw new WriteError('El origen y el destino son la misma fecha.');
  if (destino < today) throw new WriteError('La fecha de destino ya pasó.');
  if (!route.writable) throw new WriteError(`El reparto «${route.name}» no admite cambios.`);

  const day = weekdayOf(origen);
  const due = onePerPerson(dueOn(clients, origen));
  const there = new Set(dueOn(clients, destino).map((client) => getStableClientId(client)));
  const already = due.filter((client) => there.has(getStableClientId(client)));
  const toCopy = due.filter((client) => !there.has(getStableClientId(client)));
  const row = (client: Client) => ({ cliente_id: client.id, nombre: client.name });
  const base = {
    reparto: route.name, origen, dia_origen: day, destino, dia_destino: weekdayOf(destino),
    clientes_del_origen: due.length, copiar_productos: copiarProductos,
    ya_tenian_visita_en_destino: already.map(row),
  };
  if (!aplicar) {
    return {
      ...base, aplicado: false, a_copiar: toCopy.map(row),
      seguir: toCopy.length
        ? `Vista previa: no se copió nada. Mostrale a Jonathan cuántos son (${toCopy.length}) y, con su sí, repetí con aplicar=true.`
        : 'No hay nadie para copiar.',
    };
  }

  const started = Date.now();
  const budget = options.budgetMs ?? 45_000;
  const copied: Array<{ cliente_id: string; nombre: string; ficha_id: string }> = [];
  const skipped: Array<{ cliente_id: string; nombre: string }> = [];
  const failed: Array<{ cliente_id: string; nombre: string; motivo: string }> = [];
  let left = 0;
  for (const client of [...toCopy].reverse()) {
    if (Date.now() - started > budget) { left += 1; continue; }
    try {
      const result = await scheduleOnce(
        db, account, catalog, client.id, destino, copiarProductos ? productsOf(client, day, catalog) : {},
      );
      if (result.cambiado) copied.push({ ...row(client), ficha_id: String((result.despues as { ficha_id?: string }).ficha_id || '') });
      else skipped.push(row(client));
    } catch (error) {
      if (!(error instanceof WriteError)) throw error;
      failed.push({ ...row(client), motivo: error.message });
    }
  }
  return {
    ...base, aplicado: true,
    copiados: copied.length, fichas: copied.reverse(),
    ya_tenian_visita_en_destino: [...already.map(row), ...skipped],
    no_copiados: failed,
    faltan: left,
    seguir: left
      ? `Se acabó el tiempo de esta llamada: faltan ${left}. Repetí la misma llamada (no duplica) hasta que «faltan» sea 0.`
      : failed.length ? 'Terminó, con clientes sin copiar: mirá «no_copiados».' : 'Listo: quedaron en el destino en el mismo orden del recorrido, sin estrella ni nota.',
  };
};

export interface BroadcastRecipient { cliente_id: string; nombre: string; telefono: string }

/** Destinatarios del comunicado: un mensaje por teléfono, en el orden del reparto. */
export const broadcastRecipients = (clients: Client[], date: string) => {
  const seen = new Set<string>();
  const recipients: BroadcastRecipient[] = [];
  const withoutPhone: Array<{ cliente_id: string; nombre: string }> = [];
  const due = dueOn(clients, date);
  due.forEach((client) => {
    const phone = whatsappOf(client);
    const key = normalizePhoneForComparison(phone);
    if (!key) { withoutPhone.push({ cliente_id: client.id, nombre: client.name }); return; }
    if (seen.has(key)) return;
    seen.add(key);
    recipients.push({ cliente_id: client.id, nombre: client.name, telefono: phone });
  });
  return { clientes_del_dia: due.length, destinatarios: recipients, sin_telefono: withoutPhone };
};
