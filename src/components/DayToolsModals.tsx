// Herramientas de Ajustes que trabajan sobre todos los clientes de una fecha:
// «Pasar un día a otra fecha» (copia el día como pedidos de una vez) y
// «Comunicado general» (el mismo mensaje de WhatsApp a todo el día).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
  Linking,
  Switch,
  useWindowDimensions,
} from 'react-native';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import ModalOverlay from './ModalOverlay';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useOnReturnToApp } from '../hooks/useOnReturnToApp';
import { useClientsStore } from '../stores/clientsStore';
import { Client } from '../types';
import { reportError } from '../lib/crashReporting';
import { isClientLimitError } from '../services/clientCreation';
import { getModalWidth, normalizePhone, toLocalDateString } from '../utils/helpers';
import { getClientAddresses, getClientLocationForDay, weekdayOfDateKey } from '../utils/clientAddresses';
import { getClientProductsForDay } from '../utils/clientDays';
import { buildWhatsAppMessageUrl } from '../utils/whatsAppTemplates';
import {
  broadcastRecipients, clientsDueOn, numericProducts, planDayCopy,
} from '../utils/dayAgenda';

const dateKeyInDays = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toLocalDateString(d);
};

const startOfToday = (): Date => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/**
 * Fecha elegida que no queda en el pasado: al abrir la pantalla otro día, una
 * fecha ya vencida vuelve a la de por defecto (hoy + `defaultOffset`).
 */
const useUpcomingDate = (visible: boolean, defaultOffset: number) => {
  const [date, setDate] = useState(() => dateKeyInDays(defaultOffset));
  useEffect(() => {
    if (!visible) return;
    setDate((current) => (current < dateKeyInDays(0) ? dateKeyInDays(defaultOffset) : current));
  }, [visible, defaultOffset]);
  return [date, setDate] as const;
};

const useDayToolsStyles = () => {
  const { colors, isDark } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const { fontScale } = useLayout();
  const isTablet = windowWidth >= 600;
  const modalWidth = getModalWidth(windowWidth);
  const styles = useMemo(
    () => getStyles(colors, isTablet, modalWidth, fontScale),
    [colors, isTablet, modalWidth, fontScale],
  );
  return { styles, colors, isDark, fontScale };
};

const useDateLabel = () => {
  const { t } = useTranslation();
  return (dateKey: string): string => {
    const d = new Date(`${dateKey}T12:00:00`);
    if (isNaN(d.getTime())) return dateKey;
    const dayNames = t('dayNames', { returnObjects: true }) as string[];
    const monthNames = t('monthNames', { returnObjects: true }) as string[];
    return t('dayTools.dateFormat', {
      weekday: dayNames[d.getDay()], day: d.getDate(), month: monthNames[d.getMonth()],
    });
  };
};

/** Los clientes que tocan en `dateKey`, en el orden del recorrido de ese día. */
const useClientsDueOn = (dateKey: string): Client[] => {
  const getAllDayClients = useClientsStore((s) => s.getAllDayClients);
  return useMemo(
    () => clientsDueOn(getAllDayClients(weekdayOfDateKey(dateKey)), dateKey),
    [getAllDayClients, dateKey],
  );
};

interface DateFieldProps {
  label: string;
  value: string;
  onChange: (dateKey: string) => void;
  disabled?: boolean;
}

const DateField: React.FC<DateFieldProps> = ({ label, value, onChange, disabled }) => {
  const { styles, isDark } = useDayToolsStyles();
  const dateLabel = useDateLabel();
  const [showPicker, setShowPicker] = useState(false);
  const pickerDate = new Date(`${value}T12:00:00`);

  const handleChange = (_event: DateTimePickerEvent, selected?: Date) => {
    if (Platform.OS === 'android') setShowPicker(false);
    if (selected) onChange(toLocalDateString(selected));
  };

  return (
    <View style={styles.dateField}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {Platform.OS === 'ios' ? (
        <View style={styles.dateRow}>
          <Text style={styles.dateText} numberOfLines={1}>{dateLabel(value)}</Text>
          <DateTimePicker
            value={pickerDate}
            mode="date"
            display="compact"
            onChange={handleChange}
            minimumDate={startOfToday()}
            locale="es-ES"
            themeVariant={isDark ? 'dark' : 'light'}
            disabled={disabled}
          />
        </View>
      ) : (
        <>
          <TouchableOpacity
            style={styles.dateRow}
            onPress={() => setShowPicker(true)}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${dateLabel(value)}`}
          >
            <Text style={styles.dateText} numberOfLines={1}>{dateLabel(value)}</Text>
            <Ionicons name="calendar-outline" size={20} color={styles.dateText.color} />
          </TouchableOpacity>
          {showPicker && (
            <DateTimePicker
              value={pickerDate}
              mode="date"
              display="default"
              onChange={handleChange}
              minimumDate={startOfToday()}
            />
          )}
        </>
      )}
    </View>
  );
};

interface SheetProps {
  visible: boolean;
  title: string;
  onClose: () => void;
  closeDisabled?: boolean;
  children: React.ReactNode;
}

const Sheet: React.FC<SheetProps> = ({ visible, title, onClose, closeDisabled, children }) => {
  const { styles } = useDayToolsStyles();
  return (
    <ModalOverlay visible={visible} onClose={onClose} animationType="slide">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <View style={styles.modal}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{title}</Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              disabled={closeDisabled}
              accessibilityRole="button"
            >
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {children}
            <View style={styles.bottomSpace} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </ModalOverlay>
  );
};

interface MoveDayModalProps {
  visible: boolean;
  onClose: () => void;
  onClientLimitReached: () => void;
}

export const MoveDayModal: React.FC<MoveDayModalProps> = ({ visible, onClose, onClientLimitReached }) => {
  const { t } = useTranslation();
  const { styles, colors } = useDayToolsStyles();
  const dateLabel = useDateLabel();
  const clients = useClientsStore((s) => s.clients);
  const canAddClient = useClientsStore((s) => s.canAddClient);
  const scheduleFromDirectory = useClientsStore((s) => s.scheduleFromDirectory);

  const [sourceDate, setSourceDate] = useUpcomingDate(visible, 0);
  const [targetDate, setTargetDate] = useUpcomingDate(visible, 1);
  const [copyProducts, setCopyProducts] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const runningRef = useRef(false);

  const due = useClientsDueOn(sourceDate);
  const plan = useMemo(() => planDayCopy(due, clients, targetDate), [due, clients, targetDate]);
  const sameDate = sourceDate === targetDate;
  const running = progress !== null;

  const requestClose = () => {
    if (!runningRef.current) onClose();
  };

  const runCopy = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    const sourceDay = weekdayOfDateKey(sourceDate);
    // Cada pedido de una vez entra primero en la lista del destino: copiando
    // del último al primero queda el mismo orden del recorrido original.
    const queue = [...plan.toCopy].reverse();
    let copied = 0;
    let failed = 0;
    let limitReached = false;
    setProgress({ done: 0, total: queue.length });
    try {
      for (const client of queue) {
        const day = client.freq === 'once' ? client.visitDay : sourceDay;
        const location = getClientLocationForDay(client, day);
        const address = getClientAddresses(client).find((a) => a.id === location.addressId);
        const products = copyProducts ? numericProducts(getClientProductsForDay(client, day)) : {};
        try {
          const ok = await scheduleFromDirectory(client, [], 'once', targetDate, '', products, 'add', address);
          if (ok) copied += 1; else failed += 1;
        } catch (e) {
          if (isClientLimitError(e)) {
            limitReached = true;
            break;
          }
          failed += 1;
          reportError(e, 'Move day copy error');
        }
        setProgress({ done: copied + failed, total: queue.length });
      }
    } finally {
      runningRef.current = false;
      setProgress(null);
    }

    if (limitReached) {
      onClientLimitReached();
      return;
    }
    const target = dateLabel(targetDate);
    if (failed > 0) {
      Alert.alert(t('error'), t('dayTools.moveDonePartial', { copied, failed, target }));
      return;
    }
    Alert.alert(t('done'), t('dayTools.moveDone', { count: copied, target }), [
      { text: t('ok'), onPress: onClose },
    ]);
  };

  const confirmCopy = () => {
    if (!canAddClient) {
      onClientLimitReached();
      return;
    }
    Alert.alert(
      t('dayTools.moveConfirmTitle'),
      t('dayTools.moveConfirmMsg', {
        count: plan.toCopy.length,
        source: dateLabel(sourceDate),
        target: dateLabel(targetDate),
      }),
      [
        { text: t('cancel'), style: 'cancel' },
        { text: t('dayTools.moveConfirmAction'), onPress: () => { void runCopy(); } },
      ],
    );
  };

  const canRun = !sameDate && plan.toCopy.length > 0 && !running;

  return (
    <Sheet visible={visible} title={t('dayTools.moveTitle')} onClose={requestClose} closeDisabled={running}>
      <Text style={styles.subtitle}>{t('dayTools.moveIntro')}</Text>

      <DateField label={t('dayTools.moveFrom')} value={sourceDate} onChange={setSourceDate} disabled={running} />
      <DateField label={t('dayTools.moveTo')} value={targetDate} onChange={setTargetDate} disabled={running} />

      <View style={styles.switchRow}>
        <View style={styles.switchText}>
          <Text style={styles.switchTitle}>{t('dayTools.copyProducts')}</Text>
          <Text style={styles.hint}>{t('dayTools.copyProductsHint')}</Text>
        </View>
        <Switch
          value={copyProducts}
          onValueChange={setCopyProducts}
          disabled={running}
          trackColor={{ true: colors.primary }}
        />
      </View>

      <View style={styles.divider} />

      <Text style={styles.countTitle}>
        {t('dayTools.dueCount', { count: due.length, date: dateLabel(sourceDate) })}
      </Text>
      {plan.alreadyThere.length > 0 ? (
        <Text style={styles.hint}>
          {t('dayTools.alreadyThere', { count: plan.alreadyThere.length, target: dateLabel(targetDate) })}
        </Text>
      ) : null}
      {sameDate ? <Text style={styles.warning}>{t('dayTools.sameDate')}</Text> : null}

      <TouchableOpacity
        style={[styles.primaryBtn, !canRun && styles.btnDisabled]}
        onPress={confirmCopy}
        disabled={!canRun}
        accessibilityRole="button"
      >
        {running ? (
          <>
            <ActivityIndicator color={colors.textWhite} />
            <Text style={styles.primaryBtnText}>
              {t('dayTools.moveProgress', { done: progress?.done ?? 0, total: progress?.total ?? 0 })}
            </Text>
          </>
        ) : (
          <>
            <Ionicons name="copy-outline" size={18} color={colors.textWhite} />
            <Text style={styles.primaryBtnText}>
              {t('dayTools.moveAction', { count: plan.toCopy.length })}
            </Text>
          </>
        )}
      </TouchableOpacity>

      {plan.toCopy.map((client, index) => (
        <View key={client.id} style={styles.clientRow}>
          <Text style={styles.clientIndex}>{index + 1}</Text>
          <View style={styles.clientText}>
            <Text style={styles.clientName} numberOfLines={1}>{client.name}</Text>
            {client.address ? (
              <Text style={styles.clientAddress} numberOfLines={1}>{client.address}</Text>
            ) : null}
          </View>
        </View>
      ))}
    </Sheet>
  );
};

interface BroadcastModalProps {
  visible: boolean;
  onClose: () => void;
}

export const BroadcastModal: React.FC<BroadcastModalProps> = ({ visible, onClose }) => {
  const { t } = useTranslation();
  const { styles, colors } = useDayToolsStyles();
  const dateLabel = useDateLabel();

  const [date, setDate] = useUpcomingDate(visible, 1);
  const [message, setMessage] = useState('');
  // Fecha → ids ya abiertos en WhatsApp, para retomar donde se dejó.
  const [sentByDate, setSentByDate] = useState<Record<string, string[]>>({});
  const openingRef = useRef(false);

  const due = useClientsDueOn(date);
  const { recipients, withoutPhone } = useMemo(() => broadcastRecipients(due), [due]);
  const sent = useMemo(() => new Set(sentByDate[date] || []), [sentByDate, date]);
  const pending = recipients.filter((client) => !sent.has(client.id));
  const text = message.trim();

  const sendTo = async (client: Client): Promise<boolean> => {
    if (!text || openingRef.current) return false;
    openingRef.current = true;
    try {
      await Linking.openURL(buildWhatsAppMessageUrl(normalizePhone(client.phone), text));
      setSentByDate((prev) => {
        const ids = prev[date] || [];
        return ids.includes(client.id) ? prev : { ...prev, [date]: [...ids, client.id] };
      });
      return true;
    } catch {
      Alert.alert(t('error'), t('directory.errorWhatsApp'));
      return false;
    } finally {
      openingRef.current = false;
    }
  };

  // «Enviar a todos»: abre el chat del primero y, cada vez que se vuelve de
  // WhatsApp a la app, abre solo el del siguiente, hasta terminar la lista.
  const [running, setRunning] = useState(false);
  const sendNext = () => {
    const next = pending[0];
    if (!next || !text) { setRunning(false); return; }
    void sendTo(next).then((opened) => { if (!opened) setRunning(false); });
  };
  useOnReturnToApp(running, sendNext);

  // Al cerrar, cambiar el día o quedarse sin pendientes, la tanda se corta.
  useEffect(() => { setRunning(false); }, [visible, date]);
  useEffect(() => { if (pending.length === 0) setRunning(false); }, [pending.length]);

  const sendToAll = () => {
    if (!text || pending.length === 0) return;
    setRunning(true);
    sendNext();
  };

  const resetSent = () => setSentByDate((prev) => ({ ...prev, [date]: [] }));

  return (
    <Sheet visible={visible} title={t('dayTools.broadcastTitle')} onClose={onClose}>
      <Text style={styles.subtitle}>{t('dayTools.broadcastIntro')}</Text>

      <DateField label={t('dayTools.broadcastDate')} value={date} onChange={setDate} />

      <Text style={styles.fieldLabel}>{t('dayTools.broadcastMessage')}</Text>
      <TextInput
        style={styles.messageInput}
        value={message}
        onChangeText={setMessage}
        placeholder={t('dayTools.broadcastPlaceholder')}
        placeholderTextColor={colors.textDisabled}
        accessibilityLabel={t('dayTools.broadcastMessage')}
        multiline
      />

      <View style={styles.divider} />

      <Text style={styles.countTitle}>
        {t('dayTools.dueCount', { count: due.length, date: dateLabel(date) })}
      </Text>
      {recipients.length > 0 ? (
        <Text style={styles.hint}>
          {t('dayTools.broadcastSentCount', { sent: recipients.length - pending.length, total: recipients.length })}
        </Text>
      ) : null}
      {withoutPhone.length > 0 ? (
        <Text style={styles.hint}>
          {t('dayTools.broadcastNoPhone', { count: withoutPhone.length })}
        </Text>
      ) : null}

      {recipients.length > 0 ? (
        pending.length > 0 ? (
          running ? (
            <>
              <Text style={styles.runningText}>
                {t('dayTools.broadcastRunning', { name: pending[0].name })}
              </Text>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => setRunning(false)}
                accessibilityRole="button"
              >
                <Ionicons name="stop-circle-outline" size={18} color={colors.textMuted} />
                <Text style={styles.secondaryBtnText}>{t('dayTools.broadcastStop')}</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <TouchableOpacity
                style={[styles.whatsappBtn, !text && styles.btnDisabled]}
                onPress={sendToAll}
                disabled={!text}
                accessibilityRole="button"
              >
                <Ionicons name="logo-whatsapp" size={18} color={colors.textWhite} />
                <Text style={styles.primaryBtnText} numberOfLines={1}>
                  {pending.length === recipients.length
                    ? t('dayTools.broadcastAll', { count: pending.length })
                    : t('dayTools.broadcastAllRest', { count: pending.length })}
                </Text>
              </TouchableOpacity>
              <Text style={styles.hint}>{t('dayTools.broadcastAllHint')}</Text>
            </>
          )
        ) : (
          <TouchableOpacity style={styles.secondaryBtn} onPress={resetSent} accessibilityRole="button">
            <Ionicons name="refresh" size={18} color={colors.textMuted} />
            <Text style={styles.secondaryBtnText}>{t('dayTools.broadcastRestart')}</Text>
          </TouchableOpacity>
        )
      ) : null}
      {!text && recipients.length > 0 ? (
        <Text style={styles.warning}>{t('dayTools.broadcastWriteFirst')}</Text>
      ) : null}

      {recipients.map((client) => {
        const isSent = sent.has(client.id);
        return (
          <View key={client.id} style={styles.clientRow}>
            <Ionicons
              name={isSent ? 'checkmark-circle' : 'ellipse-outline'}
              size={20}
              color={isSent ? colors.successDark : colors.textHint}
            />
            <View style={styles.clientText}>
              <Text style={styles.clientName} numberOfLines={1}>{client.name}</Text>
              <Text style={styles.clientAddress} numberOfLines={1}>
                {isSent ? t('dayTools.broadcastSent') : client.phone}
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.rowBtn, (!text || running) && styles.btnDisabled]}
              onPress={() => { void sendTo(client); }}
              disabled={!text || running}
              accessibilityRole="button"
              accessibilityLabel={t('dayTools.broadcastSendTo', { name: client.name })}
            >
              <Text style={styles.rowBtnText}>
                {isSent ? t('dayTools.broadcastResend') : t('dayTools.broadcastSend')}
              </Text>
            </TouchableOpacity>
          </View>
        );
      })}
    </Sheet>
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
      maxHeight: Platform.OS === 'android' ? '100%' : '90%',
      maxWidth: isTablet ? undefined : 600,
      alignSelf: 'center',
      width: isTablet ? modalWidth : '100%',
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: s(16),
      borderBottomWidth: 1,
      borderBottomColor: colors.cardBorder,
    },
    headerTitle: { flex: 1, fontSize: s(20), fontWeight: '700', color: colors.textPrimary },
    closeBtn: {
      width: s(32),
      height: s(32),
      borderRadius: s(16),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    closeBtnText: { fontSize: s(18), color: colors.textMuted },
    body: { padding: s(16) },
    bottomSpace: { height: s(32) },
    subtitle: { fontSize: s(14), color: colors.textMuted, marginBottom: s(14) },
    dateField: { marginBottom: s(12) },
    fieldLabel: {
      fontSize: s(14),
      fontWeight: '600',
      color: colors.textMuted,
      marginBottom: s(6),
    },
    dateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: s(8),
      minHeight: s(48),
      backgroundColor: colors.primaryLighter,
      borderRadius: s(10),
      paddingHorizontal: s(12),
      paddingVertical: s(6),
      borderWidth: 1,
      borderColor: colors.primaryInactiveBorder,
    },
    dateText: { flex: 1, fontSize: s(16), fontWeight: '700', color: colors.primaryDark },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      marginTop: s(4),
    },
    switchText: { flex: 1 },
    switchTitle: { fontSize: s(15), fontWeight: '600', color: colors.textPrimary },
    hint: { fontSize: s(13), color: colors.textHint, marginTop: s(2) },
    warning: { fontSize: s(13), color: colors.danger, marginTop: s(6) },
    runningText: { fontSize: s(14), fontWeight: '600', color: colors.textPrimary, marginTop: s(12) },
    divider: { height: 1, backgroundColor: colors.sectionBackground, marginVertical: s(14) },
    countTitle: { fontSize: s(16), fontWeight: '700', color: colors.textPrimary },
    messageInput: {
      backgroundColor: colors.inputBackground,
      borderRadius: s(10),
      padding: s(12),
      fontSize: s(15),
      color: colors.textPrimary,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      textAlignVertical: 'top',
      minHeight: s(120),
    },
    primaryBtn: {
      flexDirection: 'row',
      gap: s(8),
      backgroundColor: colors.primary,
      minHeight: s(48),
      paddingHorizontal: s(14),
      borderRadius: s(10),
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: s(12),
      marginBottom: s(8),
    },
    whatsappBtn: {
      flexDirection: 'row',
      gap: s(8),
      backgroundColor: colors.successDark,
      minHeight: s(48),
      paddingHorizontal: s(14),
      borderRadius: s(10),
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: s(12),
      marginBottom: s(8),
    },
    primaryBtnText: { flexShrink: 1, color: colors.textWhite, fontWeight: '700', fontSize: s(15) },
    secondaryBtn: {
      flexDirection: 'row',
      gap: s(8),
      backgroundColor: colors.sectionBackground,
      minHeight: s(48),
      paddingHorizontal: s(14),
      borderRadius: s(10),
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.cardBorder,
      marginTop: s(12),
      marginBottom: s(8),
    },
    secondaryBtnText: { color: colors.textMuted, fontWeight: '700', fontSize: s(15) },
    btnDisabled: { opacity: 0.45 },
    clientRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(10),
      paddingVertical: s(8),
      borderBottomWidth: 1,
      borderBottomColor: colors.sectionBackground,
    },
    clientIndex: {
      width: s(24),
      fontSize: s(13),
      color: colors.textHint,
      textAlign: 'right',
    },
    clientText: { flex: 1 },
    clientName: { fontSize: s(15), fontWeight: '600', color: colors.textPrimary },
    clientAddress: { fontSize: s(13), color: colors.textMuted },
    rowBtn: {
      minHeight: s(36),
      paddingHorizontal: s(12),
      borderRadius: s(8),
      borderWidth: 1,
      borderColor: colors.successDark,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowBtnText: { fontSize: s(13), fontWeight: '700', color: colors.successDark },
  });
};
