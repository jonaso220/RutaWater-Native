import type { Client } from '../../types';
import { carryOverToKeeper } from '../clearCompleted';
import {
  carryOverHousePhotos, getHousePhoto, housePhotoUri, replaceHousePhoto, sanitizeHousePhotos,
  unusedHousePhotoIds, withHousePhoto,
} from '../housePhotos';

const home = { id: 'casa', type: 'home' as const, address: 'Calle 1', mapsLink: '', lat: '', lng: '' };
const work = { id: 'trabajo', type: 'work' as const, address: 'Calle 2', mapsLink: '', lat: '', lng: '' };
const photo = (id: string) => ({ id, at: 1 });
const twoPlaces: Partial<Client> = {
  address: 'Calle 1', addresses: [home, work], addressByDay: { Martes: 'trabajo' },
};

describe('housePhotos', () => {
  test('cada dirección tiene su foto y nunca se muestra la de otra', () => {
    const client = { ...twoPlaces, housePhotos: { casa: photo('a') } };
    expect(getHousePhoto(client, 'Jueves')?.id).toBe('a');
    expect(getHousePhoto(client, 'Martes')).toBeNull();

    const both = { ...client, housePhotos: withHousePhoto(client, 'Martes', photo('b')) };
    expect(getHousePhoto(both, 'Jueves')?.id).toBe('a');
    expect(getHousePhoto(both, 'Martes')?.id).toBe('b');
    expect(withHousePhoto(both, 'Martes', null)).toEqual({ casa: photo('a') });
  });

  test('la foto sacada antes de cargar la dirección se conserva al cargarla', () => {
    const housePhotos = withHousePhoto({}, null, photo('a'));
    const client = { address: 'Calle 1', addresses: [home], housePhotos };
    expect(getHousePhoto(client)?.id).toBe('a');
    expect(withHousePhoto(client, null, photo('b'))).toEqual({ casa: photo('b') });
    expect(withHousePhoto(client, null, null)).toEqual({});
  });

  test('una ficha sin lista de direcciones usa la dirección suelta', () => {
    const client = { address: 'Calle 1', housePhotos: {} };
    const saved = { ...client, housePhotos: withHousePhoto(client, null, photo('a')) };
    expect(getHousePhoto(saved)?.id).toBe('a');
  });

  test('descarta referencias mal formadas', () => {
    expect(sanitizeHousePhotos({ a: { id: '' }, b: null, c: { id: 'x/y', at: 1 }, d: { id: 'ok' } }))
      .toEqual({ d: { id: 'ok', at: 0 } });
    expect(sanitizeHousePhotos([photo('a')])).toEqual({});
  });

  test('replaceHousePhoto cambia la foto donde aparezca', () => {
    expect(replaceHousePhoto({ housePhotos: { casa: photo('a') } }, 'a', photo('b'))).toEqual({ casa: photo('b') });
    expect(replaceHousePhoto({ housePhotos: { casa: photo('a') } }, 'a', null)).toEqual({});
    expect(replaceHousePhoto({ housePhotos: { casa: photo('a') } }, 'z', null)).toBeNull();
  });

  test('al borrar una ficha, su foto pasa a la que queda solo si es la misma dirección', () => {
    const from = { ...twoPlaces, housePhotos: { casa: photo('a'), trabajo: photo('b') } };
    const to = { address: 'calle 1 ', addresses: [{ ...home, id: 'otra', address: 'calle 1 ' }] };
    expect(carryOverHousePhotos(from, to)).toEqual({ otra: photo('a') });
    expect(carryOverHousePhotos(from, { ...to, housePhotos: { otra: photo('c') } })).toBeNull();
    expect(carryOverHousePhotos(from, { address: 'Calle 9' })).toBeNull();
    expect(carryOverToKeeper(from as Client, to as Client).housePhotos).toEqual({ otra: photo('a') });
  });

  test('solo se eliminan las fotos que no usa ninguna ficha que queda', () => {
    const deleted = [{ housePhotos: { casa: photo('a'), trabajo: photo('b') } }];
    expect(unusedHousePhotoIds(deleted, [{ housePhotos: { casa: photo('a') } }, {}])).toEqual(['b']);
  });

  test('reconoce JPEG y PNG', () => {
    expect(housePhotoUri('/9j/4AA')).toMatch(/^data:image\/jpeg;base64,/);
    expect(housePhotoUri('iVBORw0')).toMatch(/^data:image\/png;base64,/);
  });
});
