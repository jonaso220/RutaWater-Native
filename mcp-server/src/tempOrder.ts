import { FieldPath, FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Account } from './routes';

// Orden especial de una fecha (Jonathan, 14/12/2026). El Mapa del reparto
// (RutaWater-Mapa) puede aplicar un orden solo para los clientes de una fecha
// —los 74 del martes 15 y no los 99 de los martes— y deja anotado en
// settings/<cuenta>.mapTemporaryOrders qué número tenía cada ficha y cuál le
// puso. Pasada la fecha, cada ficha que siga con el número aplicado vuelve al
// que tenía. El mapa lo hace al abrirlo; esto lo hace el vigilante en cada
// vuelta, para que no dependa de que alguien abra el mapa.

export const TEMP_FIELD = 'mapTemporaryOrders';

export interface TempOrder {
  routeId: string;
  day: string;
  date: string;
  previous: Record<string, number | null>;
  applied: Record<string, number>;
}

export interface RestoreWrite { id: string; position: number | null }

/**
 * Qué fichas vuelven a su número anterior: solo las que siguen con el número
 * que les puso el orden especial. Las que alguien movió después (o ya no
 * existen) quedan como están.
 */
export const planRestore = (
  record: TempOrder, current: ReadonlyMap<string, number | undefined>,
): RestoreWrite[] => Object.entries(record.applied || {})
  .filter(([id, order]) => current.get(id) === order)
  .map(([id]) => ({ id, position: typeof record.previous?.[id] === 'number' ? record.previous[id] : null }));

const validRecord = (value: any): value is TempOrder => !!value && typeof value.routeId === 'string'
  && typeof value.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(value.date || ''))
  && !!value.applied && typeof value.applied === 'object';

export interface RestoreResult { reparto: string; dia: string; fecha: string; fichas_vueltas: number; fichas_movidas_despues: number }

/**
 * Vuelve al orden habitual los órdenes especiales cuya fecha ya pasó. Cada uno
 * en una transacción: relee las fichas, escribe y borra la anotación. Lee un
 * solo documento cuando no hay nada vencido.
 */
export const restoreDueOrders = async (
  db: Firestore, account: Account, today: string, dryRun = false,
): Promise<RestoreResult[]> => {
  const settingsRef = db.collection('settings').doc(account.settingsDocId);
  const records = (await settingsRef.get()).data()?.[TEMP_FIELD];
  if (!records || typeof records !== 'object') return [];
  const results: RestoreResult[] = [];
  for (const [key, record] of Object.entries(records as Record<string, unknown>)) {
    if (!validRecord(record) || record.date >= today) continue;
    const route = account.routes.find((candidate) => candidate.id === record.routeId);
    if (!route) continue;
    const ids = Object.keys(record.applied);
    const result = await db.runTransaction(async (transaction) => {
      const refs = ids.map((id) => db.collection('clients').doc(id));
      const snaps = refs.length ? await transaction.getAll(...refs) : [];
      const current = new Map<string, number | undefined>();
      snaps.forEach((snap) => {
        const order = snap.exists ? snap.data()?.listOrders?.[record.day] : undefined;
        current.set(snap.id, typeof order === 'number' ? order : undefined);
      });
      const writes = planRestore(record, current);
      if (!dryRun) {
        writes.forEach(({ id, position }) => {
          transaction.update(db.collection('clients').doc(id), new FieldPath('listOrders', record.day),
            position === null ? FieldValue.delete() : position);
        });
        transaction.update(settingsRef, new FieldPath(TEMP_FIELD, key), FieldValue.delete());
      }
      return { fichas_vueltas: writes.length, fichas_movidas_despues: ids.length - writes.length };
    });
    results.push({ reparto: route.name, dia: record.day, fecha: record.date, ...result });
  }
  return results;
};
