import type { FirebaseFirestoreTypes } from '@react-native-firebase/firestore';
import type { Client } from '../types';
import { withDefaults } from '../utils/clientDefaults';
import { NewHousePhoto, PhotoMap, linkedToCard, linkedToSibling } from '../utils/housePhotoLinks';
import { replaceHousePhoto } from '../utils/housePhotos';

type Database = Pick<FirebaseFirestoreTypes.Module, 'runTransaction' | 'collection'>;

export const isMissing = (error: unknown): boolean =>
  /(permission-denied|not-found)$/.test(String((error as { code?: unknown } | null)?.code || ''));

/** Cambia las fotos de una ficha leyéndola del servidor. Devuelve cómo quedó, o null si no existe. */
const updatePhotos = (
  database: Database, clientId: string, change: (current: Client) => PhotoMap | null,
): Promise<Client | null> => database.runTransaction(async (transaction) => {
  const ref = database.collection('clients').doc(clientId);
  const snapshot = await transaction.get(ref);
  if (!snapshot.exists) return null;
  const current = withDefaults(clientId, snapshot.data());
  const housePhotos = change(current);
  if (!housePhotos) return current;
  transaction.update(ref, { housePhotos, updatedAt: new Date() });
  return { ...current, housePhotos };
});

/**
 * Suma la foto a la ficha y después a las otras del mismo cliente, cada una por
 * separado: un pedido extra que se borró en el medio ya no voltea la foto.
 * Devuelve las fichas cambiadas; vacío si la ficha ya no existe.
 */
export const linkHousePhoto = async (
  database: Database, clientId: string, siblingIds: string[], photo: NewHousePhoto,
): Promise<Client[]> => {
  const card = await updatePhotos(database, clientId, (current) => linkedToCard(current, photo));
  if (!card) return [];
  const linked = [card];
  for (const siblingId of siblingIds) {
    try {
      const sibling = await updatePhotos(database, siblingId, (current) => linkedToSibling(current, card, photo));
      if (sibling) linked.push(sibling);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return linked;
};

/** Quita la foto de esas fichas. La última es la que la persona está viendo: si algo falla, la puede volver a quitar. */
export const unlinkHousePhoto = async (database: Database, clientIds: string[], photoId: string): Promise<void> => {
  for (let index = 0; index < clientIds.length; index += 1) {
    try {
      await updatePhotos(database, clientIds[index], (current) => replaceHousePhoto(current, photoId, null));
    } catch (error) {
      if (!isMissing(error) || index === clientIds.length - 1) throw error;
    }
  }
};
