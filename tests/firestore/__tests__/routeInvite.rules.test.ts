import fs from 'fs';
import path from 'path';
import { App, deleteApp, initializeApp } from 'firebase-admin/app';
import { Firestore, getFirestore } from 'firebase-admin/firestore';
import {
  RulesTestEnvironment,
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import {
  joinGroupByCode,
  joinProfileByCode,
} from '../../../netlify/functions/_shared/joinService';
import { createProfileForOwner } from '../../../netlify/functions/_shared/profileCreationService';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const describeWithEmulator = emulator ? describe : describe.skip;
const PROJECT_ID = 'demo-route-invite';
const { arrayRemove, delete: deleteField } = firebase.firestore.FieldValue;

// De punta a punta: el dueño obtiene el código, otra cuenta lo usa y desde ahí
// las dos trabajan con los mismos clientes, cada una con sus propios permisos.
describeWithEmulator('inviting someone to a route', () => {
  let env: RulesTestEnvironment;
  let app: App;
  let admin: Firestore;
  const as = (uid: string) => env.authenticatedContext(uid).firestore();
  const clientIn = (groupId: string, userId: string) => ({
    userId, groupId, scopeKey: `scope:${groupId}`, name: 'Cliente inventado', isNote: false,
  });

  beforeAll(async () => {
    const [host, port] = emulator!.split(':');
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host,
        port: Number(port),
        rules: fs.readFileSync(path.resolve('firestore.rules'), 'utf8'),
      },
    });
    app = initializeApp({ projectId: PROJECT_ID }, 'route-invite');
    admin = getFirestore(app);
  });

  beforeEach(async () => {
    await env.clearFirestore();
    await Promise.all(['owner', 'guest', 'stranger'].map((uid) => admin.doc(`users/${uid}`).set({
      displayName: uid, email: `${uid}@example.com`, scopeReadVersion: 1,
    })));
  });

  afterAll(async () => {
    await env.cleanup();
    await deleteApp(app);
  });

  test('a code gives access to that route only, until the owner removes the person', async () => {
    const create = (name: string, requestId: string) => createProfileForOwner({
      db: admin, uid: 'owner', name, requestId,
    });
    const shared = await create('Zona Norte', 'request-0000000001');
    const other = await create('Zona Sur', 'request-0000000002');
    await admin.doc('clients/shared').set(clientIn(shared.profileId, 'owner'));
    await admin.doc('clients/other').set(clientIn(other.profileId, 'owner'));

    await assertFails(as('guest').doc('clients/shared').get());
    await expect(joinProfileByCode({ db: admin, uid: 'guest', code: shared.code.toLowerCase() }))
      .resolves.toBe('ok');

    // La lista de repartos sale de users/{uid}.profileIds.
    const guestUser = await as('guest').doc('users/guest').get();
    expect(guestUser.data()?.profileIds).toEqual([shared.profileId]);
    const route = await assertSucceeds(as('guest').doc(`profiles/${shared.profileId}`).get());
    expect(route.data()?.name).toBe('Zona Norte');
    expect(Object.keys(route.data()?.members).sort()).toEqual(['guest', 'owner']);

    await assertSucceeds(as('guest').collection('clients')
      .where('scopeKey', '==', `scope:${shared.profileId}`)
      .where('groupId', '==', shared.profileId)
      .get());
    await assertSucceeds(as('guest').doc('clients/shared').update({ name: 'Editado por el invitado' }));
    await assertSucceeds(as('guest').doc('debts/new').set(clientIn(shared.profileId, 'guest')));
    await assertSucceeds(as('owner').doc('debts/new').get());

    await assertFails(as('guest').doc('clients/shared').delete());
    await assertFails(as('guest').doc('clients/other').get());
    await assertFails(as('guest').doc(`profiles/${other.profileId}`).get());
    await assertFails(as('stranger').doc('clients/shared').get());

    await assertSucceeds(as('owner').doc(`profiles/${shared.profileId}`).update({
      memberUids: arrayRemove('guest'), 'members.guest': deleteField(),
    }));
    await assertFails(as('guest').doc(`profiles/${shared.profileId}`).get());
    await assertFails(as('guest').doc('clients/shared').get());
    await assertSucceeds(as('owner').doc('debts/new').get());
    // El código sigue sirviendo si el dueño lo vuelve a invitar.
    await expect(joinProfileByCode({ db: admin, uid: 'guest', code: shared.code })).resolves.toBe('ok');
  });

  test('a person can leave a route on their own', async () => {
    const { profileId, code } = await createProfileForOwner({
      db: admin, uid: 'owner', name: 'Zona Norte', requestId: 'request-0000000003',
    });
    await joinProfileByCode({ db: admin, uid: 'guest', code });
    const db = as('guest');
    const batch = db.batch();
    batch.update(db.doc(`profiles/${profileId}`), {
      memberUids: arrayRemove('guest'), 'members.guest': deleteField(),
    });
    batch.set(db.doc('users/guest'), {
      profileIds: arrayRemove(profileId), activeProfileId: '__primary__',
    }, { merge: true });
    await assertSucceeds(batch.commit());
    await assertFails(db.doc(`profiles/${profileId}`).get());
  });

  test('the main route code shares the main route and refuses accounts that already have clients', async () => {
    await admin.doc('groups/family').set({ code: 'ABC234', adminId: 'owner', lifecycleState: 'active' });
    await admin.doc('users/owner').set({ groupId: 'family', role: 'admin' }, { merge: true });
    await admin.doc('clients/main').set(clientIn('family', 'owner'));

    // La app prueba primero el código como reparto adicional.
    await expect(joinProfileByCode({ db: admin, uid: 'guest', code: 'ABC234' })).resolves.toBe('not_found');
    await expect(joinGroupByCode({ db: admin, uid: 'guest', code: 'ABC234' })).resolves.toBe('ok');
    await assertSucceeds(as('guest').doc('clients/main').get());

    await admin.doc('clients/own').set({ userId: 'stranger', scopeKey: 'user:stranger', name: 'Propio' });
    await expect(joinGroupByCode({ db: admin, uid: 'stranger', code: 'ABC234' }))
      .resolves.toBe('has_personal_data');
    await assertSucceeds(as('stranger').doc('clients/own').get());
    await assertFails(as('stranger').doc('clients/main').get());
  });
});
