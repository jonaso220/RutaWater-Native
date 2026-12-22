export const INVITE_CODE_LENGTH = 6;

// Las mismas letras y números que usa el servidor: sin I, O, 0 ni 1, que se
// confunden entre sí al leerlos o dictarlos.
const VALID_CODE = /^[A-HJ-NP-Z2-9]{6}$/;

export const isCompleteInviteCode = (code: string): boolean => VALID_CODE.test(code);

/** Hay una letra o un número que ningún código lleva. */
export const hasImpossibleCharacter = (code: string): boolean => /[IO01]/.test(code);

const onlyCharacters = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * El código que hay en un texto copiado, o '' si no hay ninguno. Puede ser el
 * código solo o la invitación entera, con sus renglones o aplanada en uno.
 */
export const findInviteCode = (text: string): string => {
  const ownLine = text.split(/\r?\n/).map((line) => line.trim().toUpperCase()).find(isCompleteInviteCode);
  if (ownLine) return ownLine;
  // «abc-234» o «ABC 234»: no hay nada más que el código.
  if (/^[A-Za-z0-9\s-]{6,12}$/.test(text.trim()) && isCompleteInviteCode(onlyCharacters(text))) {
    return onlyCharacters(text);
  }
  // Dentro de una frase, solo en mayúsculas: «cuenta» también son 6 letras.
  const words = text.split(/[\s.,:;«»“”"()]+/).filter(isCompleteInviteCode);
  return words[words.length - 1] || '';
};

/** Lo que queda en el campo al escribir o al pegar ahí mismo. */
export const readInviteCode = (text: string): string => (
  findInviteCode(text) || onlyCharacters(text).slice(0, INVITE_CODE_LENGTH)
);
