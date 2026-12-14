// Vuelta al orden habitual después de un orden especial de una fecha.
import { planRestore } from '../src/tempOrder';

describe('orden especial de una fecha', () => {
  const record = {
    routeId: 'principal', day: 'Martes', date: '2026-12-15',
    previous: { a: 1, b: 2, c: null, d: 4 }, applied: { a: 2, b: 1, c: 3, d: 5, e: 9 },
  };

  test('vuelven solo las fichas que siguen con el número aplicado', () => {
    const current = new Map<string, number | undefined>([['a', 2], ['b', 1], ['c', 3], ['d', 4.5], ['e', undefined]]);
    expect(planRestore(record, current)).toEqual([
      { id: 'a', position: 1 }, { id: 'b', position: 2 },
      // No tenía número propio ese día: se le borra el que se le puso.
      { id: 'c', position: null },
      // d la movieron después y e ya no está: no se tocan.
    ]);
  });

  test('si nada sigue como se aplicó, no escribe nada', () => {
    expect(planRestore(record, new Map())).toEqual([]);
  });
});
