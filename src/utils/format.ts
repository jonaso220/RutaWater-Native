import i18n from '../i18n';
import { parseDate } from './helpers';

// Formateadores compartidos de display. Toda fecha/monto visible al usuario
// debe pasar por acá — no armar `$${x.toLocaleString()}` ni
// toLocaleDateString ad-hoc en las pantallas.

// Locale de fechas según el idioma de la APP (no el del dispositivo).
const DATE_LOCALES: Record<string, string> = { es: 'es-ES', en: 'en-US', pt: 'pt-BR' };
export const dateLocale = (): string => DATE_LOCALES[i18n.language] || 'es-ES';

// Montos siempre en convención rioplatense (punto de miles, coma decimal):
// es la misma que interpreta parseMoneyInput al tipear, y con el locale del
// dispositivo el display y el parseo divergían.
export const formatMoney = (n: number | undefined | null): string => {
  const value = Number(n) || 0;
  return `$${value.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;
};

// "5 jul 2026". Acepta Timestamp/Date/{seconds}/string vía parseDate; '' si
// no hay fecha válida.
export const formatShortDate = (val: any): string => {
  const date = parseDate(val);
  if (!date) return '';
  return date.toLocaleDateString(dateLocale(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

// "5 jul, 14:30" — variante con hora (transferencias).
export const formatShortDateTime = (val: any): string => {
  const date = parseDate(val);
  if (!date) return '';
  return date.toLocaleDateString(dateLocale(), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/** «HOTEL CENTRAL» → «Hotel Central»; lo que ya está en minúsculas queda igual. */
export const displayClientName = (name: string): string => {
  const letters = name.replace(/[^A-Za-zÁÉÍÓÚÑÜáéíóúñü]/g, '');
  if (!letters || letters !== letters.toUpperCase()) return name;
  return name.toLowerCase().replace(/(^|[\s(\-/])([a-záéíóúñü])/g, (_m, sep, ch) => sep + ch.toUpperCase());
};

/** "Martes 22 de Diciembre", de una fecha guardada como AAAA-MM-DD. */
export const formatLongDate = (dateKey: string): string => {
  if (!dateKey) return '';
  const date = new Date(`${dateKey}T12:00:00`);
  if (isNaN(date.getTime())) return dateKey;
  const dayNames = i18n.t('dayNames', { returnObjects: true }) as string[];
  const monthNames = i18n.t('monthNames', { returnObjects: true }) as string[];
  return i18n.t('dayTools.dateFormat', {
    weekday: dayNames[date.getDay()], day: date.getDate(), month: monthNames[date.getMonth()],
  });
};
