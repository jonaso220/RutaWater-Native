import type { Client } from '../../types';
import { HousePhotoLimitError, shownHousePhotos } from '../../utils/housePhotoLinks';
import { linkHousePhoto, unlinkHousePhoto } from '../housePhotoTransactions';

const denied = () => Object.assign(new Error('no'), { code: 'firestore/permission-denied' });
const home = { id: 'casa', type: 'home', address: 'Calle 1', mapsLink: '', lat: '', lng: '' };
const work = { id: 'trabajo', type: 'work', address: 'Calle 2', mapsLink: '', lat: '', lng: '' };
const card = (housePhotos: object = {}) => ({ address: 'Calle 1', addresses: [home], housePhotos });
const ref = (id: string) => ({ id, at: 1 });

/** Servidor mínimo: una transacción que choca con otra se vuelve a correr, como en Firestore. */
const server = (docs: Record<string, any>) => {
  const versions: Record<string, number> = {};
  const database: any = {
    collection: () => ({ doc: (id: string) => ({ id }) }),
    runTransaction: async (run: (transaction: any) => Promise<any>) => {
      for (;;) {
        const read: Record<string, number> = {};
        const updates: Array<[string, any]> = [];
        const result = await run({
          get: async ({ id }: { id: string }) => {
            await Promise.resolve();
            // Como las reglas: una ficha borrada contesta «sin permiso».
            if (!docs[id]) throw denied();
            read[id] = versions[id] || 0;
            return { exists: true, data: () => JSON.parse(JSON.stringify(docs[id])) };
          },
          update: ({ id }: { id: string }, data: any) => { updates.push([id, data]); },
        });
        if (Object.entries(read).every(([id, version]) => (versions[id] || 0) === version)) {
          updates.forEach(([id, data]) => { docs[id] = { ...docs[id], ...data }; versions[id] = (versions[id] || 0) + 1; });
          return result;
        }
      }
    },
  };
  const photosOf = (id: string) => Object.values(docs[id].housePhotos as Record<string, { id: string }>).map((entry) => entry.id);
  return { database, docs, photosOf };
};
const fresh = (id: string, replaceIds: string[] = []) => ({ photo: ref(id), day: null, replaceIds });

describe('foto en las fichas del cliente', () => {
  it('dos teléfonos a la vez: quedan las dos fotos', async () => {
    const { database, photosOf } = server({ a: card() });
    await Promise.all([
      linkHousePhoto(database, 'a', [], fresh('uno')),
      linkHousePhoto(database, 'a', [], fresh('dos')),
    ]);
    expect(photosOf('a').sort()).toEqual(['dos', 'uno']);
  });

  it('repetir el intento no la duplica y completa la otra ficha', async () => {
    const { database, photosOf } = server({ a: card(), extra: card() });
    await linkHousePhoto(database, 'a', [], fresh('uno'));
    await linkHousePhoto(database, 'a', ['extra'], fresh('uno'));
    expect(photosOf('a')).toEqual(['uno']);
    expect(photosOf('extra')).toEqual(['uno']);
  });

  it('un pedido extra borrado en el medio no voltea la foto', async () => {
    const { database, photosOf } = server({ a: card() });
    await expect(linkHousePhoto(database, 'a', ['borrada'], fresh('uno'))).resolves.toHaveLength(1);
    expect(photosOf('a')).toEqual(['uno']);
  });

  it('sin señal en la segunda ficha, falla para volver a intentarlo', async () => {
    const { database } = server({ a: card() });
    const run = database.runTransaction;
    let calls = 0;
    database.runTransaction = (action: any) => {
      calls += 1;
      return calls === 2 ? Promise.reject(Object.assign(new Error(), { code: 'firestore/unavailable' })) : run(action);
    };
    await expect(linkHousePhoto(database, 'a', ['extra'], fresh('uno'))).rejects.toMatchObject({ code: 'firestore/unavailable' });
  });

  it('reemplaza en las dos fichas; si otro teléfono ya quitó la vieja, la nueva se suma igual', async () => {
    const both = { casa: ref('vieja'), 'casa#2': ref('otra') };
    const { database, photosOf } = server({ a: card(both), extra: card(both) });
    await linkHousePhoto(database, 'a', ['extra'], fresh('nueva', ['vieja']));
    expect(photosOf('a')).toEqual(['nueva', 'otra']);
    expect(photosOf('extra')).toEqual(['nueva', 'otra']);
    await linkHousePhoto(database, 'a', ['extra'], fresh('ultima', ['vieja']));
    expect(photosOf('a')).toEqual(['nueva', 'otra', 'ultima']);
  });

  it('con el lugar lleno no pisa ninguna', async () => {
    const full = { casa: ref('1'), 'casa#2': ref('2'), 'casa#3': ref('3') };
    const { database, photosOf } = server({ a: card(full) });
    await expect(linkHousePhoto(database, 'a', [], fresh('4'))).rejects.toBeInstanceOf(HousePhotoLimitError);
    expect(photosOf('a')).toEqual(['1', '2', '3']);
  });

  it('quitar una conserva la que sumó otro teléfono', async () => {
    const { database, photosOf } = server({ a: card({ casa: ref('1'), 'casa#2': ref('2') }), extra: card({ casa: ref('1') }) });
    await unlinkHousePhoto(database, ['extra', 'borrada', 'a'], '1');
    expect(photosOf('a')).toEqual(['2']);
    expect(photosOf('extra')).toEqual([]);
  });
});

describe('fotos que se ven mientras suben', () => {
  const client = {
    ...card({ casa: ref('vieja') }), id: 'a', addresses: [home, work], addressByDay: { Martes: 'trabajo' },
  } as unknown as Client;
  const upload = (id: string, day: string | null, replaceIds: string[] = [], clientId = 'a') => (
    { ...ref(id), clientId, day, replaceIds });
  const ids = (day: string | null, uploads: ReturnType<typeof upload>[]) =>
    shownHousePhotos(client, day, uploads).map(({ id }) => id);

  it('aparecen solo en su ficha y en su dirección', () => {
    const uploads = [upload('n', 'Jueves'), upload('t', 'Martes'), upload('x', 'Jueves', [], 'otra')];
    expect(ids('Jueves', uploads)).toEqual(['vieja', 'n']);
    expect(ids('Martes', uploads)).toEqual(['t']);
  });

  it('ocupan el lugar de la que reemplazan y no se repiten al llegar a la ficha', () => {
    expect(ids('Jueves', [upload('n', 'Jueves', ['vieja'])])).toEqual(['n']);
    expect(ids('Jueves', [upload('vieja', 'Jueves')])).toEqual(['vieja']);
  });
});
