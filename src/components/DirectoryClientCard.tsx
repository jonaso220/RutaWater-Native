import React from 'react';
import { View, Text, TouchableOpacity, Pressable, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { Client } from '../types';
import { formatMoney } from '../utils/format';
import { getDayLabel } from '../constants/products';
import { getLastActivityDate, getDaysSince } from '../utils/recency';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useTranslation } from 'react-i18next';
import { WIDE_CONTENT_MAX_WIDTH } from '../constants/layout';
import { useContentRail } from '../stores/contentRailStore';

interface Props {
  client: Client;
  debtTotal: number;
  creditTotal?: number;
  showRecency: boolean;
  effectiveLastActivityDate: Date | null;
  onSchedule: (client: Client) => void;
  onDebt: (client: Client) => void;
  onWhatsApp: (client: Client) => void;
  // Abre la ficha, donde están el resto de los datos y acciones.
  onDetails: (client: Client) => void;
}

const BALANCE_HIT_SLOP = { top: 10, bottom: 10, left: 8, right: 8 };

const getFreqStyle = (freq: string, themeColors: ThemeColors) => {
  switch (freq) {
    case 'weekly': return { bg: themeColors.primaryLight, text: themeColors.primaryDark };
    case 'biweekly': return { bg: themeColors.successLighter, text: themeColors.successDark };
    case 'triweekly': return { bg: themeColors.warningAmberBg, text: themeColors.warningDarker };
    case 'monthly': return { bg: themeColors.dangerLight, text: themeColors.danger };
    case 'once': return { bg: themeColors.warningLightBg, text: themeColors.warningOrangeText };
    case 'on_demand': return { bg: themeColors.sectionBackground, text: themeColors.textMuted };
    default: return { bg: themeColors.sectionBackground, text: themeColors.textMuted };
  }
};

const DirectoryClientCard = ({
  client: item,
  debtTotal,
  creditTotal = 0,
  showRecency,
  effectiveLastActivityDate,
  onSchedule,
  onDebt,
  onWhatsApp,
  onDetails,
}: Props) => {
  const { colors, isDark } = useTheme();
  const { t } = useTranslation();
  const contentRail = useContentRail();
  const { fontScale } = useLayout();
  const styles = getSharedStyles(colors, fontScale);
  const s = (v: number) => Math.round(v * fontScale);

  const getFreqLabel = (freq: string): string => {
    return t('freq.' + freq, { defaultValue: freq || '' });
  };

  const getRecencyBadge = (client: Client): { label: string; bgColor: string; textColor: string } => {
    const ownDate = getLastActivityDate(client);
    const lastDate = effectiveLastActivityDate;
    // La fecha efectiva vino de un familiar (no del cliente): lo marcamos con 👪 para
    // que se entienda por qué aparece como visitado recientemente.
    const fromFamily = !!lastDate && (!ownDate || lastDate.getTime() > ownDate.getTime());
    const fam = fromFamily ? ' 👪' : '';
    const days = getDaysSince(lastDate);

    // Mismos valores que antes pero vía tokens del theme (cada par claro/oscuro
    // coincide exactamente con el token en ambas paletas).
    if (days === null) {
      return {
        label: t('directory.noHistory'),
        bgColor: colors.cardBorder,
        textColor: colors.textMuted,
      };
    }

    if (days <= 7) {
      return {
        label: (days === 0 ? t('directory.today') : t('directory.daysAgo', { count: days })) + fam,
        bgColor: colors.successLighter,
        textColor: isDark ? colors.successAccent : colors.successDark,
      };
    }

    if (days <= 21) {
      return {
        label: t('directory.daysAgo', { count: days }) + fam,
        bgColor: colors.warningAmberBg,
        textColor: isDark ? colors.warningAmber : colors.warningDark,
      };
    }

    if (days <= 45) {
      return {
        label: t('directory.daysAgo', { count: days }) + fam,
        bgColor: colors.warningLightBg,
        textColor: colors.warningOrangeText,
      };
    }

    return {
      label: t('directory.daysAgo', { count: days }) + fam,
      bgColor: colors.dangerLight,
      textColor: isDark ? colors.dangerBright : colors.danger,
    };
  };

  const isOnDemand = item.freq === 'on_demand' || !item.visitDays?.length;
  const freqStyle = getFreqStyle(item.freq, colors);
  const recencyBadge = showRecency ? getRecencyBadge(item) : null;
  const scheduleAction = isOnDemand ? t('directory.schedule') : t('directory.addVisit');
  const daysLabel = (item.visitDays || []).map((d) => getDayLabel(d).slice(0, 3)).join(', ');
  const openDetails = () => onDetails(item);

  return (
    // La tarjeta entera abre la ficha. Para los lectores de pantalla el botón es
    // el bloque de datos: si lo fuera la tarjeta, taparía los botones de adentro.
    <Pressable
      accessible={false}
      onPress={openDetails}
      style={({ pressed }) => [styles.card, contentRail.rail, pressed && styles.cardPressed]}
    >
      <View style={styles.nameRow}>
        <View
          style={styles.info}
          accessible
          accessibilityRole="button"
          accessibilityLabel={[
            item.name,
            item.address,
            item.isInactive ? t('directory.inactiveBadge') : '',
            getFreqLabel(item.freq),
            daysLabel,
            recencyBadge?.label,
          ].filter(Boolean).join('. ')}
          accessibilityHint={t('directory.openDetails')}
          accessibilityActions={[{ name: 'activate' }]}
          onAccessibilityAction={openDetails}
        >
          <Text style={styles.clientName} numberOfLines={1}>{item.name || ''}</Text>
          {item.address ? (
            <Text style={styles.clientAddress} numberOfLines={1}>{item.address}</Text>
          ) : null}
        </View>
        {/* Un cliente puede deber y tener saldo a favor a la vez. */}
        <View style={styles.balances}>
        {debtTotal > 0 && (
          <TouchableOpacity
            onPress={() => onDebt(item)}
            style={[styles.balance, styles.balanceDebt]}
            hitSlop={BALANCE_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={`${t('clientCard.manageDebt')}: ${item.name}. ${formatMoney(debtTotal)}`}
          >
            <Text style={[styles.balanceText, { color: isDark ? colors.dangerBright : colors.danger }]}>
              {t('directory.owes', { amount: formatMoney(debtTotal) })}
            </Text>
          </TouchableOpacity>
        )}
        {creditTotal > 0 && (
          <TouchableOpacity
            onPress={() => onDebt(item)}
            style={[styles.balance, styles.balanceCredit]}
            hitSlop={BALANCE_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={`${item.name}. ${t('credit.badge', { amount: formatMoney(creditTotal) })}`}
          >
            <Text style={[styles.balanceText, styles.balanceTextCredit]}>
              {t('credit.badge', { amount: formatMoney(creditTotal) })}
            </Text>
          </TouchableOpacity>
        )}
        </View>
      </View>

      <View style={styles.footerRow}>
        <View style={styles.meta} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {item.isInactive && (
            <Text style={styles.inactiveBadge}>{t('directory.inactiveBadge')}</Text>
          )}
          {recencyBadge ? (
            <Text style={[styles.badge, { backgroundColor: recencyBadge.bgColor, color: recencyBadge.textColor }]}>
              {recencyBadge.label}
            </Text>
          ) : (
            <Text style={[styles.badge, { backgroundColor: freqStyle.bg, color: freqStyle.text }]}>
              {getFreqLabel(item.freq)}
            </Text>
          )}
          {!!daysLabel && <Text style={styles.days} numberOfLines={1}>{daysLabel}</Text>}
        </View>
        {item.phone ? (
          <TouchableOpacity
            onPress={() => onWhatsApp(item)}
            style={styles.whatsAppButton}
            accessibilityRole="button"
            accessibilityLabel={`${t('clientCard.whatsapp')}: ${item.name}`}
          >
            <Ionicons name="logo-whatsapp" size={s(21)} color={colors.successText} />
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={styles.scheduleButton}
          onPress={() => onSchedule(item)}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={`${scheduleAction}: ${item.name}`}
        >
          <Text style={styles.scheduleButtonText}>{scheduleAction}</Text>
        </TouchableOpacity>
      </View>
    </Pressable>
  );
};

// Every card in the directory list uses the same styles. Building one
// StyleSheet per card instance cost a full style object per row on mount.
const sharedStylesCache = new WeakMap<ThemeColors, Map<number, ReturnType<typeof getStyles>>>();
const getSharedStyles = (colors: ThemeColors, scale: number) => {
  let byScale = sharedStylesCache.get(colors);
  if (!byScale) {
    byScale = new Map();
    sharedStylesCache.set(colors, byScale);
  }
  let styles = byScale.get(scale);
  if (!styles) {
    styles = getStyles(colors, scale);
    byScale.set(scale, styles);
  }
  return styles;
};

const getStyles = (colors: ThemeColors, scale: number = 1) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: s(16),
    borderWidth: 1,
    borderColor: colors.cardBorder,
    paddingHorizontal: s(14),
    paddingVertical: s(12),
    marginBottom: s(8),
    gap: s(8),
    maxWidth: WIDE_CONTENT_MAX_WIDTH,
    width: '100%',
    alignSelf: 'center',
  },
  cardPressed: {
    backgroundColor: colors.sectionBackground,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: s(10),
  },
  info: {
    flex: 1,
    minWidth: 0,
    gap: s(2),
  },
  clientName: {
    fontSize: s(17),
    fontWeight: '700',
    color: colors.textPrimary,
  },
  clientAddress: {
    fontSize: s(14),
    color: colors.textMuted,
  },
  balances: {
    alignItems: 'flex-end',
    gap: s(6),
  },
  balance: {
    borderRadius: s(12),
    paddingHorizontal: s(10),
    paddingVertical: s(4),
  },
  balanceDebt: {
    backgroundColor: colors.dangerLight,
  },
  balanceCredit: {
    backgroundColor: colors.successLighter,
  },
  balanceText: {
    fontSize: s(13),
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  balanceTextCredit: {
    color: colors.successText,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(8),
  },
  meta: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: s(6),
  },
  badge: {
    fontSize: s(12),
    fontWeight: '700',
    paddingHorizontal: s(8),
    paddingVertical: s(3),
    borderRadius: s(10),
    overflow: 'hidden',
  },
  inactiveBadge: {
    fontSize: s(12),
    fontWeight: '700',
    color: colors.textSecondary,
    backgroundColor: colors.cardBorder,
    paddingHorizontal: s(8),
    paddingVertical: s(3),
    borderRadius: s(10),
    overflow: 'hidden',
  },
  days: {
    flexShrink: 1,
    fontSize: s(13),
    fontWeight: '600',
    color: colors.textSecondary,
  },
  whatsAppButton: {
    width: s(44),
    height: s(44),
    borderRadius: s(12),
    backgroundColor: colors.successLighter,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scheduleButton: {
    backgroundColor: colors.primaryLight,
    minHeight: s(44),
    paddingHorizontal: s(16),
    borderRadius: s(12),
    justifyContent: 'center',
  },
  scheduleButtonText: {
    fontSize: s(15),
    fontWeight: '700',
    color: colors.primaryText,
  },
});
};

export default React.memo(DirectoryClientCard);
