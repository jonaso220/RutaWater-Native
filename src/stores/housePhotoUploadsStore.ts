import { create } from 'zustand';
import type { HousePhotoUpload } from '../services/housePhotoUploader';

/** Fotos de casas sacadas en este teléfono que todavía no terminaron de subir. */
export const useHousePhotoUploadsStore = create<{ uploads: HousePhotoUpload[] }>()(() => ({ uploads: [] }));
