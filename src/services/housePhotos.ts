import { db } from '../config/firebase';
import { reportError } from '../lib/crashReporting';
import type { Client, HousePhotoRef } from '../types';
import { getStableClientId } from '../utils/clientIdentity';
import { dataScopeFields } from '../utils/dataScope';
import {
  CLIENT_PHOTOS_COLLECTION, MAX_HOUSE_PHOTOS, MAX_PHOTO_BASE64_LENGTH, addHousePhotoBeside, carryOverHousePhotos,
  getHousePhotos, housePhotoUri, replaceHousePhoto, unusedHousePhotoIds, withHousePhotos,
} from '../utils/housePhotos';
import { settleWriteWithinGrace } from '../utils/pendingWrite';

const WRITE_GRACE_MS = 4000;
const MEMORY_LIMIT = 12;

// Una foto no cambia nunca (reemplazarla crea otro documento), así que lo ya
// leído sirve siempre. Solo las últimas, para no acumular imágenes en memoria.
const loaded = new Map<string, string>();
const remember = (id: string, uri: string) => {
  loaded.delete(id);
  loaded.set(id, uri);
  if (loaded.size > MEMORY_LIMIT) loaded.delete(loaded.keys().next().value as string);
};

const photoRef = (id: string) => db.collection(CLIENT_PHOTOS_COLLECTION).doc(id);

/** Imagen lista para <Image>, o null si ya no existe. Primero la copia del teléfono: se ve sin señal. */
export const loadHousePhoto = async (id: string): Promise<string | null> => {
  const known = loaded.get(id);
  if (known) return known;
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
    photoRef(id).delete().catch((error) => reportError(error, 'Error deleting house photo'));
  });
};

export class HousePhotoTooLargeError extends Error {}
export class HousePhotoLimitError extends Error {}

interface HousePhotoChange {
  client: Client;
  day?: string | null;
  // Todas las fichas cargadas: las del mismo cliente quedan con las mismas fotos.
  clients: Client[];
  userId: string;
  groupId?: string;
}

/** Suma una foto (`oldId` null), o reemplaza o quita (`base64` null) la indicada. */
const applyPhoto = async (
  { client, day, clients, userId, groupId }: HousePhotoChange, oldId: string | null, base64: string | null,
): Promise<string | null> => {
  const current = clients.find((candidate) => candidate.id === client.id) || client;
  const before = getHousePhotos(current, day);
  const previous = before.find(({ id }) => id === oldId);
  // Otro teléfono pudo quitarla, o completar el lugar, con esta pantalla abierta.
  if (oldId && !previous && !base64) return null;
  if (!previous && base64 && before.length >= MAX_HOUSE_PHOTOS) throw new HousePhotoLimitError();
  const ref = base64 ? db.collection(CLIENT_PHOTOS_COLLECTION).doc() : null;
  const photo: HousePhotoRef | null = ref ? { id: ref.id, at: Date.now() } : null;
  const batch = db.batch();
  if (ref) {
    batch.set(ref, {
      ...dataScopeFields(userId, groupId), clientId: current.id, image: base64, createdAt: new Date(),
    });
  }

  const list = previous
    ? before.flatMap((entry) => (entry !== previous ? [entry] : photo ? [photo] : []))
    : [...before, ...(photo ? [photo] : [])];
  const updated: Client = { ...current, housePhotos: withHousePhotos(current, day, list) };
  // Solo esta dirección, para las otras fichas del cliente que la tienen sin fotos.
  const onlyThisPlace = { ...current, housePhotos: withHousePhotos({ ...current, housePhotos: {} }, day, list) };
  const after = new Map<string, Client>([[current.id, updated]]);
  const stableId = getStableClientId(current);
  clients.forEach((other) => {
    if (other.id === current.id || other.isNote || getStableClientId(other) !== stableId) return;
    const housePhotos = (previous
      ? replaceHousePhoto(other, previous.id, photo)
      : photo && addHousePhotoBeside(other, before.map(({ id }) => id), photo))
      || (photo && carryOverHousePhotos(onlyThisPlace, other));
    if (housePhotos) after.set(other.id, { ...other, housePhotos });
  });
  after.forEach((changed, id) => {
    batch.update(db.collection('clients').doc(id), { housePhotos: changed.housePhotos, updatedAt: new Date() });
  });

  const write = batch.commit();
  // Sin señal queda en la cola de Firestore y se sube al volver la conexión.
  await settleWriteWithinGrace(write, WRITE_GRACE_MS, (error) => reportError(error, 'Error saving house photo'));
  if (ref && base64) remember(ref.id, housePhotoUri(base64));
  if (previous) {
    const unused = unusedHousePhotoIds([current], clients.map((other) => after.get(other.id) || other))
      .filter((id) => id === previous.id);
    // La anterior se borra recién cuando el servidor confirmó el cambio.
    write.then(() => deletePhotos(unused), () => undefined);
  }
  return ref ? ref.id : null;
};

/** Guarda una foto más o, con `replaceId`, en el lugar de esa. Devuelve el id de la nueva. */
export const saveHousePhoto = async (
  change: HousePhotoChange, base64: string, replaceId: string | null = null,
): Promise<string | null> => {
  if (base64.length >= MAX_PHOTO_BASE64_LENGTH) throw new HousePhotoTooLargeError();
  return applyPhoto(change, replaceId, base64);
};

export const removeHousePhoto = async (change: HousePhotoChange, photoId: string): Promise<void> => {
  await applyPhoto(change, photoId, null);
};

/** Tras borrar fichas: elimina las fotos que ya no usa ninguna de las que quedan. */
export const deleteUnusedHousePhotos = (deleted: Partial<Client>[], remaining: Partial<Client>[]): void =>
  deletePhotos(unusedHousePhotoIds(deleted, remaining));
