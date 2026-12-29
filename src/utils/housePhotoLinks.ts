import type { Client, HousePhotoRef } from '../types';
import { getClientAddresses, getClientLocationForDay } from './clientAddresses';
import {
  MAX_HOUSE_PHOTOS, NO_ADDRESS_PHOTO_KEY, addHousePhotoBeside, carryOverHousePhotos, getHousePhotos, getHousePhotosAt,
  photoKeyForDay, replaceHousePhoto, sanitizeHousePhotos, withHousePhotosAt,
} from './housePhotos';

// Dónde queda una foto nueva en las fichas del cliente. Se calcula siempre
// sobre la ficha que tiene el servidor, nunca sobre la copia del teléfono: con
// la copia, dos teléfonos sacando fotos del mismo cliente se pisaban.

export type PhotoMap = Record<string, HousePhotoRef>;

// Ninguna de las dos se arregla reintentando: las tiene que resolver la persona.
export class HousePhotoLimitError extends Error { readonly permanent = true; }
/** La casa de la foto ya no está en la ficha. */
export class HousePhotoPlaceError extends Error { readonly permanent = true; }

export interface HousePhotoPlace {
  address: string;
  mapsLink: string;
  // Las fotos que guardó la 1.81 no los traen.
  addressId?: string | null;
  lat?: string;
  lng?: string;
}

export interface NewHousePhoto {
  photo: HousePhotoRef;
  /** La casa en la que se sacó. No se usa el día: su dirección puede cambiar antes de que la foto suba. */
  place: HousePhotoPlace;
  // Fotos que esta puede reemplazar (la primera que esté); si ya no hay ninguna, la nueva se suma igual.
  replaceIds: string[];
}

export const housePhotoPlace = (client: Partial<Client>, day?: string | null): HousePhotoPlace => {
  const { addressId, address, mapsLink, lat, lng } = getClientLocationForDay(client, day);
  return { addressId, address, mapsLink, lat, lng };
};

const FIELDS = ['address', 'mapsLink'] as const;
const clean = (value?: string | null) => (value || '').trim().toLowerCase();
const isEmpty = (place: Omit<HousePhotoPlace, 'addressId'>): boolean =>
  ![place.address, place.mapsLink, place.lat, place.lng].some(clean);

/** Por el texto de la dirección; si no tiene, por el link de Maps; si tampoco, por las coordenadas. */
const isSamePlace = (a: Omit<HousePhotoPlace, 'addressId'>, b: Omit<HousePhotoPlace, 'addressId'>): boolean => {
  const field = FIELDS.find((name) => clean(a[name]) || clean(b[name]));
  return field ? clean(a[field]) === clean(b[field]) : clean(a.lat) === clean(b.lat) && clean(a.lng) === clean(b.lng);
};

/**
 * Clave de esa casa en la ficha, sin mirar el id: entre fichas distintas un
 * mismo id puede ser otra casa. Null si la ficha no la tiene.
 */
export const photoKeyForHouse = (client: Partial<Client>, place: HousePhotoPlace): string | null => {
  const saved = getClientAddresses(client).find((location) => isSamePlace(location, place));
  if (saved) return saved.id;
  // La ubicación efectiva de la ficha puede no estar en su lista.
  return isSamePlace(getClientLocationForDay(client), place) ? photoKeyForDay(client) : null;
};

/** Clave de esa casa en la ficha en la que se sacó la foto. Null si ya no la tiene. */
export const photoKeyForPlace = (client: Partial<Client>, place: HousePhotoPlace): string | null => {
  const addresses = getClientAddresses(client);
  // Corregir el texto de una dirección no cambia su id.
  if (addresses.some(({ id }) => id === place.addressId)) return place.addressId as string;
  // Sacada antes de cargar la dirección: es la única que tiene la ficha.
  if (isEmpty(place) && addresses.length <= 1) return addresses[0]?.id || NO_ADDRESS_PHOTO_KEY;
  return photoKeyForHouse(client, place);
};

export const hasHousePhoto = (client: Partial<Client>, photoId: string): boolean =>
  Object.values(sanitizeHousePhotos(client.housePhotos)).some(({ id }) => id === photoId);

const replaceAny = (client: Partial<Client>, replaceIds: string[], photo: HousePhotoRef): PhotoMap | null => {
  const oldId = replaceIds.find((id) => hasHousePhoto(client, id));
  return oldId ? replaceHousePhoto(client, oldId, photo) : null;
};

/** Mapa de la ficha en la que se sacó la foto, o null si ya la tiene (reintento). */
export const linkedToCard = (client: Client, { photo, place, replaceIds }: NewHousePhoto): PhotoMap | null => {
  if (hasHousePhoto(client, photo.id)) return null;
  const replaced = replaceAny(client, replaceIds, photo);
  if (replaced) return replaced;
  const placeKey = photoKeyForPlace(client, place);
  if (!placeKey) throw new HousePhotoPlaceError();
  const list = getHousePhotosAt(client, placeKey);
  if (list.length >= MAX_HOUSE_PHOTOS) throw new HousePhotoLimitError();
  return withHousePhotosAt(client, placeKey, [...list, photo]);
};

/** Mapa de otra ficha del mismo cliente; null si ya la tiene o no le corresponde. `card` ya tiene la foto. */
export const linkedToSibling = (
  sibling: Client, card: Client, { photo, place, replaceIds }: NewHousePhoto,
): PhotoMap | null => {
  if (hasHousePhoto(sibling, photo.id)) return null;
  const replaced = replaceAny(sibling, replaceIds, photo);
  if (replaced) return replaced;
  const placeKey = photoKeyForPlace(card, place);
  if (!placeKey) return null;
  const list = getHousePhotosAt(card, placeKey);
  // Solo esta dirección, para las fichas que la tienen sin fotos.
  const onlyThisPlace = { ...card, housePhotos: withHousePhotosAt({ ...card, housePhotos: {} }, placeKey, list) };
  return addHousePhotoBeside(sibling, list.map(({ id }) => id).filter((id) => id !== photo.id), photo)
    || carryOverHousePhotos(onlyThisPlace, sibling);
};

interface LocalHousePhoto extends HousePhotoRef {
  clientId: string;
  place: HousePhotoPlace;
  replaceIds: string[];
}

/** Las fotos de la ficha más las que este teléfono todavía está subiendo. */
export const shownHousePhotos = (
  client: Partial<Client>, day: string | null | undefined, uploads: LocalHousePhoto[],
): HousePhotoRef[] => uploads
  .filter((upload) => {
    if (upload.clientId !== client.id || hasHousePhoto(client, upload.id)) return false;
    if (uploads.some(({ replaceIds }) => replaceIds.includes(upload.id))) return false;
    // Si su casa ya no está en la ficha se ve igual, para poder quitarla.
    const placeKey = photoKeyForPlace(client, upload.place);
    return !placeKey || placeKey === photoKeyForDay(client, day);
  })
  .reduce<HousePhotoRef[]>((list, { id, at, replaceIds }) => {
    const position = list.findIndex((photo) => replaceIds.includes(photo.id));
    return position < 0 ? [...list, { id, at }] : list.map((photo, index) => (index === position ? { id, at } : photo));
  }, getHousePhotos(client, day));
