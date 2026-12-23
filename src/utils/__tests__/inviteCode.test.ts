import es from '../../i18n/locales/es';
import en from '../../i18n/locales/en';
import pt from '../../i18n/locales/pt';
import { APP_STORE_URL, PLAY_STORE_URL } from '../../constants/storeLinks';
import { PROFILE_INVITE_CODE_PATTERN } from '../../../netlify/functions/_shared/profileInviteCode';
import { findInviteCode, hasImpossibleCharacter, isCompleteInviteCode, readInviteCode } from '../inviteCode';

describe('invite code', () => {
  it('accepts what people type: lowercase, spaces and dashes', () => {
    expect(readInviteCode('abc234')).toBe('ABC234');
    expect(readInviteCode(' abc-234 ')).toBe('ABC234');
    expect(readInviteCode('AB C2 34')).toBe('ABC234');
  });

  it.each([['es', es], ['en', en], ['pt', pt]])('finds the code in a pasted %s invite', (_, locale) => {
    const invite = locale.routes.inviteMessage
      .replace('{{name}}', 'Zona Norte')
      .replace('{{ios}}', APP_STORE_URL)
      .replace('{{android}}', PLAY_STORE_URL)
      .replace('{{code}}', 'KLM789');
    expect(readInviteCode(invite)).toBe('KLM789');
    // Algunos teclados cambian los saltos de línea por espacios.
    expect(findInviteCode(invite.replace(/\n/g, ' '))).toBe('KLM789');
    expect(findInviteCode(invite.replace('KLM789', 'KLMNPQ').replace(/\n/g, ' '))).toBe('KLMNPQ');
  });

  it('does not make up a code from any copied text', () => {
    expect(findInviteCode('Av. Italia 2345')).toBe('');
    expect(findInviteCode('Entra con tu cuenta')).toBe('');
    expect(findInviteCode('099 123 456')).toBe('');
    expect(findInviteCode('')).toBe('');
  });

  it('never keeps more than a code', () => {
    expect(readInviteCode('ABC2345678')).toBe('ABC234');
  });

  it('agrees with the server on which codes can exist', () => {
    for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
      const code = character.repeat(6);
      expect(isCompleteInviteCode(code)).toBe(PROFILE_INVITE_CODE_PATTERN.test(code));
      expect(hasImpossibleCharacter(code)).toBe(!PROFILE_INVITE_CODE_PATTERN.test(code));
    }
    expect(isCompleteInviteCode('ABC23')).toBe(false);
  });
});
