process.env.TZ = 'America/Montevideo';
process.env.FIREBASE_PROJECT_ID = 'demo-rutawater';

import type { Firestore } from 'firebase-admin/firestore';
import { getDb } from '../src/config';
import { broadcastRecipients, copyDay, dueOn } from '../src/dayTools';
import { Store } from '../src/store';
import { addDays, productCatalog, todayKey, weekdayOf } from '../src/views';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const describeWithEmulator = emulator ? describe : describe.skip;

const UID = 'owner';
const FAMILY = 'family';

describeWithEmulator('pasar un día a otra fecha y comunicado general', () => {
  let db: Firestore;
  let store: Store;
  const origen = addDays(todayKey(), 7);
  const destino = addDays(origen, 3);
  const day = weekdayOf(origen);
  const otherDay = weekdayOf(addDays(origen, 1));
  const destDay = weekdayOf(destino);

  const client = (data: Record<string, unknown>) => ({
    userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, name: '', phone: '', address: '',
    notes: '', freq: 'weekly', visitDay: day, visitDays: [day], specificDate: '',
    products: {}, isStarred: false, isCompleted: false, isNote: false, lastVisited: null, ...data,
  });

  const load = async () => {
    const account = await store.refreshAccount();
    const route = account.routes.find((candidate) => candidate.isPrimary)!;
    const settings = await store.getSettings();
    return { account, route, catalog: productCatalog(settings), clients: await store.getClients(route) };
  };
  const names = (list: Array<{ name: string }>) => list.map((item) => item.name);

  beforeAll(() => { db = getDb(); });

  beforeEach(async () => {
    await fetch(`http://${emulator}/emulator/v1/projects/demo-rutawater/databases/(default)/documents`, { method: 'DELETE' });
    const batch = db.batch();
    batch.set(db.doc(`users/${UID}`), { groupId: FAMILY, primaryProfileName: 'Reparto 1', accountState: 'active' });
    batch.set(db.doc(`groups/${FAMILY}`), { adminId: UID, lifecycleState: 'active' });
    batch.set(db.doc(`settings/${FAMILY}`), { productNames: { b20: 'Bidón grande' } });
    batch.set(db.doc('clients/ana'), client({
      name: 'Ana', phone: '099 111 111', products: { b20: 2 }, isStarred: true, notes: 'Timbre roto', listOrders: { [day]: 1 },
    }));
    batch.set(db.doc('clients/beto'), client({ name: 'Beto', phone: '099111111', listOrders: { [day]: 2 } }));
    batch.set(db.doc('clients/caro'), client({ name: 'Caro', listOrders: { [day]: 3 } }));
    batch.set(db.doc('clients/dani'), client({ name: 'Dani', phone: '099 444 444', listOrders: { [day]: 4 } }));
    batch.set(db.doc('clients/unavez'), client({
      name: 'Eva Una Vez', phone: '099 333 333', freq: 'once', specificDate: origen, listOrders: { [day]: 0 },
    }));
    // Dani ya tiene un pedido de una vez en el destino.
    batch.set(db.doc('clients/dani2'), client({
      name: 'Dani', phone: '099 444 444', customerId: 'dani', freq: 'once', specificDate: destino,
      visitDay: destDay, visitDays: [destDay], listOrders: { [destDay]: 5 },
    }));
    batch.set(db.doc('clients/otrodia'), client({ name: 'Otro Día', phone: '099 555 555', visitDay: otherDay, visitDays: [otherDay] }));
    batch.set(db.doc('clients/nota'), client({ name: 'Nota', isNote: true, listOrders: { [day]: 9 } }));
    batch.set(db.doc('clients/directorio'), client({ name: 'Directorio', phone: '099 666 666', freq: 'on_demand' }));
    await batch.commit();
    store = new Store(db, UID);
  });

  afterEach(() => store.close());

  test('dueOn: los de esa fecha en el orden del reparto, sin notas, directorio ni otros días', async () => {
    const { clients } = await load();
    expect(names(dueOn(clients, origen))).toEqual(['Eva Una Vez', 'Ana', 'Beto', 'Caro', 'Dani']);
    expect(names(dueOn(clients, destino))).toEqual(['Dani']);
    expect(dueOn(clients, addDays(origen, 2))).toEqual([]);
  });

  test('vista previa: dice a quién copiaría y no escribe', async () => {
    const { account, route, catalog, clients } = await load();
    const preview = await copyDay(db, account, route, clients, catalog, { origen, destino, copiarProductos: false, aplicar: false });
    expect(preview.aplicado).toBe(false);
    expect(preview.clientes_del_origen).toBe(5);
    expect('a_copiar' in preview && names(preview.a_copiar.map((row) => ({ name: row.nombre })))).toEqual(['Eva Una Vez', 'Ana', 'Beto', 'Caro']);
    expect(preview.ya_tenian_visita_en_destino).toEqual([{ cliente_id: 'dani', nombre: 'Dani' }]);
    expect((await db.collection('clients').get()).size).toBe(9);
  });

  test('copia el día como pedidos de una vez, en orden, sin estrella, nota ni productos, y no duplica', async () => {
    const first = await load();
    const result = await copyDay(db, first.account, first.route, first.clients, first.catalog, { origen, destino, copiarProductos: false, aplicar: true });
    expect(result).toMatchObject({ aplicado: true, copiados: 4, faltan: 0, no_copiados: [] });

    store.close();
    store = new Store(db, UID);
    const after = await load();
    const there = dueOn(after.clients, destino);
    expect(names(there)).toEqual(['Eva Una Vez', 'Ana', 'Beto', 'Caro', 'Dani']);
    const anaCopy = there.find((item) => item.name === 'Ana')!;
    expect(anaCopy).toMatchObject({ freq: 'once', specificDate: destino, isStarred: false, notes: '', products: {}, customerId: 'ana' });
    expect(anaCopy.id).not.toBe('ana');
    // Su día habitual no cambió.
    expect(names(dueOn(after.clients, origen))).toEqual(['Eva Una Vez', 'Ana', 'Beto', 'Caro', 'Dani']);
    expect(after.clients.find((item) => item.id === 'ana')).toMatchObject({ freq: 'weekly', isStarred: true, notes: 'Timbre roto', products: { b20: 2 } });

    const again = await copyDay(db, after.account, after.route, after.clients, after.catalog, { origen, destino, copiarProductos: false, aplicar: true });
    expect(again).toMatchObject({ aplicado: true, copiados: 0, faltan: 0 });
    expect((await db.collection('clients').get()).size).toBe(13);
  });

  test('con copiar_productos lleva lo habitual, y sin tiempo avisa cuántos faltan', async () => {
    const { account, route, catalog, clients } = await load();
    const none = await copyDay(db, account, route, clients, catalog, { origen, destino, copiarProductos: true, aplicar: true, budgetMs: -1 });
    expect(none).toMatchObject({ copiados: 0, faltan: 4 });
    const result = await copyDay(db, account, route, clients, catalog, { origen, destino, copiarProductos: true, aplicar: true });
    expect(result).toMatchObject({ copiados: 4, faltan: 0 });
    const copies = (await db.collection('clients').where('specificDate', '==', destino).get()).docs.map((doc) => doc.data());
    expect(copies.find((copy) => copy.name === 'Ana')?.products).toEqual({ b20: 2 });
    expect(copies.find((copy) => copy.name === 'Beto')?.products).toEqual({});
  });

  test('rechaza fechas iguales o un destino pasado', async () => {
    const { account, route, catalog, clients } = await load();
    await expect(copyDay(db, account, route, clients, catalog, { origen, destino: origen, copiarProductos: false, aplicar: true })).rejects.toThrow('misma fecha');
    await expect(copyDay(db, account, route, clients, catalog, { origen, destino: addDays(todayKey(), -1), copiarProductos: false, aplicar: true })).rejects.toThrow('ya pasó');
  });

  test('comunicado: un mensaje por teléfono, en orden, y aparte los que no tienen', async () => {
    const { clients } = await load();
    const plan = broadcastRecipients(clients, origen);
    expect(plan.clientes_del_dia).toBe(5);
    expect(plan.destinatarios.map((item) => item.nombre)).toEqual(['Eva Una Vez', 'Ana', 'Dani']);
    expect(plan.sin_telefono).toEqual([{ cliente_id: 'caro', nombre: 'Caro' }]);
  });
});
