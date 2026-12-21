import { splitNoteLinks } from '../noteLinks';

const links = (text: string) => splitNoteLinks(text).filter((s) => s.url).map((s) => s.url);

describe('splitNoteLinks', () => {
  test('deja el texto sin enlaces en un solo tramo', () => {
    expect(splitNoteLinks('Tocar timbre 2 veces. Paga $12.50 la Sra.Maria'))
      .toEqual([{ text: 'Tocar timbre 2 veces. Paga $12.50 la Sra.Maria' }]);
    expect(splitNoteLinks('')).toEqual([]);
  });

  test('separa el enlace del texto que lo rodea', () => {
    expect(splitNoteLinks('Ver https://maps.app.goo.gl/AbC123 antes de ir')).toEqual([
      { text: 'Ver ' },
      { text: 'https://maps.app.goo.gl/AbC123', url: 'https://maps.app.goo.gl/AbC123' },
      { text: ' antes de ir' },
    ]);
  });

  test('acepta el protocolo con mayúscula, como lo deja el teclado del iPhone', () => {
    expect(links('Https://Example.com/Ruta?a=1')).toEqual(['https://Example.com/Ruta?a=1']);
    expect(links('HTTP://example.com')).toEqual(['http://example.com']);
  });

  test('acepta enlaces sin protocolo', () => {
    expect(links('www.ejemplo.com.uy/catalogo')).toEqual(['https://www.ejemplo.com.uy/catalogo']);
    expect(links('maps.app.goo.gl/AbC123')).toEqual(['https://maps.app.goo.gl/AbC123']);
    expect(links('escribir a wa.me/59899000000 o instagram.com/aguas')).toEqual([
      'https://wa.me/59899000000',
      'https://instagram.com/aguas',
    ]);
  });

  test('no arrastra la puntuación del final de la frase', () => {
    expect(links('Mirá https://ejemplo.com/a.')).toEqual(['https://ejemplo.com/a']);
    expect(links('(ver https://ejemplo.com/a)')).toEqual(['https://ejemplo.com/a']);
    expect(links('https://es.wikipedia.org/wiki/Agua_(molécula)')).toEqual([
      'https://es.wikipedia.org/wiki/Agua_(molécula)',
    ]);
    expect(splitNoteLinks('ejemplo.com, gracias')[1]).toEqual({ text: ', gracias' });
  });

  test('conserva un guion o guion bajo al final de la dirección', () => {
    expect(links('contrato: https://ejemplo.web.app/firmar/AbC_123xYz-')).toEqual([
      'https://ejemplo.web.app/firmar/AbC_123xYz-',
    ]);
  });

  test('varios enlaces en renglones distintos', () => {
    expect(links('https://a.com/1\nhttps://b.com/2')).toEqual(['https://a.com/1', 'https://b.com/2']);
  });

  test('no toma un correo ni un número como enlace', () => {
    expect(links('avisar a juan@gmail.com')).toEqual([]);
    expect(links('son 1.500 pesos... o 12,50')).toEqual([]);
    expect(links('archivo.pdf y version 1.2.3')).toEqual([]);
  });

  test('reconstruye el texto original al unir los tramos', () => {
    const text = 'A www.a.com, b https://b.uy/x?y=1. Fin (c.com/z).';
    expect(splitNoteLinks(text).map((s) => s.text).join('')).toBe(text);
  });
});
