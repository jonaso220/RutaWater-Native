import { useEffect } from 'react';
import { AppState } from 'react-native';
import { retryHousePhotoUploads, startHousePhotoUploads, stopHousePhotoUploads } from '../services/housePhotos';

/**
 * Sube las fotos de casas que quedaron en el teléfono: al abrir la app y cada
 * vez que se vuelve a ella. `userId` vacío mientras no se puede empezar.
 */
export const useHousePhotoUploads = (userId: string): void => {
  useEffect(() => {
    if (!userId) return undefined;
    startHousePhotoUploads(userId);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') retryHousePhotoUploads();
    });
    return () => subscription.remove();
  }, [userId]);

  // Cambiar de reparto vuelve a cargar las fichas, pero no corta las subidas.
  useEffect(() => stopHousePhotoUploads, []);
};
