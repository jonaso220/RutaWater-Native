import type { HousePhotoMark, PendingHousePhoto, StoredHousePhoto } from './housePhotoStorage';

export type HousePhotoUpload = PendingHousePhoto & { status: 'uploading' | 'failed' | 'done' };

export interface HousePhotoUploaderDeps {
  storage: {
    add: (photo: PendingHousePhoto, image: string) => Promise<void>;
    mark: (id: string, mark: HousePhotoMark) => Promise<void>;
    readImage: (id: string) => Promise<string>;
    list: (userId: string) => Promise<StoredHousePhoto[]>;
    remove: (id: string) => Promise<void>;
  };
  remote: {
    /** Se resuelve recién cuando el servidor confirmó la imagen (sin señal, queda esperando). */
    putImage: (photo: PendingHousePhoto, image: string) => Promise<void>;
    hasImage: (id: string) => Promise<boolean>;
    /** Suma la foto a las fichas. 'gone': el cliente ya no existe. Repetirlo no la duplica. */
    link: (photo: PendingHousePhoto) => Promise<'linked' | 'gone'>;
    /** Saca la foto de las fichas (si llegó) y borra su imagen. */
    discard: (photo: PendingHousePhoto) => Promise<void>;
  };
  publish: (uploads: HousePhotoUpload[]) => void;
  /** Una sola vez por foto: no se pudo guardar y hay que avisarle a la persona. */
  onFailure: (photo: PendingHousePhoto, error: unknown) => void;
  report: (error: unknown, context: string) => void;
}

const RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
// La ficha con la foto puede llegar un instante después de la confirmación.
const DONE_MS = 10_000;

// Respuestas que no se arreglan esperando mejor señal (ENOENT: falta el archivo).
const REJECTED = /(permission-denied|not-found|invalid-argument|failed-precondition|out-of-range|already-exists|ENOENT)$/;
export const isRejected = (error: unknown): boolean => {
  const { code, permanent } = (error || {}) as { code?: unknown; permanent?: unknown };
  return permanent === true || (typeof code === 'string' && REJECTED.test(code));
};

/**
 * Cola de fotos de casas. La foto queda guardada en el teléfono antes de
 * mostrarse como tomada, y solo se borra de ahí cuando el servidor confirmó la
 * imagen y su lugar en la ficha. Mientras tanto se reintenta: al volver la
 * señal, al volver a la app y al abrirla de nuevo.
 */
export const createHousePhotoUploader = (deps: HousePhotoUploaderDeps) => {
  const { storage, remote } = deps;
  let userId = '';
  let session = 0;
  let uploads = new Map<string, HousePhotoUpload>();
  const marks = new Map<string, Set<HousePhotoMark>>();
  const running = new Set<string>();
  const attempts = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const publish = () => deps.publish([...uploads.values()].filter(({ id }) => !has(id, 'cancelled')));
  const has = (id: string, mark: HousePhotoMark) => !!marks.get(id)?.has(mark);
  const setMark = async (id: string, mark: HousePhotoMark) => {
    if (has(id, mark)) return;
    marks.set(id, (marks.get(id) || new Set()).add(mark));
    await storage.mark(id, mark);
  };
  const setStatus = (id: string, status: HousePhotoUpload['status']) => {
    const upload = uploads.get(id);
    if (!upload || upload.status === status) return;
    uploads.set(id, { ...upload, status });
    publish();
  };
  const later = (id: string, ms: number, action: () => void) => {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => { timers.delete(id); action(); }, ms));
  };
  const drop = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    attempts.delete(id);
    marks.delete(id);
    uploads.delete(id);
    publish();
  };

  const uploadImage = async (photo: PendingHousePhoto) => {
    if (has(photo.id, 'uploaded')) return;
    // Pudo llegar en un intento anterior del que no se supo el resultado.
    if (!has(photo.id, 'sent') || !await remote.hasImage(photo.id)) {
      const image = await storage.readImage(photo.id);
      await setMark(photo.id, 'sent');
      await remote.putImage(photo, image).catch(async (error) => {
        // Una imagen no se puede escribir dos veces: el rechazo puede ser porque ya estaba.
        if (!isRejected(error) || !await remote.hasImage(photo.id)) throw error;
      });
    }
    await setMark(photo.id, 'uploaded');
  };

  const process = async (id: string): Promise<void> => {
    const photo = uploads.get(id);
    if (!photo || photo.status === 'done' || running.has(id)) return;
    running.add(id);
    clearTimeout(timers.get(id));
    timers.delete(id);
    const mine = session;
    try {
      let result: 'linked' | 'gone' = 'gone';
      if (!has(id, 'cancelled')) await uploadImage(photo);
      if (session !== mine) return;
      if (!has(id, 'cancelled')) result = await remote.link(photo);
      if (session !== mine) return;
      if (result === 'gone' || has(id, 'cancelled')) {
        if (has(id, 'sent')) await remote.discard(photo);
        if (session !== mine) return;
        await storage.remove(id);
        drop(id);
        return;
      }
      // Antes de borrar los archivos: desde acá, quitarla es quitarla de las
      // fichas. Una cancelación aceptada en ese rato ya no la atendía nadie.
      setStatus(id, 'done');
      later(id, DONE_MS, () => drop(id));
      await storage.remove(id).catch((error) => deps.report(error, 'Error clearing uploaded house photo'));
    } catch (error) {
      // Sesión cerrada en el medio: la foto sigue en el teléfono para la próxima.
      if (session !== mine) return;
      const attempt = attempts.get(id) || 0;
      attempts.set(id, attempt + 1);
      if (isRejected(error) && !has(id, 'cancelled')) {
        const firstTime = !has(id, 'failed');
        await setMark(id, 'failed').catch(() => undefined);
        setStatus(id, 'failed');
        if (firstTime) {
          deps.report(error, 'Error saving house photo');
          deps.onFailure(photo, error);
        }
        return;
      }
      later(id, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)], () => { process(id); });
    } finally {
      running.delete(id);
      // Entró otra sesión de la misma cuenta mientras esta terminaba.
      if (session !== mine && uploads.has(id)) process(id);
    }
  };

  const stop = () => {
    session += 1;
    userId = '';
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    attempts.clear();
    uploads = new Map();
    marks.clear();
    publish();
  };

  return {
    /** Retoma lo que quedó pendiente de esta cuenta en este teléfono. */
    start: async (uid: string): Promise<void> => {
      if (uid === userId) return;
      stop();
      userId = uid;
      const mine = session;
      try {
        const stored = await storage.list(uid);
        if (session !== mine) return;
        stored.forEach(({ sent, uploaded, failed, cancelled, ...photo }) => {
          if (uploads.has(photo.id)) return;
          const saved: Record<HousePhotoMark, boolean | undefined> = { sent, uploaded, failed, cancelled };
          marks.set(photo.id, new Set((Object.keys(saved) as HousePhotoMark[]).filter((mark) => saved[mark])));
          uploads.set(photo.id, { ...photo, status: failed ? 'failed' : 'uploading' });
        });
        publish();
        stored.forEach(({ id }) => { process(id); });
      } catch (error) {
        deps.report(error, 'Error loading pending house photos');
      }
    },

    stop,

    /** Vuelve la foto cuando ya está a salvo en el teléfono; la subida sigue sola. */
    add: async (photo: PendingHousePhoto, image: string): Promise<void> => {
      const mine = session;
      await storage.add(photo, image);
      if (session !== mine || photo.userId !== userId) return;
      uploads.set(photo.id, { ...photo, status: 'uploading' });
      publish();
      process(photo.id);
    },

    /** La persona la quitó antes de que terminara de subir. */
    cancel: async (id: string): Promise<boolean> => {
      const upload = uploads.get(id);
      if (!upload || upload.status === 'done') return false;
      await setMark(id, 'cancelled');
      publish();
      process(id);
      return true;
    },

    /** Ya no está en las fichas: que no se siga mostrando como recién subida. */
    forget: async (id: string): Promise<void> => {
      if (uploads.get(id)?.status !== 'done') return;
      drop(id);
      await storage.remove(id);
    },

    retry: (id: string): void => {
      if (running.has(id)) return;
      setStatus(id, 'uploading');
      process(id);
    },

    /** Al volver a la app: no esperar al próximo reintento. */
    retryAll: (): void => { uploads.forEach(({ id }) => { process(id); }); },

    get: (id: string): HousePhotoUpload | undefined => uploads.get(id),
  };
};
