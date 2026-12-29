import type { Client, HousePhotoRef } from '../types';
import { getClientAddresses, getClientLocationForDay } from './clientAddresses';

// Fotos del frente de la casa. La ficha guarda solo las referencias, por
// dirección (id de `addresses` → foto), y cada imagen va en su propio documento:
// así la lista de clientes no carga las imágenes. Las fichas de un mismo
// cliente (pedidos extra) pueden compartir la misma foto.

export const CLIENT_PHOTOS_COLLECTION = 'client_photos';

// Clave de la foto cuando la ficha todavía no tiene ninguna dirección guardada.
export const NO_ADDRESS_PHOTO_KEY = 'main';

// Un documento de Firestore admite 1 MiB; las reglas cortan en este mismo valor.
export const MAX_PHOTO_BASE64_LENGTH = 900_000;

// Fotos por dirección.
export const MAX_HOUSE_PHOTOS = 3;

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

// Una dirección puede tener varias fotos. La primera conserva como clave el id
// de la dirección, que es la única que conocen las versiones anteriores a la
// 1.72; las demás suman «#2», «#3»… y esas versiones las dejan como están.
const slotKey = (placeKey: string, index: number): string => (index ? `${placeKey}#${index + 1}` : placeKey);
const placeKeyOf = (key: string): string => key.replace(/#\d+$/, '');
const slotOf = (key: string): number => Number(/#(\d+)$/.exec(key)?.[1] || 1);

const photosAt = (photos: PhotoMap, placeKey: string): HousePhotoRef[] => Object.keys(photos)
  .filter((key) => placeKeyOf(key) === placeKey)
  .sort((a, b) => slotOf(a) - slotOf(b))
  .map((key) => photos[key]);

const setPhotosAt = (photos: PhotoMap, placeKey: string, list: HousePhotoRef[]): void => {
  Object.keys(photos).forEach((key) => { if (placeKeyOf(key) === placeKey) delete photos[key]; });
  list.slice(0, MAX_HOUSE_PHOTOS).forEach((photo, index) => { photos[slotKey(placeKey, index)] = photo; });
};

const placeKeysOf = (photos: PhotoMap): string[] => [...new Set(Object.keys(photos).map(placeKeyOf))];

export const photoKeyForDay = (client: Partial<Client>, day?: string | null): string =>
  getClientLocationForDay(client, day).addressId || NO_ADDRESS_PHOTO_KEY;

const hasSingleLocation = (client: Partial<Client>): boolean => getClientAddresses(client).length <= 1;

/**
 * Fotos de la dirección que se usa ese día, en orden. Con varias direcciones
 * nunca se muestran las de otra: llevarían a la casa equivocada.
 */
export const getHousePhotos = (client: Partial<Client>, day?: string | null): HousePhotoRef[] =>
  getHousePhotosAt(client, photoKeyForDay(client, day));

/** Lo mismo, por la clave de la dirección en vez del día. */
export const getHousePhotosAt = (client: Partial<Client>, placeKey: string): HousePhotoRef[] => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  const list = photosAt(photos, placeKey);
  return !list.length && hasSingleLocation(client) ? photosAt(photos, NO_ADDRESS_PHOTO_KEY) : list;
};

/** Mapa de fotos de la ficha con las de ese día cambiadas (o quitadas, con una lista vacía). */
export const withHousePhotos = (
  client: Partial<Client>, day: string | null | undefined, list: HousePhotoRef[],
): PhotoMap => withHousePhotosAt(client, photoKeyForDay(client, day), list);

export const withHousePhotosAt = (client: Partial<Client>, placeKey: string, list: HousePhotoRef[]): PhotoMap => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  if (hasSingleLocation(client)) setPhotosAt(photos, NO_ADDRESS_PHOTO_KEY, []);
  setPhotosAt(photos, placeKey, list);
  return photos;
};

/** El mismo mapa con una foto reemplazada (o quitada) donde aparezca; null si no la usa. */
export const replaceHousePhoto = (
  client: Partial<Client>, oldId: string, photo: HousePhotoRef | null,
): PhotoMap | null => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  const places = placeKeysOf(photos).filter((place) => photosAt(photos, place).some(({ id }) => id === oldId));
  if (!places.length) return null;
  places.forEach((place) => {
    setPhotosAt(photos, place, photosAt(photos, place)
      .flatMap((entry) => (entry.id !== oldId ? [entry] : photo ? [photo] : [])));
  });
  return photos;
};

/** El mismo mapa con `photo` sumada donde ya haya alguna de `besideIds`; null si no hay dónde. */
export const addHousePhotoBeside = (
  client: Partial<Client>, besideIds: string[], photo: HousePhotoRef,
): PhotoMap | null => {
  const photos = sanitizeHousePhotos(client.housePhotos);
  const places = placeKeysOf(photos).filter((place) => {
    const list = photosAt(photos, place);
    return list.length < MAX_HOUSE_PHOTOS && list.some(({ id }) => besideIds.includes(id));
  });
  if (!places.length) return null;
  places.forEach((place) => setPhotosAt(photos, place, [...photosAt(photos, place), photo]));
  return photos;
};

/**
 * Fotos de `from` que le faltan a `to`, emparejadas por dirección (mismo id, o
 * mismo texto o link de Maps). Para cuando la ficha de origen se va a borrar.
 * Una dirección que ya tiene alguna foto queda como está.
 * Devuelve null si no hay nada que pasar.
 */
export const carryOverHousePhotos = (from: Partial<Client>, to: Partial<Client>): PhotoMap | null => {
  const source = sanitizeHousePhotos(from.housePhotos);
  const target = sanitizeHousePhotos(to.housePhotos);
  const fromPlaces = getClientAddresses(from);
  const toPlaces = getClientAddresses(to);
  const same = (a?: string, b?: string) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();
  let changed = false;
  placeKeysOf(source).forEach((key) => {
    const place = fromPlaces.find((entry) => entry.id === key)
      || (fromPlaces.length === 1 && key === NO_ADDRESS_PHOTO_KEY ? fromPlaces[0] : undefined);
    const match = place && toPlaces.find((entry) =>
      same(entry.address, place.address) || same(entry.mapsLink, place.mapsLink));
    const targetKey = match?.id
      || (key === NO_ADDRESS_PHOTO_KEY && toPlaces.length <= 1 ? NO_ADDRESS_PHOTO_KEY : null);
    if (!targetKey || photosAt(target, targetKey).length) return;
    if (toPlaces.length <= 1 && photosAt(target, NO_ADDRESS_PHOTO_KEY).length) return;
    setPhotosAt(target, targetKey, photosAt(source, key));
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
