import type { HousePhotoMark, PendingHousePhoto, StoredHousePhoto } from '../housePhotoStorage';
import { HousePhotoUpload, createHousePhotoUploader } from '../housePhotoUploader';

const photo = (id: string): PendingHousePhoto => ({
  id, at: 1, clientId: 'ficha', customerId: 'ficha', clientName: 'Ana', day: 'Martes', replaceIds: [],
  place: { address: 'Calle 1', mapsLink: '' }, userId: 'yo', groupId: 'grupo',
});
const rejected = () => Object.assign(new Error('no'), { code: 'firestore/permission-denied' });
const offline = () => Object.assign(new Error('sin señal'), { code: 'firestore/unavailable' });
const settle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };

/** Un teléfono con su disco, y un servidor. `open()` es abrir la app de nuevo sobre el mismo disco. */
const setup = () => {
  const disk = new Map<string, { photo: PendingHousePhoto; image: string; marks: Set<HousePhotoMark> }>();
  const images = new Map<string, string>();
  const linked: string[] = [];
  const remote = {
    putImage: jest.fn(async ({ id }: PendingHousePhoto, image: string) => {
      if (images.has(id)) throw rejected();
      images.set(id, image);
    }),
    hasImage: jest.fn(async (id: string) => images.has(id)),
    link: jest.fn(async ({ id }: PendingHousePhoto): Promise<'linked' | 'gone'> => {
      if (!linked.includes(id)) linked.push(id);
      return 'linked';
    }),
    discard: jest.fn(async ({ id }: PendingHousePhoto) => { images.delete(id); }),
  };
  const storage = {
    add: jest.fn(async (entry: PendingHousePhoto, image: string) => {
      disk.set(entry.id, { photo: entry, image, marks: new Set() });
    }),
    mark: async (id: string, mark: HousePhotoMark) => { disk.get(id)?.marks.add(mark); },
    readImage: async (id: string) => disk.get(id)?.image as string,
    list: async (userId: string): Promise<StoredHousePhoto[]> => [...disk.values()]
      .filter((entry) => entry.photo.userId === userId)
      .map((entry) => ({ ...entry.photo, ...Object.fromEntries([...entry.marks].map((mark) => [mark, true])) })),
    remove: async (id: string) => { disk.delete(id); },
  };
  const onFailure = jest.fn();
  const open = async () => {
    const shown: { current: HousePhotoUpload[] } = { current: [] };
    const uploader = createHousePhotoUploader({
      storage, remote, onFailure, report: jest.fn(), publish: (uploads) => { shown.current = uploads; },
    });
    await uploader.start('yo');
    await settle();
    return { uploader, shown };
  };
  return { disk, images, linked, remote, storage, onFailure, open };
};

describe('cola de fotos de casas', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('sale del teléfono recién cuando el servidor confirmó la imagen y la ficha', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    await uploader.add(photo('a'), 'img');
    expect(phone.disk.has('a')).toBe(true);
    expect(shown.current).toMatchObject([{ id: 'a', status: 'uploading' }]);
    await settle();
    expect(phone.images.get('a')).toBe('img');
    expect(phone.linked).toEqual(['a']);
    expect(phone.disk.size).toBe(0);
    expect(shown.current).toMatchObject([{ id: 'a', status: 'done' }]);
    jest.advanceTimersByTime(10_000);
    expect(shown.current).toEqual([]);
  });

  it('si no se pudo guardar ni en el teléfono, lo dice en vez de darla por tomada', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    phone.storage.add.mockRejectedValueOnce(new Error('disco lleno'));
    await expect(uploader.add(photo('a'), 'img')).rejects.toThrow('disco lleno');
    expect(shown.current).toEqual([]);
  });

  it('sin señal no avisa ni pierde nada, y reintenta sola', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    phone.remote.link.mockRejectedValueOnce(offline()).mockRejectedValueOnce(offline());
    await uploader.add(photo('a'), 'img');
    await settle();
    expect(shown.current).toMatchObject([{ status: 'uploading' }]);
    jest.advanceTimersByTime(15_000);
    await settle();
    jest.advanceTimersByTime(30_000);
    await settle();
    expect(phone.linked).toEqual(['a']);
    expect(phone.remote.putImage).toHaveBeenCalledTimes(1);
    expect(phone.onFailure).not.toHaveBeenCalled();
    expect(phone.disk.size).toBe(0);
  });

  it('un rechazo que llega tarde avisa una vez y la foto sigue en el teléfono para reintentar', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    let reject: (error: unknown) => void = () => undefined;
    phone.remote.putImage.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await uploader.add(photo('a'), 'img');
    await settle();
    jest.advanceTimersByTime(60_000);
    reject(rejected());
    await settle();
    expect(phone.onFailure).toHaveBeenCalledTimes(1);
    expect(shown.current).toMatchObject([{ id: 'a', status: 'failed' }]);
    expect(phone.disk.get('a')?.image).toBe('img');

    uploader.retry('a');
    await settle();
    expect(phone.linked).toEqual(['a']);
    expect(phone.disk.size).toBe(0);
    expect(phone.onFailure).toHaveBeenCalledTimes(1);
  });

  it('si la app se cierra a mitad de la subida, sigue al abrirla sin duplicar la imagen', async () => {
    const phone = setup();
    const first = await phone.open();
    // La imagen llegó, pero la app se cerró antes de enterarse.
    phone.remote.putImage.mockImplementationOnce(({ id }, image) => {
      phone.images.set(id, image);
      return new Promise(() => undefined);
    });
    await first.uploader.add(photo('a'), 'img');
    await settle();
    expect(phone.linked).toEqual([]);

    await phone.open();
    expect(phone.remote.putImage).toHaveBeenCalledTimes(1);
    expect(phone.linked).toEqual(['a']);
    expect(phone.disk.size).toBe(0);
  });

  it('retoma también si se cerró antes de que la imagen saliera del teléfono', async () => {
    const phone = setup();
    const first = await phone.open();
    phone.remote.putImage.mockImplementationOnce(() => new Promise(() => undefined));
    await first.uploader.add(photo('a'), 'img');
    await settle();
    await phone.open();
    expect(phone.images.get('a')).toBe('img');
    expect(phone.linked).toEqual(['a']);
  });

  it('quitarla mientras sube no la deja en la ficha', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    let resolve: () => void = () => undefined;
    phone.remote.putImage.mockImplementationOnce(() => new Promise((done) => { resolve = () => done(undefined); }));
    await uploader.add(photo('a'), 'img');
    await settle();
    await expect(uploader.cancel('a')).resolves.toBe(true);
    expect(shown.current).toEqual([]);
    resolve();
    await settle();
    expect(phone.remote.link).not.toHaveBeenCalled();
    expect(phone.remote.discard).toHaveBeenCalledTimes(1);
    expect(phone.disk.size).toBe(0);
    await expect(uploader.cancel('otra')).resolves.toBe(false);
  });

  it('quitarla justo cuando terminó de subir no se pierde: hay que sacarla de las fichas', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    let removed: () => void = () => undefined;
    const remove = phone.storage.remove;
    phone.storage.remove = (id) => new Promise((done) => { removed = () => { remove(id).then(done); }; });
    await uploader.add(photo('a'), 'img');
    await settle();
    expect(phone.linked).toEqual(['a']);
    // Los archivos todavía se están borrando. No puede decir que ya la canceló.
    await expect(uploader.cancel('a')).resolves.toBe(false);
    removed();
    await settle();
    phone.storage.remove = remove;
    await uploader.forget('a');
    expect(shown.current).toEqual([]);
  });

  it('si borraron al cliente, no insiste ni deja la imagen suelta', async () => {
    const phone = setup();
    const { uploader } = await phone.open();
    phone.remote.link.mockResolvedValueOnce('gone');
    await uploader.add(photo('a'), 'img');
    await settle();
    expect(phone.images.size).toBe(0);
    expect(phone.disk.size).toBe(0);
    expect(phone.onFailure).not.toHaveBeenCalled();
  });

  it('cerrar sesión no marca la foto como fallida: sube al volver a entrar', async () => {
    const phone = setup();
    const { uploader, shown } = await phone.open();
    let reject: (error: unknown) => void = () => undefined;
    phone.remote.putImage.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await uploader.add(photo('a'), 'img');
    await settle();
    uploader.stop();
    reject(rejected());
    await settle();
    expect(phone.onFailure).not.toHaveBeenCalled();
    expect(shown.current).toEqual([]);

    await uploader.start('otra-cuenta');
    await settle();
    expect(phone.linked).toEqual([]);
    await uploader.start('yo');
    await settle();
    expect(phone.linked).toEqual(['a']);
  });
});
