import type { Client } from '../../types';
import { carryOverToKeeper } from '../clearCompleted';
import {
  MAX_HOUSE_PHOTOS, addHousePhotoBeside, carryOverHousePhotos, getHousePhotos, housePhotoUri, replaceHousePhoto, sanitizeHousePhotos,
  unusedHousePhotoIds, withHousePhotos,
} from '../housePhotos';

const home = { id: 'casa', type: 'home' as const, address: 'Calle 1', mapsLink: '', lat: '', lng: '' };
const work = { id: 'trabajo', type: 'work' as const, address: 'Calle 2', mapsLink: '', lat: '', lng: '' };
const photo = (id: string) => ({ id, at: 1 });
const ids = (list: { id: string }[]) => list.map(({ id }) => id);
const twoPlaces: Partial<Client> = {
  address: 'Calle 1', addresses: [home, work], addressByDay: { Martes: 'trabajo' },
};

const withHousePhotosList = (count: number) => Object.values(
  withHousePhotos({}, null, Array.from({ length: count }, (_, index) => photo(`p${index}`))),
);

describe('housePhotos', () => {
  test('cada dirección tiene su foto y nunca se muestra la de otra', () => {
    const client = { ...twoPlaces, housePhotos: { casa: photo('a') } };
    expect(ids(getHousePhotos(client, 'Jueves'))).toEqual(['a']);
    expect(getHousePhotos(client, 'Martes')).toEqual([]);

    const both = { ...client, housePhotos: withHousePhotos(client, 'Martes', [photo('b')]) };
    expect(ids(getHousePhotos(both, 'Jueves'))).toEqual(['a']);
    expect(ids(getHousePhotos(both, 'Martes'))).toEqual(['b']);
    expect(withHousePhotos(both, 'Martes', [])).toEqual({ casa: photo('a') });
  });

  test('la foto sacada antes de cargar la dirección se conserva al cargarla', () => {
    const housePhotos = withHousePhotos({}, null, [photo('a')]);
    const client = { address: 'Calle 1', addresses: [home], housePhotos };
    expect(ids(getHousePhotos(client))).toEqual(['a']);
    expect(withHousePhotos(client, null, [photo('b')])).toEqual({ casa: photo('b') });
    expect(withHousePhotos(client, null, [])).toEqual({});
  });

  test('una ficha sin lista de direcciones usa la dirección suelta', () => {
    const client = { address: 'Calle 1', housePhotos: {} };
    const saved = { ...client, housePhotos: withHousePhotos(client, null, [photo('a')]) };
    expect(ids(getHousePhotos(saved))).toEqual(['a']);
  });

  test('una dirección guarda varias fotos en orden, sin mezclarlas con las de otra', () => {
    const housePhotos = withHousePhotos({ ...twoPlaces, housePhotos: { trabajo: photo('z') } }, 'Jueves', [photo('a'), photo('b')]);
    // La primera queda en la clave que conocen las versiones anteriores.
    expect(housePhotos).toEqual({ trabajo: photo('z'), casa: photo('a'), 'casa#2': photo('b') });
    const client = { ...twoPlaces, housePhotos };
    expect(ids(getHousePhotos(client, 'Jueves'))).toEqual(['a', 'b']);
    expect(ids(getHousePhotos(client, 'Martes'))).toEqual(['z']);
    expect(withHousePhotos(client, 'Jueves', [photo('b')])).toEqual({ trabajo: photo('z'), casa: photo('b') });
    expect(ids(withHousePhotosList(5))).toHaveLength(MAX_HOUSE_PHOTOS);
  });

  test('si una versión anterior quita la primera, la segunda se sigue viendo', () => {
    expect(ids(getHousePhotos({ address: 'Calle 1', addresses: [home], housePhotos: { 'casa#2': photo('b') } }))).toEqual(['b']);
  });

  test('las fotos sacadas antes de cargar la dirección pasan todas juntas', () => {
    const client = { address: 'Calle 1', addresses: [home], housePhotos: withHousePhotos({}, null, [photo('a'), photo('b')]) };
    expect(ids(getHousePhotos(client))).toEqual(['a', 'b']);
    expect(withHousePhotos(client, null, [...getHousePhotos(client), photo('c')]))
      .toEqual({ casa: photo('a'), 'casa#2': photo('b'), 'casa#3': photo('c') });
  });

  test('una foto nueva se suma a las fichas que comparten alguna, si hay lugar', () => {
    expect(addHousePhotoBeside({ housePhotos: { casa: photo('a') } }, ['a'], photo('b')))
      .toEqual({ casa: photo('a'), 'casa#2': photo('b') });
    expect(addHousePhotoBeside({ housePhotos: { casa: photo('z') } }, ['a'], photo('b'))).toBeNull();
    expect(addHousePhotoBeside({ housePhotos: { casa: photo('a'), 'casa#2': photo('c'), 'casa#3': photo('d') } }, ['a'], photo('b')))
      .toBeNull();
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
    const two = { housePhotos: { casa: photo('a'), 'casa#2': photo('b') } };
    expect(replaceHousePhoto(two, 'b', photo('c'))).toEqual({ casa: photo('a'), 'casa#2': photo('c') });
    expect(replaceHousePhoto(two, 'a', null)).toEqual({ casa: photo('b') });
  });

  test('al borrar una ficha, su foto pasa a la que queda solo si es la misma dirección', () => {
    const from = { ...twoPlaces, housePhotos: { casa: photo('a'), trabajo: photo('b') } };
    const to = { address: 'calle 1 ', addresses: [{ ...home, id: 'otra', address: 'calle 1 ' }] };
    expect(carryOverHousePhotos(from, to)).toEqual({ otra: photo('a') });
    expect(carryOverHousePhotos(from, { ...to, housePhotos: { otra: photo('c') } })).toBeNull();
    expect(carryOverHousePhotos(from, { address: 'Calle 9' })).toBeNull();
    expect(carryOverHousePhotos({ ...from, housePhotos: { casa: photo('a'), 'casa#2': photo('c') } }, to))
      .toEqual({ otra: photo('a'), 'otra#2': photo('c') });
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
