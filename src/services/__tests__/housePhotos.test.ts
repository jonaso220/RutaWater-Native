import type { Client } from '../../types';

const mockFiles = new Map<string, string>();
const mockDocs: Record<string, Record<string, any>> = { clients: {}, client_photos: {} };
const mockAlert = jest.fn();
const mockState = { offline: false, next: 0 };

const mockDenied = () => Object.assign(new Error('no'), { code: 'firestore/permission-denied' });
const mockConnected = () => {
  if (mockState.offline) throw Object.assign(new Error('sin señal'), { code: 'firestore/unavailable' });
};

jest.mock('react-native', () => ({ Alert: { alert: (...args: unknown[]) => mockAlert(...args) } }));
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: {
    DocumentDirectoryPath: '/docs',
    mkdir: async () => undefined,
    writeFile: async (path: string, content: string) => { mockFiles.set(path, content); },
    readFile: async (path: string) => {
      if (!mockFiles.has(path)) throw Object.assign(new Error('no está'), { code: 'ENOENT' });
      return mockFiles.get(path);
    },
    exists: async (path: string) => [...mockFiles.keys()].some((name) => name === path || name.startsWith(`${path}/`)),
    readDir: async (path: string) => [...mockFiles.keys()].map((name) => ({ name: name.replace(`${path}/`, '') })),
    unlink: async (path: string) => { mockFiles.delete(path); },
  },
}));
jest.mock('../../lib/crashReporting', () => ({ reportError: jest.fn() }));
jest.mock('../../i18n', () => ({
  __esModule: true, default: { t: (key: string, values?: { name?: string }) => `${key}${values?.name ? `:${values.name}` : ''}` },
}));
// Contesta como las reglas: leer, cambiar o borrar lo que no existe es «sin permiso», y una imagen no se reescribe.
jest.mock('../../config/firebase', () => {
  const doc = (name: string, id: string) => ({
    name,
    id,
    get: async () => {
      mockConnected();
      if (!mockDocs[name][id]) throw mockDenied();
      return { exists: true, data: () => mockDocs[name][id], metadata: { hasPendingWrites: false } };
    },
    set: async (data: any) => {
      mockConnected();
      if (mockDocs[name][id]) throw mockDenied();
      mockDocs[name][id] = data;
    },
    delete: async () => {
      if (!mockDocs[name][id]) throw mockDenied();
      delete mockDocs[name][id];
    },
  });
  return {
    db: {
      collection: (name: string) => ({ doc: (id?: string) => doc(name, id || `nueva${mockState.next += 1}`) }),
      runTransaction: async (run: any) => run({
        get: (ref: any) => ref.get(),
        update: (ref: any, data: any) => { Object.assign(mockDocs[ref.name][ref.id], data); },
      }),
    },
  };
});

import { useClientsStore } from '../../stores/clientsStore';
import { useHousePhotoUploadsStore } from '../../stores/housePhotoUploadsStore';
import {
  HousePhotoTooLargeError, forgetHousePhotoUploads, removeHousePhoto, saveHousePhoto, startHousePhotoUploads,
  stopHousePhotoUploads,
} from '../housePhotos';

const settle = async () => { for (let i = 0; i < 200; i += 1) await Promise.resolve(); };
const card = (id: string, extra: Partial<Client> = {}) => ({
  id, name: 'Ana', customerId: 'ana', freq: 'weekly', address: 'Calle 1',
  addresses: [{ id: 'casa', type: 'home', address: 'Calle 1', mapsLink: '', lat: '', lng: '' }], ...extra,
}) as unknown as Client;
const load = (...clients: Client[]) => {
  mockDocs.clients = Object.fromEntries(clients.map(({ id, ...data }) => [id, data]));
  useClientsStore.setState({ clients, loading: false, scopeKey: 'grupo' });
};
const photosOf = (id: string) => Object.values(mockDocs.clients[id].housePhotos || {}).map((ref: any) => ref.id);
const save = (client: Client, replaceId?: string) =>
  saveHousePhoto({ client, day: 'Martes', userId: 'yo', groupId: 'grupo' }, 'imagen', replaceId);

describe('fotos de casas', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    mockFiles.clear();
    mockDocs.client_photos = {};
    mockAlert.mockClear();
    mockState.offline = false;
    await startHousePhotoUploads('yo');
  });
  afterEach(() => { stopHousePhotoUploads(); jest.useRealTimers(); });

  it('queda en todas las fichas del cliente y con los datos que piden las reglas', async () => {
    const main = card('a');
    load(main, card('extra', { freq: 'once' }), card('otro', { customerId: 'otro' }));
    const id = await save(main);
    await settle();
    expect(photosOf('a')).toEqual([id]);
    expect(photosOf('extra')).toEqual([id]);
    expect(photosOf('otro')).toEqual([]);
    expect(mockDocs.client_photos[id]).toMatchObject({ userId: 'yo', groupId: 'grupo', scopeKey: 'scope:grupo', image: 'imagen' });
    expect(mockFiles.size).toBe(0);
  });

  it('sin señal queda en el teléfono, y sube al volver la conexión', async () => {
    const main = card('a');
    load(main);
    mockState.offline = true;
    const id = await save(main);
    await settle();
    expect(mockFiles.size).toBeGreaterThan(0);
    expect(useHousePhotoUploadsStore.getState().uploads).toMatchObject([{ id, status: 'uploading' }]);
    mockState.offline = false;
    jest.advanceTimersByTime(15_000);
    await settle();
    expect(photosOf('a')).toEqual([id]);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('si el pedido extra ya se borró, va a la ficha que quedó de la misma casa', async () => {
    const extra = card('extra', { freq: 'once' });
    load(card('a'));
    const id = await save(extra);
    await settle();
    expect(photosOf('a')).toEqual([id]);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('nunca la pone en otra casa: avisa', async () => {
    const extra = card('extra', { freq: 'once' });
    load(card('a', { address: 'Calle 2', addresses: [] }));
    await save(extra);
    await settle();
    expect(photosOf('a')).toEqual([]);
    expect(mockAlert).toHaveBeenCalledWith('housePhoto.failedTitle:Ana', 'housePhoto.failedGone');
    expect(mockDocs.client_photos).toEqual({});
    expect(mockFiles.size).toBe(0);
  });

  it('cambiar una foto borra la anterior recién cuando la nueva quedó', async () => {
    const main = card('a', { housePhotos: { casa: { id: 'vieja', at: 1 } } });
    load(main);
    mockDocs.client_photos.vieja = { image: 'v' };
    mockState.offline = true;
    const id = await save(main, 'vieja');
    await settle();
    expect(mockDocs.client_photos.vieja).toBeDefined();
    mockState.offline = false;
    jest.advanceTimersByTime(15_000);
    await settle();
    expect(photosOf('a')).toEqual([id]);
    expect(Object.keys(mockDocs.client_photos)).toEqual([id]);
  });

  it('cambiar una que todavía no había subido deja solo la última', async () => {
    const main = card('a', { housePhotos: { casa: { id: 'vieja', at: 1 } } });
    load(main);
    mockDocs.client_photos.vieja = { image: 'v' };
    mockState.offline = true;
    const first = await save(main, 'vieja');
    await settle();
    const last = await save(main, first);
    await settle();
    mockState.offline = false;
    jest.advanceTimersByTime(60_000);
    await settle();
    expect(photosOf('a')).toEqual([last]);
    expect(Object.keys(mockDocs.client_photos)).toEqual([last]);
    expect(mockFiles.size).toBe(0);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('quitar sin conexión no toca nada y lo dice', async () => {
    const main = card('a', { housePhotos: { casa: { id: 'vieja', at: 1 } } });
    load(main);
    mockDocs.client_photos.vieja = { image: 'v' };
    mockState.offline = true;
    await expect(removeHousePhoto(main, 'vieja')).rejects.toMatchObject({ code: 'firestore/unavailable' });
    expect(photosOf('a')).toEqual(['vieja']);
    mockState.offline = false;
    await removeHousePhoto(main, 'vieja');
    await settle();
    expect(photosOf('a')).toEqual([]);
    expect(mockDocs.client_photos).toEqual({});
  });

  it('quitar una recién subida no la deja a la vista ni en el servidor', async () => {
    const main = card('a');
    load(main);
    const id = await save(main);
    await settle();
    expect(useHousePhotoUploadsStore.getState().uploads).toMatchObject([{ id, status: 'done' }]);
    await removeHousePhoto(main, id);
    await settle();
    expect(useHousePhotoUploadsStore.getState().uploads).toEqual([]);
    expect(photosOf('a')).toEqual([]);
    expect(mockDocs.client_photos).toEqual({});
  });

  it('si la dirección ya no está en la tarjeta, avisa y no la pone en otra', async () => {
    const main = card('a');
    load(main);
    mockState.offline = true;
    const id = await save(main);
    await settle();
    Object.assign(mockDocs.clients.a, { address: 'Calle 2', addresses: [{ id: 'nueva', type: 'home', address: 'Calle 2' }] });
    mockState.offline = false;
    jest.advanceTimersByTime(15_000);
    await settle();
    expect(photosOf('a')).toEqual([]);
    expect(mockAlert).toHaveBeenCalledWith('housePhoto.failedTitle:Ana', 'housePhoto.failedPlace');
    expect(useHousePhotoUploadsStore.getState().uploads).toMatchObject([{ id, status: 'failed' }]);
  });

  it('una foto demasiado pesada se rechaza al sacarla', async () => {
    const main = card('a');
    load(main);
    await expect(saveHousePhoto({ client: main, userId: 'yo' }, 'x'.repeat(900_000))).rejects.toBeInstanceOf(HousePhotoTooLargeError);
  });

  it('al eliminar la cuenta no quedan fotos en el teléfono', async () => {
    const main = card('a');
    load(main);
    mockState.offline = true;
    await save(main);
    await settle();
    await forgetHousePhotoUploads('yo');
    expect(mockFiles.size).toBe(0);
  });
});
