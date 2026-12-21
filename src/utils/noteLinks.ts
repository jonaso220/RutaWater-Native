// Parte el texto de una nota en tramos de texto y enlaces, para que la tarjeta
// pueda dibujar cada enlace como tal. Reconoce lo que la gente pega o escribe
// de verdad: con protocolo en cualquier mayúscula («Https://…», el teclado del
// iPhone pone mayúscula al empezar), con «www.» y dominios sueltos conocidos
// («maps.app.goo.gl/…», «wa.me/…», «instagram.com/…»).

export interface NoteSegment {
  text: string;
  // Dirección lista para abrir; ausente si el tramo es texto común.
  url?: string;
}

// Terminaciones aceptadas para un dominio escrito sin «http» ni «www».
// Lista cerrada a propósito: evita tomar «Sra.Maria» o «12.50» como enlace.
const BARE_TLDS = 'com|net|org|uy|ar|br|gl|app|me|ly|io|co|info|gub|edu|google|page|link|site|store|shop|dev';

const LINK_RE = new RegExp(
  '(?:https?:\\/\\/[^\\s<>]+' +
    '|www\\.[^\\s<>]+' +
    `|(?:[a-z0-9-]+\\.)+(?:${BARE_TLDS})(?![a-z0-9-])(?:[\\/?#][^\\s<>]*)?)`,
  'gi',
);

// Puntuación que queda pegada al final al escribir una frase.
const TRAILING_RE = /[.,;:!?'"»”’…]+$/;

const trimTrailing = (raw: string): string => {
  let link = raw.replace(TRAILING_RE, '');
  // Un paréntesis de cierre es de la frase solo si no se abrió dentro del enlace.
  while (/[)\]}]$/.test(link)) {
    const close = link[link.length - 1];
    const open = close === ')' ? '(' : close === ']' ? '[' : '{';
    if (link.split(open).length > link.split(close).length - 1) break;
    link = link.slice(0, -1).replace(TRAILING_RE, '');
  }
  return link;
};

const toUrl = (link: string): string => {
  const scheme = link.match(/^(https?):\/\//i);
  if (scheme) return scheme[1].toLowerCase() + link.slice(scheme[1].length);
  return `https://${link}`;
};

export const splitNoteLinks = (text: string): NoteSegment[] => {
  const source = text || '';
  const segments: NoteSegment[] = [];
  let last = 0;
  const pushText = (value: string) => {
    if (!value) return;
    const prev = segments[segments.length - 1];
    if (prev && !prev.url) prev.text += value;
    else segments.push({ text: value });
  };

  LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK_RE.exec(source)) !== null) {
    const start = match.index;
    // Pegado a una letra, un número o una arroba es parte de otra cosa
    // (un correo, por ejemplo), no un enlace.
    if (start > 0 && /[a-z0-9@._-]/i.test(source[start - 1])) continue;
    const link = trimTrailing(match[0]);
    if (!link) continue;
    // Después de un dominio suelto no puede venir una arroba (correo al revés).
    if (source[start + link.length] === '@') continue;
    pushText(source.slice(last, start));
    segments.push({ text: link, url: toUrl(link) });
    last = start + link.length;
    LINK_RE.lastIndex = last;
  }
  pushText(source.slice(last));
  return segments;
};
