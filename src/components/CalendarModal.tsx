import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, FlatList, Platform, Pressable,
  NativeScrollEvent, NativeSyntheticEvent,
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

/** Meses contados desde el año 0, para sumar y restar sin mirar el año. */
const monthNumberOf = (dateKey: string): number => {
  const date = parseDateKey(dateKey) || new Date();
  return date.getFullYear() * 12 + date.getMonth();
};

// Cinco años para cada lado. La lista solo dibuja el mes a la vista y sus vecinos.
const MONTHS_AROUND = 60;
const MONTH_PAGES = Array.from({ length: MONTHS_AROUND * 2 + 1 }, (_, page) => page);
// Todos los meses ocupan lo mismo: el detalle no salta al pasar de uno a otro.
const WEEKS_SHOWN = 6;

interface MonthPageProps {
  days: CalendarDay[];
  width: number;
  isCurrent: boolean;
  selectedKey: string;
  todayKey: string;
  styles: ReturnType<typeof getStyles>;
  dayLabel: (day: CalendarDay) => string;
  onSelect: (dateKey: string) => void;
}

interface DayCellProps {
  day: CalendarDay;
  isSunday: boolean;
  isSelected: boolean;
  todayKey: string;
  styles: ReturnType<typeof getStyles>;
  dayLabel: (day: CalendarDay) => string;
  onSelect: (dateKey: string) => void;
}

// Cada día por separado: al elegir otro solo cambian dos, no el mes entero.
const DayCell = React.memo<DayCellProps>(({
  day, isSunday, isSelected, todayKey, styles, dayLabel, onSelect,
}) => {
  const isToday = day.dateKey === todayKey;
  return (
    <TouchableOpacity
      style={styles.cell}
      onPress={() => onSelect(day.dateKey)}
      activeOpacity={0.6}
      accessibilityRole="button"
      accessibilityLabel={dayLabel(day)}
      accessibilityState={{ selected: isSelected }}
    >
      <View style={[styles.dayCircle, isToday && styles.todayCircle, isSelected && styles.selectedCircle]}>
        <Text
          style={[
            styles.dayText,
            isSunday && styles.sundayText,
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
});

/** Los días de un mes, de lunes a domingo, completados hasta seis semanas. */
const MonthPage = React.memo<MonthPageProps>(({
  days, width, isCurrent, selectedKey, todayKey, styles, dayLabel, onSelect,
}) => {
  const first = parseDateKey(days[0].dateKey) as Date;
  const cells: (CalendarDay | null)[] = [...Array((first.getDay() + 6) % 7).fill(null), ...days];
  while (cells.length < WEEKS_SHOWN * 7) cells.push(null);

  const renderDay = (day: CalendarDay | null, column: number) => (day ? (
    <DayCell
      key={day.dateKey}
      day={day}
      isSunday={column === 6}
      isSelected={day.dateKey === selectedKey}
      todayKey={todayKey}
      styles={styles}
      dayLabel={dayLabel}
      onSelect={onSelect}
    />
  ) : <View key={`empty-${column}`} style={styles.cell} />);

  return (
    <View
      style={{ width }}
      // Los meses vecinos están fuera de la vista: el lector de pantalla no los lee.
      accessibilityElementsHidden={!isCurrent}
      importantForAccessibility={isCurrent ? 'auto' : 'no-hide-descendants'}
    >
      {Array.from({ length: WEEKS_SHOWN }, (_, week) => (
        <View key={week} style={styles.week}>
          {cells.slice(week * 7, week * 7 + 7).map(renderDay)}
        </View>
      ))}
    </View>
  );
});

interface AgendaRowProps {
  item: DetailRow;
  weekday: string;
  products: ReturnType<typeof useAllProducts>;
  styles: ReturnType<typeof getStyles>;
  onOpen: (client: Client) => void;
  onEdit: (client: Client, day: string) => void;
}

/** Una línea del detalle del día: título, nota, cobro o visita. */
const AgendaRow = React.memo<AgendaRowProps>(({ item, weekday, products, styles, onOpen, onEdit }) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);

  const productsLine = (client: Client): string => {
    const quantities = getClientProductsForDay(client, weekday);
    const known = new Set(products.map((product) => product.id));
    return [
      ...products.map((product) => [product.id, product.short]),
      ...Object.keys(quantities).filter((id) => !known.has(id)).map((id) => [id, t('productCounter.notInCatalog')]),
    ].flatMap(([id, label]) => {
      const quantity = parseInt(String(quantities[id] || 0), 10);
      return quantity > 0 ? [`${quantity} × ${label}`] : [];
    }).join('  ·  ');
  };

  if (item.type === 'title') return <Text style={styles.sectionTitle}>{item.label}</Text>;
  if (item.type === 'note') {
    const text = item.client.notes || '';
    return (
      <View style={styles.noteBlock}>
        <TouchableOpacity
          style={styles.noteRow}
          onPress={() => onEdit(item.client, weekday)}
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
        onPress={() => onOpen(client)}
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
  const address = clientAtDayLocation(item.client, weekday).address || '';
  const line = productsLine(item.client);
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={() => onOpen(item.client)}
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
});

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
  const [firstMonth] = useState(() => monthNumberOf(todayKey) - MONTHS_AROUND);
  const [page, setPage] = useState(MONTHS_AROUND);
  const [pageWidth, setPageWidth] = useState(0);
  // Cada apertura arma la lista de nuevo, ya parada en el mes de hoy.
  const [openings, setOpenings] = useState(0);
  const pagerRef = useRef<FlatList<number>>(null);
  // Mes al que lleva una flecha mientras la lista se desliza sola.
  const pagerTargetRef = useRef<number | null>(null);
  // Android: el dedo ya soltó la lista y todavía se mueve.
  const pagerFollowsRef = useRef(false);
  const [detailsClient, setDetailsClient] = useState<Client | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  // Each time it opens, snap back to today.
  useEffect(() => {
    if (!visible) {
      setShowDetails(false);
      return;
    }
    const key = toDateKey(new Date());
    pagerTargetRef.current = null;
    setSelectedKey(key);
    setPage(monthNumberOf(key) - firstMonth);
    setOpenings((count) => count + 1);
  }, [visible, firstMonth]);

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
  // Un mes ya calculado se guarda hasta que cambian los datos.
  const daysOfPage = useMemo(() => {
    const cache = new Map<number, CalendarDay[]>();
    return (index: number): CalendarDay[] => {
      const saved = cache.get(index);
      if (saved) return saved;
      const number = firstMonth + index;
      const built = buildCalendarMonth(Math.floor(number / 12), number % 12, todayKey, getDayClients, payments);
      cache.set(index, built);
      return built;
    };
  }, [firstMonth, todayKey, getDayClients, payments]);
  const days = opened ? daysOfPage(page) : [];
  const viewYear = Math.floor((firstMonth + page) / 12);
  const viewMonth = (firstMonth + page) % 12;
  // El mes y el día marcado responden al instante; el detalle de abajo, que
  // puede tener decenas de clientes, se arma enseguida después.
  const detailKey = useDeferredValue(selectedKey);
  const detail = (opened && daysOfPage(monthNumberOf(detailKey) - firstMonth)
    .find((day) => day.dateKey === detailKey)) || EMPTY_DAY;
  const detailWeekday = weekdayOfDateKey(detailKey);
  const load = useProductLoad(detail.visits, detailWeekday);
  const isPast = detailKey < todayKey;

  const monthNames = useMemo(() => t('monthNames', { returnObjects: true }) as string[], [t]);
  const dayNames = useMemo(() => t('dayNames', { returnObjects: true }) as string[], [t]); // Sunday-first
  const dateLabel = useCallback((dateKey: string): string => {
    const date = parseDateKey(dateKey);
    return date
      ? t('dayTools.dateFormat', {
        weekday: dayNames[date.getDay()], day: date.getDate(), month: monthNames[date.getMonth()],
      })
      : '';
  }, [t, dayNames, monthNames]);

  /** Pasa a ese mes: elige hoy si es el actual, o su primer día. */
  const showPage = (index: number) => {
    if (index === page) return;
    const number = firstMonth + index;
    setPage(index);
    setSelectedKey(number === monthNumberOf(todayKey)
      ? todayKey
      : toDateKey(new Date(Math.floor(number / 12), number % 12, 1)));
  };
  const slideTo = (index: number) => {
    if (index < 0 || index >= MONTH_PAGES.length || index === page) return;
    pagerTargetRef.current = index;
    showPage(index);
    pagerRef.current?.scrollToIndex({ index, animated: Math.abs(index - page) === 1 });
  };
  const goToday = () => {
    slideTo(monthNumberOf(todayKey) - firstMonth);
    setSelectedKey(todayKey);
  };
  const showDraggedPage = (position: number) => (
    showPage(Math.min(Math.max(Math.round(position), 0), MONTH_PAGES.length - 1))
  );
  // La lista quedó quieta: si la movió el dedo, el mes a la vista es el nuevo.
  const onPagerSettled = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!pageWidth) return;
    const position = event.nativeEvent.contentOffset.x / pageWidth;
    const index = Math.round(position);
    if (Math.abs(position - index) > 0.02) return;
    if (pagerTargetRef.current !== null) {
      if (pagerTargetRef.current === index) pagerTargetRef.current = null;
      return;
    }
    showDraggedPage(position);
  };
  // Al soltar el dedo ya se pasa al mes que viene, sin esperar a que la lista
  // frene: si no, una flecha tocada enseguida contaba desde el mes anterior.
  const onPagerReleased = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const target = event.nativeEvent.targetContentOffset;
    if (target && pageWidth) showDraggedPage(target.x / pageWidth);
    // Android no dice dónde va a parar: el mes cambia al pasar la mitad.
    else pagerFollowsRef.current = true;
    onPagerSettled(event);
  };
  const onPagerScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!pageWidth || !pagerFollowsRef.current || pagerTargetRef.current !== null) return;
    showDraggedPage(event.nativeEvent.contentOffset.x / pageWidth);
  };

  const openDetails = useCallback((client: Client) => {
    setDetailsClient(clientAtDayLocation(client, detailWeekday));
    setShowDetails(true);
  }, [detailWeekday]);
  // iOS no cierra una ventana mientras se está cerrando la que tiene encima.
  const editFromDetails = () => {
    if (!detailsClient) return;
    const client = clients.find((c) => c.id === detailsClient.id) || detailsClient;
    if (Platform.OS === 'ios') setTimeout(() => onEditClient(client, detailWeekday), 350);
    else onEditClient(client, detailWeekday);
  };

  const countLabel = useCallback((day: CalendarDay): string => {
    const count = day.visits.length;
    if (day.dateKey < todayKey) return count ? t('calendar.pending', { count }) : t('calendar.noPending');
    if (day.dateKey === todayKey) return count ? t('calendar.toDeliver', { count }) : t('calendar.noVisitsToday');
    return count ? t('calendar.visits', { count }) : t('calendar.noVisits');
  }, [t, todayKey]);
  // Lo que dice el lector de pantalla en cada día de la grilla.
  const dayLabel = useCallback((day: CalendarDay): string => [
    day.dateKey === todayKey ? t('home.today') : '',
    dateLabel(day.dateKey),
    day.dateKey >= todayKey || day.visits.length ? countLabel(day) : '',
    day.payments.length ? t('calendar.dayPayments', { count: day.payments.length }) : '',
    day.notes.length ? t('calendar.dayNotes', { count: day.notes.length }) : '',
  ].filter(Boolean).join(', '), [t, todayKey, dateLabel, countLabel]);

  const rows = useMemo<DetailRow[]>(() => {
    const list: DetailRow[] = [];
    if (detail.notes.length) {
      list.push({ type: 'title', key: 'title-notes', label: t('calendar.notes') });
      detail.notes.forEach((client) => list.push({ type: 'note', key: `note-${client.id}`, client }));
    }
    if (detail.payments.length) {
      list.push({ type: 'title', key: 'title-payments', label: t('calendar.payments') });
      detail.payments.forEach((payment) => (
        list.push({ type: 'payment', key: `payment-${payment.client.id}`, payment })
      ));
    }
    if (detail.visits.length) {
      list.push({ type: 'title', key: 'title-visits', label: t('calendar.legendVisits') });
      detail.visits.forEach((client, i) => (
        list.push({ type: 'visit', key: `visit-${client.id}`, client, position: i + 1 })
      ));
    }
    return list;
  }, [detail, t]);

  const renderMonth = ({ item: index }: { item: number }) => (
    <MonthPage
      days={daysOfPage(index)}
      width={pageWidth}
      isCurrent={index === page}
      // Solo el mes del día elegido se vuelve a dibujar al tocar otro día.
      selectedKey={index === page ? selectedKey : ''}
      todayKey={todayKey}
      styles={styles}
      dayLabel={dayLabel}
      onSelect={setSelectedKey}
    />
  );

  const legend = [
    { key: 'visits', show: days.some((d) => d.dateKey >= todayKey && d.visits.length), mark: <Text style={styles.count}>{t('calendar.legendNumber')}</Text>, label: t('calendar.legendVisits') },
    { key: 'pending', show: days.some((d) => d.dateKey < todayKey && d.visits.length), mark: <Text style={[styles.count, styles.countPending]}>{t('calendar.legendNumber')}</Text>, label: t('calendar.legendPending') },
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
      <View
        style={styles.pager}
        onLayout={(event) => setPageWidth(Math.floor(event.nativeEvent.layout.width))}
      >
        {opened && pageWidth > 0 && (
          <FlatList
            key={`${openings}-${pageWidth}`}
            ref={pagerRef}
            style={{ width: pageWidth }}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            data={MONTH_PAGES}
            keyExtractor={String}
            renderItem={renderMonth}
            getItemLayout={(_data, index) => ({ length: pageWidth, offset: pageWidth * index, index })}
            initialScrollIndex={page}
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            windowSize={3}
            scrollEventThrottle={16}
            onScroll={onPagerScroll}
            onScrollBeginDrag={() => {
              pagerTargetRef.current = null;
              pagerFollowsRef.current = false;
            }}
            onScrollEndDrag={onPagerReleased}
            onMomentumScrollEnd={onPagerSettled}
          />
        )}
      </View>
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
          {detailKey === todayKey ? `${t('home.today')} · ` : ''}{dateLabel(detailKey)}
        </Text>
        <Text style={[styles.daySummary, isPast && detail.visits.length > 0 && styles.countPending]}>
          {countLabel({ ...detail, dateKey: detailKey })}
        </Text>
        {detailKey > todayKey && detail.visits.length > 0 && (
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

  const renderRow = ({ item }: { item: DetailRow }) => (
    <AgendaRow
      item={item}
      weekday={detailWeekday}
      products={products}
      styles={styles}
      onOpen={openDetails}
      onEdit={onEditClient}
    />
  );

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
              onPress={() => slideTo(page - 1)}
              style={styles.navButton}
              accessibilityRole="button"
              accessibilityLabel={t('calendar.previousMonth')}
            >
              <Ionicons name="chevron-back" size={s(22)} color={colors.textSecondary} />
            </TouchableOpacity>
            <Text style={styles.monthTitle} accessibilityLiveRegion="polite">
              {monthNames[viewMonth]} {viewYear}
            </Text>
            <TouchableOpacity
              onPress={() => slideTo(page + 1)}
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
            // Al cambiar de día se rehacen todas las filas ya dibujadas: con
            // menos ventana son unas pocas y no las 60 de un día cargado.
            maxToRenderPerBatch={8}
            windowSize={5}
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
    pager: { minHeight: s(52) * WEEKS_SHOWN },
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
