import i18n from '../../i18n';
import { sortDays } from '../../constants/products';
import { formatLongDate } from '../format';

describe('formatLongDate', () => {
  afterAll(() => i18n.changeLanguage('es'));

  it.each([
    ['es', 'Martes 22 de Diciembre'],
    ['en', 'Tuesday, December 22'],
  ])('writes the date the way %s does', async (language, expected) => {
    await i18n.changeLanguage(language);
    expect(formatLongDate('2026-12-22')).toBe(expected);
  });

  it('keeps what is not a date', () => {
    expect(formatLongDate('')).toBe('');
    expect(formatLongDate('sin fecha')).toBe('sin fecha');
  });
});

it('shows days in week order without touching the saved list', () => {
  const saved = ['Jueves', 'Lunes'];
  expect(sortDays(saved)).toEqual(['Lunes', 'Jueves']);
  expect(saved).toEqual(['Jueves', 'Lunes']);
  expect(sortDays(undefined)).toEqual([]);
});
