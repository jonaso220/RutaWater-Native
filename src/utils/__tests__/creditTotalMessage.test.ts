import en from '../../i18n/locales/en';
import es from '../../i18n/locales/es';
import pt from '../../i18n/locales/pt';

const mockI18n = {
  language: 'es',
  t: (key: string, vars: Record<string, string>): string => {
    const [section, name] = key.split('.');
    const locale = { es, en, pt }[mockI18n.language] as unknown as Record<string, Record<string, string>>;
    return locale[section][name].replace(/\{\{(\w+)\}\}/g, (_match, variable) => vars[variable]);
  },
};
jest.mock('../../i18n', () => ({
  __esModule: true,
  get default() { return mockI18n; },
}));

import { buildCreditTotalWhatsAppUrl } from '../creditTotalMessage';

const textOf = (url: string | null) => new URL(url!).searchParams.get('text');

describe('mensaje de WhatsApp con el saldo a favor', () => {
  beforeEach(() => { mockI18n.language = 'es'; });

  test('manda el saldo con el mismo formato de monto y teléfono que la deuda', () => {
    const url = new URL(buildCreditTotalWhatsAppUrl('099 123 456', 1250.5, 0)!);
    expect(url.protocol).toBe('whatsapp:');
    expect(url.searchParams.get('phone')).toBe('59899123456');
    expect(url.searchParams.get('text')).toBe('Quedan $1.250,5 a favor. Saludos');
  });

  test('sale en el idioma de la app', () => {
    mockI18n.language = 'en';
    expect(textOf(buildCreditTotalWhatsAppUrl('099123456', 620, 0))).toBe('You have $620 of credit left. Regards');
    mockI18n.language = 'pt';
    expect(textOf(buildCreditTotalWhatsAppUrl('099123456', 620, 0))).toBe('Ficam $620 a favor. Saudações');
  });

  test('con deuda anotada no se manda, aunque el saldo sea mayor', () => {
    expect(buildCreditTotalWhatsAppUrl('099123456', 300, 500)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('099123456', 1000, 380)).toBeNull();
  });

  test('sin teléfono o sin saldo no hay mensaje', () => {
    expect(buildCreditTotalWhatsAppUrl(undefined, 300, 0)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('', 300, 0)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('sin número', 300, 0)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('099123456', 0, 0)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('099123456', -10, 0)).toBeNull();
    expect(buildCreditTotalWhatsAppUrl('099123456', NaN, 0)).toBeNull();
  });
});
