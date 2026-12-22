import { useCallback, useRef, useMemo } from 'react';
import { CREDITS_COLLECTION } from '../utils/creditMath';
import { Alert } from 'react-native';
import i18n from '../i18n';
import { enqueueVisitCommand } from '../services/visitCompletion';
import { createVisitCommand, undoForCompletedClient, newVisitId, scheduleChanged, VisitCommand } from '../utils/visitCompletion';
import firestore, { FirebaseFirestoreTypes } from '@react-native-firebase/firestore';
import { useQueryClient } from '@tanstack/react-query';
import { db } from '../config/firebase';
import { Client, ClientAddress, RELATIONSHIP_INVERSE } from '../types';
import { normalizeText, fuzzyMatch, matchScore, getNextVisitDate, toLocalDateString, parseDate, alarmScheduleFields, resolveAlarmTargetDay } from '../utils/helpers';
import { normalizeGoogleMapsLink } from '../utils/googleMapsLink';
import { alarmTargetsDay } from '../utils/alarmReconciliation';
import { findExactClientMatch, planDuplicateClientCleanup } from '../utils/clientDuplicates';
import { getDirectoryDeliveryHistoryUpdate, getLastVisitDate } from '../utils/recency';
import { carryOverToKeeper, planClearCompleted } from '../utils/clearCompleted';
import { ALL_DAYS, Frequency, RecurringFrequency } from '../constants/products';
import {
  scheduleClientAlarm,
  cancelClientAlarm,
  cancelAlarmsThenMutate,
  ClientAlarmSnapshot,
  persistAlarmOrRollbackTrigger,
  restoreClientAlarmSnapshots,
  runSerializedAlarmMutation,
  requestNotificationPermission,
} from '../services/notifications';
import { useClientsQuery, clientsQueryKey } from './queries/useClientsQuery';
import { reportError } from '../lib/crashReporting';
import { planPositionChange } from '../utils/clientOrder';
import {
  getClientAddresses, getClientAddressSearchText, getClientLocationForDay, locationFields,
} from '../utils/clientAddresses';
import { useClientsStore } from '../stores/clientsStore';
import { toExistingClientUpdate } from '../utils/clientWriteData';
import { dataScopeFields, dataScopeQuery } from '../utils/dataScope';
import { getRelatedClientReference } from '../utils/clientIdentity';
import { createClientDocument, isClientLimitError } from '../services/clientCreation';
import { fillClientCoordinates, touchesLocation } from '../services/clientCoordinates';
import { deleteUnusedHousePhotos } from '../services/housePhotos';
import { carryOverHousePhotos, getHousePhotos, sanitizeHousePhotos, withHousePhotos } from '../utils/housePhotos';
import { clientVisitDays, dayFieldsAfterDaysChange, starUpdateForDay } from '../utils/clientDays';
import { getClientPhoneSearchText, getClientPhones } from '../utils/clientPhones';
import { ClientBillingInfo, sanitizeClientBillingInfo } from '../utils/clientBillingInfo';
import { awaitWriteWithinGrace, settleWriteWithinGrace } from '../utils/pendingWrite';

interface UseClientsProps {
  userId: string;
  groupId?: string;
  scopeReadVersion?: number;
}

const alarmSnapshotForClient = (
  client: Client | undefined,
  preferredDay?: string,
  ownerUid?: string,
): ClientAlarmSnapshot | null => {
  if (!client?.alarm) return null;
  if (
    typeof client.alarmScheduledFor === 'number'
    && client.alarmScheduledFor <= Date.now()
  ) return null;
  const targetDay = client.alarmDay
    || preferredDay
    || (client.visitDays && client.visitDays.length > 0 ? client.visitDays[0] : undefined)
    || client.visitDay;
  const timing = alarmScheduleFields(client, targetDay);
  return {
    clientId: client.id,
    clientName: client.name || '',
    address: getClientLocationForDay(client, timing.targetDay).address,
    time: client.alarm,
    targetDay: timing.targetDay,
    specificDate: timing.specificDate,
    nextVisitDate: timing.nextVisitDate,
    intervalWeeks: timing.intervalWeeks,
    scheduledFor: typeof client.alarmScheduledFor === 'number'
      ? client.alarmScheduledFor
      : undefined,
    scopeKey: client.groupId || client.userId,
    ownerUid,
  };
};

const alarmSnapshotsForClients = (
  clients: Array<Client | undefined>,
  ownerUid?: string,
): ClientAlarmSnapshot[] => clients
  .map((client) => alarmSnapshotForClient(client, undefined, ownerUid))
  .filter((snapshot): snapshot is ClientAlarmSnapshot => snapshot !== null);

// Comparator for a single day's list: prefer listOrders[day], fall back to the
// legacy single `listOrder`, and push clients with no order to the end.
// (Identical to the inline sort getAllDayClients used before it was cached.)
const compareDayOrder = (day: string) => (a: Client, b: Client) => {
  const hasOrderA = a.listOrders && typeof a.listOrders[day] === 'number';
  const hasOrderB = b.listOrders && typeof b.listOrders[day] === 'number';
  let orderA: number, orderB: number;
  if (hasOrderA) {
    orderA = a.listOrders![day];
  } else {
    orderA = (a.listOrder ?? 0) > 1000000 ? 999999 + ((a.listOrder ?? 0) / 1e15) : (a.listOrder || 999999);
  }
  if (hasOrderB) {
    orderB = b.listOrders![day];
  } else {
    orderB = (b.listOrder ?? 0) > 1000000 ? 999999 + ((b.listOrder ?? 0) / 1e15) : (b.listOrder || 999999);
  }
  return orderA - orderB;
};

// How long an edit waits for the server before trusting Firestore's offline
// queue. Online acknowledgements (and rejections) normally arrive well within.
const CLIENT_WRITE_GRACE_MS = 1500;
const MARK_DONE_GUARD_MS = 1500;
// Para escrituras que la pantalla espera: sin conexión siguen en la cola local
// y no deben dejar un modal en «guardando» hasta que vuelva la señal.
const settleClientWrite = <T>(write: Promise<T>, context: string): Promise<T | undefined> =>
  settleWriteWithinGrace(write, CLIENT_WRITE_GRACE_MS, (error) => reportError(error, context));

export interface UpdateClientOptions {
  // Resolve only once the server acknowledged the write. Callers that confirm
  // success to the user as a distinct step (AI orders) need this.
  waitForServer?: boolean;
}

export const useClients = ({ userId, groupId, scopeReadVersion = 0 }: UseClientsProps) => {
  // Data source: TanStack Query holds the live array fed by a perpetual
  // Firestore listener (see useClientsQuery). isPending stays true until
  // the first snapshot arrives, mirroring the old `loading` boolean.
  const clientsQuery = useClientsQuery({ userId, groupId, scopeReadVersion });
  // useMemo to keep the reference stable while data is still undefined:
  // a bare `?? []` would create a new array each render, causing downstream
  // effects (StoreSync, getAllDayClients, etc.) to fire spuriously.
  const clients = useMemo<Client[]>(
    () => clientsQuery.snapshotReady ? (clientsQuery.data ?? []) : [],
    [clientsQuery.data, clientsQuery.snapshotReady],
  );
  // A cached query can be `success` before the newly attached Firestore
  // listener emits its first authoritative snapshot for this scope.
  const loading = clientsQuery.isPending || !clientsQuery.snapshotReady;

  const queryClient = useQueryClient();
  const cacheKey = useMemo(
    () => clientsQueryKey(groupId || userId, scopeReadVersion),
    [userId, groupId, scopeReadVersion],
  );
  // Optimistic-update helper: writes directly into the React Query cache so
  // consumers see the change immediately. The Firestore listener will
  // overwrite this with the authoritative server state on its next snapshot.
  // Returns the array now in the cache so callers can publish the very same
  // reference elsewhere.
  const setClientsCache = useCallback(
    (updater: (prev: Client[]) => Client[]): Client[] | undefined => (
      queryClient.setQueryData<Client[]>(cacheKey, (prev) => updater(prev ?? []))
    ),
    [queryClient, cacheKey],
  );

  // Ref sincrónico: siempre tiene los datos más recientes de clients
  // Evita race condition cuando se asignan posiciones rápidamente
  const clientsRef = useRef<Client[]>(clients);
  clientsRef.current = clients;
  const setClientAlarmCache = useCallback((
    clientId: string,
    alarm: string,
    alarmDay = '',
    alarmScheduledFor: number | null = null,
  ) => {
    const applyAlarm = (list: Client[]): Client[] => list.map((client) =>
      client.id === clientId ? { ...client, alarm, alarmDay, alarmScheduledFor } : client,
    );
    clientsRef.current = applyAlarm(clientsRef.current);
    const previousCache = queryClient.getQueryData<Client[]>(cacheKey);
    const nextCache = setClientsCache(applyAlarm);
    // Readers of the store (alarm checker, pickers) must see the alarm right
    // away. Publishing the cache's own array when the store mirrors it means
    // StoreSync's follow-up publish carries the same reference, so screens
    // that select `clients` do not re-render a second time.
    useClientsStore.setState((state) => ({
      clients: nextCache && state.clients === previousCache
        ? nextCache
        : applyAlarm(state.clients),
    }));
  }, [cacheKey, queryClient, setClientsCache]);
  // Guard against double-tap on markAsDone
  const markingDoneRef = useRef<Set<string>>(new Set());

  // Get ALL clients assigned to a day (including not-due), sorted by position
  // Normalization matches webapp: listOrders[day] is preferred, timestamps pushed to end
  // Precompute the filtered+sorted client list for every weekday ONCE per
  // clients change, instead of re-filtering and re-sorting the whole array on
  // every getAllDayClients/getVisibleClients call (several per render, per day).
  // Same filter as before: skip on_demand/completed; a client belongs to each
  // day in visitDays ∪ {visitDay}. Same per-day sort (compareDayOrder).
  const clientsByDay = useMemo(() => {
    const map: Record<string, Client[]> = {};
    ALL_DAYS.forEach((day) => { map[day] = []; });
    clients.forEach((c) => {
      if (c.freq === 'on_demand' || c.isCompleted) return;
      const days = new Set<string>();
      if (Array.isArray(c.visitDays)) c.visitDays.forEach((d) => days.add(d));
      if (c.visitDay) days.add(c.visitDay);
      days.forEach((d) => { if (map[d]) map[d].push(c); });
    });
    ALL_DAYS.forEach((day) => { map[day].sort(compareDayOrder(day)); });
    return map;
  }, [clients]);

  const getAllDayClients = useCallback((day: string): Client[] => {
    if (!day) return [];
    const cached = clientsByDay[day];
    if (cached) return cached;
    // Fallback for any day key outside ALL_DAYS (not used in practice).
    return clients
      .filter((c) => {
        if (c.freq === 'on_demand') return false;
        if (c.isCompleted) return false;
        return (c.visitDays && c.visitDays.includes(day)) || c.visitDay === day;
      })
      .sort(compareDayOrder(day));
  }, [clientsByDay, clients]);

  // Get visible (non-completed) clients for a specific day — sorted by assigned position
  const getVisibleClients = useCallback((day: string): Client[] => {
    return getAllDayClients(day);
  }, [getAllDayClients]);

  // Get completed clients for a specific day (only 'once' freq)
  const getCompletedClients = useCallback((day: string): Client[] => {
    return clients.filter((c) => {
      if (!c.isCompleted) return false;
      return (c.visitDays && c.visitDays.includes(day)) || c.visitDay === day;
    });
  }, [clients]);

  // Get directory (all clients, searchable with fuzzy match)
  // El orden alfabético se calcula una vez por cambio de datos (y recién cuando
  // el Directorio lo pide), no en cada filtro ni en cada letra del buscador.
  const getDirectoryByName = useMemo(() => {
    let sorted: Client[] | null = null;
    return (): Client[] => {
      if (!sorted) {
        sorted = clients
          .filter((c) => !c.isNote)
          .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      }
      return sorted;
    };
  }, [clients]);

  const getFilteredDirectory = useCallback((searchTerm: string, filter: string = 'all'): Client[] => {
    const hasSearch = !!searchTerm.trim();
    const inFilter = getDirectoryByName()
      .filter((c) => {
        if (filter === 'all') return true;
        if (filter === 'inactive') return !!c.isInactive;
        // Los ex-clientes ("inactivo") salen de todos los filtros de trabajo.
        // (El filtro Deuda se resuelve a nivel de pantalla, así que ahí sí aparecen.)
        if (c.isInactive) return false;
        if (filter === 'no_location') {
          return !getClientAddresses(c).some((location) =>
            !!(location.lat && location.lng) || !!location.mapsLink,
          );
        }
        if (filter === 'sin_frecuencia') return c.freq === 'once' || c.freq === 'on_demand';
        return c.freq === filter;
      });
    if (!hasSearch) return inFilter;
    const matcher = fuzzyMatch(searchTerm);
    // A igual puntaje queda el orden alfabético: el orden de una lista es estable.
    return inFilter
      .map((c) => ({ c, fields: [c.name || '', getClientAddressSearchText(c), getClientPhoneSearchText(c)] as const }))
      .filter(({ fields }) => matcher(...fields))
      .map(({ c, fields }) => ({ c, score: matchScore(searchTerm, ...fields) }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.c);
  }, [getDirectoryByName]);

  // Directory category counts (excluding notes)
  const directoryCounts = useMemo(() => {
    const all = clients.filter((c) => !c.isNote);
    const counts: Record<string, number> = {
      total: all.length,
      weekly: 0,
      biweekly: 0,
      triweekly: 0,
      monthly: 0,
      once: 0,
      on_demand: 0,
      sin_frecuencia: 0,
      recurrencia: 0,
      no_location: 0,
      inactive: 0,
    };
    all.forEach((c) => {
      // Los inactivos solo cuentan en "Todos" (total) y en su propio chip.
      if (c.isInactive) {
        counts.inactive++;
        return;
      }
      if (c.freq && counts[c.freq] !== undefined) counts[c.freq]++;
      if (c.freq === 'once' || c.freq === 'on_demand') {
        counts.sin_frecuencia++;
        counts.recurrencia++;
      }
      if (!getClientAddresses(c).some((location) =>
        !!(location.lat && location.lng) || !!location.mapsLink,
      )) counts.no_location++;
    });
    return counts;
  }, [clients]);

  // --- MUTATION FUNCTIONS ---

  // The immutable occurrence comes from the card the user tapped. Only the
  // command is queued offline; a shared transaction applies the delivery.
  const markAsDone = useCallback(async (
    clientId: string, client: Client, forDay?: string, intent?: VisitCommand,
  ): Promise<boolean> => {
    const command = intent || createVisitCommand(client, userId, forDay);
    if (!command) return false;
    if (markingDoneRef.current.has(clientId)) return true;
    markingDoneRef.current.add(clientId);
    // Offline the write only settles when the connection returns. Holding the
    // guard that long swallowed a second Listo after an Undo without queueing
    // it, so it covers the double tap and nothing more.
    const release = () => { markingDoneRef.current.delete(clientId); };
    const guard = setTimeout(release, MARK_DONE_GUARD_MS);
    try {
      // Do not hold the alarm mutex while a Firestore write waits offline:
      // the user's Undo command must remain available in that interval.
      await runSerializedAlarmMutation(clientId, () => cancelClientAlarm(clientId));
      return await enqueueVisitCommand(clientId, command);
    } catch (e) {
      reportError(e, 'Error marking as done');
      return false;
    } finally {
      clearTimeout(guard);
      release();
    }
  }, [userId]);

  const undoComplete = useCallback(async (client: Client) => {
    const command = undoForCompletedClient(client, userId);
    if (!command) {
      Alert.alert(i18n.t('home.visitUpdatedTitle'), i18n.t('home.visitConfirmedByOther'));
      return;
    }
    if (!await enqueueVisitCommand(client.id, command)) {
      Alert.alert(i18n.t('error'), i18n.t('editModal.saveError'));
    }
  }, [userId]);

  // Clear all completed clients for a day:
  // - Notes (isNote): delete permanently
  // - Real clients: move back to directory (on_demand) so they stay in the system,
  //   unless the customer already has another record (an extra order of a client
  //   on the route): then the completed one is deleted and its last delivery
  //   passes to the record that stays (planClearCompleted).
  const deleteAllCompleted = useCallback(async (day: string) => {
    try {
      const completed = getCompletedClients(day);
      if (completed.length === 0) return;
      const { actions, keeperDeliveries } = planClearCompleted(completed, clientsRef.current);
      const FieldValue = firestore.FieldValue;
      const loadedIds = new Set(clientsRef.current.map((candidate) => candidate.id));
      const byId = new Map(clientsRef.current.map((candidate) => [candidate.id, candidate]));
      type Write = (batch: FirebaseFirestoreTypes.WriteBatch) => void;
      const carriedPhotos: Partial<Client>[] = [];
      const writes: Array<{ ids: string[]; apply: Write }> = actions.map((action) => {
        const c = action.client;
        const ref = db.collection('clients').doc(c.id);
        if (action.kind === 'delete-note') return { ids: [c.id], apply: (batch) => { batch.delete(ref); } };
        if (action.kind === 'delete-extra') {
          // La ficha que queda hereda lo que solo tenía esta: facturación, días
          // de pago y parentescos. Los familiares pasan a apuntar a la que queda.
          const keeper = byId.get(action.keeperId);
          const keeperId = action.keeperId;
          const keeperUpdates: Record<string, unknown> = keeper ? { ...carryOverToKeeper(c, keeper) } : {};
          if (keeperUpdates.housePhotos) carriedPhotos.push({ housePhotos: keeperUpdates.housePhotos as Client['housePhotos'] });
          const related = Object.keys(c.relationships || {}).filter((relatedId) => loadedIds.has(relatedId));
          const relatedUpdates = related.map((relatedId) => {
            const target = byId.get(relatedId);
            const updates: Record<string, unknown> = {
              [`relationships.${c.id}`]: FieldValue.delete(),
              [`sameHousehold.${c.id}`]: FieldValue.delete(),
            };
            const inverseType = target?.relationships?.[c.id];
            if (keeper && relatedId !== keeperId) {
              if (inverseType && !target?.relationships?.[keeperId]) {
                updates[`relationships.${keeperId}`] = inverseType;
                updates[`sameHousehold.${keeperId}`] = target?.sameHousehold?.[c.id] !== false;
              }
              if (!keeper.relationships?.[relatedId]) {
                keeperUpdates[`relationships.${relatedId}`] = c.relationships?.[relatedId];
                keeperUpdates[`sameHousehold.${relatedId}`] = c.sameHousehold?.[relatedId] !== false;
              }
            }
            return { relatedId, updates };
          });
          return {
            ids: [c.id],
            apply: (batch) => {
              batch.delete(ref);
              relatedUpdates.forEach(({ relatedId, updates }) => {
                batch.update(db.collection('clients').doc(relatedId), updates);
              });
              if (Object.keys(keeperUpdates).length > 0) {
                batch.update(db.collection('clients').doc(keeperId), keeperUpdates);
              }
            },
          };
        }
        const historyUpdate = getDirectoryDeliveryHistoryUpdate(c);
        return {
          ids: [c.id],
          apply: (batch) => {
            batch.update(ref, {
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
              ...historyUpdate,
              alarm: '',
              alarmDay: '',
              alarmScheduledFor: null,
              updatedAt: new Date(),
            });
          },
        };
      });
      const deleted = new Set(actions.filter((action) => action.kind !== 'to-directory').map((action) => action.client.id));
      keeperDeliveries.forEach((date, keeperId) => {
        if (deleted.has(keeperId)) return;
        writes.push({
          ids: [],
          apply: (batch) => {
            batch.update(db.collection('clients').doc(keeperId), { lastDeliveredAt: date, updatedAt: new Date() });
          },
        });
      });

      // Varios cambios por elemento (familiares): lotes chicos para no pasar de 500 escrituras.
      const BATCH_SIZE = 100;
      for (let i = 0; i < writes.length; i += BATCH_SIZE) {
        const chunk = writes.slice(i, i + BATCH_SIZE);
        const chunkIds = chunk.flatMap((write) => write.ids);
        const batch = db.batch();
        chunk.forEach((write) => write.apply(batch));
        await cancelAlarmsThenMutate(
          () => alarmSnapshotsForClients(chunkIds.map((id) =>
            clientsRef.current.find((candidate) => candidate.id === id)
              || completed.find((candidate) => candidate.id === id),
          ).filter(Boolean) as Client[], userId),
          () => batch.commit(),
          chunkIds,
        );
      }
      deleteUnusedHousePhotos(
        actions.filter((action) => action.kind === 'delete-extra').map((action) => action.client),
        [...clientsRef.current.filter((candidate) => !deleted.has(candidate.id)), ...carriedPhotos],
      );
    } catch (e) {
      reportError(e, 'Error clearing completed');
    }
  }, [getCompletedClients]);

  // Remove a client from a specific day's route (move to directory only if last day)
  const deleteFromDay = useCallback(async (clientId: string, day: string) => {
    try {
      const client = clientsRef.current.find((c) => c.id === clientId);
      // Notes never belong in the directory. Removing their only route entry
      // must delete them instead of turning them into invisible on-demand docs.
      if (client?.isNote) {
        await cancelAlarmsThenMutate(
          () => alarmSnapshotsForClients([
            clientsRef.current.find((candidate) => candidate.id === clientId) || client,
          ], userId),
          () => db.collection('clients').doc(clientId).delete(),
          [clientId],
        );
        return;
      }
      const currentDays = client?.visitDays || [];

      if (currentDays.length > 1) {
        // Client has multiple days — only remove this one
        const remainingDays = currentDays.filter((d) => d !== day);
        const update: Partial<Client> = {
          scheduleRevision: newVisitId(),
          visitDays: remainingDays,
          visitDay: remainingDays[0],
          // Lo propio del día que se quita se va con él; si queda un solo
          // día, sus productos y su estrella pasan a ser los de la ficha.
          ...(client ? dayFieldsAfterDaysChange(client, clientVisitDays(client), clientVisitDays({ visitDays: remainingDays })) : {}),
        };
        if (client && alarmTargetsDay(client, day)) {
          update.alarm = '';
          update.alarmDay = '';
          update.alarmScheduledFor = null;
          await cancelAlarmsThenMutate(
            () => alarmSnapshotsForClients([
              clientsRef.current.find((candidate) => candidate.id === clientId) || client,
            ], userId),
            () => db.collection('clients').doc(clientId).update(update),
            [clientId],
          );
        } else {
          await settleClientWrite(db.collection('clients').doc(clientId).update(update), 'Error removing day');
        }
      } else {
        // Last (or only) day — move to directory. Sale de la ruta: su alarma
        // pendiente ya no corresponde (se cancela el trigger y el campo).
        const historyUpdate = client
          ? getDirectoryDeliveryHistoryUpdate(client)
          : { lastDeliveredAt: null, lastVisited: null };
        await cancelAlarmsThenMutate(
          () => alarmSnapshotsForClients([
            clientsRef.current.find((candidate) => candidate.id === clientId) || client,
          ], userId),
          () => db.collection('clients').doc(clientId).update({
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
            ...historyUpdate,
            alarm: '',
            alarmDay: '',
            alarmScheduledFor: null,
          }),
          [clientId],
        );
      }
    } catch (e) {
      reportError(e, 'Error deleting from day');
    }
  }, [userId]);

  // Renombrar debe reflejarse en deudas/transferencias: clientName queda
  // congelado al crearlas, y desactualizado partía la tarjeta del sheet en
  // dos y desincronizaba el filtro "con deuda" del directorio. Best-effort:
  // si esta parte falla, el rename principal ya quedó guardado.
  const syncClientNameToRelatedRecords = useCallback(async (clientId: string, name: string) => {
    try {
      const { field, value, additionalFilter } = dataScopeQuery(
        userId,
        groupId,
        scopeReadVersion,
      );
      await Promise.all((['debts', 'transfers', CREDITS_COLLECTION] as const).map(async (collection) => {
        let scopedQuery = db.collection(collection)
          .where(field, '==', value)
          .where('clientId', '==', clientId);
        if (additionalFilter) {
          scopedQuery = scopedQuery.where(
            additionalFilter.field,
            '==',
            additionalFilter.value,
          );
        }
        const snap = await scopedQuery.get();
        if (snap.empty) return;
        const batch = db.batch();
        snap.docs.forEach((docSnap) => batch.update(docSnap.ref, { clientName: name }));
        await batch.commit();
      }));
    } catch (e) {
      reportError(e, 'Error syncing clientName to debts/transfers');
    }
  }, [groupId, scopeReadVersion, userId]);

  // Generic update for client fields. Devuelve false si el write falló, para
  // que la UI avise en vez de asumir éxito. Por defecto no espera más que
  // CLIENT_WRITE_GRACE_MS al servidor: el cambio ya se ve en la lista y queda
  // en la cola offline de Firestore. `waitForServer` exige la confirmación
  // del servidor antes de dar el cambio por hecho.
  const updateClient = useCallback(async (
    clientId: string,
    data: Partial<Client>,
    options?: UpdateClientOptions,
  ): Promise<boolean> => {
    let write: Promise<void>;
    try {
      const current = clientsRef.current.find((candidate) => candidate.id === clientId);
      const updates = current && scheduleChanged(current, data)
        ? { ...data, scheduleRevision: newVisitId() } : data;
      write = db.collection('clients').doc(clientId).update(updates);
    } catch (e) {
      reportError(e, 'Error updating client');
      return false;
    }
    const nextName = typeof data.name === 'string' ? data.name.trim() : '';
    // Related records follow only a rename the server accepted, in the
    // background: the editor does not wait for two more queries and batches.
    void write.then(
      () => {
        // A saved location gets its coordinates from the Maps link, in the background.
        if (touchesLocation(data as Record<string, unknown>)) void fillClientCoordinates(clientId, data);
        return nextName ? syncClientNameToRelatedRecords(clientId, data.name as string) : undefined;
      },
      (e) => reportError(e, 'Error updating client'),
    );
    const outcome = options?.waitForServer
      ? await write.then(() => 'acknowledged' as const, () => 'failed' as const)
      : await awaitWriteWithinGrace(write, CLIENT_WRITE_GRACE_MS);
    return outcome !== 'failed';
  }, [syncClientNameToRelatedRecords]);

  // Schedule a client from the directory to a specific day/frequency.
  // mode='add' (default, used by directory ScheduleModal): when client already has a
  // pending order, create a NEW doc so both the existing and the new order coexist.
  // mode='replace' (used by AI when moving/changing a date): update the client's
  // current doc in place instead of duplicating.
  const scheduleFromDirectory = useCallback(async (
    clientData: Client,
    newDays: string[],
    newFreq: Frequency,
    newDate: string,
    newNotes: string,
    newProducts: Record<string, number>,
    mode: 'add' | 'replace' = 'add',
    selectedAddress?: ClientAddress,
  ) => {
    try {
      const scope = dataScopeFields(userId, groupId);
      const savedAddresses = getClientAddresses(clientData);
      const scheduledLocation = selectedAddress || savedAddresses[0];
      const scheduledLocationFields = locationFields(scheduledLocation);
      const newData: Record<string, any> = {
        customerId: clientData.customerId || clientData.id,
        name: clientData.name,
        phone: clientData.phone,
        phones: getClientPhones(clientData),
        addresses: savedAddresses,
        ...scheduledLocationFields,
        // La ubicación elegida al agendar vale para todos sus días: una
        // elección por día de una agenda anterior no debe pisarla. Lo mismo
        // los productos y la estrella: valen los que se eligen al agendar.
        addressByDay: {},
        productsByDay: {},
        starredByDay: {},
        ...scope,
        userId,
        freq: newFreq,
        scheduleRevision: newVisitId(),
        updatedAt: new Date(),
        notes: newNotes,
        isPinned: false,
        isCompleted: false,
        isStarred: false,
        isNote: false,
        // Scheduling an ex-client reactivates them: without this the client
        // runs in the route while still flagged "Inactivo" in the Directory.
        isInactive: false,
        alarm: '',
        alarmDay: '',
        alarmScheduledFor: null,
        products: newProducts || {},
        // completedAt pertenece al estado de un pedido once ya entregado. Al
        // abrir una agenda nueva se promueve al historial canónico y se limpia.
        completedAt: null,
        previousDeliveredAt: null,
      };

      const sourceLastDelivery = getLastVisitDate(clientData);
      if (sourceLastDelivery) newData.lastDeliveredAt = sourceLastDelivery;

      const wasInDirectory = clientData.freq === 'on_demand' || clientData.visitDay === 'Sin Asignar';
      const isPeriodic = newFreq !== 'once' && newFreq !== 'on_demand';
      if (wasInDirectory && isPeriodic) {
        // Activar una ficha empieza un ciclo nuevo, pero nunca borra la última
        // entrega real que usa Recurrencia para todo el hogar.
        newData.lastVisited = null;
        newData.doneFor = '';
      }

      if (newDate && newFreq === 'once') {
        // One-time order - place at the beginning
        const d = new Date(newDate + 'T12:00:00');
        const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
        const dayName = dayNames[d.getDay()];

        const existingInDay = clientsRef.current.filter(
          (c) =>
            c.freq !== 'on_demand' &&
            !c.isCompleted &&
            ((c.visitDays && c.visitDays.includes(dayName)) || c.visitDay === dayName),
        );

        let minOrder = 0;
        if (existingInDay.length > 0) {
          const orders = existingInDay.map((c) => {
            const order = c.listOrders?.[dayName] ?? c.listOrder ?? 0;
            return order > 100000 ? 0 : order;
          });
          minOrder = Math.min(...orders);
        }
        const newOrder = minOrder - 1;

        newData.visitDay = dayName;
        newData.visitDays = [dayName];
        newData.specificDate = newDate;
        newData.listOrder = newOrder;
        newData.listOrders = { [dayName]: newOrder };
      } else {
        // Periodic order - place at the end.
        // newDate here is an optional START anchor ("semanal a partir del 11/7"):
        // getNextVisitDate pushes the first visit to the first selected day on
        // or after it, and the first Listo clears it so the cycle continues.
        newData.visitDays = newDays;
        newData.visitDay = newDays[0];
        // '' (no null): la convención de "sin fecha" en todo el resto del
        // código es cadena vacía (addClient, EditClientModal).
        newData.specificDate = newDate || '';
        if (newDate) {
          // Start fresh from the chosen date: a stale lastVisited/doneFor from
          // a previous run of this client would otherwise pull the first visit
          // back near today (mirrors EditClientModal's reset on date change).
          newData.lastVisited = null;
          newData.doneFor = '';
        }

        const listOrders: Record<string, number> = {};
        newDays.forEach((day) => {
          const existingInDay = clientsRef.current.filter(
            (c) =>
              c.freq !== 'on_demand' &&
              !c.isCompleted &&
              ((c.visitDays && c.visitDays.includes(day)) || c.visitDay === day),
          );
          const maxOrder =
            existingInDay.length > 0
              ? Math.max(
                  ...existingInDay.map(
                    (c) => c.listOrders?.[day] ?? c.listOrder ?? 0,
                  ),
                )
              : -1;
          listOrders[day] = maxOrder + 1;
        });
        newData.listOrders = listOrders;
        newData.listOrder = listOrders[newDays[0]];
      }

      // Editing a recurring schedule (with or without a start date) is always
      // an update of the client's agenda — never a "new pending order on top".
      // The 'add' mode is meant for one-time extras (freq='once' with a date),
      // not for changing visitDays of an already-active recurring client.
      const isRecurringScheduleEdit = newFreq !== 'once' && newFreq !== 'on_demand';
      // Keep the synchronous scheduling source current between consecutive
      // household writes. Firestore snapshots arrive later; without this,
      // several relatives scheduled in one tap could receive the same order.
      const syncScheduledClientRef = (
        id: string,
        base: Client,
        appliedData: Record<string, any>,
      ) => {
        const scheduled = { ...base, ...appliedData, id } as Client;
        const index = clientsRef.current.findIndex((candidate) => candidate.id === id);
        if (index === -1) {
          clientsRef.current = [...clientsRef.current, scheduled];
        } else {
          clientsRef.current = clientsRef.current.map((candidate, i) =>
            i === index ? scheduled : candidate,
          );
        }
      };

      if (wasInDirectory) {
        // Reactivate existing client. newData pisa alarm:'' → cancelar también
        // el trigger programado para que no suene una alarma vieja.
        const updateData = toExistingClientUpdate(newData);
        await cancelAlarmsThenMutate(
          () => alarmSnapshotsForClients([
            clientsRef.current.find((candidate) => candidate.id === clientData.id) || clientData,
          ], userId),
          () => db.collection('clients').doc(clientData.id).update(updateData),
          [clientData.id],
        );
        syncScheduledClientRef(clientData.id, clientData, updateData);
        void fillClientCoordinates(clientData.id, updateData);
      } else if (mode === 'replace' || isRecurringScheduleEdit) {
        // Move/replace: update the existing pending-order doc in place
        // (e.g. user said "movélo del 29-4 al 6 de mayo"), or the user is
        // editing the recurring schedule of an already-active client.
        const updateData = toExistingClientUpdate(newData);
        await cancelAlarmsThenMutate(
          () => alarmSnapshotsForClients([
            clientsRef.current.find((candidate) => candidate.id === clientData.id) || clientData,
          ], userId),
          () => db.collection('clients').doc(clientData.id).update(updateData),
          [clientData.id],
        );
        syncScheduledClientRef(clientData.id, clientData, updateData);
        void fillClientCoordinates(clientData.id, updateData);
      } else {
        // Add: keep the existing order and add a new one (only reached for
        // freq='once' with a date — a one-time extra pedido).
        // Check if there's an existing on_demand duplicate to reuse (match by name + phone)
        const existingOnDemand = findExactClientMatch(
          clientsRef.current.filter(
            (candidate) => candidate.id !== clientData.id && candidate.freq === 'on_demand',
          ),
          clientData.name,
          clientData.phone,
        );

        if (existingOnDemand) {
          // Reuse the on_demand document instead of creating a new one
          const existingDelivery = getLastVisitDate(existingOnDemand);
          if (
            existingDelivery &&
            (!newData.lastDeliveredAt || existingDelivery.getTime() > newData.lastDeliveredAt.getTime())
          ) {
            newData.lastDeliveredAt = existingDelivery;
          }
          const housePhotos = sanitizeHousePhotos(clientData.housePhotos);
          newData.housePhotos = carryOverHousePhotos(existingOnDemand, { ...clientData, housePhotos }) || housePhotos;
          const updateData = toExistingClientUpdate(newData);
          await cancelAlarmsThenMutate(
            () => alarmSnapshotsForClients([
              clientsRef.current.find((candidate) => candidate.id === existingOnDemand.id)
                || existingOnDemand,
            ], userId),
            () => db.collection('clients').doc(existingOnDemand.id).update(updateData),
            [existingOnDemand.id],
          );
          syncScheduledClientRef(existingOnDemand.id, existingOnDemand, updateData);
          void fillClientCoordinates(existingOnDemand.id, updateData);
        } else {
          // El pedido extra es otro documento del mismo cliente humano. La
          // identidad estable permite sumar su entrega al hogar sin copiar
          // parentescos (evita que la copia aparezca como otro familiar).
          newData.lastDeliveredAt = getLastVisitDate(clientData);
          newData.housePhotos = sanitizeHousePhotos(clientData.housePhotos);
          newData.createdAt = new Date();
          const createdId = await createClientDocument(newData);
          syncScheduledClientRef(createdId, {
            ...clientData,
            relationships: {},
            sameHousehold: {},
          }, newData);
        }
      }
      return true;
    } catch (e) {
      reportError(e, 'Error scheduling client');
      if (isClientLimitError(e)) throw e;
      return false;
    }
  }, [groupId, userId]);

  // Toggle star on a client (optimistic update)
  // `day` es la lista desde la que se tocó: con varios días de visita, la
  // estrella es de la tarjeta de ese día y no de las otras.
  const toggleStar = useCallback(async (clientId: string, currentValue: boolean, day?: string) => {
    const newVal = !currentValue;
    try {
      const client = clientsRef.current.find((candidate) => candidate.id === clientId);
      await db.collection('clients').doc(clientId).update(
        client ? starUpdateForDay(client, day, newVal) : { isStarred: newVal },
      );
    } catch (e) {
      reportError(e, 'Error toggling star');
    }
  }, []);

  // Save alarm time for a client. Returns the scheduled fire date (or null
  // if the alarm was cleared / failed) so the UI can confirm to the user.
  const saveAlarm = useCallback(async (clientId: string, time: string, targetDay?: string): Promise<Date | null> => {
    try {
      if (time) {
        return await runSerializedAlarmMutation(clientId, async () => {
          // Sin permiso de notificaciones no hay alarma real: no escribir el
          // campo (la campana quedaría "activa" sin que nada vaya a sonar).
          const granted = await requestNotificationPermission();
          if (!granted) return null;

          const client = clientsRef.current.find((c) => c.id === clientId);
          // Prefer the day the user is currently viewing; fall back to the client's
          // configured visit day(s) so the alarm fires on the right delivery day.
          const resolvedDay = resolveAlarmTargetDay(client, targetDay);
          const previousAlarm = alarmSnapshotForClient(client, resolvedDay, userId);
          const fireAt = await scheduleClientAlarm(
            clientId,
            client?.name || '',
            client ? getClientLocationForDay(client, resolvedDay).address : '',
            time,
            {
              ...(client
                ? alarmScheduleFields(client, resolvedDay)
                : { targetDay: resolvedDay }),
              scopeKey: groupId || userId,
              ownerUid: userId,
            },
          );
          if (!fireAt) {
            // A native replacement may have invalidated the old trigger before
            // reporting failure. Reapply its snapshot while Firestore still has
            // the previous alarm value.
            if (previousAlarm) {
              await restoreClientAlarmSnapshots([previousAlarm]).catch((restoreError) => {
                reportError(restoreError, 'Error restoring previous alarm');
              });
            }
            return null;
          }
          // El campo se escribe solo si la notificación quedó programada de
          // verdad; si notifee falló, la UI no debe mostrar la campana activa.
          await persistAlarmOrRollbackTrigger(
            () => db.collection('clients').doc(clientId).update({
              alarm: time,
              alarmDay: resolvedDay || '',
              alarmScheduledFor: fireAt.getTime(),
            }),
            () => cancelClientAlarm(clientId),
            previousAlarm
              ? () => restoreClientAlarmSnapshots([previousAlarm])
              : undefined,
          );
          // Keep the synchronous source authoritative for any already-queued
          // save/remove operation; the Firestore listener may arrive later.
          setClientAlarmCache(clientId, time, resolvedDay || '', fireAt.getTime());
          return fireAt;
        });
      } else {
        await cancelAlarmsThenMutate(
          () => {
            const client = clientsRef.current.find((candidate) => candidate.id === clientId);
            const previousAlarm = alarmSnapshotForClient(client, targetDay, userId);
            return previousAlarm ? [previousAlarm] : [];
          },
          async (snapshots) => {
            // Defensive fallback for a stale UI callback whose client snapshot
            // has no alarm metadata, while a native trigger could still exist.
            if (snapshots.length === 0) {
              await cancelClientAlarm(clientId);
            }
            await db.collection('clients').doc(clientId).update({
              alarm: '',
              alarmDay: '',
              alarmScheduledFor: null,
            });
          },
          [clientId],
        );
        setClientAlarmCache(clientId, '');
        return null;
      }
    } catch (e) {
      reportError(e, 'Error saving alarm');
      return null;
    }
  }, [groupId, setClientAlarmCache, userId]);

  // Add a note (special client with isNote: true)
  const addNote = useCallback(async (
    notesText: string,
    date: string,
    freq: Exclude<Frequency, 'on_demand'> = 'once',
  ) => {
    try {
      const d = new Date(date + 'T12:00:00');
      const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
      const dayName = dayNames[d.getDay()];

      const scope = dataScopeFields(userId, groupId);

      // Place at beginning of day
      const existingInDay = clientsRef.current.filter(
        (c) =>
          c.freq !== 'on_demand' &&
          !c.isCompleted &&
          ((c.visitDays && c.visitDays.includes(dayName)) || c.visitDay === dayName),
      );
      let minOrder = 0;
      if (existingInDay.length > 0) {
        const orders = existingInDay.map((c) => {
          const order = c.listOrders?.[dayName] ?? c.listOrder ?? 0;
          return order > 100000 ? 0 : order;
        });
        minOrder = Math.min(...orders);
      }

      await settleClientWrite(db.collection('clients').add({
        ...scope,
        userId,
        isNote: true,
        name: 'NOTA',
        phone: '',
        address: '',
        notes: notesText,
        freq,
        specificDate: date,
        visitDays: [dayName],
        visitDay: dayName,
        listOrder: minOrder - 1,
        listOrders: { [dayName]: minOrder - 1 },
        products: {},
        isCompleted: false,
        isStarred: false,
        isPinned: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }), 'Error adding note');
      return true;
    } catch (e) {
      reportError(e, 'Error adding note');
      return false;
    }
  }, [groupId, userId]);

  // Update a standalone note without routing it through the full client editor.
  // Date remains the scheduling anchor for both one-time and recurring notes.
  const updateNote = useCallback(async (
    noteId: string,
    notesText: string,
    date: string,
    freq: Exclude<Frequency, 'on_demand'>,
  ): Promise<boolean> => {
    try {
      const note = clientsRef.current.find((c) => c.id === noteId);
      if (!note?.isNote) return false;

      const scheduledDate = new Date(date + 'T12:00:00');
      if (isNaN(scheduledDate.getTime())) return false;
      const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
      const newDay = dayNames[scheduledDate.getDay()];
      const oldDay = note.visitDay;
      const scheduleChanged = freq !== note.freq || date !== (note.specificDate || '') || newDay !== oldDay;

      let listOrder = note.listOrders?.[newDay] ?? note.listOrder ?? 0;
      let listOrders = { ...(note.listOrders || {}) };
      if (newDay !== oldDay) {
        if (oldDay) delete listOrders[oldDay];
        const existingInDay = clientsRef.current.filter(
          (c) =>
            c.id !== noteId &&
            c.freq !== 'on_demand' &&
            !c.isCompleted &&
            ((c.visitDays && c.visitDays.includes(newDay)) || c.visitDay === newDay),
        );
        const minOrder = existingInDay.reduce((min, c) => {
          const order = c.listOrders?.[newDay] ?? c.listOrder ?? 0;
          const normalized = order > 100000 ? 0 : order;
          return Math.min(min, normalized);
        }, 0);
        listOrder = minOrder - 1;
        listOrders[newDay] = listOrder;
      } else if (typeof listOrders[newDay] !== 'number') {
        listOrders[newDay] = listOrder;
      }

      const updates: Partial<Client> = {
        notes: notesText,
        freq,
        specificDate: date,
        visitDay: newDay,
        visitDays: [newDay],
        products: {},
        listOrder,
        listOrders,
        updatedAt: new Date() as any,
      };
      if (scheduleChanged) {
        updates.scheduleRevision = newVisitId();
        updates.isCompleted = false;
        updates.completedAt = null;
        updates.lastVisited = null;
        updates.doneFor = '';
      }

      await settleClientWrite(db.collection('clients').doc(noteId).update(updates), 'Error updating note');
      return true;
    } catch (e) {
      reportError(e, 'Error updating note');
      return false;
    }
  }, []);

  // Add a new client to a day's route or directory only
  const addClient = useCallback(async (
    name: string,
    address: string,
    phone: string,
    day: string,
    products: Record<string, number>,
    notes: string,
    mapsLink?: string,
    billing?: ClientBillingInfo,
    freq: RecurringFrequency = 'weekly',
  ) => {
    try {
      const scope = dataScopeFields(userId, groupId);
      // Solo los datos de facturación cargados: al re-guardar un contacto de
      // directorio existente no se deben borrar un RUT/email ya guardados.
      const billingInfo = Object.fromEntries(
        Object.entries(sanitizeClientBillingInfo(billing)).filter(([, value]) => !!value),
      ) as Partial<ClientBillingInfo>;

      const cleanProducts: Record<string, number> = {};
      Object.entries(products).forEach(([key, val]) => {
        if (val > 0) cleanProducts[key] = val;
      });

      const isDirectoryOnly = !day;

      let listOrder = 0;
      let listOrders: Record<string, number> = {};

      if (!isDirectoryOnly) {
        const existingInDay = clientsRef.current.filter(
          (c) =>
            c.freq !== 'on_demand' &&
            !c.isCompleted &&
            ((c.visitDays && c.visitDays.includes(day)) || c.visitDay === day),
        );
        const maxOrder =
          existingInDay.length > 0
            ? Math.max(
                ...existingInDay.map(
                  (c) => c.listOrders?.[day] ?? c.listOrder ?? 0,
                ),
              )
            : -1;
        listOrder = maxOrder + 1;
        listOrders = { [day]: maxOrder + 1 };
      }

      const newClientData = {
        ...scope,
        userId,
        name,
        address,
        phone,
        phones: phone.trim()
          ? [{ id: 'primary', number: phone.trim(), isPrimary: true }]
          : [],
        lat: '',
        lng: '',
        mapsLink: mapsLink || '',
        notes,
        ...billingInfo,
        freq: isDirectoryOnly ? 'on_demand' : freq,
        visitDay: isDirectoryOnly ? 'Sin Asignar' : day,
        visitDays: isDirectoryOnly ? [] : [day],
        specificDate: '',
        products: cleanProducts,
        listOrder,
        listOrders,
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

      const exactMatch = findExactClientMatch(clientsRef.current, name, phone);
      if (exactMatch?.freq === 'on_demand') {
        // Scheduling or re-saving the same directory contact must keep the
        // existing document id instead of creating another client document.
        // Its creator/scope remain unchanged when a teammate performs this.
        const updates = toExistingClientUpdate(newClientData);
        // Lo que el formulario dejó vacío no pisa lo que la ficha ya tenía
        // guardado: ubicación, notas, teléfonos extra y la estrella.
        const sameLink = (mapsLink || '').trim() === (exactMatch.mapsLink || '').trim();
        if (!mapsLink?.trim()) delete updates.mapsLink;
        if (!mapsLink?.trim() || sameLink) {
          delete updates.lat;
          delete updates.lng;
        }
        if (!address.trim()) delete updates.address;
        if (!notes.trim()) delete updates.notes;
        // La coincidencia es por nombre y teléfono: el principal no cambió.
        delete updates.phone;
        delete updates.phones;
        delete updates.isStarred;
        delete updates.isPinned;
        // Agenda nueva: lo propio de cada día de una agenda anterior no debe tapar lo recién cargado.
        updates.addressByDay = {};
        updates.productsByDay = {};
        updates.starredByDay = {};
        await settleClientWrite(db.collection('clients').doc(exactMatch.id).update(updates), 'Error adding client');
        void fillClientCoordinates(exactMatch.id, updates);
        return;
      }
      if (exactMatch && isDirectoryOnly) {
        // The person already has an order. Preserve its order fields and only
        // fill contact data supplied by this directory-only intake.
        const contactUpdates: Record<string, any> = { updatedAt: new Date() };
        if (address.trim()) contactUpdates.address = address;
        if (phone.trim()) contactUpdates.phone = phone;
        if (notes.trim()) contactUpdates.notes = notes;
        if (mapsLink?.trim()) contactUpdates.mapsLink = mapsLink;
        Object.assign(contactUpdates, billingInfo);
        await settleClientWrite(db.collection('clients').doc(exactMatch.id).update(contactUpdates), 'Error adding client');
        void fillClientCoordinates(exactMatch.id, contactUpdates);
        return;
      }

      await createClientDocument(newClientData);
    } catch (e) {
      reportError(e, 'Error adding client');
      // The modal owns the draft. Propagate the failure so it can keep the
      // form open and avoid announcing/simulating a successful save.
      throw e;
    }
  }, [groupId, userId]);

  // Get day clients from a specific source (para leer del ref sincrónico)
  const getDayClientsFromSource = useCallback((day: string, source: Client[]): Client[] => {
    if (!day) return [];
    return source
      .filter((c) => {
        if (c.freq === 'on_demand') return false;
        if (c.isCompleted) return false;
        return (c.visitDays && c.visitDays.includes(day)) || c.visitDay === day;
      })
      .sort((a, b) => {
        const hasOrderA = a.listOrders && typeof a.listOrders[day] === 'number';
        const hasOrderB = b.listOrders && typeof b.listOrders[day] === 'number';
        let orderA: number, orderB: number;
        if (hasOrderA) {
          orderA = a.listOrders![day];
        } else {
          orderA = (a.listOrder ?? 0) > 1000000 ? 999999 + ((a.listOrder ?? 0) / 1e15) : (a.listOrder || 999999);
        }
        if (hasOrderB) {
          orderB = b.listOrders![day];
        } else {
          orderB = (b.listOrder ?? 0) > 1000000 ? 999999 + ((b.listOrder ?? 0) / 1e15) : (b.listOrder || 999999);
        }
        return orderA - orderB;
      });
  }, []);

  // Reorder client: the moved client takes the midpoint between its new
  // neighbors (planPositionChange, shared with the RutaWater MCP server).
  const changePosition = useCallback(async (clientId: string, newPos: number, day: string) => {
    // Read from the synchronous ref so we always see the latest positions.
    const sourceClients = getDayClientsFromSource(day, clientsRef.current);
    const { updates } = planPositionChange(sourceClients, clientId, newPos, day);
    if (updates.length === 0) return;

    // Optimistic local update so the UI reflects the new order immediately.
    const updateMap: Record<string, number> = {};
    updates.forEach((u) => { updateMap[u.id] = u.position; });
    const applyUpdate = (list: Client[]): Client[] =>
      list.map((c) => {
        if (updateMap[c.id] !== undefined) {
          return { ...c, listOrders: { ...(c.listOrders || {}), [day]: updateMap[c.id] } } as Client;
        }
        return c;
      });

    const prevClients = clientsRef.current;
    clientsRef.current = applyUpdate(clientsRef.current);
    setClientsCache(applyUpdate);

    try {
      const batch = db.batch();
      updates.forEach(({ id, position }) => {
        batch.update(db.collection('clients').doc(id), {
          [`listOrders.${day}`]: position,
        });
      });
      await batch.commit();
    } catch (e) {
      reportError(e, 'Error changing position');
      clientsRef.current = prevClients;
      setClientsCache(() => prevClients);
    }
  }, [getDayClientsFromSource, setClientsCache]);

  // Find directory-only duplicates. Scheduled docs participate as keepers so
  // their contact/debt/family data is preserved, but are never deletable.
  const findDuplicateClients = useCallback((): { staleIds: string[], details: Array<{ name: string, activeId: string, staleId: string }> } => {
    return planDuplicateClientCleanup(clients);
  }, [clients]);

  // Delete stale duplicate clients in batches, migrating their data to the
  // surviving copy first: debts/transfers point to the keeper (otherwise they
  // go orphan and stop counting in the directory badge and the client modal),
  // family links move over, and non-empty notes are preserved.
  const cleanupDuplicates = useCallback(async () => {
    const { staleIds, details } = findDuplicateClients();
    if (staleIds.length === 0) return 0;

    const byId = new Map(clientsRef.current.map((c) => [c.id, c]));
    const carriedPhotos: Partial<Client>[] = [];
    const FieldValue = firestore.FieldValue;

    try {
      const migrationOps = new Map<string, {
        ref: FirebaseFirestoreTypes.DocumentReference;
        data: Record<string, any>;
      }>();
      const addMigration = (
        ref: FirebaseFirestoreTypes.DocumentReference,
        data: Record<string, any>,
      ) => {
        const existing = migrationOps.get(ref.path);
        migrationOps.set(ref.path, {
          ref,
          data: { ...(existing?.data || {}), ...data },
        });
      };

      // 1) Reasignar deudas y transferencias del duplicado al que sobrevive.
      //    La consulta DEBE incluir el reparto/usuario: las reglas de Firestore
      //    no pueden autorizar un query global limitado solo por clientId.
      const staleToKeeper = new Map(details.map((d) => [d.staleId, d.activeId]));
      const { field, value, additionalFilter } = dataScopeQuery(
        userId,
        groupId,
        scopeReadVersion,
      );
      for (const collection of ['debts', 'transfers', CREDITS_COLLECTION] as const) {
        let scopedQuery = db.collection(collection).where(field, '==', value);
        if (additionalFilter) {
          scopedQuery = scopedQuery.where(
            additionalFilter.field,
            '==',
            additionalFilter.value,
          );
        }
        const snap = await scopedQuery.get();
        snap.docs.forEach((docSnap) => {
          const staleId = (docSnap.data() as any).clientId as string;
          const keeperId = staleToKeeper.get(staleId);
          const keeper = keeperId ? byId.get(keeperId) : undefined;
          if (!keeper) return;
          addMigration(docSnap.ref, {
            // Keep the exact id for old builds and add the stable identity for
            // current builds. This cleanup only runs after explicit user
            // confirmation; no background/live backfill is introduced.
            ...getRelatedClientReference(keeper),
            clientName: keeper.name || (docSnap.data() as any).clientName || '',
          });
        });
      }

      // 2) Mover vínculos familiares y completar datos de contacto faltantes
      //    en el keeper sin tocar frecuencia, fecha, productos ni posición.
      details.forEach(({ staleId, activeId }) => {
        const stale = byId.get(staleId);
        const keeper = byId.get(activeId);
        if (!stale || !keeper) return;

        const keeperUpdates: Record<string, any> = {};
        Object.entries(stale.relationships || {}).forEach(([targetId, type]) => {
          if (targetId === activeId) return; // vínculo consigo mismo, descartar
          const target = byId.get(targetId);
          if (!target) return;
          // El pariente apuntaba al duplicado: mover el backlink al keeper
          // conservando el tipo inverso que ya tenía guardado.
          const inverseType = target.relationships?.[staleId];
          const targetUpdates: Record<string, any> = {
            [`relationships.${staleId}`]: FieldValue.delete(),
            [`sameHousehold.${staleId}`]: FieldValue.delete(),
          };
          if (inverseType && !target.relationships?.[activeId]) {
            targetUpdates[`relationships.${activeId}`] = inverseType;
            targetUpdates[`sameHousehold.${activeId}`] = target.sameHousehold?.[staleId] !== false;
          }
          addMigration(db.collection('clients').doc(targetId), targetUpdates);
          if (!keeper.relationships?.[targetId]) {
            keeperUpdates[`relationships.${targetId}`] = type;
            keeperUpdates[`sameHousehold.${targetId}`] = stale.sameHousehold?.[targetId] !== false;
          }
        });
        const copyIfMissing = (
          field: 'phone' | 'address' | 'notes' | 'lat' | 'lng' | 'mapsLink' | 'rut' | 'businessName' | 'email',
        ) => {
          const alreadyQueued = migrationOps.get(db.collection('clients').doc(activeId).path)?.data[field];
          if (!keeper[field]?.trim() && !alreadyQueued && stale[field]?.trim()) {
            keeperUpdates[field] = stale[field];
          }
        };
        copyIfMissing('phone');
        copyIfMissing('address');
        copyIfMissing('notes');
        copyIfMissing('lat');
        copyIfMissing('lng');
        copyIfMissing('mapsLink');
        copyIfMissing('rut');
        copyIfMissing('businessName');
        copyIfMissing('email');
        const queued = migrationOps.get(db.collection('clients').doc(activeId).path)?.data;
        const housePhotos = carryOverHousePhotos(stale, { ...keeper, ...queued, ...keeperUpdates });
        if (housePhotos) {
          keeperUpdates.housePhotos = housePhotos;
          carriedPhotos.push({ housePhotos });
        }
        if (Object.keys(keeperUpdates).length > 0) {
          addMigration(db.collection('clients').doc(activeId), keeperUpdates);
        }
      });

      const OPS_PER_BATCH = 450;
      const migrationList = Array.from(migrationOps.values());
      for (let i = 0; i < migrationList.length; i += OPS_PER_BATCH) {
        const batch = db.batch();
        migrationList.slice(i, i + OPS_PER_BATCH).forEach(({ ref, data }) => batch.update(ref, data));
        await batch.commit();
      }
    } catch (e) {
      // Si la migración falla, NO borrar: mejor dejar los duplicados que
      // perder deudas o vínculos.
      reportError(e, 'Error migrating duplicate data');
      throw e;
    }

    const BATCH_SIZE = 450;
    for (let i = 0; i < staleIds.length; i += BATCH_SIZE) {
      const chunk = staleIds.slice(i, i + BATCH_SIZE);
      const batch = db.batch();
      chunk.forEach(id => {
        batch.delete(db.collection('clients').doc(id));
      });
      await cancelAlarmsThenMutate(
        () => alarmSnapshotsForClients(chunk.map((id) =>
          clientsRef.current.find((client) => client.id === id) || byId.get(id),
        ), userId),
        () => batch.commit(),
        chunk,
      );
    }
    const removed = new Set(staleIds);
    deleteUnusedHousePhotos(
      staleIds.flatMap((id) => byId.get(id) || []),
      [...clientsRef.current.filter((candidate) => !removed.has(candidate.id)), ...carriedPhotos],
    );
    return staleIds.length;
  }, [findDuplicateClients, groupId, scopeReadVersion, userId]);

  // Add a family relationship between two clients (bidirectional)
  const addRelationship = useCallback(async (
    clientId: string,
    targetId: string,
    type: string,
    sameHousehold: boolean,
  ) => {
    try {
      const inverse = RELATIONSHIP_INVERSE[type] || 'otro';
      const batch = db.batch();
      batch.update(db.collection('clients').doc(clientId), {
        [`relationships.${targetId}`]: type,
        [`sameHousehold.${targetId}`]: sameHousehold,
      });
      batch.update(db.collection('clients').doc(targetId), {
        [`relationships.${clientId}`]: inverse,
        [`sameHousehold.${clientId}`]: sameHousehold,
      });
      await batch.commit();
    } catch (e) {
      reportError(e, 'Error adding relationship');
      throw e;
    }
  }, []);

  // Remove a family relationship between two clients (bidirectional)
  const removeRelationship = useCallback(async (clientId: string, targetId: string) => {
    try {
      const FieldValue = firestore.FieldValue;
      const batch = db.batch();
      batch.update(db.collection('clients').doc(clientId), {
        [`relationships.${targetId}`]: FieldValue.delete(),
        [`sameHousehold.${targetId}`]: FieldValue.delete(),
      });
      batch.update(db.collection('clients').doc(targetId), {
        [`relationships.${clientId}`]: FieldValue.delete(),
        [`sameHousehold.${clientId}`]: FieldValue.delete(),
      });
      await batch.commit();
    } catch (e) {
      reportError(e, 'Error removing relationship');
      throw e;
    }
  }, []);

  // Permanently delete a client from Firestore (cleans up relationship references)
  const deleteClient = useCallback(async (clientId: string) => {
    try {
      const client = clientsRef.current.find((c) => c.id === clientId);
      await cancelAlarmsThenMutate(
        () => alarmSnapshotsForClients([
          clientsRef.current.find((candidate) => candidate.id === clientId) || client,
        ], userId),
        async () => {
          // Clean up relationship references in other clients
          if (client?.relationships && Object.keys(client.relationships).length > 0) {
            const FieldValue = firestore.FieldValue;
            // Only clean up related clients that still exist locally
            const existingRelatedIds = Object.keys(client.relationships).filter(
              (relId) => clientsRef.current.some((c) => c.id === relId),
            );
            const batch = db.batch();
            batch.delete(db.collection('clients').doc(clientId));
            existingRelatedIds.forEach((relatedId) => {
              batch.update(db.collection('clients').doc(relatedId), {
                [`relationships.${clientId}`]: FieldValue.delete(),
                [`sameHousehold.${clientId}`]: FieldValue.delete(),
              });
            });
            await batch.commit();
          } else {
            await db.collection('clients').doc(clientId).delete();
          }
        },
        [clientId],
      );
      if (client) {
        deleteUnusedHousePhotos([client], clientsRef.current.filter((candidate) => candidate.id !== clientId));
      }
    } catch (e) {
      reportError(e, 'Error deleting client');
      // EditClientModal keeps the client open and shows the existing error
      // message when deletion did not reach Firestore.
      throw e;
    }
  }, []);

  // Clone a client (duplicate with same data, for additional visits)
  const cloneClient = useCallback(async (client: Client) => {
    try {
      const scope = dataScopeFields(userId, groupId);
      const newData: Record<string, any> = {
        ...scope,
        userId,
        customerId: client.customerId || client.id,
        name: client.name,
        phone: client.phone || '',
        phones: getClientPhones(client),
        address: client.address || '',
        lat: client.lat || '',
        lng: client.lng || '',
        mapsLink: client.mapsLink || '',
        notes: client.notes || '',
        ...sanitizeClientBillingInfo(client),
        // La copia lleva una sola dirección: las fotos que corresponden a esa.
        housePhotos: withHousePhotos({}, null, getHousePhotos(client)),
        freq: 'on_demand',
        visitDay: 'Sin Asignar',
        visitDays: [],
        specificDate: '',
        products: client.products || {},
        listOrder: 0,
        listOrders: {},
        isCompleted: false,
        isStarred: false,
        isPinned: false,
        isNote: false,
        alarm: '',
        alarmDay: '',
        alarmScheduledFor: null,
        // La copia representa otra agenda del mismo cliente humano, pero no
        // hereda parentescos: eso haría aparecer la copia como otro familiar.
        lastDeliveredAt: getLastVisitDate(client),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      await createClientDocument(newData);
    } catch (e) {
      reportError(e, 'Error cloning client');
      // DirectoryScreen announces success only after this promise resolves.
      // Preserve the rejection so an offline/denied write cannot look saved.
      throw e;
    }
  }, [groupId, userId]);

  return {
    clients,
    loading,
    getAllDayClients,
    getVisibleClients,
    getCompletedClients,
    getFilteredDirectory,
    directoryCounts,
    markAsDone,
    undoComplete,
    deleteAllCompleted,
    deleteFromDay,
    updateClient,
    scheduleFromDirectory,
    toggleStar,
    saveAlarm,
    addNote,
    updateNote,
    addClient,
    changePosition,
    deleteClient,
    cloneClient,
    findDuplicateClients,
    cleanupDuplicates,
    addRelationship,
    removeRelationship,
  };
};
