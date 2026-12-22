export const INVITE_CODE_LENGTH = 6;

// Las mismas letras y números que usa el servidor: sin I, O, 0 ni 1, que se
// confunden entre sí al leerlos o dictarlos.
const VALID_CODE = /^[A-HJ-NP-Z2-9]{6}$/;

export const isCompleteInviteCode = (code: string): boolean => VALID_CODE.test(code);

/** Hay una letra o un número que ningún código lleva. */
export const hasImpossibleCharacter = (code: string): boolean => /[IO01]/.test(code);

/**
 * Deja solo el código de lo que se escribió o pegó. Si se pegó la invitación
 * entera, el código es el renglón que no tiene nada más.
 */
export const readInviteCode = (text: string): string => {
  const upper = text.toUpperCase();
  const ownLine = upper.split(/\r?\n/).map((line) => line.trim()).find(isCompleteInviteCode);
  return ownLine || upper.replace(/[^A-Z0-9]/g, '').slice(0, INVITE_CODE_LENGTH);
};
