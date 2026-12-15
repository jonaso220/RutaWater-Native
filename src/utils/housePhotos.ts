import type { Client, HousePhotoRef } from '../types';
import { getClientAddresses, getClientLocationForDay } from './clientAddresses';

// Foto del frente de la casa. La ficha guarda solo la referencia, una por
// dirección (id de `addresses` → foto), y la imagen va en su propio documento:
// así la lista de clientes no carga las imágenes. Las fichas de un mismo
// cliente (pedidos extra) pueden compartir la misma foto.

export const CLIENT_PHOTOS_COLLECTION = 'client_photos';

// Clave de la foto cuando la ficha todavía no tiene ninguna dirección guardada.
export const NO_ADDRESS_PHOTO_KEY = 'main';

// Un documento de Firestore admite 1 MiB; las reglas cortan en este mismo valor.
export const MAX_PHOTO_BASE64_LENGTH = 900_000;

type PhotoMap = Record<string, HousePhotoRef>;

export const sanitizeHousePhotos = (value: unknown): PhotoMap => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const clean: PhotoMap = {};
  Object.entries(value as Record<string, any>).forEach(([key, ref]) => {
    if (!key || !ref || typeof ref.id !== 'string' || !ref.id || ref.id.includes('/')) return;
    clean[key] = { id: ref.id, at: typeof ref.at === 'number' ? ref.at : 0 };
  });
  return clean;
};

const photoKeyForDay = (client: Partial<Client>, day?: string | null): string =>
  getClientLocationForDay(client, day).addressId || NO_ADDRESS_PHOTO_KEY;

const hasSingleLocation = (client: Partial<Client>): boolean => getClientAddresses(client).length <= 1;

/**
 * Foto de la dirección que se usa ese día. Con varias direcciones nunca se
 * muestra la de otra: llevaría a la casa equivocada.
 */
export const getHousePhoto = (client: Partial<Client>, day?: string | null): HousePhotoRef | null => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  return photos[photoKeyForDay(client, day)]
    || (hasSingleLocation(client) ? photos[NO_ADDRESS_PHOTO_KEY] : undefined)
    || null;
};

/** Mapa de fotos de la ficha con la de ese día cambiada (o quitada, con null). */
export const withHousePhoto = (
  client: Partial<Client>, day: string | null | undefined, photo: HousePhotoRef | null,
): PhotoMap => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  const key = photoKeyForDay(client, day);
  if (hasSingleLocation(client)) delete photos[NO_ADDRESS_PHOTO_KEY];
  delete photos[key];
  if (photo) photos[key] = photo;
  return photos;
};

/** El mismo mapa con una foto reemplazada (o quitada) donde aparezca; null si no la usa. */
export const replaceHousePhoto = (
  client: Partial<Client>, oldId: string, photo: HousePhotoRef | null,
): PhotoMap | null => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  const keys = Object.keys(photos).filter((key) => photos[key].id === oldId);
  if (!keys.length) return null;
  keys.forEach((key) => {
    if (photo) photos[key] = photo;
    else delete photos[key];
  });
  return photos;
};

/**
 * Fotos de `from` que le faltan a `to`, emparejadas por dirección (mismo id, o
 * mismo texto o link de Maps). Para cuando la ficha de origen se va a borrar.
 * Devuelve null si no hay nada que pasar.
 */
export const carryOverHousePhotos = (from: Partial<Client>, to: Partial<Client>): PhotoMap | null => {
  const source = sanitizeHousePhotos(from.housePhotos);
  const target = sanitizeHousePhotos(to.housePhotos);
  const fromPlaces = getClientAddresses(from);
  const toPlaces = getClientAddresses(to);
  const same = (a?: string, b?: string) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();
  let changed = false;
  Object.entries(source).forEach(([key, photo]) => {
    const place = fromPlaces.find((entry) => entry.id === key)
      || (fromPlaces.length === 1 && key === NO_ADDRESS_PHOTO_KEY ? fromPlaces[0] : undefined);
    const match = place && toPlaces.find((entry) =>
      same(entry.address, place.address) || same(entry.mapsLink, place.mapsLink));
    const targetKey = match?.id
      || (key === NO_ADDRESS_PHOTO_KEY && toPlaces.length <= 1 ? NO_ADDRESS_PHOTO_KEY : null);
    if (!targetKey || target[targetKey]) return;
    if (toPlaces.length <= 1 && target[NO_ADDRESS_PHOTO_KEY]) return;
    target[targetKey] = photo;
    changed = true;
  });
  return changed ? target : null;
};

/** Fotos de las fichas borradas que ninguna de las que quedan usa. */
export const unusedHousePhotoIds = (deleted: Partial<Client>[], remaining: Partial<Client>[]): string[] => {
  const idsOf = (client: Partial<Client>) =>
    Object.values(sanitizeHousePhotos(client.housePhotos)).map((photo) => photo.id);
  const used = new Set(remaining.flatMap(idsOf));
  return [...new Set(deleted.flatMap(idsOf))].filter((id) => !used.has(id));
};

/** URI para <Image>; una captura elegida de la galería puede quedar en PNG. */
export const housePhotoUri = (base64: string): string =>
  `data:image/${base64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${base64}`;
