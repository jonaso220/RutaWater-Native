import type { Client, HousePhotoRef } from '../types';
import { getClientAddresses, getClientLocationForDay } from './clientAddresses';
import {
  MAX_HOUSE_PHOTOS, addHousePhotoBeside, carryOverHousePhotos, getHousePhotos, replaceHousePhoto, sanitizeHousePhotos,
  withHousePhotos,
} from './housePhotos';

// Dónde queda una foto nueva en las fichas del cliente. Se calcula siempre
// sobre la ficha que tiene el servidor, nunca sobre la copia del teléfono: con
// la copia, dos teléfonos sacando fotos del mismo cliente se pisaban.

export type PhotoMap = Record<string, HousePhotoRef>;

export class HousePhotoLimitError extends Error {
  // Reintentar no la arregla: hace falta quitar una de las que hay.
  readonly permanent = true;
}

export interface NewHousePhoto {
  photo: HousePhotoRef;
  day?: string | null;
  // Fotos que esta puede reemplazar (la primera que esté); si ya no hay ninguna, la nueva se suma igual.
  replaceIds: string[];
}

export const hasHousePhoto = (client: Partial<Client>, photoId: string): boolean =>
  Object.values(sanitizeHousePhotos(client.housePhotos)).some(({ id }) => id === photoId);

const replaceAny = (client: Partial<Client>, replaceIds: string[], photo: HousePhotoRef): PhotoMap | null => {
  const oldId = replaceIds.find((id) => hasHousePhoto(client, id));
  return oldId ? replaceHousePhoto(client, oldId, photo) : null;
};

/** Mapa de la ficha en la que se sacó la foto, o null si ya la tiene (reintento). */
export const linkedToCard = (client: Client, { photo, day, replaceIds }: NewHousePhoto): PhotoMap | null => {
  if (hasHousePhoto(client, photo.id)) return null;
  const replaced = replaceAny(client, replaceIds, photo);
  if (replaced) return replaced;
  const list = getHousePhotos(client, day);
  if (list.length >= MAX_HOUSE_PHOTOS) throw new HousePhotoLimitError();
  return withHousePhotos(client, day, [...list, photo]);
};

/** Mapa de otra ficha del mismo cliente; null si ya la tiene o no le corresponde. `card` ya tiene la foto. */
export const linkedToSibling = (
  sibling: Client, card: Client, { photo, day, replaceIds }: NewHousePhoto,
): PhotoMap | null => {
  if (hasHousePhoto(sibling, photo.id)) return null;
  const list = getHousePhotos(card, day);
  // Solo esta dirección, para las fichas que la tienen sin fotos.
  const onlyThisPlace = { ...card, housePhotos: withHousePhotos({ ...card, housePhotos: {} }, day, list) };
  return replaceAny(sibling, replaceIds, photo)
    || addHousePhotoBeside(sibling, list.map(({ id }) => id).filter((id) => id !== photo.id), photo)
    || carryOverHousePhotos(onlyThisPlace, sibling);
};

/** ¿Los dos días usan la misma dirección de esta ficha? */
export const isSamePhotoPlace = (client: Partial<Client>, day?: string | null, otherDay?: string | null): boolean =>
  getClientAddresses(client).length <= 1
  || getClientLocationForDay(client, day).addressId === getClientLocationForDay(client, otherDay).addressId;

interface LocalHousePhoto extends HousePhotoRef {
  clientId: string;
  day: string | null;
  replaceIds: string[];
}

/** Las fotos de la ficha más las que este teléfono todavía está subiendo. */
export const shownHousePhotos = (
  client: Partial<Client>, day: string | null | undefined, uploads: LocalHousePhoto[],
): HousePhotoRef[] => uploads
  .filter((upload) => upload.clientId === client.id && isSamePhotoPlace(client, upload.day, day)
    && !hasHousePhoto(client, upload.id))
  .reduce<HousePhotoRef[]>((list, { id, at, replaceIds }) => {
    const position = list.findIndex((photo) => replaceIds.includes(photo.id));
    return position < 0 ? [...list, { id, at }] : list.map((photo, index) => (index === position ? { id, at } : photo));
  }, getHousePhotos(client, day));

/** ¿Las dos fichas van a la misma casa ese día? Por el texto de la dirección o el link de Maps. */
export const isSameHouse = (
  client: Partial<Client>, day: string | null, place: { address: string; mapsLink: string },
): boolean => {
  const own = getClientLocationForDay(client, day);
  const same = (a?: string, b?: string) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  if (place.address.trim() || own.address?.trim()) return same(own.address, place.address);
  return same(own.mapsLink, place.mapsLink);
};
