import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  useWindowDimensions,
} from 'react-native';
import ModalOverlay from './ModalOverlay';
import { ProductLabel } from './ProductIcon';
import CollapsibleSection from './CollapsibleSection';
import SettingsRow from './SettingsRow';
import ClientInfoEditModal from './ClientInfoEditModal';
import FrequencyEditModal from './FrequencyEditModal';
import ClientAddressesEditor from './ClientAddressesEditor';
import ClientPhonesEditor from './ClientPhonesEditor';
import ClientBillingInfoEditor from './ClientBillingInfoEditor';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import auth from '@react-native-firebase/auth';
import { Client, ClientAddress, ClientPhone } from '../types';
import { useProducts } from '../stores/productCatalogStore';
import { ALL_DAYS, FREQUENCIES, Frequency, getDayLabel, getFreqLabel } from '../constants/products';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useTranslation } from 'react-i18next';
import { getModalWidth, getNextVisitDate, alarmScheduleFields } from '../utils/helpers';
import { useLayout } from '../hooks/useLayout';
import {
  cancelClientAlarm,
  ClientAlarmSnapshot,
  persistAlarmOrRollbackTrigger,
  restoreClientAlarmSnapshots,
  runSerializedAlarmMutation,
  scheduleClientAlarm,
} from '../services/notifications';
import { getLastVisitDate } from '../utils/recency';
import {
  getClientAddresses,
  getClientLocationForDay,
  getEditableClientAddresses,
  locationFields,
  pruneAddressByDay,
  sanitizeAddressByDay,
  sanitizeClientAddresses,
  weekdayOfDateKey,
} from '../utils/clientAddresses';
import {
  dayFieldsAfterDaysChange,
  getClientProductsForDay,
  hasSeparateDays,
  sanitizeProductsByDay,
} from '../utils/clientDays';
import {
  getClientPhones,
  getEditableClientPhones,
  getPrimaryClientPhone,
  sanitizeClientPhones,
} from '../utils/clientPhones';
import {
  billingInfoUpdates,
  ClientBillingInfo,
  isValidClientEmail,
  sanitizeClientBillingInfo,
} from '../utils/clientBillingInfo';

interface EditClientModalProps {
  visible: boolean;
  client: Client | null;
  // Used to compute the top order for the destination day when a 'once'
  // client moves to a new day — without it we'd carry the source-day index
  // (e.g. position 54) into a day with a totally different ordering.
  allClients?: Client[];
  onSave: (clientId: string, data: Partial<Client>) => Promise<boolean>;
  onClose: () => void;
  onDelete?: (clientId: string) => Promise<void>;
  // Removes the client from the current day's list (keeps it in the directory).
  // Used from the Inicio flow; not destructive.
  onRemoveFromDay?: (client: Client) => void;
  // Day whose card was opened in Inicio. This lets the frequency calendar
  // point at that card's actual pending occurrence (also for multi-day clients).
  scheduledDay?: string;
  showClientInfo?: boolean;
  hideOrderDetails?: boolean;
}

type EditSection = 'contact' | 'visits' | 'products' | 'notes' | 'billing';

const PERIODIC_FREQUENCIES: Frequency[] = ['weekly', 'biweekly', 'triweekly', 'monthly'];

// Días de visita que la ficha tiene hoy (los anteriores a visitDays guardan uno solo).
const visitDaysOf = (client: Client): string[] => {
  const days = client.visitDays && client.visitDays.length > 0
    ? client.visitDays
    : (client.visitDay && client.visitDay !== 'Sin Asignar' ? [client.visitDay] : []);
  return ALL_DAYS.filter((day) => days.includes(day));
};

const sameDays = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((day) => b.includes(day));

const EditClientModal: React.FC<EditClientModalProps> = ({
  visible,
  client,
  allClients,
  onSave,
  onClose,
  onDelete,
  onRemoveFromDay,
  scheduledDay,
  showClientInfo = false,
  hideOrderDetails = false,
}) => {
  const { colors, isDark } = useTheme();
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const { fontScale } = useLayout();
  const isTablet = windowWidth >= 600;
  const modalWidth = getModalWidth(windowWidth);
  const styles = useMemo(
    () => getStyles(colors, isTablet, modalWidth, fontScale),
    [colors, isTablet, modalWidth, fontScale],
  );

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phones, setPhones] = useState<ClientPhone[]>([]);
  const [mapsLink, setMapsLink] = useState('');
  const [addresses, setAddresses] = useState<ClientAddress[]>([]);
  const [billing, setBilling] = useState<ClientBillingInfo>(sanitizeClientBillingInfo(null));
  const [products, setProducts] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState('');
  const [freq, setFreq] = useState<Frequency>('weekly');
  const [startDate, setStartDate] = useState<string>('');
  // Días de visita de una frecuencia fija y ubicación elegida para cada uno.
  const [visitDays, setVisitDays] = useState<string[]>([]);
  const [dayAddresses, setDayAddresses] = useState<Record<string, string>>({});
  // Días que había antes de que la fecha de inicio moviera el día de visita,
  // para devolverlos si se quita esa fecha.
  const daysBeforeDateRef = useRef<string[] | null>(null);
  const [pickerDate, setPickerDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [infoModalVisible, setInfoModalVisible] = useState(false);
  const [freqModalVisible, setFreqModalVisible] = useState(false);
  // Contacto arranca abierto; el resto muestra un resumen hasta que se lo toca.
  const [openSections, setOpenSections] = useState<EditSection[]>(['contact']);
  // Cómo quedó el formulario recién cargado, para saber si hay cambios sin guardar.
  const [loadedVersion, setLoadedVersion] = useState(0);
  const loadedDraftRef = useRef('');
  const draft = JSON.stringify([
    name, address, phones, mapsLink, addresses, billing, products, notes, freq, startDate, visitDays, dayAddresses,
  ]);
  const catalogProducts = useProducts();

  useEffect(() => {
    if (client) {
      savingRef.current = false;
      setSaving(false);
      setName(client.name || '');
      setAddress(client.address || '');
      setPhones(getEditableClientPhones(client));
      setMapsLink(client.mapsLink || '');
      setAddresses(getEditableClientAddresses(client));
      setBilling(sanitizeClientBillingInfo(client));
      // Initialize products from client data. Start from whatever the client
      // already has (so quantities for hidden/removed products survive an edit)
      // then make sure every product in the current catalog has an entry.
      const prods: Record<string, number> = {};
      Object.keys(client.products || {}).forEach((k) => {
        prods[k] = parseInt(String(client.products?.[k] || 0), 10) || 0;
      });
      catalogProducts.forEach((p) => {
        if (prods[p.id] === undefined) prods[p.id] = 0;
      });
      setProducts(prods);
      setNotes(client.notes || '');
      setFreq(client.freq || 'weekly');
      setStartDate(client.specificDate || '');
      setVisitDays(visitDaysOf(client));
      daysBeforeDateRef.current = null;
      // Una ficha agendada en una ubicación que no es la principal (p. ej. el
      // trabajo) la conserva en sus días: guardar la ficha deja la principal
      // arriba, y sin esto la tarjeta cambiaba de dirección sin avisar.
      // Sin días de visita (Directorio) no vale lo elegido en una agenda anterior.
      const byDay = visitDaysOf(client).length ? sanitizeAddressByDay(client.addressByDay) : {};
      const savedLocations = getClientAddresses(client);
      const shown = getClientLocationForDay(client);
      if (savedLocations.length > 1 && shown.addressId && shown.addressId !== savedLocations[0].id) {
        visitDaysOf(client).forEach((day) => {
          if (!byDay[day]) byDay[day] = shown.addressId as string;
        });
      }
      setDayAddresses(byDay);
      // When opened from Inicio, point the calendar at the occurrence
      // represented by that card instead of at today. Keep the Directory flow
      // unchanged. This is deliberately separate from startDate: merely
      // opening Edit must not create/change the persisted frequency anchor.
      const today = new Date();
      today.setHours(12, 0, 0, 0);
      const scheduledDate = scheduledDay
        ? getNextVisitDate(client, scheduledDay)
        : null;
      let initialPickerDate = scheduledDate;
      if (!initialPickerDate && client.specificDate) {
        const clientDate = new Date(client.specificDate + 'T12:00:00');
        initialPickerDate = clientDate >= today ? clientDate : today;
      }
      initialPickerDate = initialPickerDate || today;
      initialPickerDate.setHours(12, 0, 0, 0);
      setPickerDate(initialPickerDate);
      setShowDatePicker(false);
      setOpenSections(['contact']);
      setInfoModalVisible(false);
      setFreqModalVisible(false);
      setLoadedVersion((version) => version + 1);
    }
  }, [client?.id, scheduledDay]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadedDraftRef.current = draft;
  }, [loadedVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset sub-modal state when the parent modal is hidden, so reopening
  // with the same client doesn't flash a stale sub-modal.
  useEffect(() => {
    if (!visible) {
      setOpenSections(['contact']);
      setShowDatePicker(false);
      setInfoModalVisible(false);
      setFreqModalVisible(false);
    }
  }, [visible]);

  if (!client) return null;

  const needsDate = freq === 'once' || freq === 'weekly' || freq === 'biweekly' || freq === 'triweekly' || freq === 'monthly';
  const isPeriodic = PERIODIC_FREQUENCIES.includes(freq);
  // Los días se eligen acá solo con la ficha completa (frecuencia a la vista).
  const editsDays = showClientInfo && isPeriodic;
  const savedAddresses = sanitizeClientAddresses(addresses);
  // Días a los que se les puede elegir ubicación: los de la frecuencia o, en un
  // pedido de una vez, el de su fecha.
  const onceDay = freq === 'once' ? weekdayOfDateKey(startDate || client.specificDate) : '';
  const addressDays = editsDays ? visitDays : (showClientInfo && onceDay ? [onceDay] : []);
  const asksDayAddress = savedAddresses.length > 1 && addressDays.length > 0;

  const toggleSection = (section: EditSection) => {
    setOpenSections((current) => (current.includes(section)
      ? current.filter((entry) => entry !== section)
      : [...current, section]));
  };
  // Un error en una sección cerrada la abre, para que se vea qué corregir.
  const revealSection = (section: EditSection) => {
    setOpenSections((current) => (current.includes(section) ? current : [...current, section]));
  };

  const chooseFrequency = (key: Frequency) => {
    setFreq(key);
    // «Una vez» no se puede guardar sin fecha: mostrar el calendario de entrada.
    if (Platform.OS === 'ios' && key === 'once' && !startDate) setShowDatePicker(true);
  };

  const toggleVisitDay = (day: string) => {
    daysBeforeDateRef.current = null;
    setVisitDays((current) => (current.includes(day)
      ? current.filter((entry) => entry !== day)
      : ALL_DAYS.filter((entry) => entry === day || current.includes(entry))));
  };

  const onDateChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    if (Platform.OS === 'android') {
      setShowDatePicker(false);
    }
    // Android también llama acá al cancelar, con la fecha original.
    if (event.type === 'dismissed') return;
    if (selectedDate) {
      setPickerDate(selectedDate);
      const yyyy = selectedDate.getFullYear();
      const mm = String(selectedDate.getMonth() + 1).padStart(2, '0');
      const dd = String(selectedDate.getDate()).padStart(2, '0');
      setStartDate(`${yyyy}-${mm}-${dd}`);
      // Con un solo día (o ninguno), la fecha de inicio define el día de
      // visita, como siempre. Con varios días es solo desde cuándo arranca.
      const pickedDay = weekdayOfDateKey(`${yyyy}-${mm}-${dd}`);
      if (pickedDay && visitDays.length <= 1) {
        if (daysBeforeDateRef.current === null) daysBeforeDateRef.current = visitDays;
        // El día que se mueve conserva la ubicación que tenía elegida.
        const movedFrom = visitDays[0];
        if (movedFrom && movedFrom !== pickedDay) {
          setDayAddresses((current) => (current[movedFrom] && !current[pickedDay]
            ? { ...current, [pickedDay]: current[movedFrom] } : current));
        }
        setVisitDays([pickedDay]);
      }
    }
  };

  const formatDisplayDate = (dateStr: string): string => {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T12:00:00');
    if (isNaN(d.getTime())) return dateStr;
    const dayNames = t('dayNames', { returnObjects: true }) as string[];
    const monthNames = t('monthNames', { returnObjects: true }) as string[];
    return `${dayNames[d.getDay()]} ${d.getDate()} de ${monthNames[d.getMonth()]}`;
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    // Allow saving if client has visitDay OR visitDays OR user selected a new date
    const hasDay = (client.visitDays && client.visitDays.length > 0) || (client.visitDay && client.visitDay !== 'Sin Asignar');
    const hasNewDate = needsDate && startDate;
    if (editsDays && visitDays.length === 0) {
      revealSection('visits');
      Alert.alert(t('error'), t('editModal.errorPickDay'));
      return;
    }
    if (freq !== 'once' && freq !== 'on_demand' && !hasDay && !hasNewDate && !editsDays) {
      revealSection('visits');
      Alert.alert(t('error'), t('editModal.errorNoDays'));
      return;
    }
    // «Una vez» sin fecha quedaba guardado sin día ni fecha: no aparecía en
    // ninguna lista y no avisaba.
    if (freq === 'once' && !startDate && !client.specificDate) {
      revealSection('visits');
      Alert.alert(t('error'), t('noteModal.dateRequired'));
      return;
    }
    if (!isValidClientEmail(billing.email)) {
      revealSection('billing');
      Alert.alert(t('error'), t('clientBilling.invalidEmail'));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const data: Partial<Client> = { freq };
    if (!hideOrderDetails) {
      const cleanProducts: Record<string, number> = {};
      Object.entries(products).forEach(([key, val]) => {
        if (val > 0) cleanProducts[key] = val;
      });
      data.products = cleanProducts;
      data.notes = notes;
    }
    const dateChanged = needsDate && (startDate || '') !== (client.specificDate || '');
    const scheduleChanged = freq !== client.freq || dateChanged;
    const lastDelivery = getLastVisitDate(client);
    if (scheduleChanged && lastDelivery) {
      // Antes de reiniciar campos internos de agenda, promover cualquier
      // historial legado a la fecha canónica de entrega.
      (data as any).lastDeliveredAt = lastDelivery;
    }
    // Re-scheduling an active client (frequency or date actually changed)
    // clears any stale "completed" flag. Otherwise a re-scheduled order (e.g.
    // a weekly client moved to a one-time day) stays marked as delivered and
    // never shows in the route. Editing unrelated fields (phone, notes) must
    // NOT clear it, or a delivered one-time order pops back into today's route.
    if (freq !== 'on_demand') {
      if (freq !== client.freq || dateChanged) {
        (data as any).isCompleted = false;
        (data as any).completedAt = null;
      }
      // Saving an active frequency reactivates an ex-client; otherwise they'd
      // run in the route while still flagged "Inactivo" in the Directory.
      if (client.isInactive) (data as any).isInactive = false;
    }
    // Reset lastVisited when frequency changes so getNextVisitDate recalculates correctly
    if (freq !== client.freq && freq !== 'once') {
      (data as any).lastVisited = null;
      (data as any).doneFor = '';
    }
    // Reset lastVisited when date changes on a periodic client so it reappears on the new date
    if (needsDate && startDate && freq !== 'once' && client.specificDate !== startDate) {
      (data as any).lastVisited = null;
      (data as any).doneFor = '';
    }
    // Clear specificDate when changing FROM 'once' to a periodic frequency
    if (client.freq === 'once' && freq !== 'once') {
      data.specificDate = '';
    }
    // El bloque de fecha solo aplica si la fecha realmente CAMBIÓ en esta
    // edición (o el pedido es 'once', donde la fecha ES la agenda). startDate
    // se siembra desde client.specificDate al abrir el modal: sin este guard,
    // un ancla vieja movía el día de visita al guardar cualquier cosa (p. ej.
    // solo productos) y sacaba al cliente de su ruta.
    const dateActuallyChanged = (startDate || '') !== (client.specificDate || '');
    if (needsDate && startDate && (freq === 'once' || dateActuallyChanged)) {
      data.specificDate = startDate;
      const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
      const d = new Date(startDate + 'T12:00:00');
      const newDay = dayNames[d.getDay()];

      // Effective visit days: prefer the array, but fall back to legacy single visitDay
      // so older clients (without visitDays) can also be moved to a new day.
      const effectiveVisitDays = (client.visitDays && client.visitDays.length > 0)
        ? client.visitDays
        : (client.visitDay && client.visitDay !== 'Sin Asignar' ? [client.visitDay] : []);
      const isSingleDay = effectiveVisitDays.length === 1;
      // oldDay must be a real day name; fall back to the only entry in effectiveVisitDays
      // when visitDay is missing/invalid so listOrders cleanup doesn't break.
      const oldDay = (client.visitDay && client.visitDay !== 'Sin Asignar')
        ? client.visitDay
        : effectiveVisitDays[0];

      if (freq === 'once') {
        // For 'once' freq, update visitDay/visitDays to match the date
        data.visitDay = newDay;
        data.visitDays = [newDay];
      } else if (isSingleDay && newDay !== oldDay) {
        // For periodic clients with a single visit day, move to the new day
        data.visitDay = newDay;
        data.visitDays = [newDay];
      } else if (effectiveVisitDays.length === 0) {
        // Cliente de directorio pasado a frecuencia con solo una fecha: sin
        // esto quedaba freq periódica con visitDay 'Sin Asignar' — figuraba
        // "semanal" en el Directorio pero invisible en todas las rutas.
        data.visitDay = newDay;
        data.visitDays = [newDay];
      }

      // When the day changes, update listOrders so the client has a valid position on the new day.
      if (oldDay && newDay !== oldDay && (freq === 'once' || isSingleDay)) {
        const oldOrders = client.listOrders || {};
        const newOrders = { ...oldOrders };
        delete newOrders[oldDay];

        if (freq === 'once' && allClients && allClients.length > 0) {
          // 'once' clients moving to another day go to the TOP of the
          // destination day. Carrying the source-day index (e.g. position
          // 54) into a day with a different ordering makes the card hard
          // to find — placing it at the top makes it immediately visible.
          const destClients = allClients.filter(
            (c) =>
              c.id !== client.id &&
              c.freq !== 'on_demand' &&
              !c.isCompleted &&
              ((c.visitDays && c.visitDays.includes(newDay)) || c.visitDay === newDay),
          );
          let minOrder = 0;
          if (destClients.length > 0) {
            const orders = destClients.map((c) => {
              const o = c.listOrders?.[newDay] ?? c.listOrder ?? 0;
              // Ignore sentinel-like huge values that indicate "no order".
              return typeof o === 'number' && isFinite(o) && o < 100000 ? o : 0;
            });
            minOrder = Math.min(...orders);
          }
          newOrders[newDay] = minOrder - 1;
        } else {
          // Periodic single-day clients: keep the previous numeric position.
          // Their day mapping is stable across weeks, so the index is meaningful.
          const oldPos = oldOrders[oldDay] ?? client.listOrder ?? 0;
          newOrders[newDay] = oldPos;
        }

        (data as any).listOrders = newOrders;
      }
    } else if (!needsDate) {
      data.specificDate = '';
    }
    // Los días elegidos en la ficha mandan sobre los que deja la fecha de
    // inicio. Los que ya tenía conservan su lugar en la lista; los nuevos van
    // al final de la de ese día (como al agendar desde el Directorio).
    const previousDays = visitDaysOf(client);
    if (editsDays && !sameDays(data.visitDays ?? previousDays, visitDays)) {
      const orders: Record<string, number> = {};
      visitDays.forEach((day) => {
        if (previousDays.includes(day)) {
          orders[day] = client.listOrders?.[day] ?? client.listOrder ?? 0;
          return;
        }
        const others = (allClients || []).filter((c) => c.id !== client.id
          && c.freq !== 'on_demand'
          && !c.isCompleted
          && ((c.visitDays && c.visitDays.includes(day)) || c.visitDay === day));
        orders[day] = others.length > 0
          ? Math.max(...others.map((c) => c.listOrders?.[day] ?? c.listOrder ?? 0)) + 1
          : 0;
      });
      data.visitDays = visitDays;
      data.visitDay = visitDays[0];
      data.listOrders = orders;
      data.listOrder = orders[visitDays[0]];
    }
    // Lo propio de cada día (productos, estrella, ubicación) sigue a su día:
    // un día que se mueve se lo lleva y uno que se quita lo pierde.
    const nextDays = data.visitDays ? ALL_DAYS.filter((day) => data.visitDays!.includes(day)) : previousDays;
    // En el Directorio los productos del formulario son los de la ficha: si
    // se cambian ahí, valen para todos sus días y nada los pisa.
    const formProductsChanged = !hideOrderDetails
      && JSON.stringify(Object.entries(data.products || {}).sort())
        !== JSON.stringify(Object.entries(getClientProductsForDay(client))
          .map(([id, qty]) => [id, parseInt(String(qty || 0), 10) || 0] as [string, number])
          .filter(([, qty]) => qty > 0).sort());
    if (data.visitDays) {
      const { addressByDay: _addresses, ...dayFields } = dayFieldsAfterDaysChange(client, previousDays, nextDays);
      if (formProductsChanged) delete dayFields.products;
      Object.assign(data, dayFields);
    }
    if (formProductsChanged && Object.keys(sanitizeProductsByDay(client.productsByDay)).length > 0) {
      data.productsByDay = {};
    }
    // Ubicación de cada día: solo días que quedan y ubicaciones que siguen en la ficha.
    if (showClientInfo) {
      // Un único día que cambia de día conserva la ubicación que tenía elegida.
      const chosen = { ...dayAddresses };
      if (previousDays.length === 1 && nextDays.length === 1 && previousDays[0] !== nextDays[0]
        && chosen[previousDays[0]] && !chosen[nextDays[0]]) {
        chosen[nextDays[0]] = chosen[previousDays[0]];
      }
      const nextByDay = pruneAddressByDay(chosen, nextDays, savedAddresses);
      const currentByDay = sanitizeAddressByDay(client.addressByDay);
      const changed = Object.keys(nextByDay).length !== Object.keys(currentByDay).length
        || Object.entries(nextByDay).some(([day, id]) => currentByDay[day] !== id);
      if (changed) data.addressByDay = nextByDay;
    }
    // Only persist client info fields if the user actually changed them.
    // Avoids overwriting `undefined` legacy fields with empty strings on
    // unrelated edits (e.g. just bumping product quantities from the list).
    if (name.trim() !== (client.name || '').trim()) data.name = name.trim();
    if (showClientInfo) {
      const cleanAddresses = sanitizeClientAddresses(addresses);
      const currentAddresses = sanitizeClientAddresses(client.addresses);
      const primaryFields = locationFields(cleanAddresses[0]);
      if (JSON.stringify(cleanAddresses) !== JSON.stringify(currentAddresses)) {
        data.addresses = cleanAddresses;
      }
      if (primaryFields.address !== (client.address || '').trim()) data.address = primaryFields.address;
      if (primaryFields.mapsLink !== (client.mapsLink || '').trim()) data.mapsLink = primaryFields.mapsLink;
      if (primaryFields.lat !== (client.lat || '').trim()) data.lat = primaryFields.lat;
      if (primaryFields.lng !== (client.lng || '').trim()) data.lng = primaryFields.lng;
    } else if (address.trim() !== (client.address || '').trim() || mapsLink.trim() !== (client.mapsLink || '').trim()) {
      const existingAddresses = getEditableClientAddresses(client);
      const primary = {
        ...existingAddresses[0],
        address: address.trim(),
        mapsLink: mapsLink.trim(),
        lat: '',
        lng: '',
      };
      data.address = primary.address;
      data.mapsLink = primary.mapsLink;
      data.lat = '';
      data.lng = '';
      data.addresses = sanitizeClientAddresses([primary, ...existingAddresses.slice(1)]);
    }
    const cleanPhones = sanitizeClientPhones(phones);
    const currentPhones = getClientPhones(client);
    const primaryPhone = getPrimaryClientPhone(cleanPhones)?.number || '';
    if (JSON.stringify(cleanPhones) !== JSON.stringify(currentPhones)) data.phones = cleanPhones;
    if (primaryPhone !== (client.phone || '').trim()) data.phone = primaryPhone;
    Object.assign(data, billingInfoUpdates(client, billing));
    const savedDay = (data as any).visitDay as string | undefined;
    const savedDate = (data as any).specificDate as string | undefined;
    // La alarma queda en su día mientras ese día se siga visitando (sumar otro
    // día no la mueve); si su día dejó de visitarse, pasa al primero que queda.
    const alarmDayKept = !!client.alarmDay && !!data.visitDays && data.visitDays.includes(client.alarmDay);
    const alarmDayDropped = !!client.alarmDay && !!data.visitDays && !data.visitDays.includes(client.alarmDay);
    const dayMoved = savedDay !== undefined && savedDay !== client.visitDay && !alarmDayKept;
    const dateMoved = savedDate !== undefined && savedDate !== (client.specificDate || '');
    const shouldRescheduleAlarm = !!client.alarm && (dayMoved || dateMoved || alarmDayDropped);
    const previousAlarm: ClientAlarmSnapshot | null = client.alarm
      && !(typeof client.alarmScheduledFor === 'number' && client.alarmScheduledFor <= Date.now())
      ? {
        clientId: client.id,
        clientName: client.name || '',
        address: client.address || '',
        time: client.alarm,
        ...alarmScheduleFields(
          client,
          client.alarmDay
            || scheduledDay
            || (client.visitDays && client.visitDays.length > 0 ? client.visitDays[0] : undefined)
            || client.visitDay,
        ),
        scheduledFor: typeof client.alarmScheduledFor === 'number'
          && client.alarmScheduledFor > Date.now()
          ? client.alarmScheduledFor
          : undefined,
        scopeKey: client.groupId || client.userId,
        ownerUid: auth().currentUser?.uid,
      }
      : null;

    try {
      const persistChanges = async () => {
        const saved = await onSave(client.id, data);
        if (!saved) throw new Error('CLIENT_SAVE_FAILED');
      };

      if (shouldRescheduleAlarm && previousAlarm) {
        data.alarmDay = alarmDayKept ? client.alarmDay : (savedDay || client.alarmDay || client.visitDay);
        const alarmUpdated = await runSerializedAlarmMutation(client.id, async () => {
          // Replace the local trigger first, then persist its new schedule. If
          // either half fails, the helper cancels the replacement and restores
          // the exact previous trigger snapshot.
          const fireAt = await scheduleClientAlarm(
            client.id,
            (data.name ?? client.name) || '',
            getClientLocationForDay({ ...client, ...data } as Client, data.alarmDay).address,
            client.alarm,
            {
              ...alarmScheduleFields(
                {
                  ...client,
                  ...data,
                  freq,
                  specificDate: savedDate || data.specificDate || client.specificDate,
                } as Client,
                data.alarmDay || savedDay || client.alarmDay || client.visitDay,
              ),
              scopeKey: client.groupId || client.userId,
              ownerUid: auth().currentUser?.uid,
            },
          );
          if (!fireAt) {
            await restoreClientAlarmSnapshots([previousAlarm]).catch(() => {});
            return false;
          }
          data.alarmScheduledFor = fireAt.getTime();
          await persistAlarmOrRollbackTrigger(
            persistChanges,
            () => cancelClientAlarm(client.id),
            () => restoreClientAlarmSnapshots([previousAlarm]),
          );
          return true;
        });
        if (!alarmUpdated) {
          Alert.alert(t('error'), t('home.alarmFailed'));
          return;
        }
      } else {
        await persistChanges();
      }
      onClose();
    } catch (e) {
      Alert.alert(t('error'), t('editModal.saveError'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const adjustQty = (productId: string, delta: number) => {
    setProducts((prev) => ({
      ...prev,
      [productId]: Math.max(0, (prev[productId] || 0) + delta),
    }));
  };

  const handleDelete = () => {
    if (!onDelete || !client) return;
    Alert.alert(
      t('editModal.deleteTitle'),
      t('editModal.deleteMsg'),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('editModal.deleteConfirm'),
          style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            try {
              await onDelete(client.id);
              onClose();
            } catch (e) {
              Alert.alert(t('error'), t('editModal.deleteError'));
            } finally {
              setDeleting(false);
            }
          },
        },
      ],
    );
  };

  // "Ya no es cliente": marca/desmarca al cliente como inactivo. Al marcarlo lo
  // pasa al directorio (on_demand, sin días) para que salga de todas las rutas;
  // se mantiene guardado y reaparece al reactivarlo.
  const handleToggleInactive = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const data: Partial<Client> = client.isInactive
        ? { isInactive: false }
        : {
          isInactive: true, freq: 'on_demand', visitDay: 'Sin Asignar', visitDays: [],
          // Lo propio de cada día no debe volver si después se lo agenda de nuevo.
          ...dayFieldsAfterDaysChange(client, visitDaysOf(client), []),
        };
      const saved = await onSave(client.id, data);
      if (!saved) {
        Alert.alert(t('error'), t('editModal.saveError'));
        return;
      }
      onClose();
    } catch (e) {
      Alert.alert(t('error'), t('editModal.saveError'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const confirmToggleInactive = () => {
    if (client.isInactive) {
      handleToggleInactive();
      return;
    }
    Alert.alert(t('editModal.inactiveTitle'), t('editModal.inactiveMsg'), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('editModal.inactiveConfirm'), style: 'destructive', onPress: handleToggleInactive },
    ]);
  };

  const visitsSummary = [
    getFreqLabel(freq),
    editsDays ? visitDays.map((day) => getDayLabel(day).slice(0, 3)).join(', ') : '',
    needsDate && startDate ? formatDisplayDate(startDate) : '',
  ].filter(Boolean).join(' · ');
  const productsSummary = catalogProducts
    .filter((p) => (products[p.id] || 0) > 0)
    .map((p) => `${products[p.id]} × ${p.label}`)
    .join(', ') || t('editModal.noProducts');
  const billingSummary = [billing.rut, billing.businessName, billing.email]
    .filter(Boolean).join(' · ') || t('clientBilling.noRut');

  // The draft belongs to this modal. Back/close must not discard it while a
  // Firestore write is unresolved; successful actions close explicitly after
  // their awaited write finishes.
  const handleRequestClose = () => {
    if (savingRef.current || deleting) return;
    if (draft === loadedDraftRef.current) {
      onClose();
      return;
    }
    Alert.alert(t('editModal.discardTitle'), t('editModal.discardMsg'), [
      { text: t('editModal.keepEditing'), style: 'cancel' },
      { text: t('editModal.discard'), style: 'destructive', onPress: onClose },
    ]);
  };

  return (
    <ModalOverlay visible={visible} onClose={handleRequestClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <View style={styles.modal}>
          {/* Header */}
          <View style={styles.header}>
            <Text style={styles.headerTitle}>
              {showClientInfo ? t('editModal.editClient') : (client.name || '').toUpperCase()}
            </Text>
            <TouchableOpacity
              onPress={handleRequestClose}
              style={styles.closeBtn}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={Math.round(20 * fontScale)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={Platform.OS === 'android' ? { paddingBottom: 60 } : undefined}>
            {!showClientInfo && (
              <TouchableOpacity
                style={styles.linkBtn}
                onPress={() => setInfoModalVisible(true)}
              >
                <Ionicons name="person-outline" size={18} color={colors.primary} />
                <Text style={styles.linkBtnText}>{t('editModal.editClientData')}</Text>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>
            )}
            {showClientInfo && (
              <CollapsibleSection
                icon="person-outline"
                title={t('editModal.clientData')}
                summary={[name, getPrimaryClientPhone(sanitizeClientPhones(phones))?.number].filter(Boolean).join(' · ')}
                open={openSections.includes('contact')}
                onToggle={() => toggleSection('contact')}
              >
                <Text style={styles.fieldLabel}>{t('editModal.namePlaceholder')}</Text>
                <View style={styles.nameRow}>
                  <TextInput
                    style={styles.nameInput}
                    value={name}
                    onChangeText={setName}
                    placeholder={t('editModal.namePlaceholder')}
                    placeholderTextColor={colors.textHint}
                    accessibilityLabel={t('editModal.namePlaceholder')}
                  />
                  {name.length > 0 && (
                    <TouchableOpacity
                      onPress={() => setName('')}
                      style={styles.clearBtn}
                      accessibilityRole="button"
                      accessibilityLabel={t('editModal.clearName')}
                    >
                      <Ionicons name="close" size={Math.round(17 * fontScale)} color={colors.textHint} />
                    </TouchableOpacity>
                  )}
                </View>
                <Text style={styles.fieldLabel}>{t('clientPhones.title')}</Text>
                <ClientPhonesEditor phones={phones} onChange={setPhones} />
                <Text style={[styles.fieldLabel, styles.fieldLabelSpaced]}>{t('clientAddresses.title')}</Text>
                <ClientAddressesEditor addresses={addresses} onChange={setAddresses} />
              </CollapsibleSection>
            )}

            {/* Frequency: inline when editing client info, otherwise a link to sub-modal */}
            {showClientInfo ? (
              <CollapsibleSection
                icon="calendar-outline"
                title={t('editModal.visits')}
                summary={visitsSummary}
                open={openSections.includes('visits')}
                onToggle={() => toggleSection('visits')}
              >
                <Text style={styles.fieldLabel}>{t('editModal.frequency')}</Text>
                <View style={styles.freqGrid}>
                  {FREQUENCIES.map((key) => (
                    <TouchableOpacity
                      key={key}
                      onPress={() => chooseFrequency(key)}
                      style={[
                        styles.freqChip,
                        freq === key && styles.freqChipSelected,
                      ]}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: freq === key }}
                    >
                      <Text
                        style={[
                          styles.freqChipText,
                          freq === key && styles.freqChipTextSelected,
                        ]}
                      >
                        {getFreqLabel(key)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {editsDays && (
                  <View style={{ marginTop: 16 }}>
                    <Text style={styles.fieldLabel}>
                      {t('scheduleModal.visitDays')}{' '}
                      <Text style={styles.sectionHintInline}>{t('scheduleModal.canSelectMultiple')}</Text>
                    </Text>
                    <View style={styles.dayRow}>
                      {ALL_DAYS.map((day) => {
                        const selected = visitDays.includes(day);
                        return (
                          <TouchableOpacity
                            key={day}
                            onPress={() => toggleVisitDay(day)}
                            style={[styles.freqChip, styles.dayChip, selected && styles.freqChipSelected]}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: selected }}
                            accessibilityLabel={getDayLabel(day)}
                          >
                            <Text style={[styles.freqChipText, selected && styles.freqChipTextSelected]}>
                              {getDayLabel(day).slice(0, 3)}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                )}

                {asksDayAddress && (
                  <View style={{ marginTop: 16 }}>
                    <Text style={styles.fieldLabel}>{t('editModal.dayAddressTitle')}</Text>
                    {addressDays.map((day) => {
                      const chosen = savedAddresses.find((location) => location.id === dayAddresses[day])
                        || savedAddresses[0];
                      return (
                        <View key={day} style={styles.dayAddressRow}>
                          <Text style={styles.dayAddressDay}>{getDayLabel(day)}</Text>
                          <View style={styles.freqGrid}>
                            {savedAddresses.map((location) => {
                              const selected = location.id === chosen.id;
                              return (
                                <TouchableOpacity
                                  key={location.id}
                                  onPress={() => setDayAddresses((current) => ({ ...current, [day]: location.id }))}
                                  style={[styles.freqChip, styles.dayAddressChip, selected && styles.freqChipSelected]}
                                  accessibilityRole="radio"
                                  accessibilityState={{ selected }}
                                  accessibilityLabel={`${getDayLabel(day)}: ${t(`clientAddresses.${location.type}`)}, ${location.address}`}
                                >
                                  <Ionicons
                                    name={location.type === 'home' ? 'home-outline' : location.type === 'work' ? 'briefcase-outline' : 'location-outline'}
                                    size={Math.round(15 * fontScale)}
                                    color={selected ? colors.textWhite : colors.textSecondary}
                                  />
                                  <Text style={[styles.freqChipText, selected && styles.freqChipTextSelected]}>
                                    {t(`clientAddresses.${location.type}`)}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                          <Text style={styles.dayAddressText} numberOfLines={2}>
                            {chosen.address || t('scheduleModal.savedMapLocation')}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                {needsDate && (
                  <View style={{ marginTop: 16 }}>
                    <Text style={styles.fieldLabel}>
                      {freq === 'once' ? t('editModal.date') : t('editModal.startDate')}
                    </Text>
                    <View style={styles.dateRow}>
                      <TouchableOpacity
                        style={styles.dateBtn}
                        onPress={() => setShowDatePicker((shown) => !shown)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: showDatePicker }}
                      >
                        <Ionicons name="calendar-outline" size={Math.round(18 * fontScale)} color={colors.primary} />
                        <Text style={styles.dateBtnText}>
                          {startDate ? formatDisplayDate(startDate) : t('editModal.chooseDate')}
                        </Text>
                      </TouchableOpacity>
                      {!!startDate && (
                        <TouchableOpacity
                          style={styles.clearDateBtn}
                          onPress={() => {
                            setStartDate('');
                            setShowDatePicker(false);
                            // Sin fecha, el día vuelve a ser el que tenía antes de elegirla.
                            if (daysBeforeDateRef.current) {
                              setVisitDays(daysBeforeDateRef.current);
                              daysBeforeDateRef.current = null;
                            }
                          }}
                          accessibilityRole="button"
                        >
                          <Text style={styles.clearDateText}>{t('editModal.clearDate')}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    {!startDate && freq !== 'once' && (
                      <Text style={styles.dateHint}>{t('editModal.dateHint')}</Text>
                    )}
                    {showDatePicker && (Platform.OS === 'ios' ? (
                      <View style={styles.datePickerWrapper}>
                        <DateTimePicker
                          value={pickerDate}
                          mode="date"
                          display="inline"
                          onChange={onDateChange}
                          locale="es-ES"
                          style={styles.datePicker}
                          themeVariant={isDark ? 'dark' : 'light'}
                        />
                      </View>
                    ) : (
                      <DateTimePicker
                        value={pickerDate}
                        mode="date"
                        display="default"
                        onChange={onDateChange}
                        locale="es-ES"
                      />
                    ))}
                  </View>
                )}
              </CollapsibleSection>
            ) : (
              <TouchableOpacity
                style={[styles.linkBtn, { marginTop: 20 }]}
                onPress={() => setFreqModalVisible(true)}
              >
                <Ionicons name="calendar-outline" size={18} color={colors.primary} />
                <Text style={styles.linkBtnText}>
                  {getFreqLabel(freq)}
                  {needsDate && startDate ? ` · ${formatDisplayDate(startDate)}` : ''}
                </Text>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>
            )}

            {!hideOrderDetails && (
              <>
                <CollapsibleSection
                  icon="cube-outline"
                  title={t('editModal.products')}
                  summary={productsSummary}
                  open={openSections.includes('products')}
                  onToggle={() => toggleSection('products')}
                >
                {hasSeparateDays(client) && (
                  <Text style={styles.dayAddressText}>{t('editModal.productsAllDaysHint')}</Text>
                )}
                {catalogProducts.map((p) => (
                  <View key={p.id} style={styles.productRow}>
                    <ProductLabel
                      value={p.emoji}
                      label={p.label}
                      size={Math.round(18 * fontScale)}
                      style={styles.productLabel}
                    />
                    <View style={styles.qtyControls}>
                      <TouchableOpacity
                        onPress={() => adjustQty(p.id, -1)}
                        style={styles.qtyBtn}
                        accessibilityRole="button"
                        accessibilityLabel={`${p.label}: -1`}
                      >
                        <Ionicons name="remove" size={Math.round(20 * fontScale)} color={colors.textSecondary} />
                      </TouchableOpacity>
                      <Text style={styles.qtyValue}>{products[p.id] || 0}</Text>
                      <TouchableOpacity
                        onPress={() => adjustQty(p.id, 1)}
                        style={[styles.qtyBtn, styles.qtyBtnPlus]}
                        accessibilityRole="button"
                        accessibilityLabel={`${p.label}: +1`}
                      >
                        <Ionicons name="add" size={Math.round(20 * fontScale)} color={colors.textWhite} />
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}

                </CollapsibleSection>

                <CollapsibleSection
                  icon="document-text-outline"
                  title={t('editModal.notes')}
                  summary={notes.trim() || t('editModal.noNotes')}
                  open={openSections.includes('notes')}
                  onToggle={() => toggleSection('notes')}
                >
                <View style={[styles.notesInput, { position: 'relative' }]}>
                  <TextInput
                    style={{ flex: 1, fontSize: 16, color: colors.textPrimary, padding: 0, textAlignVertical: 'top', minHeight: 70 }}
                    value={notes}
                    onChangeText={setNotes}
                    placeholder={t('editModal.notesPlaceholder')}
                    placeholderTextColor={colors.textHint}
                    multiline
                    numberOfLines={3}
                  />
                  {notes.length > 0 && (
                    <TouchableOpacity
                      onPress={() => setNotes('')}
                      style={{ position: 'absolute', top: 4, right: 4, padding: 10 }}
                      accessibilityRole="button"
                      accessibilityLabel={t('editModal.clearNotes')}
                    >
                      <Ionicons name="close" size={Math.round(17 * fontScale)} color={colors.textHint} />
                    </TouchableOpacity>
                  )}
                </View>
                </CollapsibleSection>
              </>
            )}

            {showClientInfo && (
              <CollapsibleSection
                icon="receipt-outline"
                title={t('clientBilling.title')}
                summary={billingSummary}
                open={openSections.includes('billing')}
                onToggle={() => toggleSection('billing')}
              >
                <ClientBillingInfoEditor value={billing} onChange={setBilling} />
              </CollapsibleSection>
            )}

            {/* Lo que se usa poco va al final de la ficha: fijo abajo, tapaba el formulario. */}
            <View style={styles.actionsCard}>
              {onRemoveFromDay && (
                <SettingsRow
                  icon="remove-circle-outline"
                  title={t('editModal.removeFromDay')}
                  onPress={() => {
                    onRemoveFromDay(client);
                    onClose();
                  }}
                  action
                  first
                />
              )}
              <SettingsRow
                icon={client.isInactive ? 'checkmark-circle-outline' : 'ban-outline'}
                title={client.isInactive ? t('editModal.reactivate') : t('editModal.markInactive')}
                onPress={confirmToggleInactive}
                disabled={saving}
                action
                first={!onRemoveFromDay}
              />
              {onDelete && (
                <SettingsRow
                  icon="trash-outline"
                  title={t('editModal.deleteClient')}
                  onPress={handleDelete}
                  disabled={deleting}
                  color={colors.danger}
                  action
                />
              )}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.saveBtn, saving && { opacity: 0.6 }]}
              onPress={handleSave}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ disabled: saving, busy: saving }}
            >
              <Text style={styles.saveBtnText}>{t('editModal.save')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>

      <ClientInfoEditModal
        visible={infoModalVisible}
        onClose={() => setInfoModalVisible(false)}
        name={name}
        address={address}
        phones={phones}
        mapsLink={mapsLink}
        setName={setName}
        setAddress={setAddress}
        setPhones={setPhones}
        setMapsLink={setMapsLink}
        billing={billing}
        setBilling={setBilling}
      />

      <FrequencyEditModal
        visible={freqModalVisible}
        onClose={() => setFreqModalVisible(false)}
        freq={freq}
        setFreq={setFreq}
        startDate={startDate}
        setStartDate={setStartDate}
        pickerDate={pickerDate}
        setPickerDate={setPickerDate}
      />
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, isTablet: boolean, modalWidth?: number, scale: number = 1) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: isTablet ? 'center' : 'flex-end',
    alignItems: 'center',
    paddingHorizontal: isTablet ? s(24) : s(8),
    paddingVertical: isTablet ? s(24) : 0,
  },
  modal: {
    backgroundColor: colors.card,
    borderTopLeftRadius: s(20),
    borderTopRightRadius: s(20),
    borderBottomLeftRadius: isTablet ? s(20) : 0,
    borderBottomRightRadius: isTablet ? s(20) : 0,
    maxHeight: Platform.OS === 'android' ? '100%' : isTablet ? '90%' : '85%',
    maxWidth: isTablet ? undefined : 600,
    alignSelf: 'center' as const,
    width: isTablet ? modalWidth : ('100%' as const),
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: s(16),
    borderBottomWidth: 1,
    borderBottomColor: colors.cardBorder,
  },
  headerTitle: {
    fontSize: s(18),
    fontWeight: '700',
    color: colors.textPrimary,
    flex: 1,
  },
  closeBtn: {
    width: s(32),
    height: s(32),
    borderRadius: s(16),
    backgroundColor: colors.sectionBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },
  body: {
    padding: s(16),
  },
  fieldLabel: {
    fontSize: s(14),
    fontWeight: '600',
    color: colors.textMuted,
    marginBottom: s(6),
  },
  fieldLabelSpaced: {
    marginTop: s(16),
  },
  sectionHintInline: {
    fontWeight: '400',
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: s(46),
    backgroundColor: colors.inputBackground,
    borderRadius: s(10),
    borderWidth: 1,
    borderColor: colors.inputBorder,
    paddingLeft: s(12),
    marginBottom: s(16),
  },
  nameInput: {
    flex: 1,
    fontSize: s(16),
    color: colors.textPrimary,
    paddingVertical: s(10),
  },
  clearBtn: {
    width: s(44),
    height: s(44),
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionsCard: {
    borderRadius: s(12),
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginTop: s(8),
    marginBottom: s(24),
    overflow: 'hidden',
  },
  productRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: s(8),
    borderBottomWidth: 1,
    borderBottomColor: colors.sectionBackground,
  },
  productLabel: {
    fontSize: s(16),
    color: colors.textSecondary,
  },
  qtyControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(12),
  },
  qtyBtn: {
    width: s(44),
    height: s(44),
    borderRadius: s(8),
    backgroundColor: colors.sectionBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },
  qtyBtnPlus: {
    backgroundColor: colors.primary,
  },
  qtyValue: {
    fontSize: s(18),
    fontWeight: '700',
    color: colors.textPrimary,
    minWidth: s(24),
    textAlign: 'center',
  },
  notesInput: {
    backgroundColor: colors.inputBackground,
    borderRadius: s(10),
    padding: s(12),
    fontSize: s(16),
    color: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    textAlignVertical: 'top',
    minHeight: s(80),
  },
  freqGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: s(8),
  },
  freqChip: {
    minHeight: s(44),
    justifyContent: 'center',
    paddingHorizontal: s(14),
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  dayRow: {
    flexDirection: 'row',
    gap: s(4),
  },
  dayChip: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 0,
  },
  freqChipSelected: {
    backgroundColor: colors.primary,
  },
  freqChipText: {
    fontSize: s(15),
    fontWeight: '600',
    color: colors.textSecondary,
  },
  freqChipTextSelected: {
    color: colors.textWhite,
  },
  dayAddressRow: {
    backgroundColor: colors.sectionBackground,
    borderRadius: s(12),
    padding: s(12),
    marginBottom: s(8),
  },
  dayAddressDay: {
    fontSize: s(15),
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: s(8),
  },
  dayAddressChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(6),
    backgroundColor: colors.inputBackground,
  },
  dayAddressText: {
    fontSize: s(13),
    color: colors.textMuted,
    marginTop: s(8),
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(8),
  },
  dateBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(8),
    minHeight: s(46),
    paddingHorizontal: s(12),
    borderRadius: s(10),
    borderWidth: 1,
    borderColor: colors.inputBorder,
    backgroundColor: colors.inputBackground,
  },
  dateBtnText: {
    flex: 1,
    fontSize: s(16),
    color: colors.textPrimary,
  },
  clearDateBtn: {
    minHeight: s(44),
    justifyContent: 'center',
    paddingHorizontal: s(10),
  },
  clearDateText: {
    fontSize: s(15),
    color: colors.danger,
    fontWeight: '600',
  },
  dateHint: {
    fontSize: s(13),
    color: colors.textMuted,
    marginTop: s(6),
  },
  datePicker: {
    height: 350,
  },
  datePickerWrapper: {
    alignSelf: 'center' as const,
    width: 330,
    overflow: 'hidden' as const,
    marginTop: s(4),
  },
  footer: {
    padding: s(16),
    paddingBottom: Platform.OS === 'android' ? s(32) : s(16),
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  linkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(10),
    backgroundColor: colors.sectionBackground,
    borderRadius: s(10),
    paddingVertical: s(14),
    paddingHorizontal: s(14),
  },
  linkBtnText: {
    flex: 1,
    fontSize: s(15),
    fontWeight: '600',
    color: colors.textPrimary,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    paddingVertical: s(14),
    borderRadius: s(12),
    alignItems: 'center',
  },
  saveBtnText: {
    color: colors.textWhite,
    fontSize: s(18),
    fontWeight: '700',
  },
  });
};

export default React.memo(EditClientModal);
