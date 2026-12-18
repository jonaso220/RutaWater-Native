process.env.TZ = 'America/Montevideo';
process.env.FIREBASE_PROJECT_ID = 'demo-rutawater';

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Firestore } from 'firebase-admin/firestore';
import { getDb } from '../src/config';
import { mergeClients, undoMerge } from '../src/merge';
import { loadAccount } from '../src/routes';
import { Store } from '../src/store';
import { clientDetail, creditReport, creditsForClient, productCatalog } from '../src/views';
import { adjustCredit, changeName, depositCredit, registerPayment, useCredit } from '../src/writes';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const describeWithEmulator = emulator ? describe : describe.skip;

const UID = 'owner';
const FAMILY = 'family';

describeWithEmulator('saldo a favor contra el emulador', () => {
  let db: Firestore;
  let store: Store;

  const client = (data: Record<string, unknown>) => ({
    userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, name: '', phone: '', address: '',
    notes: '', freq: 'weekly', visitDay: 'Lunes', visitDays: ['Lunes'], specificDate: '',
    products: {}, isStarred: false, isCompleted: false, isNote: false, lastVisited: null, ...data,
  });
  const debt = (clientId: string, amount: number, date: string) => ({
    userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, clientId, customerId: clientId,
    clientName: 'Cliente Uno', amount, createdAt: new Date(`${date}T12:00:00`),
  });
  const movement = (clientId: string, amount: number, extra: Record<string, unknown> = {}) => ({
    userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, clientId, customerId: clientId,
    clientName: 'Cliente Uno', clientAddress: 'Calle 1', amount, kind: 'deposit', entered: amount,
    createdAt: new Date('2026-12-01T12:00:00'), ...extra,
  });

  const setup = async () => {
    const account = await loadAccount(db, UID);
    return { account, clients: await store.getClients(account.routes[0]) };
  };
  const movements = async (clientId = 'uno') => (await db.collection('client_credits').where('clientId', '==', clientId).get())
    .docs.map((doc) => doc.data()).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
  const debts = async (clientId = 'uno') => (await db.collection('debts').where('clientId', '==', clientId).get())
    .docs.map((doc) => doc.data().amount).sort((a, b) => a - b);

  beforeAll(() => { db = getDb(); });

  beforeEach(async () => {
    await fetch(`http://${emulator}/emulator/v1/projects/demo-rutawater/databases/(default)/documents`, { method: 'DELETE' });
    const batch = db.batch();
    batch.set(db.doc(`users/${UID}`), { groupId: FAMILY, primaryProfileName: 'Reparto 1', accountState: 'active' });
    batch.set(db.doc(`groups/${FAMILY}`), { adminId: UID, lifecycleState: 'active' });
    batch.set(db.doc(`settings/${FAMILY}`), {});
    batch.set(db.doc('clients/uno'), client({ name: 'Cliente Uno', phone: '59896000001', address: 'Calle 1' }));
    batch.set(db.doc('clients/dos'), client({ name: 'Cliente Dos', phone: '59896000002', address: 'Calle 2' }));
    batch.set(db.doc('clients/nota'), client({ name: 'NOTA', isNote: true }));
    await batch.commit();
    store = new Store(db, UID);
  });

  afterEach(() => store.close());

  test('dejó plata sin deber nada: queda todo a favor, con el mismo documento que una deuda', async () => {
    const { account, clients } = await setup();
    const result = await depositCredit(db, account, 'uno', 1000, 0, clients);
    expect(result).toMatchObject({
      cliente_id: 'uno', nombre: 'Cliente Uno', reparto: 'Reparto 1', cambiado: true,
      antes: { saldo_a_favor: 0, deuda_total: 0 }, despues: { saldo_a_favor: 1000, deuda_total: 0 },
      aplicado_a_deuda: 0, a_favor: 1000,
    });
    const [saved] = await movements();
    expect(saved).toMatchObject({
      userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, clientId: 'uno', customerId: 'uno',
      clientName: 'Cliente Uno', clientAddress: 'Calle 1', amount: 1000, kind: 'deposit', entered: 1000,
    });
    expect(saved.debtPaid).toBeUndefined();
    expect(saved.createdAt.toDate()).toBeInstanceOf(Date);

    await expect(depositCredit(db, account, 'nota', 100, 0, clients)).rejects.toThrow('notas');
    await expect(depositCredit(db, account, 'uno', 0, 1000, clients)).rejects.toThrow('Monto inválido');
    await expect(depositCredit(db, account, 'uno', -5, 1000, clients)).rejects.toThrow('Monto inválido');
  });

  test('dejó plata debiendo: salda la deuda más vieja primero y el resto queda a favor', async () => {
    await db.doc('debts/vieja').set(debt('uno', 300, '2026-09-01'));
    await db.doc('debts/nueva').set(debt('uno', 150, '2026-10-01'));
    const { account, clients } = await setup();
    const result = await depositCredit(db, account, 'uno', 1000, 0, clients);
    expect(result).toMatchObject({
      antes: { saldo_a_favor: 0, deuda_total: 450 }, despues: { saldo_a_favor: 550, deuda_total: 0 },
      aplicado_a_deuda: 450, a_favor: 550,
    });
    expect(await debts()).toEqual([]);
    expect(await movements()).toMatchObject([{ amount: 550, kind: 'deposit', entered: 1000, debtPaid: 450 }]);
  });

  test('dejó menos de lo que debía: baja la deuda, sin movimiento, y pide la deuda esperada', async () => {
    await db.doc('debts/vieja').set(debt('uno', 300, '2026-09-01'));
    await db.doc('debts/nueva').set(debt('uno', 150, '2026-10-01'));
    const { account, clients } = await setup();
    // El saldo no cambia: sin deuda_esperada un reintento pagaría dos veces.
    await expect(depositCredit(db, account, 'uno', 350, 0, clients)).rejects.toThrow('deuda_esperada');
    expect(await debts()).toEqual([150, 300]);

    const result = await depositCredit(db, account, 'uno', 350, 0, clients, 450);
    expect(result).toMatchObject({
      cambiado: true, antes: { saldo_a_favor: 0, deuda_total: 450 }, despues: { saldo_a_favor: 0, deuda_total: 100 },
      aplicado_a_deuda: 350, a_favor: 0,
    });
    expect(await debts()).toEqual([100]);
    expect((await db.doc('debts/vieja').get()).exists).toBe(false);
    expect(await movements()).toEqual([]);
    await expect(depositCredit(db, account, 'uno', 350, 0, clients, 450)).rejects.toThrow('La deuda es 100, no 450');
    expect(await debts()).toEqual([100]);
  });

  test('descontar con saldo suficiente: baja el saldo y no anota deuda', async () => {
    await db.doc('client_credits/m1').set(movement('uno', 1000));
    const { account, clients } = await setup();
    const result = await useCredit(db, account, 'uno', 380, 1000, clients);
    expect(result).toMatchObject({
      cambiado: true, antes: { saldo_a_favor: 1000, deuda_total: 0 }, despues: { saldo_a_favor: 620, deuda_total: 0 },
      descontado_del_saldo: 380, deuda_anotada: 0,
    });
    expect(await debts()).toEqual([]);
    const saved = await movements();
    expect(saved[1]).toMatchObject({ amount: -380, kind: 'use', entered: 380 });
    expect(saved[1].debtAdded).toBeUndefined();
  });

  test('descontar más que el saldo: el saldo queda en 0 y la diferencia se anota como deuda', async () => {
    await db.doc('client_credits/m1').set(movement('uno', 300));
    const { account, clients } = await setup();
    const result = await useCredit(db, account, 'uno', 380, 300, clients);
    expect(result).toMatchObject({
      cambiado: true, antes: { saldo_a_favor: 300, deuda_total: 0 }, despues: { saldo_a_favor: 0, deuda_total: 80 },
      descontado_del_saldo: 300, deuda_anotada: 80,
    });
    expect((await movements())[1]).toMatchObject({ amount: -300, kind: 'use', entered: 380, debtAdded: 80 });
    const created = (await db.collection('debts').get()).docs.map((doc) => doc.data());
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      userId: UID, groupId: FAMILY, scopeKey: `scope:${FAMILY}`, clientId: 'uno', customerId: 'uno',
      clientName: 'Cliente Uno', clientAddress: 'Calle 1', amount: 80,
    });

    // Sin saldo todo va a deuda: hace falta la deuda esperada, y un reintento no la duplica.
    await expect(useCredit(db, account, 'uno', 380, 0, clients)).rejects.toThrow('deuda_esperada');
    expect(await useCredit(db, account, 'uno', 380, 0, clients, 80)).toMatchObject({
      despues: { saldo_a_favor: 0, deuda_total: 460 }, descontado_del_saldo: 0, deuda_anotada: 380,
    });
    await expect(useCredit(db, account, 'uno', 380, 0, clients, 80)).rejects.toThrow('La deuda es 460');
    expect(await debts()).toEqual([80, 380]);
  });

  test('corregir: deja el saldo en el valor exacto con un movimiento por la diferencia', async () => {
    await db.doc('client_credits/m1').set(movement('uno', 1000));
    const { account, clients } = await setup();
    const result = await adjustCredit(db, account, 'uno', 620, 1000, clients);
    expect(result).toMatchObject({ cambiado: true, antes: { saldo_a_favor: 1000 }, despues: { saldo_a_favor: 620, deuda_total: 0 } });
    expect((await movements())[1]).toMatchObject({ amount: -380, kind: 'adjust', entered: 620 });
    expect((await adjustCredit(db, account, 'uno', 620, 620, clients)).cambiado).toBe(false);
    expect(await adjustCredit(db, account, 'uno', 0, 620, clients)).toMatchObject({ cambiado: true, despues: { saldo_a_favor: 0 } });
    expect(await movements()).toHaveLength(3);
    await expect(adjustCredit(db, account, 'uno', -1, 0, clients)).rejects.toThrow('Monto inválido');
  });

  test('saldo_esperado distinto: no escribe nada', async () => {
    await db.doc('client_credits/m1').set(movement('uno', 300));
    await db.doc('debts/d1').set(debt('uno', 50, '2026-11-01'));
    const { account, clients } = await setup();
    await expect(depositCredit(db, account, 'uno', 500, 0, clients)).rejects.toThrow('El saldo a favor es 300, no 0');
    await expect(useCredit(db, account, 'uno', 380, 1000, clients)).rejects.toThrow('El saldo a favor es 300, no 1000');
    await expect(adjustCredit(db, account, 'uno', 100, 0, clients)).rejects.toThrow('no se anotó nada');
    expect(await movements()).toHaveLength(1);
    expect(await debts()).toEqual([50]);

    // Un reintento del mismo descuento con el saldo leído antes tampoco se aplica dos veces.
    await useCredit(db, account, 'uno', 100, 300, clients);
    await expect(useCredit(db, account, 'uno', 100, 300, clients)).rejects.toThrow('El saldo a favor es 200, no 300');
    expect(await movements()).toHaveLength(2);
  });

  test('registrar pago con dejar a favor: el sobrante queda como saldo en la misma operación', async () => {
    await db.doc('debts/d1').set(debt('uno', 300, '2026-11-01'));
    await db.doc('debts/d2').set(debt('dos', 300, '2026-11-01'));
    const { account, clients } = await setup();
    const result = await registerPayment(db, account, 'uno', 1000, 300, clients, true);
    expect(result).toMatchObject({
      despues: { deuda_total: 0, deudas: [] }, aplicado_a_deuda: 300, sobrante: 700, a_favor: 700, saldo_a_favor: 700,
    });
    expect(await movements()).toMatchObject([{ amount: 700, kind: 'deposit', entered: 1000, debtPaid: 300 }]);

    // Por defecto el sobrante no se guarda, y sin sobrante no hay movimiento.
    const plain = await registerPayment(db, account, 'dos', 500, 300, clients);
    expect(plain.sobrante).toBe(200);
    expect(plain.a_favor).toBeUndefined();
    await db.doc('debts/d3').set(debt('dos', 300, '2026-11-02'));
    const exact = await registerPayment(db, account, 'dos', 300, 300, clients, true);
    expect(exact.a_favor).toBeUndefined();
    expect(await movements('dos')).toEqual([]);
  });

  test('ver cliente: saldo, historial del más nuevo al más viejo y lista de saldos', async () => {
    await db.doc('debts/d1').set(debt('uno', 200, '2026-11-01'));
    const { account, clients } = await setup();
    // Una pausa entre movimientos: el historial se ordena por createdAt.
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    await depositCredit(db, account, 'uno', 1000, 0, clients);
    await pause();
    await useCredit(db, account, 'uno', 900, 800, clients);
    await pause();
    await adjustCredit(db, account, 'uno', 50, 0, clients);
    const route = account.routes[0];
    const all = await db.collection('client_credits').get();
    const credits = all.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as any);
    const own = creditsForClient(clients, credits, clients.find((c) => c.id === 'uno')!);
    const detail = clientDetail(clients.find((c) => c.id === 'uno')!, {
      route, catalog: productCatalog(await store.getSettings()), debts: [], credits: own, clients,
    });
    expect(detail.saldo_a_favor).toBe(50);
    expect(detail.movimientos_saldo!.map(({ fecha, ...rest }) => rest)).toEqual([
      { tipo: 'corrección', monto: 50, ingresado: 50 },
      { tipo: 'descuento', monto: -800, ingresado: 900, deuda_anotada: 100 },
      { tipo: 'dejó', monto: 800, ingresado: 1000, a_deuda: 200 },
    ]);
    expect(detail.movimientos_saldo![0].fecha).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(creditReport(clients, credits, route.name)).toEqual([
      { cliente_id: 'uno', nombre: 'Cliente Uno', saldo_a_favor: 50, reparto: 'Reparto 1' },
    ]);
    // La copia en vivo del servidor trae los mismos movimientos.
    expect(await store.getCredits(route)).toHaveLength(3);
    // Sin `credits` en el contexto (búsqueda, agenda) no aparece el campo.
    expect('saldo_a_favor' in clientDetail(clients[0], { route, catalog: [] })).toBe(false);
  });

  test('cambiar nombre: pasa también a los movimientos de saldo', async () => {
    await db.doc('client_credits/m1').set(movement('uno', 300));
    await db.doc('client_credits/ajeno').set(movement('dos', 100, { clientName: 'Cliente Dos' }));
    const { account } = await setup();
    const renamed = await changeName(db, account, 'uno', 'Cliente Uno - Kiosco');
    expect(renamed).toMatchObject({ cambiado: true, deudas_y_transferencias_renombradas: 1 });
    expect((await db.doc('client_credits/m1').get()).data()?.clientName).toBe('Cliente Uno - Kiosco');
    expect((await db.doc('client_credits/ajeno').get()).data()?.clientName).toBe('Cliente Dos');
  });

  test('fusionar: los movimientos de la ficha que se borra pasan a la que queda, y se deshace', async () => {
    // Copia de directorio = ficha original (su id es el customerId de la de agenda).
    await db.doc('clients/raiz').set(client({ name: 'Cliente Tres', freq: 'on_demand', visitDay: 'Sin Asignar', visitDays: [], phone: '59896000003' }));
    await db.doc('clients/agenda').set(client({ name: 'Cliente Tres', customerId: 'raiz', phone: '59896000003' }));
    // Uno viejo sin customerId (solo el id exacto de la ficha) y uno con identidad estable.
    const { customerId, ...legacy } = movement('raiz', 500);
    await db.doc('client_credits/viejo').set(legacy);
    await db.doc('client_credits/estable').set(movement('raiz', -120, { kind: 'use', entered: 120 }));
    await db.doc('client_credits/otro').set(movement('uno', 70));
    const account = await loadAccount(db, UID);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fusiones-saldo-'));
    const all = async (collection: string) => (await db.collection(collection).get()).docs.map((doc) => ({ ...doc.data(), id: doc.id }) as any);
    const cache = async () => ({
      clients: await all('clients'), debts: await all('debts'), transfers: await all('transfers'), credits: await all('client_credits'),
    });

    const preview = await mergeClients(db, account, 'raiz', 'agenda', false, dir, await cache());
    expect((preview as any).plan.movimientos_de_saldo_movidos).toBe(2);
    expect((await db.doc('client_credits/viejo').get()).data()?.clientId).toBe('raiz');

    const merged = await mergeClients(db, account, 'raiz', 'agenda', true, dir, await cache());
    expect(merged).toMatchObject({ cambiado: true, cliente_id: 'agenda' });
    expect((await db.doc('client_credits/viejo').get()).data()).toMatchObject({ clientId: 'agenda', customerId: 'raiz', amount: 500 });
    expect((await db.doc('client_credits/estable').get()).data()).toMatchObject({ clientId: 'agenda', customerId: 'raiz', amount: -120 });
    expect((await db.doc('client_credits/otro').get()).data()?.clientId).toBe('uno');
    const clients = await all('clients');
    const kept = clients.find((c: any) => c.id === 'agenda');
    expect(creditReport(clients, await all('client_credits'), 'Reparto 1')[0]).toMatchObject({ cliente_id: 'agenda', saldo_a_favor: 380 });
    expect(creditsForClient(clients, await all('client_credits'), kept)).toHaveLength(2);

    await undoMerge(db, account, (merged as any).copia);
    const restored = (await db.doc('client_credits/viejo').get()).data()!;
    expect(restored.clientId).toBe('raiz');
    expect('customerId' in restored).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
