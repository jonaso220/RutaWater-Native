import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  ScrollView,
  Keyboard,
  TouchableWithoutFeedback,
  useWindowDimensions,
} from 'react-native';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import FormField from './FormField';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { getModalWidth, getNextVisitDate, toLocalDateString } from '../utils/helpers';
import { useLayout } from '../hooks/useLayout';
import { Client } from '../types';
import { Frequency, getFreqLabel } from '../constants/products';

type NoteFrequency = Exclude<Frequency, 'on_demand'>;

const NOTE_FREQUENCIES: NoteFrequency[] = ['once', 'weekly', 'biweekly', 'triweekly', 'monthly'];

interface NoteModalProps {
  visible: boolean;
  note?: Client | null;
  onSave: (notes: string, date: string, freq: NoteFrequency) => boolean | void | Promise<boolean | void>;
  onClose: () => void;
}

const NoteModal: React.FC<NoteModalProps> = ({ visible, note, onSave, onClose }) => {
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

  const [notes, setNotes] = useState('');
  const [pickerDate, setPickerDate] = useState(new Date());
  const [date, setDate] = useState(toLocalDateString(new Date()));
  const [freq, setFreq] = useState<NoteFrequency>('once');
  const [showPicker, setShowPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    const nextDate = note ? getNextVisitDate(note, note.visitDay) : null;
    const initialDate = note?.specificDate || (nextDate ? toLocalDateString(nextDate) : toLocalDateString(new Date()));
    const parsedDate = new Date(initialDate + 'T12:00:00');
    setNotes(note?.notes || '');
    setDate(initialDate);
    setPickerDate(isNaN(parsedDate.getTime()) ? new Date() : parsedDate);
    setFreq(note?.freq && note.freq !== 'on_demand' ? note.freq : 'once');
    setShowPicker(false);
    setSaving(false);
    savingRef.current = false;
  }, [visible, note?.id, note?.notes, note?.specificDate, note?.freq, note?.visitDay]);

  const handleClose = () => {
    if (savingRef.current) return;
    setNotes('');
    setPickerDate(new Date());
    setDate(toLocalDateString(new Date()));
    setFreq('once');
    setSaving(false);
    onClose();
  };

  const requestClose = () => {
    if (savingRef.current) return;
    if (notes.trim() === (note?.notes || '').trim()) {
      handleClose();
      return;
    }
    Alert.alert(t('editModal.discardTitle'), t('editModal.discardMsg'), [
      { text: t('editModal.keepEditing'), style: 'cancel' },
      { text: t('editModal.discard'), style: 'destructive', onPress: handleClose },
    ]);
  };

  const onDateChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    // Se cierra al elegir la fecha; en Android, también al cancelar.
    setShowPicker(false);
    if (event.type === 'dismissed') return;
    if (selectedDate) {
      setPickerDate(selectedDate);
      const yyyy = selectedDate.getFullYear();
      const mm = String(selectedDate.getMonth() + 1).padStart(2, '0');
      const dd = String(selectedDate.getDate()).padStart(2, '0');
      setDate(`${yyyy}-${mm}-${dd}`);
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
    if (!notes.trim()) {
      Alert.alert(t('error'), t('noteModal.noteRequired'));
      return;
    }
    if (!date) {
      Alert.alert(t('error'), t('noteModal.dateRequired'));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    let savedSuccessfully = false;
    try {
      const saved = await onSave(notes.trim(), date, freq);
      if (saved === false) {
        Alert.alert(t('error'), t('noteModal.saveError'));
        return;
      }
      savedSuccessfully = true;
    } catch {
      Alert.alert(t('error'), t('noteModal.saveError'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    if (savedSuccessfully) handleClose();
  };

  return (
    <ModalOverlay visible={visible} onClose={requestClose} animationType="slide">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
          <View style={styles.modal}>
            <SheetHeader
              title={note ? t('noteModal.editTitle') : t('noteModal.title')}
              onClose={requestClose}
              closeDisabled={saving}
            />

            <ScrollView
              style={styles.scrollBody}
              contentContainerStyle={styles.bodyContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <FormField
                label={t('noteModal.noteLabel')}
                value={notes}
                onChangeText={setNotes}
                placeholder={t('noteModal.notePlaceholder')}
                multiline
                blurOnSubmit
                returnKeyType="done"
                onSubmitEditing={Keyboard.dismiss}
              />

              <Text style={[styles.label, styles.labelSpaced]}>
                {t('noteModal.frequencyLabel')}
              </Text>
              <View style={styles.freqGrid}>
                {NOTE_FREQUENCIES.map((key) => (
                  <TouchableOpacity
                    key={key}
                    onPress={() => setFreq(key)}
                    style={[styles.freqChip, freq === key && styles.freqChipSelected]}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: freq === key }}
                  >
                    <Text style={[styles.freqChipText, freq === key && styles.freqChipTextSelected]}>
                      {getFreqLabel(key)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={[styles.label, styles.labelSpaced]}>
                {freq === 'once' ? t('noteModal.dateLabel') : t('noteModal.startDateLabel')}
              </Text>
              <TouchableOpacity
                style={styles.dateRow}
                onPress={() => {
                  Keyboard.dismiss();
                  setShowPicker((open) => Platform.OS === 'android' || !open);
                }}
                activeOpacity={0.6}
                accessibilityRole="button"
                accessibilityState={{ expanded: showPicker }}
                accessibilityHint={t('noteModal.tapToChange')}
              >
                <Ionicons name="calendar-outline" size={Math.round(20 * fontScale)} color={colors.primary} />
                <Text style={styles.dateText}>
                  {date ? formatDisplayDate(date) : t('noteModal.selectDate')}
                </Text>
                <Ionicons
                  name={showPicker ? 'chevron-up' : 'chevron-down'}
                  size={Math.round(18 * fontScale)}
                  color={colors.textHint}
                />
              </TouchableOpacity>
              {showPicker && (Platform.OS === 'ios' ? (
                <View style={styles.datePickerWrapper}>
                  <DateTimePicker
                    value={pickerDate}
                    mode="date"
                    display="inline"
                    onChange={onDateChange}
                    minimumDate={new Date()}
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
                  minimumDate={new Date()}
                />
              ))}
            </ScrollView>

            <View style={styles.footer}>
              <TouchableOpacity
                style={[styles.saveBtn, saving && styles.saveBtnDisabled]}
                onPress={handleSave}
                disabled={saving}
              >
                <Text style={styles.saveBtnText}>
                  {note ? t('noteModal.saveNote') : t('noteModal.addNote')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView>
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
    paddingHorizontal: isTablet ? 24 : 8,
    paddingVertical: isTablet ? 24 : 0,
  },
  modal: {
    backgroundColor: colors.card,
    borderTopLeftRadius: s(20),
    borderTopRightRadius: s(20),
    borderBottomLeftRadius: isTablet ? s(20) : 0,
    borderBottomRightRadius: isTablet ? s(20) : 0,
    maxHeight: Platform.OS === 'android' ? '100%' : isTablet ? '90%' : '92%',
    maxWidth: isTablet ? undefined : 600,
    alignSelf: 'center' as const,
    width: isTablet ? modalWidth : ('100%' as const),
    overflow: 'hidden' as const,
  },
  scrollBody: {
    flexGrow: 0,
  },
  bodyContent: {
    padding: s(16),
    paddingTop: s(4),
  },
  label: {
    fontSize: s(15),
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: s(6),
  },
  labelSpaced: { marginTop: s(18) },
  freqChip: {
    minHeight: s(44),
    justifyContent: 'center',
    paddingHorizontal: s(14),
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  freqChipSelected: { backgroundColor: colors.primary },
  freqChipText: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary },
  freqChipTextSelected: { color: colors.textWhite, fontWeight: '700' },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(10),
    minHeight: s(48),
    paddingHorizontal: s(14),
    borderRadius: s(12),
    borderWidth: 1,
    borderColor: colors.inputBorder,
    backgroundColor: colors.inputBackground,
  },
  dateText: { flex: 1, fontSize: s(17), fontWeight: '600', color: colors.textPrimary },
  freqGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: s(8),
  },
  datePicker: {
    height: 350,
  },
  datePickerWrapper: {
    alignSelf: 'center' as const,
    width: 330,
    overflow: 'hidden' as const,
  },
  footer: {
    padding: s(16),
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    paddingVertical: s(14),
    borderRadius: s(12),
    alignItems: 'center',
  },
  saveBtnDisabled: {
    opacity: 0.6,
  },
  saveBtnText: {
    color: colors.textWhite,
    fontSize: s(18),
    fontWeight: '700',
  },
  });
};

export default React.memo(NoteModal);
