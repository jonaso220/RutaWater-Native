import i18n from '../i18n';
import { formatMoney } from './format';
import { normalizePhone } from './helpers';
import { buildWhatsAppMessageUrl } from './whatsAppTemplates';

/**
 * Mensaje de WhatsApp con el saldo a favor, para la ficha de deuda y saldo y
 * para la lista «Con saldo a favor». Las pantallas muestran el botón solo si
 * esto devuelve una URL.
 *
 * Con deuda anotada devuelve null: ese saldo todavía no descuenta lo que el
 * cliente debe, así que decirle «quedan $X a favor» sería un monto
 * equivocado. Primero va «Usar el saldo para pagar la deuda».
 */
export const buildCreditTotalWhatsAppUrl = (
  phone: string | undefined,
  credit: number,
  debtTotal: number,
): string | null => {
  const cleanPhone = normalizePhone(phone || '');
  if (!cleanPhone || !(credit > 0) || debtTotal > 0) return null;
  return buildWhatsAppMessageUrl(
    cleanPhone,
    i18n.t('credit.whatsappMessage', { amount: formatMoney(credit) }),
  );
};
