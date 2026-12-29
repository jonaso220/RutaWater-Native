import RNFS from 'react-native-fs';
import { reportError } from '../lib/crashReporting';
import type { HousePhotoPlace } from '../utils/housePhotoLinks';

// Fotos que todavía no confirmó el servidor, guardadas en el teléfono. Cada una
// son archivos sueltos: la imagen, sus datos (que no cambian nunca, así un
// cierre de la app a mitad de una escritura no los rompe) y una marca vacía por
// cada paso que ya dio.

export interface PendingHousePhoto {
  id: string;
  at: number;
  clientId: string;
  customerId: string;
  clientName: string;
  day: string | null;
  replaceIds: string[];
  // La casa de la foto: su dirección puede cambiar o su ficha borrarse antes de que suba.
  place: HousePhotoPlace;
  userId: string;
  groupId: string | null;
}

export type HousePhotoMark = 'sent' | 'uploaded' | 'failed' | 'cancelled';
export type StoredHousePhoto = PendingHousePhoto & Partial<Record<HousePhotoMark, boolean>>;

const MARKS: HousePhotoMark[] = ['sent', 'uploaded', 'failed', 'cancelled'];
const directory = () => `${RNFS.DocumentDirectoryPath}/house-photos-pending`;
const pathOf = (id: string, extension: string) => `${directory()}/${id}.${extension}`;

const isPending = (value: any): value is PendingHousePhoto => !!value
  && ['id', 'clientId', 'userId'].every((key) => typeof value[key] === 'string' && !!value[key])
  && typeof value.at === 'number' && Array.isArray(value.replaceIds) && !!value.place;

export const housePhotoStorage = {
  /** Se rechaza si no quedó guardada: quien llama le avisa a la persona. */
  add: async (photo: PendingHousePhoto, image: string): Promise<void> => {
    await RNFS.mkdir(directory());
    await RNFS.writeFile(pathOf(photo.id, 'image'), image, 'base64');
    await RNFS.writeFile(pathOf(photo.id, 'json'), JSON.stringify(photo), 'utf8');
  },

  mark: (id: string, mark: HousePhotoMark): Promise<void> => RNFS.writeFile(pathOf(id, mark), '1', 'utf8'),

  readImage: (id: string): Promise<string> => RNFS.readFile(pathOf(id, 'image'), 'base64'),

  list: async (userId: string): Promise<StoredHousePhoto[]> => {
    if (!await RNFS.exists(directory())) return [];
    const names = new Set((await RNFS.readDir(directory())).map(({ name }) => name));
    const photos = await Promise.all([...names].filter((name) => name.endsWith('.json')).map(async (name) => {
      try {
        const photo = JSON.parse(await RNFS.readFile(`${directory()}/${name}`, 'utf8'));
        if (!isPending(photo) || photo.userId !== userId) return null;
        const marks = MARKS.filter((mark) => names.has(`${photo.id}.${mark}`)).map((mark) => [mark, true]);
        return { ...photo, ...Object.fromEntries(marks) } as StoredHousePhoto;
      } catch (error) {
        reportError(error, 'Error reading pending house photo');
        return null;
      }
    }));
    return photos.filter((photo): photo is StoredHousePhoto => !!photo).sort((a, b) => a.at - b.at);
  },

  remove: async (id: string): Promise<void> => {
    // Los datos primero: sin ellos, lo que quede ya no se vuelve a subir.
    for (const extension of ['json', 'image', ...MARKS]) {
      const path = pathOf(id, extension);
      if (await RNFS.exists(path)) await RNFS.unlink(path);
    }
  },
};
