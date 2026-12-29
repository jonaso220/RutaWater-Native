import { Alert } from 'react-native';
import { db } from '../config/firebase';
import i18n from '../i18n';
import { reportError } from '../lib/crashReporting';
import { useClientsStore } from '../stores/clientsStore';
import { useHousePhotoUploadsStore } from '../stores/housePhotoUploadsStore';
import type { Client } from '../types';
import { getStableClientId } from '../utils/clientIdentity';
import { dataScopeFields } from '../utils/dataScope';
import {
  HousePhotoLimitError, HousePhotoPlaceError, hasHousePhoto, housePhotoPlace, photoKeyForHouse,
} from '../utils/housePhotoLinks';
import {
  CLIENT_PHOTOS_COLLECTION, MAX_HOUSE_PHOTOS, MAX_PHOTO_BASE64_LENGTH, housePhotoUri, unusedHousePhotoIds,
} from '../utils/housePhotos';
import { PendingHousePhoto, housePhotoStorage } from './housePhotoStorage';
import { isMissing, linkHousePhoto, unlinkHousePhoto } from './housePhotoTransactions';
import { createHousePhotoUploader } from './housePhotoUploader';

export { HousePhotoLimitError };

const MEMORY_LIMIT = 12;

// Una foto no cambia nunca (reemplazarla crea otro documento), así que lo ya
// leído sirve siempre. Solo las últimas, para no acumular imágenes en memoria.
const loaded = new Map<string, string>();
const remember = (id: string, uri: string) => {
  loaded.delete(id);
  loaded.set(id, uri);
  if (loaded.size > MEMORY_LIMIT) loaded.delete(loaded.keys().next().value as string);
};

const photos = () => db.collection(CLIENT_PHOTOS_COLLECTION);
const photoRef = (id: string) => photos().doc(id);

/** Imagen lista para <Image>, o null si ya no existe. Primero la copia del teléfono: se ve sin señal. */
export const loadHousePhoto = async (id: string): Promise<string | null> => {
  const known = loaded.get(id);
  if (known) return known;
  if (uploader.get(id)) {
    const pending = await housePhotoStorage.readImage(id).catch(() => null);
    if (pending) {
      remember(id, housePhotoUri(pending));
      return housePhotoUri(pending);
    }
  }
  const read = async (source: 'cache' | 'default') => {
    const image = (await photoRef(id).get({ source })).data()?.image;
    return typeof image === 'string' && image ? image : null;
  };
  const image = await read('cache').catch(() => null) || await read('default');
  if (!image) return null;
  const uri = housePhotoUri(image);
  remember(id, uri);
  return uri;
};

const deletePhotos = (ids: string[]): void => {
  ids.forEach((id) => {
    loaded.delete(id);
    // Una foto que quedó suelta no se ve en ningún lado: si falla, no molesta.
    photoRef(id).delete().catch((error) => { if (!isMissing(error)) reportError(error, 'Error deleting house photo'); });
  });
};

/** Las otras fichas cargadas del mismo cliente. */
const siblingsOf = (client: Pick<Client, 'id' | 'customerId'>): Client[] => useClientsStore.getState().clients
  .filter((other) => other.id !== client.id && !other.isNote && getStableClientId(other) === getStableClientId(client));

const linkPending = async (photo: PendingHousePhoto): Promise<'linked' | 'gone'> => {
  const { clients, loading, scopeKey } = useClientsStore.getState();
  const card = clients.find(({ id }) => id === photo.clientId);
  const siblings = siblingsOf({ id: photo.clientId, customerId: card?.customerId || photo.customerId });
  const siblingIds = siblings.map(({ id }) => id);
  const change = { photo: { id: photo.id, at: photo.at }, place: photo.place, replaceIds: photo.replaceIds };
  const link = (clientId: string, photoChange = change) =>
    linkHousePhoto(db, clientId, siblingIds.filter((id) => id !== clientId), photoChange);
  // Las reglas contestan «sin permiso» también cuando la ficha se borró.
  const deleted = !card && !loading && scopeKey === (photo.groupId || photo.userId);
  let linked = await link(photo.clientId).catch((error) => {
    if (deleted && isMissing(error)) return [];
    throw error;
  });
  // Era un pedido extra que ya se borró: la foto va a la ficha que quedó, si es la misma casa.
  for (const sibling of siblings) {
    if (linked.length) break;
    if (photoKeyForHouse(sibling, photo.place)) {
      // Sin el id de la dirección, que en otra ficha puede ser otra casa.
      const place = { ...photo.place, addressId: null };
      linked = await link(sibling.id, { ...change, place }).catch((error) => {
        if (error instanceof HousePhotoLimitError || error instanceof HousePhotoPlaceError || isMissing(error)) return [];
        throw error;
      });
    }
  }
  if (!linked.length) {
    // Sin ninguna ficha, borraron al cliente a propósito: no hay nada que avisar.
    if (siblings.length) Alert.alert(i18n.t('housePhoto.failedTitle', { name: photo.clientName }), i18n.t('housePhoto.failedGone'));
    return 'gone';
  }
  const changed = new Set(linked.map(({ id }) => id));
  const cards = [...clients.filter(({ id }) => !changed.has(id)), ...linked];
  deletePhotos(photo.replaceIds.filter((id) => !cards.some((client) => hasHousePhoto(client, id))));
  return 'linked';
};

const uploader = createHousePhotoUploader({
  storage: housePhotoStorage,
  remote: {
    putImage: (photo, image) => photoRef(photo.id).set({
      ...dataScopeFields(photo.userId, photo.groupId), clientId: photo.clientId, image, createdAt: new Date(photo.at),
    }),
    hasImage: async (id) => {
      const snapshot = await photoRef(id).get({ source: 'server' }).catch((error) => {
        // Las reglas no dejan leer un documento que no existe.
        if (isMissing(error)) return null;
        throw error;
      });
      if (snapshot?.metadata.hasPendingWrites) throw new Error('House photo still queued');
      return !!snapshot?.exists;
    },
    link: linkPending,
    discard: async (photo) => {
      const ids = [...siblingsOf({ id: photo.clientId, customerId: photo.customerId }).map(({ id }) => id), photo.clientId];
      await unlinkHousePhoto(db, ids, photo.id).catch((error) => { if (!isMissing(error)) throw error; });
      loaded.delete(photo.id);
      await photoRef(photo.id).delete().catch((error) => { if (!isMissing(error)) throw error; });
    },
  },
  publish: (uploads) => useHousePhotoUploadsStore.setState({ uploads }),
  onFailure: (photo, error) => {
    const message = error instanceof HousePhotoLimitError ? i18n.t('housePhoto.limit', { max: MAX_HOUSE_PHOTOS })
      : i18n.t(error instanceof HousePhotoPlaceError ? 'housePhoto.failedPlace' : 'housePhoto.failedMessage');
    Alert.alert(i18n.t('housePhoto.failedTitle', { name: photo.clientName }), message);
  },
  report: reportError,
});

export const startHousePhotoUploads = uploader.start;
export const stopHousePhotoUploads = uploader.stop;
export const retryHousePhotoUploads = uploader.retryAll;
export const retryHousePhotoUpload = uploader.retry;

/** Al eliminar la cuenta: no dejar en el teléfono fotos que ya no se van a subir. */
export const forgetHousePhotoUploads = async (userId: string): Promise<void> => {
  uploader.stop();
  for (const { id } of await housePhotoStorage.list(userId)) await housePhotoStorage.remove(id);
};

export class HousePhotoTooLargeError extends Error {}

interface HousePhotoChange {
  client: Client;
  day?: string | null;
  userId: string;
  groupId?: string;
}

/**
 * Suma una foto o, con `replaceId`, la pone en el lugar de esa. Vuelve con el id
 * cuando la foto ya quedó guardada en el teléfono: la subida sigue sola y, si
 * al final no se puede, avisa. Se rechaza si ni siquiera se pudo guardar ahí.
 */
export const saveHousePhoto = async (
  { client, day, userId, groupId }: HousePhotoChange, base64: string, replaceId: string | null = null,
): Promise<string> => {
  if (base64.length >= MAX_PHOTO_BASE64_LENGTH) throw new HousePhotoTooLargeError();
  const pending = replaceId ? uploader.get(replaceId) : undefined;
  const { id } = photos().doc();
  await uploader.add({
    id,
    at: Date.now(),
    clientId: client.id,
    customerId: getStableClientId(client),
    clientName: (client.name || '').trim(),
    day: day || null,
    // Si la que cambia tampoco había subido, también puede ocupar el lugar que iba a ocupar esa.
    replaceIds: replaceId ? [replaceId, ...(pending?.replaceIds || [])] : [],
    place: housePhotoPlace(client, day),
    userId,
    groupId: groupId || null,
  }, base64);
  remember(id, housePhotoUri(base64));
  if (pending && replaceId) await uploader.cancel(replaceId);
  return id;
};

/** Quita una foto. Si todavía no subió alcanza con el teléfono; si no, hace falta conexión. */
export const removeHousePhoto = async (client: Client, photoId: string): Promise<void> => {
  if (await uploader.cancel(photoId)) return;
  const siblings = siblingsOf(client);
  await unlinkHousePhoto(db, [...siblings.map(({ id }) => id), client.id], photoId);
  await uploader.forget(photoId).catch((error) => reportError(error, 'Error clearing removed house photo'));
  deletePhotos([photoId]);
};

/** Tras borrar fichas: elimina las fotos que ya no usa ninguna de las que quedan. */
export const deleteUnusedHousePhotos = (deleted: Partial<Client>[], remaining: Partial<Client>[]): void =>
  deletePhotos(unusedHousePhotoIds(deleted, remaining));
