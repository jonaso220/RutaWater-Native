import { FieldValue } from 'firebase-admin/firestore';
import type { DocumentReference, Firestore, QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import type { Client, ClientAddress, PaymentSchedule } from '../../src/types';
import { isValidPaymentSchedule } from '../../src/utils/paymentSchedule';
import { withDefaults } from '../../src/utils/clientDefaults';
import { billingInfoUpdates, isValidClientEmail, sanitizeClientBillingInfo } from '../../src/utils/clientBillingInfo';
import {
  buildClientIdentityIndex, getRelatedClientReference, getRelatedRecordStableClientId, getStableClientId,
} from '../../src/utils/clientIdentity';
import { dataScopeFields } from '../../src/utils/dataScope';
import {
  creditBalance, creditMovementFields, CreditDebtLine, CreditMovementDraft, CreditPlan, creditPlanChangesNothing,
  CREDITS_COLLECTION, isValidCreditAmount, planCreditAdjust, planCreditDeposit, planCreditUse, rawCreditBalance,
} from '../../src/utils/creditMath';
import {
  DELIVERIES_COLLECTION, DeliveryChange, deliveryChangeFor, deliveryDocument, mergeDeliveryChanges,
} from '../../src/utils/deliveryRecords';
import {
  getNextVisitDate, intervalWeeksForFreq, normalizePhoneForComparison, parseDate, sanitizePhone, toLocalDateString,
} from '../../src/utils/helpers';
import { belongsToProfileScope } from '../../src/utils/profileScope';
import { checkFullLoad, recordFullLoad } from './readBudget';
import { loadLabel, scopeQueries } from './store';
import {
  applyVisitCommand, createVisitCommand, newVisitId, undoForCompletedClient, VisitCommand, VisitResult,
} from '../../src/utils/visitCompletion';
import { getDirectoryDeliveryHistoryUpdate, getLastVisitDate } from '../../src/utils/recency';
import { getClientAddresses, locationFields, sanitizeClientAddresses } from '../../src/utils/clientAddresses';
import {
  dayFieldsAfterDaysChange, getClientProductsForDay, isClientStarredOnDay, productsUpdateForDay,
  sanitizeProductsByDay, starUpdateForDay,
} from '../../src/utils/clientDays';
import { normalizeGoogleMapsLink } from '../../src/utils/googleMapsLink';
import { carryOverHousePhotos, sanitizeHousePhotos } from '../../src/utils/housePhotos';
import { getClientPhones, getPrimaryClientPhone, sanitizeClientPhones } from '../../src/utils/clientPhones';
import { findExactClientMatch } from '../../src/utils/clientDuplicates';
import { toExistingClientUpdate } from '../../src/utils/clientWriteData';
import { sanitizeClientData } from '../../netlify/functions/_shared/clientCreationService';
import { Account, Route, routeForRecord } from './routes';
import {
  agendaFor, CatalogProduct, clientDays, dayList, FREQ_LABELS, isValidIsoDate, nextVisit, PositionSuggestion, quantity,
  suggestPosition, todayKey, weekdayOf,
} from './views';
import { moveItemToPosition, planPositionChange, readDayOrder } from '../../src/utils/clientOrder';
import { Coordinates, formatCoordinate, resolveMapsCoordinates } from '../../src/utils/geo';
import type { Propuesta } from '../scripts/direccionDesdeMapa';
import { MapsLinkRead, readMapsLink } from './mapsLink';
import { addressFromMap } from './streets';

export class WriteError extends Error {}

interface Loaded {
  ref: DocumentReference;
  client: Client;
  route: Route;
}

const loadForWrite = async (
  db: Firestore, transaction: Transaction, account: Account, clientId: string,
): Promise<Loaded> => {
  const ref = db.collection('clients').doc(clientId);
  const snap = await transaction.get(ref);
  if (!snap.exists) throw new WriteError(`No existe el cliente ${clientId}.`);
  const client = withDefaults(snap.id, snap.data());
  const route = routeForRecord(account, client);
  if (!route) throw new WriteError('Ese cliente no pertenece a ningún reparto de esta cuenta.');
  if (!route.writable) throw new WriteError(`El reparto «${route.name}» no admite cambios ahora (cuenta o grupo inactivo).`);
  return { ref, client, route };
};

const productMap = (client: Client, day?: string): Record<string, number> => {
  const map: Record<string, number> = {};
  Object.entries(getClientProductsForDay(client, day)).forEach(([id, value]) => {
    const amount = quantity(value);
    if (amount > 0) map[id] = amount;
  });
  return map;
};

/** Día de visita al que apunta el cambio; falla si el cliente no va ese día. */
const visitDayOf = (client: Client, day?: string): string | undefined => {
  if (!day) return undefined;
  const found = WEEK.find((name) => plain(name) === plain(day));
  if (!found) throw new WriteError(`Día desconocido: «${day}». Usá Lunes … Domingo.`);
  if (!clientDays(client).includes(found)) {
    throw new WriteError(`${client.name} no va los ${found} (va ${clientDays(client).join(', ') || 'sin día'}).`);
  }
  return found;
};

export interface ChangeResult {
  cliente_id: string;
  nombre: string;
  reparto: string;
  cambiado: boolean;
  antes: unknown;
  despues: unknown;
  [extra: string]: unknown;
}

const validateProducts = (catalog: CatalogProduct[], changes: Record<string, number>): void => {
  const unknown = Object.keys(changes).filter((id) => !catalog.some((product) => product.id === id));
  if (unknown.length) {
    throw new WriteError(`Productos desconocidos: ${unknown.join(', ')}. Usá ver_productos para los ids.`);
  }
  Object.entries(changes).forEach(([id, amount]) => {
    if (!Number.isInteger(amount) || amount < 0 || amount > 9999) {
      throw new WriteError(`Cantidad inválida para ${id}: ${amount}.`);
    }
  });
};

/**
 * Igual que «Guardar productos» (ClientProductsModal): guarda el mapa completo
 * con cantidades > 0. `changes` modifica solo esos productos (0 lo quita);
 * con `replaceAll` el resultado es exactamente `changes`.
 */
export const setProducts = (
  db: Firestore, account: Account, catalog: CatalogProduct[],
  clientId: string, changes: Record<string, number>, replaceAll: boolean, day?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  validateProducts(catalog, changes);
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  const target = visitDayOf(client, day);
  const ownDays = Object.keys(sanitizeProductsByDay(client.productsByDay)).filter((name) => clientDays(client).includes(name));
  if (!target && clientDays(client).length > 1 && ownDays.length) {
    throw new WriteError(`${client.name} lleva productos distintos según el día (${clientDays(client).join(', ')}): pasá dia para decir cuál cambiar.`);
  }
  const before = productMap(client, target);
  const after: Record<string, number> = replaceAll ? {} : { ...before };
  Object.entries(changes).forEach(([id, amount]) => {
    if (amount > 0) after[id] = amount;
    else delete after[id];
  });
  const changed = JSON.stringify(Object.entries(before).sort()) !== JSON.stringify(Object.entries(after).sort());
  if (changed) transaction.update(ref, productsUpdateForDay(client, target, after));
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed, antes: before, despues: after,
    ...(target && clientDays(client).length > 1 ? { dia: target } : {}),
  };
});

/**
 * Reemplaza la nota de la ficha. Con `expected`, falla si la nota actual ya
 * no es esa (alguien la editó desde la app mientras tanto).
 */
export const setNote = (
  db: Firestore, account: Account, clientId: string, note: string, expected?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (note.length > 2000) throw new WriteError('La nota supera los 2000 caracteres.');
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  const before = client.notes || '';
  if (expected !== undefined && expected !== before) {
    throw new WriteError(`La nota cambió mientras tanto. Nota actual: ${JSON.stringify(before)}`);
  }
  const after = note.trim();
  const changed = after !== before;
  if (changed) transaction.update(ref, { notes: after });
  return { cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed, antes: before, despues: after };
});

/**
 * Datos de facturación de la ficha (RUT, razón social, email), como Editar
 * cliente → Facturación (Jonathan, 29/10/2026: para pasarle a la empresa los
 * datos de un comercio y que le hagan la boleta). Solo cambia lo que se pasa;
 * texto vacío lo borra. El RUT uruguayo tiene 12 dígitos: un número más corto
 * puede ser una cédula, que nunca se guarda.
 */
export const setBilling = (
  db: Firestore, account: Account, clientId: string,
  values: { rut?: string; businessName?: string; email?: string },
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const digits = (values.rut || '').replace(/\D/g, '');
  if (values.rut?.trim() && digits.length !== 12) {
    throw new WriteError(`El RUT tiene que tener 12 dígitos y «${values.rut.trim()}» tiene ${digits.length}. Si es una cédula, no se guarda.`);
  }
  if (values.email !== undefined && !isValidClientEmail(values.email)) throw new WriteError(`Email inválido: «${values.email}».`);
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  const current = sanitizeClientBillingInfo(client);
  const provided = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  const updates = billingInfoUpdates(client, { ...current, ...provided });
  const changed = Object.keys(updates).length > 0;
  if (changed) transaction.update(ref, { ...updates, updatedAt: new Date() });
  const view = (billing: typeof current) => ({ rut: billing.rut, razon_social: billing.businessName, email: billing.email });
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed,
    antes: view(current), despues: view({ ...current, ...updates }),
  };
});

/**
 * Agrega un teléfono a la ficha, como Editar cliente → Teléfonos (Jonathan,
 * 30/10/2026). Los que ya tenía se conservan; con `primary` el nuevo pasa a ser
 * el principal (`phone`, el de WhatsApp y llamadas). Hasta 5, como la app.
 */
export const addPhone = (
  db: Firestore, account: Account, clientId: string, value: string, primary: boolean,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const number = sanitizePhone(value).trim();
  const key = normalizePhoneForComparison(number);
  if (key.length < 8) throw new WriteError(`Teléfono inválido: «${value.trim()}».`);
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
  const before = getClientPhones(client);
  const known = before.some((phone) => normalizePhoneForComparison(phone.number) === key);
  if (!known && before.length >= 5) throw new WriteError('La ficha ya tiene 5 teléfonos, el máximo de la app.');
  const phones = sanitizeClientPhones([
    ...before.map((phone) => ({ ...phone, isPrimary: primary ? false : phone.isPrimary })),
    ...(known ? [] : [{ id: `phone-${Date.now()}`, number, isPrimary: false }]),
  ].map((phone) => (primary && normalizePhoneForComparison(phone.number) === key ? { ...phone, isPrimary: true } : phone)));
  const principal = getPrimaryClientPhone(phones)?.number || '';
  const view = (list: typeof phones) => list.map((phone) => ({ numero: phone.number, principal: phone.isPrimary }));
  const changed = JSON.stringify(view(phones)) !== JSON.stringify(view(before)) || principal !== (client.phone || '').trim();
  if (changed) transaction.update(ref, { phones, phone: principal, updatedAt: new Date() });
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed,
    antes: view(before), despues: view(phones),
  };
});

/**
 * Cambia la dirección y/o la ubicación de Maps de la ficha, como Editar cliente
 * → Ubicación (Jonathan, 30/10/2026). Toca la ubicación activa (la que muestra
 * la tarjeta; las demás guardadas quedan). Las coordenadas salen del link antes
 * de escribir: si no se pueden sacar no escribe nada, para no dejar la ficha
 * fuera del orden del recorrido. Sin link nuevo conserva el mapa anterior.
 * Solo con el link, la dirección se arma con las calles del mapa (calle y
 * esquinas; manzana, solar y descripción de la actual, salvo en una mudanza);
 * si el armado tiene dudas no escribe nada y devuelve la sugerencia.
 */
export const changeAddress = async (
  db: Firestore, account: Account, clientId: string,
  fields: { address?: string; mapsLink?: string; moved?: boolean },
  buildAddress: (point: Coordinates, actual: string) => Promise<Propuesta> = addressFromMap,
): Promise<ChangeResult> => {
  let address = fields.address?.trim();
  if (fields.address !== undefined && !address) throw new WriteError('La dirección no puede quedar vacía.');
  const rawLink = fields.mapsLink?.trim();
  const mapsLink = rawLink ? normalizeGoogleMapsLink(rawLink) : undefined;
  if (rawLink && !mapsLink) throw new WriteError(`No es un link de Google Maps: «${rawLink}».`);
  if (address === undefined && !mapsLink) throw new WriteError('Pasá direccion o link_maps.');
  // Fuera de la transacción: sigue la redirección del link corto (puede tardar unos segundos).
  const read = mapsLink ? await readMapsLink(mapsLink) : null;
  const point = read?.point || null;
  if (mapsLink && !point) {
    const dice = read?.place ? ` El link dice «${read.place}».` : '';
    throw new WriteError(`No se pudieron sacar coordenadas del link (nombra un lugar sin punto marcado o está roto): no se cambió nada.${dice} Pedí un link de un punto marcado en el mapa.`);
  }
  // Dirección armada con el mapa: se lee la actual antes, para manzana, solar y descripción.
  let fromMap: (Propuesta & { base: string }) | null = null;
  if (address === undefined && point) {
    const snap = await db.collection('clients').doc(clientId).get();
    const base = snap.exists ? String(snap.data()?.address || '').trim() : '';
    fromMap = { ...(await buildAddress(point, fields.moved ? '' : base)), base };
    if (!fromMap.dudas.length) address = fromMap.direccion;
  }

  return db.runTransaction(async (transaction) => {
    const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
    if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
    if (fromMap && fromMap.base !== (client.address || '').trim()) throw new WriteError('La dirección cambió mientras se armaba: volvé a intentar.');
    const armado = fromMap ? { direccion_del_mapa: { sugerida: fromMap.direccion, dudas: fromMap.dudas } } : {};
    if (fromMap?.dudas.length) {
      return {
        cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: false,
        antes: { direccion: client.address || '' }, despues: { direccion: client.address || '' }, ...armado,
        aviso: 'La dirección armada con el mapa tiene dudas: no se cambió nada. Confirmala (o corregila) y pasá direccion junto con el link.',
      };
    }
    const saved = getClientAddresses(client);
    const active = Math.max(0, saved.findIndex((entry) => entry.address === (client.address || '').trim()
      && entry.mapsLink === normalizeGoogleMapsLink(client.mapsLink || '')));
    const current = saved[active] || { id: 'primary', type: 'home' as const, address: '', mapsLink: '', lat: '', lng: '' };
    const next = {
      ...current,
      address: address ?? current.address,
      mapsLink: mapsLink ?? current.mapsLink,
      lat: point ? formatCoordinate(point.lat) : current.lat,
      lng: point ? formatCoordinate(point.lng) : current.lng,
    };
    const addresses = sanitizeClientAddresses(saved.length ? saved.map((entry, index) => (index === active ? next : entry)) : [next]);
    const view = (entry: typeof current) => ({
      direccion: entry.address, link_maps: entry.mapsLink, coordenadas: entry.lat && entry.lng ? { lat: entry.lat, lng: entry.lng } : null,
    });
    const stored = {
      address: client.address || '', mapsLink: client.mapsLink || '', lat: String(client.lat || ''), lng: String(client.lng || ''),
    };
    const changed = JSON.stringify(addresses) !== JSON.stringify(saved)
      || JSON.stringify(locationFields(next)) !== JSON.stringify(stored);
    if (changed) transaction.update(ref, { addresses, ...locationFields(next), updatedAt: new Date() });
    return {
      cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed,
      antes: view(current), despues: view(next), ...armado,
      ...(!mapsLink && current.mapsLink && address !== current.address
        ? { aviso: 'El mapa sigue siendo el anterior: si se mudó, pasá también el link nuevo.' } : {}),
    };
  });
};

/**
 * Cambia el nombre de la ficha, como Editar cliente → Nombre (Jonathan,
 * 30/10/2026). Solo esa ficha: las otras de la misma persona quedan como están.
 * Como syncClientNameToRelatedRecords en la app, el nombre pasa también a las
 * deudas, transferencias y movimientos de saldo a favor de esa ficha
 * (clientName queda congelado al crearlos).
 */
export const changeName = (
  db: Firestore, account: Account, clientId: string, name: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const next = name.trim().replace(/\s+/g, ' ');
  if (!next) throw new WriteError('El nombre no puede quedar vacío.');
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente: usá editar_nota_del_dia.');
  const related = (await Promise.all((['debts', 'transfers', CREDITS_COLLECTION] as const)
    .map((collection) => fullScopeRead(db, transaction, account, route, collection))))
    .flat().flatMap((snap) => snap.docs)
    .filter((doc) => belongsToProfileScope(doc.data(), account.uid, route.groupId) && doc.data().clientId === client.id)
    .filter((doc) => doc.data().clientName !== next);
  const before = client.name || '';
  const changed = next !== before.trim() || related.length > 0;
  if (next !== before.trim()) transaction.update(ref, { name: next, updatedAt: new Date() });
  related.forEach((doc) => transaction.update(doc.ref, { clientName: next }));
  return {
    cliente_id: client.id, nombre: next, reparto: route.name, cambiado: changed, antes: before, despues: next,
    ...(related.length ? { deudas_y_transferencias_renombradas: related.length } : {}),
  };
});

/** Fija la estrella (no es un interruptor: repetir la llamada no la apaga). */
export const setStar = (
  db: Firestore, account: Account, clientId: string, value: boolean, day?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  const target = visitDayOf(client, day);
  const days = clientDays(client);
  // Sin día, un cliente con varios días queda con esa estrella en todos.
  const before = target || days.length < 2 ? isClientStarredOnDay(client, target) : days.every((name) => isClientStarredOnDay(client, name));
  const changed = target || days.length < 2 ? before !== value : days.some((name) => isClientStarredOnDay(client, name) !== value);
  if (changed) {
    transaction.update(ref, target || days.length < 2
      ? starUpdateForDay(client, target, value)
      : { isStarred: value, starredByDay: {} });
  }
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed, antes: before, despues: value,
    ...(target && days.length > 1 ? { dia: target } : {}),
  };
});

/**
 * Aplica los comandos pendientes de la ficha más el nuevo, en la misma
 * transacción y con el mismo reductor que la app (commitVisitCommands).
 * Así el resultado es idéntico a tocar el botón y se puede deshacer desde la app.
 */
const applyCommand = async (
  db: Firestore, transaction: Transaction, loaded: Loaded, command: VisitCommand, writerId: string,
): Promise<{ client: Client | null; outcome: VisitResult['outcome'] }> => {
  let client: Client | null = loaded.client;
  const pending = Array.isArray(client.visitCommands) ? client.visitCommands : [];
  const updates: Partial<Client> = {};
  const results: VisitResult[] = [...(client.visitResults || [])];
  const changes: Array<DeliveryChange | null> = [];
  let outcome: VisitResult['outcome'] = 'stale';
  for (const current of [...pending, command]) {
    if (!client) break;
    const result = applyVisitCommand(client, current);
    changes.push(deliveryChangeFor(client, current, result));
    Object.assign(updates, result.updates);
    if (current?.id && current?.actorId) results.push({ id: current.id, actorId: current.actorId, outcome: result.outcome });
    if (current === command) outcome = result.outcome;
    client = result.client;
  }
  // Same delivery record as the app (deliveryRecords); reads before writes.
  const deliveries = client ? await Promise.all(mergeDeliveryChanges(changes).map(async (change) => {
    const ref = db.collection(DELIVERIES_COLLECTION).doc(change.id);
    const stored = await transaction.get(ref);
    return { change, ref, existing: stored.exists ? stored.data() : undefined };
  })) : [];
  if (!client) {
    transaction.delete(loaded.ref);
  } else {
    transaction.update(loaded.ref, {
      ...updates, visitCommands: [], visitResults: results.slice(-20), updatedAt: new Date(),
    });
    const now = new Date();
    deliveries.forEach(({ change, ref, existing }) => {
      const data = deliveryDocument(change, loaded.client, writerId, existing, 'assistant', now);
      if (data) transaction.set(ref, data, { merge: true });
    });
  }
  return { client, outcome };
};

export const projectPending = (client: Client): Client | null => {
  let projected: Client | null = client;
  for (const command of Array.isArray(client.visitCommands) ? client.visitCommands : []) {
    if (!projected) break;
    projected = applyVisitCommand(projected, command).client;
  }
  return projected;
};

/** «Listo» sobre la visita de `date` (yyyy-mm-dd). Rechaza si esa no es la visita pendiente. */
export const markDone = (
  db: Firestore, account: Account, clientId: string, date: string, noDelivery = false,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya fue completada y eliminada (nota de una vez).');
  if (current.freq === 'on_demand') throw new WriteError('El cliente está en el directorio, sin visita agendada.');
  if (current.isCompleted) throw new WriteError('Ese pedido de una vez ya está marcado como Listo.');
  // Una visita atrasada figura en «Hoy» pero conserva su fecha original:
  // se acepta cualquiera de las dos, mientras identifique una sola visita.
  // getNextVisitDate calcula una fecha para cualquier día de semana que se le
  // pase: solo se prueban los días asignados a la ficha, nunca el de `date`.
  const candidates = (current.freq === 'once' ? [undefined] : clientDays(current))
    .map((day) => createVisitCommand(current, account.uid, day, Date.now(), noDelivery))
    .filter((candidate): candidate is VisitCommand => !!candidate);
  const exact = candidates.find((candidate) => candidate.occurrence === date);
  const overdue = date === todayKey()
    ? [...new Map(candidates.filter((candidate) => candidate.occurrence < date)
      .map((candidate) => [candidate.occurrence, candidate])).values()]
    : [];
  const command = exact || (overdue.length === 1 ? overdue[0] : undefined);
  if (!command) {
    const pending = [...new Set(candidates.map((candidate) => candidate.occurrence))].sort();
    throw new WriteError(`Esa fecha no coincide con una visita pendiente (${pending.join(', ') || 'ninguna'}). No se marcó Listo.`);
  }
  const { client, outcome } = await applyCommand(db, transaction, loaded, command, account.uid);
  // «confirmed» is the app's redo of a visit that was undone (the receipt is reactivated).
  if (outcome !== 'applied' && outcome !== 'confirmed') throw new WriteError(`La app no aplicó el Listo (resultado: ${outcome}).`);
  return {
    cliente_id: loaded.client.id, nombre: loaded.client.name, reparto: loaded.route.name, cambiado: true,
    antes: { visita: command.occurrence },
    despues: { proxima_visita: client ? nextVisit(client) : null, ficha_eliminada: !client, entrega: !noDelivery },
  };
});

/** Deshace el último Listo de esta cuenta sobre la ficha (como el botón Deshacer). */
export const undoDone = (
  db: Firestore, account: Account, clientId: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya no existe.');
  const command = undoForCompletedClient(current, account.uid);
  if (!command) throw new WriteError('No hay un Listo de esta cuenta para deshacer en esa ficha.');
  const before = nextVisit(current);
  const { client, outcome } = await applyCommand(db, transaction, loaded, command, account.uid);
  if (outcome !== 'undone') throw new WriteError(`No se pudo deshacer (resultado: ${outcome}).`);
  return {
    cliente_id: loaded.client.id, nombre: loaded.client.name, reparto: loaded.route.name, cambiado: true,
    antes: { proxima_visita: before }, despues: { proxima_visita: client ? nextVisit(client) : null },
  };
});

/**
 * Adelanta la próxima visita de un cliente con frecuencia a una fecha más
 * cercana del MISMO día de semana. Hace lo mismo que cambiar la «fecha de
 * inicio» en Editar cliente (EditClientModal): fija specificDate, reinicia
 * lastVisited/doneFor para que el ciclo arranque en esa fecha y conserva la
 * última entrega real en lastDeliveredAt. No cambia días, frecuencia ni orden.
 */
export const advanceVisit = (
  db: Firestore, account: Account, clientId: string, date: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya no existe.');
  if (current.freq === 'once' || current.freq === 'on_demand') {
    throw new WriteError('Solo se adelantan clientes con frecuencia; un pedido de una vez o de directorio se agenda aparte.');
  }
  if (current.isNote) throw new WriteError('Las notas no se reagendan.');
  if (!clientDays(current).includes(weekdayOf(date))) {
    throw new WriteError(`${date} es ${weekdayOf(date)} y el cliente va ${clientDays(current).join(', ')}: solo se adelanta manteniendo el día.`);
  }
  if (date < todayKey()) throw new WriteError('La fecha ya pasó.');
  const before = nextVisit(current);
  if (!before) throw new WriteError('El cliente no tiene una próxima visita calculada.');
  if (date >= before) throw new WriteError(`La próxima visita ya es ${before}; ${date} no la adelanta.`);
  if (Array.isArray(loaded.client.visitCommands) && loaded.client.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  const lastDelivery = getLastVisitDate(current);
  const updates: Record<string, unknown> = {
    specificDate: date,
    lastVisited: null,
    doneFor: '',
    scheduleRevision: newVisitId(),
    isCompleted: false,
    completedAt: null,
  };
  if (lastDelivery) updates.lastDeliveredAt = lastDelivery;
  const after = nextVisit({ ...current, ...updates } as Client);
  if (after !== date) throw new WriteError(`La app calcularía ${after} en lugar de ${date}; no se cambió nada.`);
  transaction.update(loaded.ref, updates);
  return {
    cliente_id: current.id, nombre: current.name, reparto: loaded.route.name, cambiado: true,
    antes: { proxima_visita: before }, despues: { proxima_visita: after },
  };
});

export const FREQUENCIES: Record<string, Client['freq']> = {
  semanal: 'weekly', weekly: 'weekly',
  quincenal: 'biweekly', biweekly: 'biweekly', 'cada 15 dias': 'biweekly', 'cada 15 días': 'biweekly',
  'cada 3 semanas': 'triweekly', triweekly: 'triweekly', 'cada 20 dias': 'triweekly', 'cada 20 días': 'triweekly',
  mensual: 'monthly', monthly: 'monthly',
};

/**
 * Cambia la frecuencia de un cliente con agenda periódica, igual que Editar
 * cliente (EditClientModal): al cambiar la frecuencia se reinicia
 * lastVisited/doneFor para que la próxima visita se recalcule, se conserva la
 * última entrega real y se renueva scheduleRevision. Con `startDate` (mismo día
 * de semana) fija además desde cuándo corre el ciclo. No cambia días ni orden.
 */
export const changeFrequency = (
  db: Firestore, account: Account, clientId: string, frequency: string, startDate?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const freq = FREQUENCIES[frequency.trim().toLowerCase()];
  if (!freq) throw new WriteError(`Frecuencia desconocida: ${frequency}. Usá semanal, quincenal, cada 3 semanas o mensual.`);
  if (startDate !== undefined && !isValidIsoDate(startDate)) throw new WriteError(`Fecha inválida: ${startDate}. Usá aaaa-mm-dd.`);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya no existe.');
  if (current.isNote) throw new WriteError('Las notas no tienen frecuencia.');
  if (current.freq === 'once' || current.freq === 'on_demand') {
    throw new WriteError('Solo se cambia la frecuencia de clientes que ya tienen agenda periódica; un pedido de una vez o de directorio se agenda desde la app.');
  }
  if (Array.isArray(loaded.client.visitCommands) && loaded.client.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  if (startDate !== undefined) {
    if (!clientDays(current).includes(weekdayOf(startDate))) {
      throw new WriteError(`${startDate} es ${weekdayOf(startDate)} y el cliente va ${clientDays(current).join(', ')}: la fecha de inicio tiene que mantener el día.`);
    }
    if (startDate < todayKey()) throw new WriteError('La fecha de inicio ya pasó.');
  }
  const before = { frecuencia: FREQ_LABELS[current.freq] || current.freq, proxima_visita: nextVisit(current) };
  const freqChanged = freq !== current.freq;
  const dateChanged = startDate !== undefined && startDate !== (current.specificDate || '');
  if (!freqChanged && !dateChanged) {
    return { cliente_id: current.id, nombre: current.name, reparto: loaded.route.name, cambiado: false, antes: before, despues: before };
  }
  const updates: Record<string, unknown> = {
    freq, lastVisited: null, doneFor: '', scheduleRevision: newVisitId(), isCompleted: false, completedAt: null,
  };
  if (dateChanged) updates.specificDate = startDate;
  const lastDelivery = getLastVisitDate(current);
  if (lastDelivery) updates.lastDeliveredAt = lastDelivery;
  const after = { frecuencia: FREQ_LABELS[freq] || freq, proxima_visita: nextVisit({ ...current, ...updates } as Client) };
  transaction.update(loaded.ref, updates);
  return { cliente_id: current.id, nombre: current.name, reparto: loaded.route.name, cambiado: true, antes: before, despues: after };
});

/** Una colección entera del reparto dentro de la transacción; cuenta para el tope diario (cada reintento también). */
export const fullScopeRead = (
  db: Firestore, transaction: Transaction, account: Account, route: Route, collection: string,
) => Promise.all(scopeQueries(db, collection, account.uid, route).map(async (query) => {
  const label = loadLabel(collection, route);
  checkFullLoad(label);
  const snap = await transaction.get(query);
  recordFullLoad(label, snap.size);
  return snap;
}));

/** Todas las fichas del reparto leídas dentro de la transacción (las mismas que clientsRef en la app). */
export const routeClients = async (
  db: Firestore, transaction: Transaction, account: Account, route: Route,
): Promise<Array<{ ref: DocumentReference; client: Client }>> => {
  const snaps = await fullScopeRead(db, transaction, account, route, 'clients');
  return snaps.flatMap((snap) => snap.docs)
    .filter((doc) => belongsToProfileScope(doc.data(), account.uid, route.groupId))
    .map((doc) => ({ ref: doc.ref, client: withDefaults(doc.id, doc.data()) }));
};

const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

/**
 * Si una ficha periódica pasará ese día más adelante en su ciclo (p. ej. un
 * semanal cuya próxima visita es la semana anterior): agendaFor solo mira la
 * próxima visita pendiente.
 */
export const cycleFallsOn = (client: Client, date: string): boolean => {
  if (client.freq === 'once' || client.freq === 'on_demand' || client.isCompleted) return false;
  const day = weekdayOf(date);
  if (!clientDays(client).includes(day)) return false;
  const next = getNextVisitDate(client, day);
  if (!next) return false;
  const from = new Date(`${toLocalDateString(next)}T12:00:00`).getTime();
  const days = Math.round((new Date(`${date}T12:00:00`).getTime() - from) / 86_400_000);
  return days >= 0 && days % (intervalWeeksForFreq(client.freq) * 7) === 0;
};

/**
 * «Directorio → Agendar / + Visita → Una vez» (ScheduleModal +
 * scheduleFromDirectory en modo 'add'), con los mismos datos y las mismas tres
 * salidas que la app:
 * - ficha de directorio (on_demand o «Sin Asignar»): esa misma ficha pasa a
 *   ser la visita de una vez;
 * - cliente que ya está en agenda: reutiliza una ficha on_demand duplicada
 *   (mismo nombre y teléfono) o crea otra con el mismo customerId, sin tocar
 *   la original. La ficha nueva se arma como la función create-client.
 * La visita queda primera en la lista de ese día. Si el cliente (misma
 * identidad estable) ya tiene una visita esa fecha, no agrega otra.
 */
export const scheduleOnce = (
  db: Firestore, account: Account, catalog: CatalogProduct[],
  clientId: string, date: string, products: Record<string, number>, place = false,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  if (date < todayKey()) throw new WriteError('La fecha ya pasó.');
  validateProducts(catalog, products);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const { route } = loaded;
  const clientData = loaded.client;
  if (clientData.isNote) throw new WriteError('Las notas no se agendan.');
  if (Array.isArray(clientData.visitCommands) && clientData.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  const all = await routeClients(db, transaction, account, route);
  const cleanProducts: Record<string, number> = {};
  Object.entries(products).forEach(([id, amount]) => { if (amount > 0) cleanProducts[id] = amount; });
  const dayName = DAY_NAMES[new Date(`${date}T12:00:00`).getDay()];
  const base = { cliente_id: clientData.id, nombre: clientData.name, reparto: route.name };

  const stableId = getStableClientId(clientData);
  const sameClient = all
    .filter((entry) => getStableClientId(entry.client) === stableId)
    .map((entry) => projectPending(entry.client))
    .filter((client): client is Client => !!client && !client.isNote);
  const existing = agendaFor(sameClient, date)[0]?.client || sameClient.find((client) => cycleFallsOn(client, date));
  if (existing) {
    const visit = { ficha_id: existing.id, fecha: date, dia: dayName, productos: productMap(existing) };
    return {
      ...base, cambiado: false, antes: visit, despues: visit,
      aviso: 'Ya tiene una visita ese día; no se agregó otra. Para cambiar lo que lleva, usá fijar_productos con ficha_id.',
    };
  }

  const savedAddresses = getClientAddresses(clientData);
  const newData: Record<string, any> = {
    customerId: clientData.customerId || clientData.id,
    name: clientData.name,
    phone: clientData.phone,
    phones: getClientPhones(clientData),
    addresses: savedAddresses,
    ...locationFields(savedAddresses[0]),
    // Agenda nueva: lo elegido por día en una agenda anterior (dirección, productos, estrella) no debe pisarla.
    addressByDay: {},
    productsByDay: {},
    starredByDay: {},
    ...dataScopeFields(account.uid, route.groupId),
    userId: account.uid,
    freq: 'once',
    scheduleRevision: newVisitId(),
    updatedAt: new Date(),
    notes: '',
    isPinned: false,
    isCompleted: false,
    isStarred: false,
    isNote: false,
    isInactive: false,
    alarm: '',
    alarmDay: '',
    alarmScheduledFor: null,
    products: cleanProducts,
    completedAt: null,
    previousDeliveredAt: null,
  };
  const sourceLastDelivery = getLastVisitDate(clientData);
  if (sourceLastDelivery) newData.lastDeliveredAt = sourceLastDelivery;

  // Primera del día: una posición antes de la menor de las fichas activas ese día.
  const existingInDay = all.map((entry) => entry.client).filter((c) =>
    c.freq !== 'on_demand' && !c.isCompleted
    && ((c.visitDays && c.visitDays.includes(dayName)) || c.visitDay === dayName));
  const minOrder = existingInDay.length
    ? Math.min(...existingInDay.map((c) => {
      const order = c.listOrders?.[dayName] ?? c.listOrder ?? 0;
      return order > 100000 ? 0 : order;
    }))
    : 0;
  const newOrder = minOrder - 1;
  newData.visitDay = dayName;
  newData.visitDays = [dayName];
  newData.specificDate = date;
  newData.listOrder = newOrder;
  newData.listOrders = { [dayName]: newOrder };

  // Como el modal de la app, la ficha de la visita queda con nota vacía y sin
  // estrella: en una ficha de directorio eso pisa su nota y su estrella.
  const before = {
    frecuencia: FREQ_LABELS[clientData.freq] || clientData.freq, proxima_visita: nextVisit(clientData),
    nota: clientData.notes || '', favorito: !!clientData.isStarred,
  };
  const wasInDirectory = clientData.freq === 'on_demand' || clientData.visitDay === 'Sin Asignar';
  const reusable = wasInDirectory ? undefined : findExactClientMatch(
    all.map((entry) => entry.client).filter((candidate) => candidate.id !== clientData.id && candidate.freq === 'on_demand'),
    clientData.name,
    clientData.phone,
  );
  const fichaKind: 'misma' | 'reutilizada' | 'nueva' = wasInDirectory ? 'misma' : (reusable ? 'reutilizada' : 'nueva');
  let ref = loaded.ref;
  if (reusable) ref = db.collection('clients').doc(reusable.id);
  else if (!wasInDirectory) ref = db.collection('clients').doc();
  // La foto de la casa va con la dirección. En su misma ficha de directorio ya está.
  if (!wasInDirectory) {
    const housePhotos = sanitizeHousePhotos(clientData.housePhotos);
    newData.housePhotos = (reusable && carryOverHousePhotos(reusable, { ...clientData, housePhotos })) || housePhotos;
  }
  if (reusable) {
    const existingDelivery = getLastVisitDate(reusable);
    if (existingDelivery && (!newData.lastDeliveredAt || existingDelivery.getTime() > newData.lastDeliveredAt.getTime())) {
      newData.lastDeliveredAt = existingDelivery;
    }
  }

  // ubicar: en vez de primera, entre las dos paradas donde menos desvío agrega.
  let placement: (PositionSuggestion & { aplicada: boolean }) | undefined;
  let reorder: Array<{ id: string; position: number }> = [];
  if (place) {
    const routeAll = all.map((entry) => projectPending(entry.client)).filter((client): client is Client => !!client);
    const visit = { ...withDefaults(ref.id, newData), id: ref.id } as Client;
    const suggestion = suggestPosition(routeAll, visit, date);
    placement = { ...suggestion, aplicada: false };
    if (suggestion.posicion !== null) {
      const list = dayList([...routeAll.filter((client) => client.id !== ref.id), visit], dayName);
      const plan = planPositionChange(list, ref.id, suggestion.posicion, dayName);
      const own = plan.updates.find((update) => update.id === ref.id);
      if (own) {
        newData.listOrder = own.position;
        newData.listOrders = { [dayName]: own.position };
      }
      reorder = plan.updates.filter((update) => update.id !== ref.id);
      placement.aplicada = true;
    }
  }
  const after = {
    ficha_id: ref.id, ficha: fichaKind, fecha: date, dia: dayName, productos: cleanProducts, nota: '', favorito: false,
    ...(placement ? { posicion: placement.aplicada ? placement.posicion : 1 } : {}),
  };
  const result = {
    ...base, cambiado: true, antes: before, despues: after, ...(placement ? { ubicacion: placement } : {}),
  };

  if (fichaKind === 'nueva') {
    newData.lastDeliveredAt = getLastVisitDate(clientData);
    newData.createdAt = new Date();
    // La app manda newData por HTTP (JSON) a create-client, que lo sanea y lo crea.
    const { data } = sanitizeClientData({ id: ref.id, data: JSON.parse(JSON.stringify(newData)) }, account.uid);
    // create-client controla además el límite del plan gratis, que sale de
    // RevenueCat; este servidor corre como el dueño de la cuenta y no lo consulta.
    transaction.create(ref, data);
    transaction.set(db.collection('users').doc(account.uid), { clientCreateVersion: 1 }, { merge: true });
  } else {
    transaction.update(ref, toExistingClientUpdate(newData));
  }
  // Solo si el día hubo que renumerarse (igual que Cambiar posición en la app).
  reorder.forEach(({ id, position }) => {
    transaction.update(db.collection('clients').doc(id), { [`listOrders.${dayName}`]: position });
  });
  return result;
});

/**
 * «Cambiar posición» de Inicio (useClients.changePosition): mueve la ficha al
 * número `position` de la lista de ese día de semana con planPositionChange,
 * así que en general es una sola escritura (el punto medio entre sus nuevos
 * vecinos). `clients` es la copia en vivo del reparto: no se relee la
 * colección; dentro de la transacción solo se leen la ficha y los vecinos de
 * los que depende el orden nuevo, y si cambiaron no se escribe nada.
 */
export const changePosition = (
  db: Firestore, account: Account, clients: Client[], clientId: string, date: string, position: number,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  if (!Number.isInteger(position) || position < 1) throw new WriteError(`Posición inválida: ${position}.`);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const day = weekdayOf(date);
  const fresh = projectPending(loaded.client);
  if (!fresh) throw new WriteError('La ficha ya no existe.');
  const list = dayList([...clients.filter((client) => client.id !== clientId), fresh], day);
  const currentIndex = list.findIndex((client) => client.id === clientId);
  if (currentIndex === -1) {
    throw new WriteError(`${fresh.name} no está en la lista del ${day} (solo se ordenan fichas activas de ese día).`);
  }
  // Como Inicio, una posición mayor que la lista la deja última.
  const bounded = Math.min(position, list.length);
  const base = { cliente_id: fresh.id, nombre: fresh.name, reparto: loaded.route.name };
  const plan = planPositionChange(list, clientId, bounded, day);
  const before = { dia: day, posicion: currentIndex + 1 };
  if (!plan.updates.length) return { ...base, cambiado: false, antes: before, despues: before };

  const moved = moveItemToPosition(list, clientId, bounded).items;
  const dependsOn = plan.updates.length > 1
    ? moved.filter((client) => client.id !== clientId)
    : [moved[plan.newIndex - 1], moved[plan.newIndex + 1]].filter((client): client is Client => !!client);
  const snaps = dependsOn.length ? await transaction.getAll(...dependsOn.map((client) => db.collection('clients').doc(client.id))) : [];
  snaps.forEach((snap, index) => {
    const live = dependsOn[index];
    if (!snap.exists || readDayOrder(withDefaults(snap.id, snap.data()), day) !== readDayOrder(live, day)) {
      throw new WriteError('El orden de ese día cambió mientras tanto (alguien lo movió desde la app); volvé a intentar.');
    }
  });
  plan.updates.forEach(({ id, position: order }) => {
    transaction.update(db.collection('clients').doc(id), { [`listOrders.${day}`]: order });
  });
  const neighbor = (client: Client | undefined) => (client ? client.name : null);
  return {
    ...base, cambiado: true, antes: before,
    despues: {
      dia: day, posicion: plan.newIndex + 1,
      anterior: neighbor(moved[plan.newIndex - 1]), siguiente: neighbor(moved[plan.newIndex + 1]),
    },
  };
});


/** Lee y controla los vecinos de los que depende un orden nuevo, como changePosition. */
const checkNeighbors = async (
  db: Firestore, transaction: Transaction, live: Client[], day: string,
): Promise<void> => {
  if (!live.length) return;
  const snaps = await transaction.getAll(...live.map((client) => db.collection('clients').doc(client.id)));
  snaps.forEach((snap, index) => {
    if (!snap.exists || readDayOrder(withDefaults(snap.id, snap.data()), day) !== readDayOrder(live[index], day)) {
      throw new WriteError('El orden de ese día cambió mientras tanto (alguien lo movió desde la app); volvé a intentar.');
    }
  });
};

/**
 * Cambia la fecha de la próxima visita (y opcionalmente la frecuencia), igual
 * que la fecha de inicio de Editar cliente (EditClientModal.handleSave): fija
 * specificDate, reinicia lastVisited/doneFor en las periódicas y conserva la
 * última entrega. Si la fecha cae otro día de semana, un cliente de un solo
 * día (o un pedido de una vez) pasa a ese día: la periódica conserva su número
 * de orden y la de una vez queda primera, como en la app; con `place`, donde
 * indica sugerir_posicion. `clients` es la copia en vivo del reparto: no se
 * relee la colección.
 */
export const rescheduleClient = (
  db: Firestore, account: Account, clients: Client[], clientId: string, date: string,
  frequency?: string, place = false,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  if (date < todayKey()) throw new WriteError('La fecha ya pasó.');
  const freq = frequency === undefined ? undefined : FREQUENCIES[frequency.trim().toLowerCase()];
  if (frequency !== undefined && !freq) {
    throw new WriteError(`Frecuencia desconocida: ${frequency}. Usá semanal, quincenal, cada 3 semanas o mensual.`);
  }
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya no existe.');
  if (current.isNote) throw new WriteError('Las notas no se reagendan.');
  if (current.freq === 'on_demand') throw new WriteError('Está en el directorio, sin visita: para agendarlo usá agendar_una_vez.');
  if (current.isCompleted) throw new WriteError('Ese pedido de una vez ya está Listo; para otra visita usá agendar_una_vez.');
  if (current.alarm) throw new WriteError('La ficha tiene una alarma: cambiale la fecha desde la app.');
  if (Array.isArray(loaded.client.visitCommands) && loaded.client.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  const newFreq = freq || current.freq;
  const newDay = weekdayOf(date);
  const days = clientDays(current);
  const oldDay = current.visitDay && current.visitDay !== 'Sin Asignar' ? current.visitDay : days[0];
  const moves = !days.includes(newDay);
  if (moves && days.length > 1) {
    throw new WriteError(`El cliente va ${days.join(', ')} y ${date} es ${newDay}: con varios días, el día se cambia desde la app.`);
  }
  const stableId = getStableClientId(current);
  const siblings = clients
    .filter((client) => client.id !== current.id && getStableClientId(client) === stableId)
    .map((client) => projectPending(client))
    .filter((client): client is Client => !!client && !client.isNote);
  if (agendaFor(siblings, date).length || siblings.some((client) => cycleFallsOn(client, date))) {
    throw new WriteError(`Ya tiene otra ficha con visita el ${date}; no se cambió nada.`);
  }
  const base = { cliente_id: current.id, nombre: current.name, reparto: loaded.route.name };
  const before = {
    frecuencia: FREQ_LABELS[current.freq] || current.freq, dias: days, proxima_visita: nextVisit(current),
  };
  if (newFreq === current.freq && before.proxima_visita === date) {
    return { ...base, cambiado: false, antes: before, despues: before };
  }

  const updates: Record<string, any> = {
    specificDate: date, scheduleRevision: newVisitId(), isCompleted: false, completedAt: null,
  };
  if (newFreq !== current.freq) updates.freq = newFreq;
  if (newFreq !== 'once') {
    updates.lastVisited = null;
    updates.doneFor = '';
  }
  const lastDelivery = getLastVisitDate(current);
  if (lastDelivery) updates.lastDeliveredAt = lastDelivery;
  if (current.isInactive) updates.isInactive = false;
  const others = clients.filter((client) => client.id !== current.id);
  let reorder: Array<{ id: string; position: number }> = [];
  let placement: (PositionSuggestion & { aplicada: boolean }) | undefined;
  if (moves) {
    updates.visitDay = newDay;
    updates.visitDays = [newDay];
    // El día que se mueve se lleva su dirección, sus productos y su estrella.
    Object.assign(updates, dayFieldsAfterDaysChange(current, days, [newDay]));
    const orders: Record<string, number> = { ...(current.listOrders || {}) };
    if (oldDay) delete orders[oldDay];
    if (newFreq === 'once') {
      const inDay = dayList(others, newDay).map((client) => {
        const order = client.listOrders?.[newDay] ?? client.listOrder ?? 0;
        return typeof order === 'number' && isFinite(order) && order < 100000 ? order : 0;
      });
      orders[newDay] = (inDay.length ? Math.min(...inDay) : 0) - 1;
    } else {
      orders[newDay] = (oldDay ? current.listOrders?.[oldDay] : undefined) ?? current.listOrder ?? 0;
    }
    updates.listOrders = orders;
    if (place) {
      const moved = { ...current, ...updates } as Client;
      const suggestion = suggestPosition([...others, moved], moved, date);
      placement = { ...suggestion, aplicada: false };
      if (suggestion.posicion !== null) {
        const list = dayList([...others, moved], newDay);
        const plan = planPositionChange(list, current.id, suggestion.posicion, newDay);
        const own = plan.updates.find((update) => update.id === current.id);
        if (own) orders[newDay] = own.position;
        reorder = plan.updates.filter((update) => update.id !== current.id);
        await checkNeighbors(db, transaction, list.filter((client) => reorder.some((update) => update.id === client.id)), newDay);
        placement.aplicada = true;
      }
    }
  }
  const afterClient = { ...current, ...updates } as Client;
  const afterDate = nextVisit(afterClient);
  if (afterDate !== date) throw new WriteError(`La app calcularía ${afterDate} en lugar de ${date}; no se cambió nada.`);
  transaction.update(loaded.ref, updates);
  reorder.forEach(({ id, position }) => {
    transaction.update(db.collection('clients').doc(id), { [`listOrders.${newDay}`]: position });
  });
  const list = dayList([...others, afterClient], newDay);
  return {
    ...base, cambiado: true, antes: before,
    despues: {
      frecuencia: FREQ_LABELS[newFreq] || newFreq, dias: clientDays(afterClient), proxima_visita: afterDate,
      posicion: list.findIndex((client) => client.id === current.id) + 1,
    },
    ...(placement ? { ubicacion: placement } : {}),
  };
});

/**
 * «Quitar de la lista» de Inicio (useClients.deleteFromDay) sobre el día de
 * semana de `date`: con varios días le saca solo ese; si era el único, la ficha
 * vuelve al Directorio con su última entrega. Diferencia con la app: un pedido
 * de una vez de alguien que ya tiene otra ficha (agenda o directorio) se borra
 * en vez de volver al Directorio como copia, igual que Borrar completados.
 * `related` da las deudas, transferencias y movimientos de saldo en caché, solo para ese caso.
 */
export const removeFromList = (
  db: Firestore, account: Account, clients: Client[], clientId: string, date: string,
  related: () => Promise<Array<{ clientId?: string; customerId?: string }>>,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = projectPending(loaded.client);
  if (!current) throw new WriteError('La ficha ya no existe.');
  if (current.isNote) throw new WriteError('Las notas se borran desde la app.');
  if (current.alarm) throw new WriteError('La ficha tiene una alarma: quitala desde la app.');
  if (Array.isArray(loaded.client.visitCommands) && loaded.client.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  const base = { cliente_id: current.id, nombre: current.name, reparto: loaded.route.name };
  const days = clientDays(current);
  const before = { frecuencia: FREQ_LABELS[current.freq] || current.freq, dias: days, proxima_visita: nextVisit(current) };
  if (current.freq === 'on_demand') return { ...base, cambiado: false, antes: before, despues: before, aviso: 'Ya está en el directorio.' };
  const day = weekdayOf(date);
  if (!days.includes(day)) throw new WriteError(`${current.name} no está en la lista del ${day} (va ${days.join(', ') || 'sin día'}).`);

  if (days.length > 1) {
    const remaining = days.filter((candidate) => candidate !== day);
    const updates = {
      scheduleRevision: newVisitId(), visitDays: remaining, visitDay: remaining[0],
      // Lo propio del día que se quita se va con él; si queda un solo día, sus productos y estrella pasan a la ficha.
      ...dayFieldsAfterDaysChange(current, days, remaining),
    };
    transaction.update(loaded.ref, updates);
    const after = { ...current, ...updates } as Client;
    return { ...base, cambiado: true, antes: before, despues: { frecuencia: before.frecuencia, dias: remaining, proxima_visita: nextVisit(after) } };
  }

  const stableId = getStableClientId(current);
  const keeper = current.freq === 'once'
    ? clients.find((client) => client.id !== current.id && !client.isNote && getStableClientId(client) === stableId)
    : undefined;
  if (keeper) {
    const linked = Object.keys(current.relationships || {}).length
      || clients.some((client) => client.id !== current.id && client.relationships?.[current.id]);
    if (linked) throw new WriteError('Esa ficha tiene Parentesco; quitala desde la app.');
    const records = await related();
    if (records.some((record) => record.clientId === current.id && !record.customerId)) {
      throw new WriteError('Esa ficha tiene deudas, transferencias o saldo a favor propios; quitala desde la app.');
    }
    transaction.delete(loaded.ref);
    return {
      ...base, cambiado: true, antes: before,
      despues: { ficha_eliminada: true, queda: { ficha_id: keeper.id, nombre: keeper.name, frecuencia: FREQ_LABELS[keeper.freq] || keeper.freq } },
    };
  }

  transaction.update(loaded.ref, {
    scheduleRevision: newVisitId(),
    freq: 'on_demand',
    visitDay: 'Sin Asignar',
    visitDays: [],
    specificDate: '',
    listOrders: {},
    listOrder: 0,
    isCompleted: false,
    completedAt: null,
    previousDeliveredAt: null,
    ...getDirectoryDeliveryHistoryUpdate(current),
    alarm: '',
    alarmDay: '',
    alarmScheduledFor: null,
  });
  return { ...base, cambiado: true, antes: before, despues: { frecuencia: FREQ_LABELS.on_demand, dias: [], proxima_visita: null } };
});

/**
 * Deudas, transferencias o movimientos de saldo del cliente dentro de la transacción: mismas
 * consultas de alcance que la app y misma identidad estable (customerId, o el
 * id exacto de la ficha en registros viejos). `clients` son las fichas del
 * reparto, para resolver esa identidad.
 */
const relatedRecords = async (
  db: Firestore, transaction: Transaction, account: Account, route: Route,
  collection: 'debts' | 'transfers' | typeof CREDITS_COLLECTION, client: Client, clients: Client[],
): Promise<QueryDocumentSnapshot[]> => {
  const identity = buildClientIdentityIndex(clients);
  const stableId = getStableClientId(client);
  const snaps = await fullScopeRead(db, transaction, account, route, collection);
  return snaps.flatMap((snap) => snap.docs)
    .filter((doc) => belongsToProfileScope(doc.data(), account.uid, route.groupId))
    .filter((doc) => getRelatedRecordStableClientId(doc.data() as any, identity) === stableId);
};

const round2 = (value: number): number => Math.round(value * 100) / 100;
const CENT = 0.005;

interface DebtLine { ref: DocumentReference; id: string; amount: number; date: Date | null }

const describeDebts = (lines: DebtLine[]) => ({
  deuda_total: round2(lines.reduce((sum, line) => sum + line.amount, 0)),
  deudas: lines.map((line) => ({ monto: line.amount, fecha: line.date ? toLocalDateString(line.date) : null })),
});

/**
 * Registra un pago de deuda igual que Deudas en la app: «Registrar pago»
 * (borra la deuda) y, si el pago no la cubre entera, «Editar deuda» con el
 * saldo que queda. Salda primero las deudas más viejas. Lo pagado por encima
 * de la deuda vuelve como `sobrante`: por defecto no se guarda (propina); con
 * `keepSurplus` queda como saldo a favor (un movimiento `deposit` en la misma
 * transacción). `expectedTotal` es la deuda que se leyó antes: si cambió (otro
 * pago, un reintento), no se toca nada.
 */
export const registerPayment = (
  db: Firestore, account: Account, clientId: string, amount: number, expectedTotal: number, clients: Client[],
  keepSurplus = false,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) throw new WriteError(`Monto inválido: ${amount}.`);
  if (!Number.isFinite(expectedTotal) || expectedTotal < 0) throw new WriteError(`deuda_esperada inválida: ${expectedTotal}.`);
  const { client, route } = await loadForWrite(db, transaction, account, clientId);
  const docs = await relatedRecords(db, transaction, account, route, 'debts', client, clients);
  const lines: DebtLine[] = docs
    .map((doc) => ({ ref: doc.ref, id: doc.id, amount: Number(doc.data().amount) || 0, date: parseDate(doc.data().createdAt) }))
    .filter((line) => line.amount > 0)
    .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.id.localeCompare(b.id));
  const before = describeDebts(lines);
  if (!lines.length) throw new WriteError('El cliente no tiene deudas registradas: no se registró nada (un pago adelantado se anota con agregar_saldo_a_favor).');
  if (Math.abs(before.deuda_total - expectedTotal) > CENT) {
    throw new WriteError(`La deuda cambió mientras tanto: ahora es ${before.deuda_total} y se esperaba ${expectedTotal}. No se registró nada.`);
  }
  // Las lecturas de la transacción van antes de la primera escritura.
  const movements = keepSurplus && !client.isNote
    ? (await relatedRecords(db, transaction, account, route, CREDITS_COLLECTION, client, clients)).map((doc) => doc.data())
    : null;
  let remaining = round2(amount);
  const left: DebtLine[] = [];
  for (const line of lines) {
    if (remaining >= line.amount - CENT) {
      transaction.delete(line.ref);
      remaining = round2(remaining - line.amount);
    } else if (remaining > CENT) {
      const rest = round2(line.amount - remaining);
      transaction.update(line.ref, { amount: rest });
      left.push({ ...line, amount: rest });
      remaining = 0;
    } else {
      left.push(line);
    }
  }
  const surplus = round2(Math.max(0, remaining));
  const applied = round2(amount - surplus);
  const kept: CreditMovementDraft | null = movements && surplus > CENT
    ? { amount: surplus, kind: 'deposit', entered: round2(amount), debtPaid: applied }
    : null;
  if (kept) writeCreditMovement(db, transaction, account, route, client, kept);
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: true,
    antes: before, despues: describeDebts(left),
    monto_recibido: round2(amount), aplicado_a_deuda: applied, sobrante: surplus,
    ...(movements && kept ? { a_favor: surplus, saldo_a_favor: creditBalance([...movements, kept]) } : {}),
  };
});

const writeCreditMovement = (
  db: Firestore, transaction: Transaction, account: Account, route: Route, client: Client, movement: CreditMovementDraft,
): void => {
  transaction.set(db.collection(CREDITS_COLLECTION).doc(), {
    ...dataScopeFields(account.uid, route.groupId),
    ...getRelatedClientReference(client),
    clientName: client.name,
    clientAddress: client.address || '',
    ...creditMovementFields(movement),
    createdAt: new Date(),
  });
};

type CreditAction = 'deposit' | 'use' | 'adjust';

/**
 * Saldo a favor (18/12/2026): lee deudas y movimientos del cliente en la
 * transacción, arma el plan con creditMath (las mismas cuentas que la app) y
 * escribe todo junto. `expectedBalance` es el saldo_a_favor que se leyó antes:
 * si cambió (un reintento, otro teléfono), no se escribe nada. Cuando el
 * movimiento no toca el saldo y va todo a deuda, ese control no alcanza y se
 * exige `expectedDebt`.
 */
const changeCredit = (
  db: Firestore, account: Account, clientId: string, action: CreditAction, amount: number,
  expectedBalance: number, clients: Client[], expectedDebt?: number,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const valid = action === 'adjust' ? amount === 0 || isValidCreditAmount(amount) : isValidCreditAmount(amount);
  if (!valid) throw new WriteError(`Monto inválido: ${amount}.`);
  if (!Number.isFinite(expectedBalance) || expectedBalance < 0) throw new WriteError(`saldo_esperado inválido: ${expectedBalance}.`);
  if (expectedDebt !== undefined && (!Number.isFinite(expectedDebt) || expectedDebt < 0)) {
    throw new WriteError(`deuda_esperada inválida: ${expectedDebt}.`);
  }
  const { client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Las notas no tienen saldo a favor.');
  const debtDocs = await relatedRecords(db, transaction, account, route, 'debts', client, clients);
  const movements = (await relatedRecords(db, transaction, account, route, CREDITS_COLLECTION, client, clients))
    .map((doc) => doc.data());
  const debtRefs = new Map(debtDocs.map((doc) => [doc.id, doc.ref]));
  const debts: CreditDebtLine[] = debtDocs
    .map((doc) => ({ id: doc.id, amount: Number(doc.data().amount) || 0, createdAtMs: parseDate(doc.data().createdAt)?.getTime() ?? 0 }))
    .filter((debt) => debt.amount > 0);
  const debtBefore = round2(debts.reduce((sum, debt) => sum + debt.amount, 0));
  const balance = creditBalance(movements);
  const before = { saldo_a_favor: balance, deuda_total: debtBefore };
  if (Math.abs(balance - expectedBalance) > CENT) {
    throw new WriteError(`El saldo a favor es ${balance}, no ${expectedBalance}: no se anotó nada (¿ya estaba anotado?). Revisá con ver_cliente.`);
  }
  if (expectedDebt !== undefined && Math.abs(debtBefore - expectedDebt) > CENT) {
    throw new WriteError(`La deuda es ${debtBefore}, no ${expectedDebt}: no se anotó nada (¿ya estaba anotado?). Revisá con ver_cliente.`);
  }
  const plan: CreditPlan = action === 'deposit' ? planCreditDeposit(balance, debts, amount)
    : action === 'use' ? planCreditUse(balance, debts, amount)
      : planCreditAdjust(rawCreditBalance(movements), debts, amount);
  const base = { cliente_id: client.id, nombre: client.name, reparto: route.name };
  if (creditPlanChangesNothing(plan)) return { ...base, cambiado: false, antes: before, despues: before };
  if (!plan.movement && expectedDebt === undefined) {
    throw new WriteError(`Esto no cambia el saldo a favor (${balance}): va todo a la deuda (hoy ${debtBefore}). Para no aplicarlo dos veces, pasá también deuda_esperada = deuda_total de ver_cliente. No se anotó nada.`);
  }
  for (const change of plan.debtChanges) {
    const ref = debtRefs.get(change.id)!;
    if (change.newAmount === null) transaction.delete(ref);
    else transaction.update(ref, { amount: change.newAmount });
  }
  if (plan.newDebtAmount > 0) {
    // Mismo documento que anotar_deuda.
    transaction.set(db.collection('debts').doc(), {
      ...dataScopeFields(account.uid, route.groupId),
      ...getRelatedClientReference(client),
      clientName: client.name,
      clientAddress: client.address || '',
      amount: plan.newDebtAmount,
      createdAt: new Date(),
    });
  }
  if (plan.movement) writeCreditMovement(db, transaction, account, route, client, plan.movement);
  return {
    ...base, cambiado: true, antes: before,
    despues: {
      saldo_a_favor: creditBalance(plan.movement ? [...movements, plan.movement] : movements),
      deuda_total: plan.debtAfter,
    },
    ...(action === 'adjust' ? {} : { monto: round2(amount) }),
    ...(action === 'deposit' ? { aplicado_a_deuda: round2(debtBefore - plan.debtAfter), a_favor: plan.movement?.amount ?? 0 } : {}),
    ...(action === 'use' ? { descontado_del_saldo: round2(Math.abs(plan.movement?.amount ?? 0)), deuda_anotada: plan.newDebtAmount } : {}),
  };
});

/** El cliente dejó plata: salda primero lo que debía (las más viejas primero) y el resto queda a favor. */
export const depositCredit = (
  db: Firestore, account: Account, clientId: string, amount: number, expectedBalance: number, clients: Client[],
  expectedDebt?: number,
): Promise<ChangeResult> => changeCredit(db, account, clientId, 'deposit', amount, expectedBalance, clients, expectedDebt);

/** Descuenta una compra del saldo a favor; lo que el saldo no cubre queda anotado como deuda nueva. */
export const useCredit = (
  db: Firestore, account: Account, clientId: string, amount: number, expectedBalance: number, clients: Client[],
  expectedDebt?: number,
): Promise<ChangeResult> => changeCredit(db, account, clientId, 'use', amount, expectedBalance, clients, expectedDebt);

/** Corrige el saldo a favor a un valor exacto (un movimiento `adjust` por la diferencia). No toca deudas. */
export const adjustCredit = (
  db: Firestore, account: Account, clientId: string, newBalance: number, expectedBalance: number, clients: Client[],
): Promise<ChangeResult> => changeCredit(db, account, clientId, 'adjust', newBalance, expectedBalance, clients);

/**
 * «Revisar» en Deudas o «Gestionar transferencia → Agregar» en la tarjeta:
 * deja al cliente en la lista Transferencias para que se controle si el
 * dinero llegó. Mismo documento que crea la app (useTransfers.addTransfer).
 * Si ya tenía una pendiente no crea otra. Marcarla como revisada (borrarla)
 * queda solo para la app.
 */
export const markTransferForReview = (
  db: Firestore, account: Account, clientId: string, clients: Client[], amount?: number, accountName?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const { client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Las notas no tienen transferencias.');
  const existing = await relatedRecords(db, transaction, account, route, 'transfers', client, clients);
  if (existing.length) {
    return {
      cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: false,
      antes: { transferencia_pendiente: true }, despues: { transferencia_pendiente: true },
    };
  }
  const ref = db.collection('transfers').doc();
  transaction.set(ref, {
    ...dataScopeFields(account.uid, route.groupId),
    ...getRelatedClientReference(client),
    clientName: client.name,
    clientAddress: client.address || '',
    clientLat: client.lat || null,
    clientLng: client.lng || null,
    clientMapsLink: client.mapsLink || null,
    // Lo que se ve en Transferencias para controlar en el banco (24/10/2026).
    amount: amount && amount > 0 ? amount : null,
    account: accountName?.trim() || null,
    createdAt: new Date(),
  });
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: true,
    antes: { transferencia_pendiente: false }, despues: { transferencia_pendiente: true, monto: amount || null, cuenta: accountName || null },
  };
});

const phoneDigits = (value: string): string => (value || '').replace(/\D/g, '').slice(-8);

/**
 * Directorio → «+» (useClients.addClient sin día): una ficha nueva solo de
 * directorio, sin productos ni visitas. Antes de crearla busca en el reparto
 * la misma persona (nombre + teléfono, findExactClientMatch) y cualquier ficha
 * con el mismo teléfono: si hay, no crea nada y las devuelve. Las coordenadas
 * salen del link de Maps antes de escribir, como fillClientCoordinates en la app.
 */
export const createClient = async (
  db: Firestore, account: Account, route: Route,
  fields: { name: string; address: string; phone: string; mapsLink: string; notes: string },
  readLink: (link: string) => Promise<MapsLinkRead> = readMapsLink,
  buildAddress: (point: Coordinates, actual: string) => Promise<Propuesta> = addressFromMap,
): Promise<ChangeResult> => {
  if (!route.writable) throw new WriteError(`El reparto «${route.name}» no admite cambios ahora (cuenta o grupo inactivo).`);
  const name = fields.name.trim();
  const phone = fields.phone.trim();
  const mapsLink = fields.mapsLink.trim();
  if (!name) throw new WriteError('Falta el nombre.');
  if (phone && phoneDigits(phone).length < 8) throw new WriteError(`Teléfono inválido: «${phone}».`);
  // Fuera de la transacción: sigue la redirección del link corto (puede tardar unos segundos).
  const read = mapsLink ? await readLink(mapsLink) : null;
  const point = read?.point || null;
  // Solo con el link, la dirección sale del mapa; sin punto marcado, del texto del lugar.
  let address = fields.address.trim();
  let fromMap: Propuesta | null = null;
  if (!address && point) {
    fromMap = await buildAddress(point, '').catch(() => ({ direccion: '', dudas: ['no se pudieron leer las calles de esa zona'] } as Propuesta));
    if (!fromMap.dudas.length) address = fromMap.direccion;
  }
  const addressFromLink = !address && !fromMap && read?.place ? read.place : '';
  address = address || addressFromLink;

  return db.runTransaction(async (transaction) => {
    const all = (await routeClients(db, transaction, account, route)).map((entry) => entry.client);
    const digits = phoneDigits(phone);
    const sameName = findExactClientMatch(all, name, phone);
    const samePhone = digits
      ? all.filter((client) => !client.isNote && getClientPhones(client).some((entry) => phoneDigits(entry.number) === digits))
      : [];
    const matches = [...new Map([...(sameName ? [sameName] : []), ...samePhone].map((client) => [client.id, client])).values()];
    const base = { cliente_id: matches[0]?.id || '', nombre: name, reparto: route.name };
    if (matches.length) {
      const found = matches.map((client) => ({
        id: client.id, nombre: client.name, direccion: client.address, frecuencia: FREQ_LABELS[client.freq] || client.freq,
      }));
      return {
        ...base, cambiado: false, antes: found, despues: found,
        aviso: 'Ya hay una ficha con ese nombre y teléfono, o con ese teléfono: no se creó otra. Usá su id (agendar_una_vez, etc.).',
      };
    }
    if (fromMap?.dudas.length) {
      return {
        ...base, cambiado: false, antes: null, despues: null,
        direccion_del_mapa: { sugerida: fromMap.direccion, dudas: fromMap.dudas },
        aviso: 'La dirección armada con el mapa tiene dudas: no se creó la ficha. Confirmala (o corregila) y pasá direccion junto con el link.',
      };
    }
    const ref = db.collection('clients').doc();
    const lat = point ? formatCoordinate(point.lat) : '';
    const lng = point ? formatCoordinate(point.lng) : '';
    const newData: Record<string, any> = {
      ...dataScopeFields(account.uid, route.groupId),
      userId: account.uid,
      name,
      address,
      phone,
      phones: phone ? [{ id: 'primary', number: phone, isPrimary: true }] : [],
      lat,
      lng,
      mapsLink,
      notes: fields.notes.trim(),
      freq: 'on_demand',
      visitDay: 'Sin Asignar',
      visitDays: [],
      specificDate: '',
      products: {},
      listOrder: 0,
      listOrders: {},
      isCompleted: false,
      isStarred: false,
      isPinned: false,
      isNote: false,
      alarm: '',
      alarmDay: '',
      alarmScheduledFor: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    // Igual que create-client: se sanea como lo haría la función de Netlify.
    // El límite del plan gratis sale de RevenueCat y no se consulta (ver scheduleOnce).
    const { data } = sanitizeClientData({ id: ref.id, data: JSON.parse(JSON.stringify(newData)) }, account.uid);
    transaction.create(ref, data);
    transaction.set(db.collection('users').doc(account.uid), { clientCreateVersion: 1 }, { merge: true });
    return {
      ...base,
      cliente_id: ref.id,
      cambiado: true,
      antes: null,
      despues: {
        direccion: newData.address, telefono: phone, mapa: mapsLink, notas: newData.notes,
        frecuencia: 'sin agenda (directorio)',
        coordenadas: point ? { lat, lng } : null,
        ...(addressFromLink ? { direccion_del_link: true } : {}),
        ...(mapsLink && !point ? { aviso: 'No se pudieron sacar coordenadas del link: la ficha queda sin ubicación para ordenar el recorrido. Pedí un link de un punto marcado o una ubicación.' } : {}),
      },
    };
  });
};

// Notas sueltas de la agenda (tarjetas «NOTA»), como Inicio → «Nota» en la app
// (Jonathan, 29/10/2026: que el vigilante las cree para el día que le pida).
const noteResult = (note: Client, route: Route) => ({
  cliente_id: note.id, nombre: 'NOTA', reparto: route.name,
});

export const createDayNote = async (
  db: Firestore, account: Account, route: Route, date: string, text: string,
): Promise<ChangeResult> => {
  if (!route.writable) throw new WriteError(`El reparto «${route.name}» no admite cambios ahora (cuenta o grupo inactivo).`);
  if (!isValidIsoDate(date)) throw new WriteError('Fecha inválida: usá aaaa-mm-dd.');
  if (date < todayKey()) throw new WriteError(`La fecha ${date} ya pasó.`);
  const notes = text.trim();
  if (!notes) throw new WriteError('Falta el texto de la nota.');
  if (notes.length > 2000) throw new WriteError('La nota supera los 2000 caracteres.');
  const day = DAY_NAMES[new Date(`${date}T12:00:00`).getDay()];
  return db.runTransaction(async (transaction) => {
    const all = (await routeClients(db, transaction, account, route)).map((entry) => entry.client);
    // Igual que la app: primera del día, antes de todas las fichas de ese día.
    const minOrder = all
      .filter((client) => client.freq !== 'on_demand' && !client.isCompleted
        && ((client.visitDays && client.visitDays.includes(day)) || client.visitDay === day))
      .reduce((min, client) => {
        const order = client.listOrders?.[day] ?? client.listOrder ?? 0;
        return Math.min(min, order > 100000 ? 0 : order);
      }, 0);
    const duplicate = all.find((client) => client.isNote && client.specificDate === date && (client.notes || '').trim() === notes);
    if (duplicate) {
      return { ...noteResult(duplicate, route), cambiado: false, antes: null, despues: { fecha: date, texto: notes }, aviso: 'Ya había una nota igual ese día: no se creó otra.' };
    }
    const ref = db.collection('clients').doc();
    transaction.create(ref, {
      ...dataScopeFields(account.uid, route.groupId),
      userId: account.uid,
      isNote: true,
      name: 'NOTA',
      phone: '',
      address: '',
      notes,
      freq: 'once',
      specificDate: date,
      visitDays: [day],
      visitDay: day,
      listOrder: minOrder - 1,
      listOrders: { [day]: minOrder - 1 },
      products: {},
      isCompleted: false,
      isStarred: false,
      isPinned: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return {
      cliente_id: ref.id, nombre: 'NOTA', reparto: route.name, cambiado: true, antes: null,
      despues: { fecha: date, dia: day, texto: notes },
    };
  });
};

const loadNote = async (db: Firestore, transaction: Transaction, account: Account, noteId: string) => {
  const loaded = await loadForWrite(db, transaction, account, noteId);
  if (!loaded.client.isNote) throw new WriteError(`${noteId} no es una nota de la agenda sino la ficha de ${loaded.client.name}: para su nota usá actualizar_nota.`);
  return loaded;
};

export const updateDayNote = (
  db: Firestore, account: Account, noteId: string, text: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const notes = text.trim();
  if (!notes) throw new WriteError('Falta el texto de la nota (para sacarla, borrar_nota_del_dia).');
  if (notes.length > 2000) throw new WriteError('La nota supera los 2000 caracteres.');
  const { ref, client, route } = await loadNote(db, transaction, account, noteId);
  const before = client.notes || '';
  const changed = before !== notes;
  if (changed) transaction.update(ref, { notes, updatedAt: new Date() });
  return { ...noteResult(client, route), cambiado: changed, antes: before, despues: notes };
});

export const deleteDayNote = (
  db: Firestore, account: Account, noteId: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const { ref, client, route } = await loadNote(db, transaction, account, noteId);
  // La alarma es una notificación del teléfono: borrarla sin la app la dejaría sonando.
  if (client.alarm) throw new WriteError('La nota tiene una alarma: borrala desde la app para que se cancele la alarma.');
  transaction.delete(ref);
  return {
    ...noteResult(client, route), cambiado: true,
    antes: { fecha: client.specificDate || nextVisit(client), texto: client.notes || '' }, despues: null,
  };
});

// ── Lo que faltaba de las tarjetas y la agenda (Jonathan, 30/10/2026) ──

const WEEK = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const plain = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/** «lunes», «Miercoles»… → nombres de la app, sin repetir y en orden de semana. */
const parseDays = (days: string[]): string[] => {
  const parsed = days.map((day) => {
    const found = WEEK.find((name) => plain(name) === plain(day));
    if (!found) throw new WriteError(`Día desconocido: «${day}». Usá Lunes … Domingo.`);
    return found;
  });
  if (!parsed.length) throw new WriteError('Pasá al menos un día.');
  return WEEK.filter((name) => parsed.includes(name));
};

/** Al final de la lista de ese día, como scheduleFromDirectory (máximo + 1). */
const endOfDay = (clients: Client[], day: string, selfId: string): number => {
  const inDay = clients.filter((c) => c.id !== selfId && c.freq !== 'on_demand' && !c.isCompleted
    && ((c.visitDays && c.visitDays.includes(day)) || c.visitDay === day));
  return inDay.length ? Math.max(...inDay.map((c) => c.listOrders?.[day] ?? c.listOrder ?? 0)) + 1 : 0;
};

const positionsIn = (clients: Client[], client: Client, days: string[]) => Object.fromEntries(days.map((day) => [
  day, dayList([...clients.filter((c) => c.id !== client.id), client], day).findIndex((c) => c.id === client.id) + 1,
]));

const guardSchedule = (loaded: Loaded, current: Client | null): Client => {
  if (!current) throw new WriteError('La ficha ya no existe.');
  if (current.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
  if (current.alarm) throw new WriteError('La ficha tiene una alarma: cambiale la agenda desde la app.');
  if (Array.isArray(loaded.client.visitCommands) && loaded.client.visitCommands.length) {
    throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
  }
  return current;
};

/**
 * Directorio → Agendar con frecuencia (ScheduleModal + scheduleFromDirectory
 * para una ficha de directorio): la misma ficha vuelve a la agenda esos días,
 * al final de cada lista, con los productos dados y sin estrella. Diferencia
 * con la app: conserva la nota de la ficha (el modal la vacía). Un cliente que
 * ya tiene agenda fija se cambia con cambiar_dias / cambiar_frecuencia.
 */
export const scheduleRecurring = (
  db: Firestore, account: Account, catalog: CatalogProduct[], clientId: string,
  days: string[], frequency: string, products: Record<string, number>, startDate?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const freq = FREQUENCIES[frequency.trim().toLowerCase()];
  if (!freq) throw new WriteError(`Frecuencia desconocida: ${frequency}. Usá semanal, quincenal, cada 3 semanas o mensual.`);
  const newDays = parseDays(days);
  if (startDate !== undefined) {
    if (!isValidIsoDate(startDate)) throw new WriteError(`Fecha inválida: ${startDate}. Usá aaaa-mm-dd.`);
    if (startDate < todayKey()) throw new WriteError('La fecha de inicio ya pasó.');
  }
  validateProducts(catalog, products);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = guardSchedule(loaded, projectPending(loaded.client));
  const wasInDirectory = current.freq === 'on_demand' || current.visitDay === 'Sin Asignar';
  if (!wasInDirectory) {
    throw new WriteError(current.freq === 'once'
      ? 'Es un pedido de una vez: para volverlo fijo usá cambiar_fecha con frecuencia.'
      : 'Ya tiene agenda fija: los días se cambian con cambiar_dias y la frecuencia con cambiar_frecuencia.');
  }
  const all = (await routeClients(db, transaction, account, loaded.route)).map((entry) => entry.client);
  const stableId = getStableClientId(current);
  const fixed = all.find((client) => client.id !== current.id && !client.isNote && getStableClientId(client) === stableId
    && client.freq !== 'once' && client.freq !== 'on_demand' && client.visitDay !== 'Sin Asignar');
  if (fixed) throw new WriteError(`Ya tiene agenda fija en otra ficha (${fixed.id}, ${clientDays(fixed).join(', ')}): cambiale los días ahí con cambiar_dias.`);

  const cleanProducts: Record<string, number> = {};
  Object.entries(products).forEach(([id, amount]) => { if (amount > 0) cleanProducts[id] = amount; });
  const savedAddresses = getClientAddresses(current);
  const listOrders: Record<string, number> = {};
  newDays.forEach((day) => { listOrders[day] = endOfDay(all, day, current.id); });
  const newData: Record<string, any> = {
    customerId: current.customerId || current.id,
    name: current.name,
    phone: current.phone,
    phones: getClientPhones(current),
    addresses: savedAddresses,
    ...locationFields(savedAddresses[0]),
    // Agenda nueva: lo elegido por día en una agenda anterior (dirección, productos, estrella) no debe pisarla.
    addressByDay: {},
    productsByDay: {},
    starredByDay: {},
    freq,
    updatedAt: new Date(),
    notes: current.notes || '',
    isPinned: false,
    isCompleted: false,
    isStarred: false,
    isInactive: false,
    alarm: '',
    alarmDay: '',
    alarmScheduledFor: null,
    products: cleanProducts,
    completedAt: null,
    previousDeliveredAt: null,
    lastVisited: null,
    doneFor: '',
    visitDays: newDays,
    visitDay: newDays[0],
    specificDate: startDate || '',
    listOrders,
    listOrder: listOrders[newDays[0]],
  };
  const lastDelivery = getLastVisitDate(current);
  if (lastDelivery) newData.lastDeliveredAt = lastDelivery;
  const update = toExistingClientUpdate(newData);
  transaction.update(loaded.ref, update);
  const after = { ...current, ...update } as Client;
  return {
    cliente_id: current.id, nombre: current.name, reparto: loaded.route.name, cambiado: true,
    antes: { frecuencia: FREQ_LABELS[current.freq] || current.freq, dias: clientDays(current), productos: productMap(current) },
    despues: {
      frecuencia: FREQ_LABELS[freq] || freq, dias: newDays, proxima_visita: nextVisit(after), productos: cleanProducts,
      posiciones: positionsIn(all, after, newDays),
    },
    ...(Object.keys(cleanProducts).length ? {} : { aviso: 'Quedó agendado sin productos: fijalos con fijar_productos.' }),
  };
});

/**
 * Cambia los días de visita de un cliente con agenda fija, sin tocar la
 * frecuencia, la nota, los productos ni la estrella. Los días que quedan
 * conservan su lugar en la lista; los nuevos van al final (para ubicarlo,
 * sugerir_posicion + cambiar_posicion). En la app es Directorio → Agendar.
 */
export const changeDays = (
  db: Firestore, account: Account, clientId: string, days: string[],
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const newDays = parseDays(days);
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const current = guardSchedule(loaded, projectPending(loaded.client));
  if (current.freq === 'on_demand' || current.visitDay === 'Sin Asignar') {
    throw new WriteError('Está en el directorio: para darle días fijos usá agendar_fijo.');
  }
  if (current.freq === 'once') throw new WriteError('Es un pedido de una vez: para moverlo usá cambiar_fecha.');
  const base = { cliente_id: current.id, nombre: current.name, reparto: loaded.route.name };
  const oldDays = clientDays(current);
  const before = { frecuencia: FREQ_LABELS[current.freq] || current.freq, dias: oldDays, proxima_visita: nextVisit(current) };
  if (JSON.stringify(oldDays) === JSON.stringify(newDays)) return { ...base, cambiado: false, antes: before, despues: before };
  const all = (await routeClients(db, transaction, account, loaded.route)).map((entry) => entry.client);
  const orders: Record<string, number> = {};
  newDays.forEach((day) => {
    orders[day] = oldDays.includes(day)
      ? (current.listOrders?.[day] ?? current.listOrder ?? 0)
      : endOfDay(all, day, current.id);
  });
  const updates: Record<string, unknown> = {
    visitDays: newDays, visitDay: newDays[0], listOrders: orders, listOrder: orders[newDays[0]], scheduleRevision: newVisitId(),
  };
  // Lo propio de cada día sigue a su día: uno que se mueve se lo lleva y uno que se quita lo pierde.
  Object.assign(updates, dayFieldsAfterDaysChange(current, oldDays, newDays));
  transaction.update(loaded.ref, { ...updates, updatedAt: new Date() });
  const after = { ...current, ...updates } as Client;
  return {
    ...base, cambiado: true, antes: before,
    despues: { frecuencia: before.frecuencia, dias: newDays, proxima_visita: nextVisit(after), posiciones: positionsIn(all, after, newDays) },
  };
});

/**
 * Anota una deuda nueva, como «Agregar deuda» en la tarjeta (useDebts.addDebt).
 * `expectedTotal` es la deuda que se leyó antes: si cambió (un reintento, otro
 * cambio), no se anota nada, para no duplicarla.
 */
export const addDebt = (
  db: Firestore, account: Account, clientId: string, amount: number, expectedTotal: number, clients: Client[],
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) throw new WriteError(`Monto inválido: ${amount}.`);
  if (!Number.isFinite(expectedTotal) || expectedTotal < 0) throw new WriteError(`deuda_esperada inválida: ${expectedTotal}.`);
  const { client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Las notas no tienen deudas.');
  const docs = await relatedRecords(db, transaction, account, route, 'debts', client, clients);
  const lines: DebtLine[] = docs.map((doc) => ({
    ref: doc.ref, id: doc.id, amount: Number(doc.data().amount) || 0, date: parseDate(doc.data().createdAt),
  })).filter((line) => line.amount > 0);
  const before = describeDebts(lines);
  if (Math.abs(before.deuda_total - expectedTotal) > CENT) {
    throw new WriteError(`La deuda es ${before.deuda_total}, no ${expectedTotal}: no se anotó nada (¿ya estaba anotada?). Revisá con ver_cliente.`);
  }
  const now = new Date();
  const ref = db.collection('debts').doc();
  transaction.set(ref, {
    ...dataScopeFields(account.uid, route.groupId),
    ...getRelatedClientReference(client),
    clientName: client.name,
    clientAddress: client.address || '',
    amount,
    createdAt: now,
  });
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: true,
    antes: before, despues: describeDebts([...lines, { ref, id: ref.id, amount, date: now }]),
  };
});

/**
 * Corrige el monto de una deuda anotada, como «Editar deuda» (useDebts.editDebt).
 * La deuda se elige por su monto actual (y la fecha si hay dos iguales).
 */
export const fixDebt = (
  db: Firestore, account: Account, clientId: string, currentAmount: number, newAmount: number, clients: Client[], date?: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (!Number.isFinite(newAmount) || newAmount <= 0 || newAmount > 10_000_000) {
    throw new WriteError(`Monto inválido: ${newAmount}. Para borrar una deuda pagada usá registrar_pago.`);
  }
  if (date !== undefined && !isValidIsoDate(date)) throw new WriteError(`Fecha inválida: ${date}. Usá aaaa-mm-dd.`);
  const { client, route } = await loadForWrite(db, transaction, account, clientId);
  const docs = await relatedRecords(db, transaction, account, route, 'debts', client, clients);
  const lines: DebtLine[] = docs.map((doc) => ({
    ref: doc.ref, id: doc.id, amount: Number(doc.data().amount) || 0, date: parseDate(doc.data().createdAt),
  })).filter((line) => line.amount > 0);
  const before = describeDebts(lines);
  const matches = lines.filter((line) => Math.abs(line.amount - currentAmount) <= CENT
    && (date === undefined || (line.date && toLocalDateString(line.date) === date)));
  if (!matches.length) throw new WriteError(`No hay una deuda de ${currentAmount}${date ? ` del ${date}` : ''}: no se cambió nada.`);
  if (matches.length > 1) throw new WriteError(`Hay ${matches.length} deudas de ${currentAmount}: pasá también la fecha.`);
  const [line] = matches;
  if (Math.abs(line.amount - newAmount) <= CENT) {
    return { cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: false, antes: before, despues: before };
  }
  transaction.update(line.ref, { amount: newAmount });
  return {
    cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: true,
    antes: before, despues: describeDebts(lines.map((entry) => (entry === line ? { ...entry, amount: newAmount } : entry))),
  };
});

/**
 * Pasa todas las deudas de una ficha a otra del mismo reparto (otra persona de
 * la casa se hace cargo): cada deuda conserva su monto y su fecha y pasa a
 * apuntar a la otra ficha, como hace la fusión con las deudas de la copia. No
 * es un pago: no se borra ninguna. `expectedTotal` es la deuda de la ficha de
 * origen que se leyó antes: si cambió, no se mueve nada.
 */
export const moveDebts = (
  db: Firestore, account: Account, fromId: string, toId: string, expectedTotal: number, clients: Client[],
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (fromId === toId) throw new WriteError('Son la misma ficha.');
  if (!Number.isFinite(expectedTotal) || expectedTotal <= 0) throw new WriteError(`deuda_esperada inválida: ${expectedTotal}.`);
  const from = await loadForWrite(db, transaction, account, fromId);
  const to = await loadForWrite(db, transaction, account, toId);
  if (from.client.isNote || to.client.isNote) throw new WriteError('Las notas no tienen deudas.');
  if (from.route.id !== to.route.id) throw new WriteError('Las dos fichas tienen que ser del mismo reparto.');
  if (getStableClientId(from.client) === getStableClientId(to.client)) {
    throw new WriteError('Las dos fichas son del mismo cliente: las deudas ya se ven en las dos.');
  }
  const linesOf = (docs: QueryDocumentSnapshot[]): DebtLine[] => docs.map((doc) => ({
    ref: doc.ref, id: doc.id, amount: Number(doc.data().amount) || 0, date: parseDate(doc.data().createdAt),
  })).filter((line) => line.amount > 0);
  const identity = buildClientIdentityIndex(clients);
  const docs = (await fullScopeRead(db, transaction, account, from.route, 'debts')).flatMap((snap) => snap.docs)
    .filter((doc) => belongsToProfileScope(doc.data(), account.uid, from.route.groupId));
  const of = (client: Client) => docs.filter((doc) => getRelatedRecordStableClientId(doc.data() as any, identity) === getStableClientId(client));
  const fromLines = linesOf(of(from.client));
  const toLines = linesOf(of(to.client));
  const before = describeDebts(fromLines);
  if (!fromLines.length) throw new WriteError(`«${from.client.name}» no tiene deudas: no se movió nada.`);
  if (Math.abs(before.deuda_total - expectedTotal) > CENT) {
    throw new WriteError(`La deuda de «${from.client.name}» es ${before.deuda_total}, no ${expectedTotal}: no se movió nada. Revisá con ver_cliente.`);
  }
  for (const line of fromLines) {
    transaction.update(line.ref, {
      ...getRelatedClientReference(to.client),
      clientName: to.client.name,
      clientAddress: to.client.address || '',
    });
  }
  return {
    cliente_id: to.client.id, nombre: to.client.name, reparto: to.route.name, cambiado: true,
    antes: { [from.client.name]: before, [to.client.name]: describeDebts(toLines) },
    despues: { [from.client.name]: describeDebts([]), [to.client.name]: describeDebts([...toLines, ...fromLines]) },
    deudas_movidas: fromLines.length,
  };
});

export const RELATIONSHIPS: Record<string, string> = {
  conyuge: 'conyuge', padre_madre: 'hijo_a', hijo_a: 'padre_madre', hermano_a: 'hermano_a', suegro_a: 'yerno_nuera',
  yerno_nuera: 'suegro_a', abuelo_a: 'nieto_a', nieto_a: 'abuelo_a', tio_a: 'sobrino_a', sobrino_a: 'tio_a',
  primo_a: 'primo_a', cunado_a: 'cunado_a', otro: 'otro',
};

/**
 * Parentesco entre dos fichas, en las dos (useClients.addRelationship /
 * removeRelationship): `type` es el de la segunda ficha para la primera
 * («padre_madre»: la otra es su padre o madre) y la otra recibe el inverso.
 */
export const setRelationship = (
  db: Firestore, account: Account, clientId: string, otherId: string, type: string | null, sameHousehold: boolean,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (clientId === otherId) throw new WriteError('Son la misma ficha.');
  if (type !== null && !RELATIONSHIPS[type]) throw new WriteError(`Parentesco desconocido: ${type}. Usá ${Object.keys(RELATIONSHIPS).join(', ')}.`);
  const a = await loadForWrite(db, transaction, account, clientId);
  const b = await loadForWrite(db, transaction, account, otherId);
  if (a.client.isNote || b.client.isNote) throw new WriteError('Las notas no tienen parentesco.');
  if (a.route.id !== b.route.id) throw new WriteError('Las dos fichas tienen que ser del mismo reparto.');
  const view = (client: Client) => (client.relationships?.[otherId]
    ? { con: b.client.name, parentesco: client.relationships[otherId], mismo_hogar: client.sameHousehold?.[otherId] !== false }
    : null);
  const before = view(a.client);
  const base = { cliente_id: a.client.id, nombre: a.client.name, reparto: a.route.name };
  if (type === null) {
    if (!before && !b.client.relationships?.[clientId]) return { ...base, cambiado: false, antes: null, despues: null };
    transaction.update(a.ref, { [`relationships.${otherId}`]: FieldValue.delete(), [`sameHousehold.${otherId}`]: FieldValue.delete() });
    transaction.update(b.ref, { [`relationships.${clientId}`]: FieldValue.delete(), [`sameHousehold.${clientId}`]: FieldValue.delete() });
    return { ...base, cambiado: true, antes: before, despues: null };
  }
  const inverse = RELATIONSHIPS[type];
  const after = { con: b.client.name, parentesco: type, mismo_hogar: sameHousehold };
  const same = before && before.parentesco === type && before.mismo_hogar === sameHousehold
    && b.client.relationships?.[clientId] === inverse && b.client.sameHousehold?.[clientId] === sameHousehold
    && a.client.sameHousehold?.[otherId] === sameHousehold;
  if (same) return { ...base, cambiado: false, antes: before, despues: after };
  transaction.update(a.ref, { [`relationships.${otherId}`]: type, [`sameHousehold.${otherId}`]: sameHousehold });
  transaction.update(b.ref, { [`relationships.${clientId}`]: inverse, [`sameHousehold.${clientId}`]: sameHousehold });
  return { ...base, cambiado: true, antes: before, despues: after };
});

/**
 * Días de pago de la deuda (Deudas → días de pago, PaymentScheduleModal):
 * todos los meses entre dos días, o entre dos fechas; null lo quita. Con
 * recordar, la app avisa en el teléfono de Jonathan como si lo hubiera puesto él.
 */
export const setPaymentSchedule = (
  db: Firestore, account: Account, clientId: string, schedule: PaymentSchedule | null,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  if (schedule && !isValidPaymentSchedule(schedule)) throw new WriteError('Días de pago inválidos: días del 1 al 31, o fechas aaaa-mm-dd con la segunda igual o después de la primera.');
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Las notas no tienen días de pago.');
  const value = schedule?.remind ? { ...schedule, remindBy: account.uid } : schedule;
  const view = (entry: PaymentSchedule | null | undefined) => (!entry || !isValidPaymentSchedule(entry) ? null
    : entry.kind === 'monthly'
      ? { todos_los_meses: { desde_dia: entry.fromDay, hasta_dia: entry.toDay }, recordar: entry.remind }
      : { entre_fechas: { desde: entry.from, hasta: entry.to || entry.from }, recordar: entry.remind });
  const before = view(client.paymentSchedule);
  const changed = JSON.stringify(client.paymentSchedule ?? null) !== JSON.stringify(value ?? null);
  if (changed) transaction.update(ref, { paymentSchedule: value, updatedAt: new Date() });
  return { cliente_id: client.id, nombre: client.name, reparto: route.name, cambiado: changed, antes: before, despues: view(value) };
});

/**
 * «Ya no es cliente» / Reactivar de Editar cliente (handleToggleInactive):
 * inactivo lo pasa al directorio sin días; reactivar solo saca la marca (sigue
 * en el directorio hasta que se lo agende).
 */
export const setInactive = (
  db: Firestore, account: Account, clientId: string, inactive: boolean,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const loaded = await loadForWrite(db, transaction, account, clientId);
  const { client, route } = loaded;
  if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
  const before = { inactivo: !!client.isInactive, frecuencia: FREQ_LABELS[client.freq] || client.freq, dias: clientDays(client) };
  const base = { cliente_id: client.id, nombre: client.name, reparto: route.name };
  if (!!client.isInactive === inactive) return { ...base, cambiado: false, antes: before, despues: before };
  if (inactive) {
    if (client.alarm) throw new WriteError('La ficha tiene una alarma: quitala desde la app.');
    if (Array.isArray(client.visitCommands) && client.visitCommands.length) {
      throw new WriteError('La ficha tiene un Listo pendiente de aplicar desde la app; reintentar en unos segundos.');
    }
    transaction.update(loaded.ref, {
      isInactive: true, freq: 'on_demand', visitDay: 'Sin Asignar', visitDays: [], updatedAt: new Date(),
      // Lo propio de cada día no debe volver si después se lo agenda de nuevo.
      ...dayFieldsAfterDaysChange(loaded.client, clientDays(loaded.client), []),
    });
    return { ...base, cambiado: true, antes: before, despues: { inactivo: true, frecuencia: FREQ_LABELS.on_demand, dias: [] } };
  }
  transaction.update(loaded.ref, { isInactive: false, updatedAt: new Date() });
  return { ...base, cambiado: true, antes: before, despues: { ...before, inactivo: false } };
});

/** Saca un teléfono de la ficha (Editar cliente → Teléfonos); si era el principal, pasa a serlo el primero que queda. */
export const removePhone = (
  db: Firestore, account: Account, clientId: string, number: string,
): Promise<ChangeResult> => db.runTransaction(async (transaction) => {
  const key = normalizePhoneForComparison(number);
  if (!key) throw new WriteError(`Teléfono inválido: «${number}».`);
  const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
  if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
  const before = getClientPhones(client);
  const view = (list: typeof before) => list.map((phone) => ({ numero: phone.number, principal: phone.isPrimary }));
  const kept = before.filter((phone) => normalizePhoneForComparison(phone.number) !== key);
  const base = { cliente_id: client.id, nombre: client.name, reparto: route.name };
  if (kept.length === before.length) throw new WriteError(`La ficha no tiene el ${number} (tiene ${before.map((p) => p.number).join(', ') || 'ninguno'}).`);
  const phones = sanitizeClientPhones(kept);
  const principal = getPrimaryClientPhone(phones)?.number || '';
  transaction.update(ref, { phones, phone: principal, updatedAt: new Date() });
  return {
    ...base, cambiado: true, antes: view(before), despues: view(phones),
    ...(phones.length ? {} : { aviso: 'La ficha quedó sin teléfono: no va a tener WhatsApp ni avisos.' }),
  };
});

const ADDRESS_TYPES: Record<string, ClientAddress['type']> = { casa: 'home', trabajo: 'work', otra: 'other' };
const ADDRESS_LABELS: Record<ClientAddress['type'], string> = { home: 'casa', work: 'trabajo', other: 'otra' };

/**
 * Suma otra ubicación guardada a la ficha (Editar cliente → Ubicación →
 * agregar), hasta 10. Con principal=true pasa a ser la primera: la que muestra
 * la tarjeta y ordena el recorrido. Con link, las coordenadas salen de él antes
 * de escribir; si no se pueden sacar no se guarda nada.
 */
export const addLocation = async (
  db: Firestore, account: Account, clientId: string,
  fields: { type: string; address: string; mapsLink?: string; primary: boolean },
): Promise<ChangeResult> => {
  const type = ADDRESS_TYPES[plain(fields.type)];
  if (!type) throw new WriteError(`Tipo desconocido: ${fields.type}. Usá casa, trabajo u otra.`);
  const address = fields.address.trim();
  if (!address) throw new WriteError('Falta la dirección.');
  const rawLink = fields.mapsLink?.trim();
  const mapsLink = rawLink ? normalizeGoogleMapsLink(rawLink) : '';
  if (rawLink && !mapsLink) throw new WriteError(`No es un link de Google Maps: «${rawLink}».`);
  const point = mapsLink ? await resolveMapsCoordinates(mapsLink).catch(() => null) : null;
  if (mapsLink && !point) throw new WriteError('No se pudieron sacar coordenadas del link: no se guardó nada. Pedí un link de un punto marcado en el mapa.');
  if (fields.primary && !point) throw new WriteError('Para que sea la principal hace falta el link de Maps (ordena el recorrido).');
  return db.runTransaction(async (transaction) => {
    const { ref, client, route } = await loadForWrite(db, transaction, account, clientId);
    if (client.isNote) throw new WriteError('Eso es una nota del día, no un cliente.');
    const saved = getClientAddresses(client);
    const view = (list: ClientAddress[]) => list.map((entry, index) => ({
      tipo: ADDRESS_LABELS[entry.type] || entry.type, direccion: entry.address, link_maps: entry.mapsLink, principal: index === 0,
    }));
    const base = { cliente_id: client.id, nombre: client.name, reparto: route.name };
    const existing = saved.find((entry) => plain(entry.address) === plain(address) && (!mapsLink || entry.mapsLink === mapsLink));
    if (existing && (!fields.primary || saved[0] === existing)) return { ...base, cambiado: false, antes: view(saved), despues: view(saved) };
    if (!existing && saved.length >= 10) throw new WriteError('La ficha ya tiene 10 ubicaciones guardadas.');
    const entry: ClientAddress = existing || {
      id: `address-${Date.now()}`, type, address, mapsLink,
      lat: point ? formatCoordinate(point.lat) : '', lng: point ? formatCoordinate(point.lng) : '',
    };
    const rest = saved.filter((candidate) => candidate !== existing);
    const addresses = sanitizeClientAddresses(fields.primary ? [entry, ...rest] : [...rest, entry]);
    transaction.update(ref, {
      addresses, ...(fields.primary ? locationFields(addresses[0]) : {}), updatedAt: new Date(),
    });
    return { ...base, cambiado: true, antes: view(saved), despues: view(addresses) };
  });
};
