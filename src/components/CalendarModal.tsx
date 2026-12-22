import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, FlatList, Platform, Pressable,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from 'react-native-vector-icons/Ionicons';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import ClientDetailsModal from './ClientDetailsModal';
import NoteLinkChips from './NoteLinkChips';
import { Client } from '../types';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useProductLoad } from '../hooks/useProductLoad';
import { useValueWhileVisible } from '../hooks/useValueWhileVisible';
import { useClientsStore } from '../stores/clientsStore';
import { useDebtsStore } from '../stores/debtsStore';
import { useAllProducts } from '../stores/productCatalogStore';
import { clientAtDayLocation, weekdayOfDateKey } from '../utils/clientAddresses';
import { getClientProductsForDay } from '../utils/clientDays';
import { displayClientName, formatMoney } from '../utils/format';
import { buildCalendarMonth, CalendarDay, PaymentDue, paymentsDue } from '../utils/monthAgenda';
import { parseDateKey, toDateKey } from '../utils/paymentSchedule';
import { paymentScheduleLabel } from '../utils/paymentScheduleLabel';

interface CalendarModalProps {
  visible: boolean;
  onClose: () => void;
  /** Cierra el calendario y abre la edición del cliente o de la nota de ese día de semana. */
  onEditClient: (client: Client, day: string) => void;
}

type DetailRow =
  | { type: 'title'; key: string; label: string }
  | { type: 'note'; key: string; client: Client }
  | { type: 'payment'; key: string; payment: PaymentDue }
  | { type: 'visit'; key: string; client: Client; position: number };

const EMPTY_DAY: CalendarDay = { dateKey: '', visits: [], notes: [], payments: [] };

const monthOf = (dateKey: string) => {
  const date = parseDateKey(dateKey) || new Date();
  return { year: date.getFullYear(), month: date.getMonth() };
};

/**
 * Agenda del mes: cuántas visitas tiene cada día y, al tocar uno, a quién se
 * visita, qué hay que cargar, las notas y los cobros. La semana empieza en
 * lunes, como las pestañas de días de Inicio.
 */
const CalendarModal: React.FC<CalendarModalProps> = ({ visible, onClose, onEditClient }) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const s = (v: number) => Math.round(v * fontScale);

  const todayKey = toDateKey(new Date());
  const [selectedKey, setSelectedKey] = useState(todayKey);
  const [view, setView] = useState(() => monthOf(todayKey));
  const [detailsClient, setDetailsClient] = useState<Client | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  const goToday = useCallback(() => {
    const key = toDateKey(new Date());
    setSelectedKey(key);
    setView(monthOf(key));
  }, []);

  // Each time it opens, snap back to today.
  useEffect(() => {
    if (visible) goToday();
    else setShowDetails(false);
  }, [visible, goToday]);

  const clients = useValueWhileVisible(useClientsStore((state) => state.clients), visible);
  const getDayClients = useValueWhileVisible(useClientsStore((state) => state.getVisibleClients), visible);
  const debts = useValueWhileVisible(useDebtsStore((state) => state.debts), visible);
  const products = useAllProducts();

  const payments = useMemo(
    () => paymentsDue(clients, debts, parseDateKey(todayKey) || new Date()),
    [clients, debts, todayKey],
  );
  // Nothing to compute until the first opening: this modal is always mounted.
  const [opened, setOpened] = useState(visible);
  useEffect(() => { if (visible) setOpened(true); }, [visible]);
  const days = useMemo(
    () => (opened ? buildCalendarMonth(view.year, view.month, todayKey, getDayClients, payments) : []),
    [opened, view, todayKey, getDayClients, payments],
  );
  const selected = days.find((day) => day.dateKey === selectedKey) || EMPTY_DAY;
  const selectedWeekday = weekdayOfDateKey(selectedKey);
  const load = useProductLoad(selected.visits, selectedWeekday);
  const isPast = selectedKey < todayKey;

  const monthNames = t('monthNames', { returnObjects: true }) as string[];
  const dayNames = t('dayNames', { returnObjects: true }) as string[]; // Sunday-first
  const dateLabel = (dateKey: string): string => {
    const date = parseDateKey(dateKey);
    return date
      ? t('dayTools.dateFormat', {
        weekday: dayNames[date.getDay()], day: date.getDate(), month: monthNames[date.getMonth()],
      })
      : '';
  };

  // Month grid (Monday-first), padded with nulls to full weeks.
  const weeks = useMemo(() => {
    const offset = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
    const cells: (CalendarDay | null)[] = [...Array(offset).fill(null), ...days];
    while (cells.length % 7 !== 0) cells.push(null);
    return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
  }, [view, days]);

  const moveMonth = (delta: number) => {
    const first = new Date(view.year, view.month + delta, 1);
    const next = { year: first.getFullYear(), month: first.getMonth() };
    const today = monthOf(todayKey);
    setView(next);
    setSelectedKey(next.year === today.year && next.month === today.month ? todayKey : toDateKey(first));
  };

  const openDetails = (client: Client) => {
    setDetailsClient(clientAtDayLocation(client, selectedWeekday));
    setShowDetails(true);
  };
  // iOS no cierra una ventana mientras se está cerrando la que tiene encima.
  const editFromDetails = () => {
    if (!detailsClient) return;
    const client = clients.find((c) => c.id === detailsClient.id) || detailsClient;
    if (Platform.OS === 'ios') setTimeout(() => onEditClient(client, selectedWeekday), 350);
    else onEditClient(client, selectedWeekday);
  };

  const countLabel = (day: CalendarDay): string => {
    const count = day.visits.length;
    if (day.dateKey < todayKey) return count ? t('calendar.pending', { count }) : t('calendar.noPending');
    if (day.dateKey === todayKey) return count ? t('calendar.toDeliver', { count }) : t('calendar.noVisitsToday');
    return count ? t('calendar.visits', { count }) : t('calendar.noVisits');
  };

  const rows = useMemo<DetailRow[]>(() => {
    const list: DetailRow[] = [];
    if (selected.notes.length) {
      list.push({ type: 'title', key: 'title-notes', label: t('calendar.notes') });
      selected.notes.forEach((client) => list.push({ type: 'note', key: `note-${client.id}`, client }));
    }
    if (selected.payments.length) {
      list.push({ type: 'title', key: 'title-payments', label: t('calendar.payments') });
      selected.payments.forEach((payment) => (
        list.push({ type: 'payment', key: `payment-${payment.client.id}`, payment })
      ));
    }
    if (selected.visits.length) {
      list.push({ type: 'title', key: 'title-visits', label: t('calendar.legendVisits') });
      selected.visits.forEach((client, i) => (
        list.push({ type: 'visit', key: `visit-${client.id}`, client, position: i + 1 })
      ));
    }
    return list;
  }, [selected, t]);

  const productsLine = (client: Client): string => {
    const quantities = getClientProductsForDay(client, selectedWeekday);
    const known = new Set(products.map((product) => product.id));
    return [
      ...products.map((product) => [product.id, product.short]),
      ...Object.keys(quantities).filter((id) => !known.has(id)).map((id) => [id, t('productCounter.notInCatalog')]),
    ].flatMap(([id, label]) => {
      const quantity = parseInt(String(quantities[id] || 0), 10);
      return quantity > 0 ? [`${quantity} × ${label}`] : [];
    }).join('  ·  ');
  };

  const renderDay = (day: CalendarDay | null, column: number) => {
    if (!day) return <View key={`empty-${column}`} style={styles.cell} />;
    const isSelected = day.dateKey === selectedKey;
    const isToday = day.dateKey === todayKey;
    const marks = [
      day.dateKey >= todayKey || day.visits.length ? countLabel(day) : '',
      day.payments.length ? t('calendar.dayPayments', { count: day.payments.length }) : '',
      day.notes.length ? t('calendar.dayNotes', { count: day.notes.length }) : '',
    ].filter(Boolean);
    return (
      <TouchableOpacity
        key={day.dateKey}
        style={styles.cell}
        onPress={() => setSelectedKey(day.dateKey)}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={[isToday ? t('home.today') : '', dateLabel(day.dateKey), ...marks].filter(Boolean).join(', ')}
        accessibilityState={{ selected: isSelected }}
      >
        <View style={[styles.dayCircle, isToday && styles.todayCircle, isSelected && styles.selectedCircle]}>
          <Text
            style={[
              styles.dayText,
              column === 6 && styles.sundayText,
              isToday && styles.todayText,
              isSelected && styles.selectedText,
            ]}
          >
            {Number(day.dateKey.slice(8))}
          </Text>
        </View>
        <View style={styles.marks}>
          {day.visits.length > 0 && (
            <Text style={[styles.count, day.dateKey < todayKey && styles.countPending]}>{day.visits.length}</Text>
          )}
          {day.payments.length > 0 && <View style={[styles.dot, styles.paymentDot]} />}
          {day.notes.length > 0 && <View style={[styles.dot, styles.noteDot]} />}
        </View>
      </TouchableOpacity>
    );
  };

  const legend = [
    { key: 'visits', show: days.some((d) => d.dateKey >= todayKey && d.visits.length), mark: <Text style={styles.count}>12</Text>, label: t('calendar.legendVisits') },
    { key: 'pending', show: days.some((d) => d.dateKey < todayKey && d.visits.length), mark: <Text style={[styles.count, styles.countPending]}>1</Text>, label: t('calendar.legendPending') },
    { key: 'payment', show: days.some((d) => d.payments.length), mark: <View style={[styles.dot, styles.paymentDot]} />, label: t('calendar.legendPayment') },
    { key: 'note', show: days.some((d) => d.notes.length), mark: <View style={[styles.dot, styles.noteDot]} />, label: t('calendar.legendNote') },
  ].filter((item) => item.show);

  const header = (
    <>
      <View style={styles.weekRow}>
        {[1, 2, 3, 4, 5, 6, 0].map((day) => (
          <Text key={day} style={[styles.weekday, day === 0 && styles.sundayText]}>
            {(dayNames[day] || '').slice(0, 3)}
          </Text>
        ))}
      </View>
      {weeks.map((week, i) => (
        <View key={`${view.year}-${view.month}-${i}`} style={styles.week}>{week.map(renderDay)}</View>
      ))}
      {legend.length > 0 && (
        <View style={styles.legend}>
          {legend.map((item) => (
            <View key={item.key} style={styles.legendItem}>
              {item.mark}
              <Text style={styles.legendText}>{item.label}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.dayHeader}>
        <Text style={styles.dayTitle} accessibilityRole="header">
          {selectedKey === todayKey ? `${t('home.today')} · ` : ''}{dateLabel(selectedKey)}
        </Text>
        <Text style={[styles.daySummary, isPast && selected.visits.length > 0 && styles.countPending]}>
          {countLabel({ ...selected, dateKey: selectedKey })}
        </Text>
        {selectedKey > todayKey && selected.visits.length > 0 && (
          <Text style={styles.estimate}>{t('calendar.estimate')}</Text>
        )}
      </View>
      {load.length > 0 && !isPast && (
        <>
          <Text style={styles.sectionTitle}>{t('calendar.load')}</Text>
          <View style={styles.load}>
            {load.map((item) => (
              <View key={item.id} style={styles.loadItem}>
                <Text style={styles.loadQuantity}>{item.quantity}</Text>
                <Text style={styles.loadLabel}>{item.label}{item.detail ? ` ${item.detail}` : ''}</Text>
              </View>
            ))}
          </View>
        </>
      )}
    </>
  );

  const renderRow = ({ item }: { item: DetailRow }) => {
    if (item.type === 'title') return <Text style={styles.sectionTitle}>{item.label}</Text>;
    if (item.type === 'note') {
      const text = item.client.notes || '';
      return (
        <View style={styles.noteBlock}>
          <TouchableOpacity
            style={styles.noteRow}
            onPress={() => onEditClient(item.client, selectedWeekday)}
            accessibilityRole="button"
            accessibilityLabel={`${t('clientCard.editNote')}: ${text}`}
          >
            <Ionicons name="document-text-outline" size={s(20)} color={colors.warningDark} />
            <Text style={styles.noteText}>{text}</Text>
            <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
          </TouchableOpacity>
          <NoteLinkChips text={text} scale={fontScale} />
        </View>
      );
    }
    if (item.type === 'payment') {
      const { client, total, schedule, state } = item.payment;
      const name = displayClientName((client.name || '').trim());
      return (
        <TouchableOpacity
          style={styles.row}
          onPress={() => openDetails(client)}
          accessibilityRole="button"
          accessibilityLabel={`${t('calendar.openClient', { name })}, ${formatMoney(total)}`}
        >
          <View style={styles.rowCopy}>
            <Text style={styles.rowName} numberOfLines={1}>{name}</Text>
            <Text style={[styles.rowDetail, state.status === 'overdue' && styles.overdueText]} numberOfLines={1}>
              {state.status === 'overdue'
                ? t('paymentSchedule.statusOverdue', { count: state.days })
                : paymentScheduleLabel(t, schedule)}
            </Text>
          </View>
          <Text style={styles.amount}>{formatMoney(total)}</Text>
          <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
        </TouchableOpacity>
      );
    }
    const name = displayClientName((item.client.name || '').trim());
    const address = clientAtDayLocation(item.client, selectedWeekday).address || '';
    const line = productsLine(item.client);
    return (
      <TouchableOpacity
        style={styles.row}
        onPress={() => openDetails(item.client)}
        accessibilityRole="button"
        accessibilityLabel={[t('calendar.openClient', { name }), address, line].filter(Boolean).join(', ')}
      >
        <Text style={styles.position}>{item.position}</Text>
        <View style={styles.rowCopy}>
          <Text style={styles.rowName} numberOfLines={1}>{name}</Text>
          {!!address && <Text style={styles.rowDetail} numberOfLines={1}>{address}</Text>}
          {!!line && <Text style={styles.rowProducts} numberOfLines={2}>{line}</Text>}
        </View>
        {item.client.freq === 'once' && <Text style={styles.onceLabel}>{t('freq.once')}</Text>}
        <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
      </TouchableOpacity>
    );
  };

  return (
    <ModalOverlay visible={visible} onClose={onClose} animationType="fade">
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('close')}
        />
        <View style={styles.sheet}>
          <SheetHeader
            title={t('calendar.title')}
            onClose={onClose}
            action={selectedKey !== todayKey ? (
              <TouchableOpacity onPress={goToday} style={styles.todayButton} accessibilityRole="button">
                <Text style={styles.todayButtonText}>{t('home.today')}</Text>
              </TouchableOpacity>
            ) : undefined}
          />
          <View style={styles.monthRow}>
            <TouchableOpacity
              onPress={() => moveMonth(-1)}
              style={styles.navButton}
              accessibilityRole="button"
              accessibilityLabel={t('calendar.previousMonth')}
            >
              <Ionicons name="chevron-back" size={s(22)} color={colors.textSecondary} />
            </TouchableOpacity>
            <Text style={styles.monthTitle} accessibilityLiveRegion="polite">
              {monthNames[view.month]} {view.year}
            </Text>
            <TouchableOpacity
              onPress={() => moveMonth(1)}
              style={styles.navButton}
              accessibilityRole="button"
              accessibilityLabel={t('calendar.nextMonth')}
            >
              <Ionicons name="chevron-forward" size={s(22)} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <FlatList
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            data={rows}
            keyExtractor={(item) => item.key}
            renderItem={renderRow}
            ListHeaderComponent={header}
            initialNumToRender={12}
          />
        </View>
        {detailsClient && (
          <ClientDetailsModal
            visible={showDetails}
            client={detailsClient}
            onClose={() => setShowDetails(false)}
            onEdit={editFromDetails}
            editLabel={t('editModal.editClient')}
            summary={t(`freq.${detailsClient.freq}`)}
            fontScale={fontScale}
          />
        )}
      </View>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: colors.overlay,
      padding: s(12),
      paddingBottom: s(24),
    },
    // Alto fijo: con alto según el contenido, el mes saltaría al tocar cada día.
    sheet: {
      width: '100%',
      maxWidth: s(480),
      height: '90%',
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      overflow: 'hidden',
    },
    todayButton: {
      minHeight: s(36),
      justifyContent: 'center',
      paddingHorizontal: s(14),
      borderRadius: s(18),
      backgroundColor: colors.primaryLight,
    },
    todayButtonText: { fontSize: s(15), fontWeight: '700', color: colors.primaryText },
    monthRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: s(12),
      paddingBottom: s(8),
    },
    navButton: {
      width: s(44),
      height: s(44),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    monthTitle: { flex: 1, textAlign: 'center', fontSize: s(17), fontWeight: '700', color: colors.textPrimary },
    body: { flex: 1 },
    bodyContent: { paddingHorizontal: s(12), paddingBottom: s(20) },
    weekRow: { flexDirection: 'row', marginBottom: s(4) },
    weekday: { flex: 1, textAlign: 'center', fontSize: s(13), fontWeight: '600', color: colors.textMuted },
    week: { flexDirection: 'row' },
    cell: { flex: 1, minWidth: 0, minHeight: s(52), alignItems: 'center', paddingTop: s(2) },
    dayCircle: {
      width: s(32),
      height: s(32),
      borderRadius: s(16),
      justifyContent: 'center',
      alignItems: 'center',
    },
    todayCircle: { borderWidth: 2, borderColor: colors.primary },
    selectedCircle: { backgroundColor: colors.primary },
    dayText: { fontSize: s(16), fontWeight: '600', color: colors.textPrimary },
    sundayText: { color: colors.danger },
    todayText: { color: colors.primaryText, fontWeight: '800' },
    selectedText: { color: colors.textWhite, fontWeight: '800' },
    marks: { flexDirection: 'row', alignItems: 'center', gap: s(3), height: s(16) },
    count: { fontSize: s(12), fontWeight: '700', color: colors.primaryText },
    countPending: { color: colors.warningOrangeText },
    dot: { width: s(6), height: s(6), borderRadius: s(3) },
    paymentDot: { backgroundColor: colors.successMedium },
    noteDot: { backgroundColor: colors.warningAmber },
    legend: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      columnGap: s(16),
      rowGap: s(4),
      paddingTop: s(6),
    },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: s(5) },
    legendText: { fontSize: s(13), color: colors.textMuted },
    dayHeader: {
      marginTop: s(12),
      paddingTop: s(14),
      paddingHorizontal: s(4),
      borderTopWidth: 1,
      borderTopColor: colors.divider,
    },
    dayTitle: { fontSize: s(18), fontWeight: '800', color: colors.textPrimary },
    daySummary: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary, marginTop: s(2) },
    estimate: { fontSize: s(13), color: colors.textMuted, marginTop: s(2) },
    sectionTitle: {
      marginTop: s(16),
      marginBottom: s(8),
      paddingHorizontal: s(4),
      fontSize: s(15),
      fontWeight: '700',
      color: colors.textSecondary,
    },
    load: { flexDirection: 'row', flexWrap: 'wrap', gap: s(8), paddingHorizontal: s(4) },
    loadItem: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: s(5),
      paddingHorizontal: s(12),
      paddingVertical: s(7),
      borderRadius: s(10),
      backgroundColor: colors.primaryLighter,
    },
    loadQuantity: { fontSize: s(18), fontWeight: '800', color: colors.primaryText },
    loadLabel: { fontSize: s(14), fontWeight: '600', color: colors.textSecondary },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(10),
      minHeight: s(56),
      paddingVertical: s(9),
      paddingHorizontal: s(4),
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.divider,
    },
    rowCopy: { flex: 1, minWidth: 0 },
    position: {
      minWidth: s(24),
      textAlign: 'center',
      fontSize: s(15),
      fontWeight: '700',
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    rowName: { fontSize: s(16), fontWeight: '700', color: colors.textPrimary },
    rowDetail: { fontSize: s(14), color: colors.textMuted, marginTop: s(1) },
    rowProducts: { fontSize: s(14), fontWeight: '600', color: colors.primaryText, marginTop: s(2) },
    onceLabel: { fontSize: s(13), fontWeight: '600', color: colors.warningOrangeText },
    overdueText: { color: colors.danger },
    amount: { fontSize: s(16), fontWeight: '800', color: colors.danger, fontVariant: ['tabular-nums'] },
    noteBlock: {
      marginBottom: s(8),
      paddingHorizontal: s(12),
      paddingVertical: s(6),
      gap: s(4),
      borderRadius: s(12),
      backgroundColor: colors.warningAmberBg,
    },
    noteRow: { flexDirection: 'row', alignItems: 'center', gap: s(10), minHeight: s(44) },
    noteText: { flex: 1, fontSize: s(16), color: colors.textPrimary },
  });
};

export default React.memo(CalendarModal);
