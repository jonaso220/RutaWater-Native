process.env.TZ = 'America/Montevideo';
process.env.FIREBASE_PROJECT_ID = 'demo-rutawater';

import type { Firestore } from 'firebase-admin/firestore';
// eslint-disable-next-line import/first
import { getDb } from '../src/config';
// eslint-disable-next-line import/first
import { restoreDueOrders, TEMP_FIELD } from '../src/tempOrder';
// eslint-disable-next-line import/first
import type { Account } from '../src/routes';

const describeWithEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;

describeWithEmulator('orden especial de una fecha: vuelta al habitual', () => {
  let db: Firestore;
  const account: Account = {
    uid: 'tmp-user', settingsDocId: 'tmp-user',
    routes: [{ id: 'principal', name: 'Reparto 1', isPrimary: true, writable: true }],
  };
  const order = async (id: string) => (await db.doc(`clients/${id}`).get()).data()?.listOrders;

  beforeAll(async () => {
    db = getDb();
    // Orden especial del martes 15: t1 y t2 cruzados, t3 sin número propio antes, t4 movida después.
    await db.doc('clients/t1').set({ userId: 'tmp-user', listOrders: { Martes: 2, 'Miércoles': 7 } });
    await db.doc('clients/t2').set({ userId: 'tmp-user', listOrders: { Martes: 1 } });
    await db.doc('clients/t3').set({ userId: 'tmp-user', listOrders: { Martes: 3 } });
    await db.doc('clients/t4').set({ userId: 'tmp-user', listOrders: { Martes: 4.5 } });
    await db.doc('settings/tmp-user').set({
      productNames: { b20: 'Bidón' },
      [TEMP_FIELD]: {
        principal__Martes: {
          routeId: 'principal', day: 'Martes', date: '2026-12-15', appliedAt: 1,
          previous: { t1: 1, t2: 2, t3: null, t4: 4 }, applied: { t1: 2, t2: 1, t3: 3, t4: 5 },
        },
        'principal__Miércoles': {
          routeId: 'principal', day: 'Miércoles', date: '2026-12-16', appliedAt: 1,
          previous: { t1: 6 }, applied: { t1: 7 },
        },
      },
    });
  });

  test('el mismo día no toca nada', async () => {
    expect(await restoreDueOrders(db, account, '2026-12-15')).toEqual([]);
    expect(await order('t1')).toEqual({ Martes: 2, 'Miércoles': 7 });
  });

  test('en seco dice qué haría y no escribe', async () => {
    expect(await restoreDueOrders(db, account, '2026-12-16', true)).toEqual([
      { reparto: 'Reparto 1', dia: 'Martes', fecha: '2026-12-15', fichas_vueltas: 3, fichas_movidas_despues: 1 },
    ]);
    expect(await order('t1')).toEqual({ Martes: 2, 'Miércoles': 7 });
  });

  test('al día siguiente vuelve el martes y deja el miércoles, que todavía no pasó', async () => {
    const results = await restoreDueOrders(db, account, '2026-12-16');
    expect(results).toEqual([
      { reparto: 'Reparto 1', dia: 'Martes', fecha: '2026-12-15', fichas_vueltas: 3, fichas_movidas_despues: 1 },
    ]);
    expect(await order('t1')).toEqual({ Martes: 1, 'Miércoles': 7 });
    expect(await order('t2')).toEqual({ Martes: 2 });
    expect(await order('t3')).toEqual({});
    expect(await order('t4')).toEqual({ Martes: 4.5 });
    const settings = (await db.doc('settings/tmp-user').get()).data()!;
    expect(Object.keys(settings[TEMP_FIELD])).toEqual(['principal__Miércoles']);
    expect(settings.productNames).toEqual({ b20: 'Bidón' });
    // Ya no queda nada vencido.
    expect(await restoreDueOrders(db, account, '2026-12-16')).toEqual([]);
  });
});
