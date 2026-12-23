import React, { useRef, useState, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Keyboard,
  useWindowDimensions,
} from 'react-native';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import FormField from './FormField';
import ProductQuantityRow from './ProductQuantityRow';
import { ALL_DAYS, RecurringFrequency, getDayLabel } from '../constants/products';
import { useProducts } from '../stores/productCatalogStore';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useTranslation } from 'react-i18next';
import { getModalWidth } from '../utils/helpers';
import { useLayout } from '../hooks/useLayout';
import { useRevealFocusedInput } from '../hooks/useRevealFocusedInput';
import { FREE_CLIENT_LIMIT } from '../constants/subscription';
import { isClientLimitError } from '../services/clientCreation';
import ClientBillingInfoEditor from './ClientBillingInfoEditor';
import {
  ClientBillingInfo,
  isValidClientEmail,
  sanitizeClientBillingInfo,
} from '../utils/clientBillingInfo';

interface AddClientModalProps {
  visible: boolean;
  day?: string;
  onSave: (
    name: string,
    address: string,
    phone: string,
    day: string,
    products: Record<string, number>,
    notes: string,
    mapsLink: string,
    billing: ClientBillingInfo,
    freq: RecurringFrequency,
  ) => Promise<void>;
  onClose: () => void;
}

type Destination = 'day' | 'directory';

// Un pedido de una sola vez necesita fecha y va primero en la lista; ese
// flujo ya existe en "+ Visita" del Directorio, así que acá sólo se ofrecen
// las frecuencias recurrentes.
const RECURRING_FREQUENCIES: RecurringFrequency[] = ['weekly', 'biweekly', 'triweekly', 'monthly'];

const AddClientModal: React.FC<AddClientModalProps> = ({
  visible,
  day = '',
  onSave,
  onClose,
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
  const [phone, setPhone] = useState('');
  const [mapsLink, setMapsLink] = useState('');
  const [notes, setNotes] = useState('');
  const [billing, setBilling] = useState<ClientBillingInfo>(sanitizeClientBillingInfo(null));
  const [products, setProducts] = useState<Record<string, number>>({});
  const [destination, setDestination] = useState<Destination>(day ? 'day' : 'directory');
  const [selectedDay, setSelectedDay] = useState('');
  const [frequency, setFrequency] = useState<RecurringFrequency>('weekly');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [showMoreDetails, setShowMoreDetails] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const scrollToMoreRef = useRef(false);
  const { onScroll, onFocus } = useRevealFocusedInput(scrollRef, visible);
  const catalogProducts = useProducts();

  const isDirectoryMode = !day;

  const resetForm = () => {
    setName('');
    setAddress('');
    setPhone('');
    setMapsLink('');
    setNotes('');
    setBilling(sanitizeClientBillingInfo(null));
    setShowMoreDetails(false);
    setProducts({});
    setDestination(isDirectoryMode ? 'directory' : 'day');
    setSelectedDay('');
    setFrequency('weekly');
    savingRef.current = false;
    setSaving(false);
  };

  const handleClose = () => {
    if (savingRef.current) return;
    const leave = () => {
      resetForm();
      onClose();
    };
    const hasDraft = [name, address, phone, mapsLink, notes, billing.rut, billing.businessName, billing.email]
      .some((value) => !!value?.trim())
      || Object.values(products).some((quantity) => quantity > 0);
    if (!hasDraft) {
      leave();
      return;
    }
    Alert.alert(t('editModal.discardTitle'), t('addModal.discardMsg'), [
      { text: t('editModal.keepEditing'), style: 'cancel' },
      { text: t('editModal.discard'), style: 'destructive', onPress: leave },
    ]);
  };

  const adjustQty = (productId: string, delta: number) => {
    setProducts((prev) => ({
      ...prev,
      [productId]: Math.max(0, (prev[productId] || 0) + delta),
    }));
  };

  const handleSave = async () => {
    // A fast double-tap can fire twice before the disabled state re-renders,
    // creating the client twice in Firestore.
    if (savingRef.current) return;
    if (!name.trim()) {
      Alert.alert(t('error'), t('addModal.nameRequired'));
      return;
    }
    if (!isValidClientEmail(billing.email)) {
      setShowMoreDetails(true);
      Alert.alert(t('error'), t('clientBilling.invalidEmail'));
      return;
    }
    if (isDirectoryMode && destination === 'day' && !selectedDay) {
      Alert.alert(t('error'), t('addModal.dayRequired'));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      let targetDay = '';
      if (isDirectoryMode) {
        targetDay = destination === 'directory' ? '' : selectedDay;
      } else {
        targetDay = destination === 'directory' ? '' : day;
      }
      await onSave(
        name.trim(),
        address.trim(),
        phone.trim(),
        targetDay,
        products,
        notes.trim(),
        mapsLink.trim(),
        sanitizeClientBillingInfo(billing),
        frequency,
      );
      resetForm();
      onClose();
    } catch (e) {
      Alert.alert(
        isClientLimitError(e) ? t('home.limitReached') : t('error'),
        isClientLimitError(e)
          ? t('home.limitMessage', { limit: FREE_CLIENT_LIMIT })
          : t('addModal.saveError'),
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalOverlay visible={visible} onClose={handleClose} animationType="slide">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <View style={styles.modal}>
          <SheetHeader title={t('addModal.title')} onClose={handleClose} closeDisabled={saving} />

          <ScrollView
            ref={scrollRef}
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onScroll={onScroll}
            scrollEventThrottle={16}
            onContentSizeChange={() => {
              // Al desplegar "Más datos", mostrar los campos que aparecieron abajo.
              if (scrollToMoreRef.current) {
                scrollToMoreRef.current = false;
                scrollRef.current?.scrollToEnd({ animated: true });
              }
            }}
          >
            <View style={styles.fields}>
              <FormField
                label={t('addModal.name')}
                value={name}
                onChangeText={setName}
                placeholder={t('addModal.namePlaceholder')}
                autoCapitalize="words"
              />
              <FormField
                label={t('addModal.address')}
                value={address}
                onChangeText={setAddress}
                placeholder={t('addModal.addressPlaceholder')}
              />
              <FormField
                label={t('addModal.phone')}
                value={phone}
                onChangeText={setPhone}
                placeholder={t('addModal.phonePlaceholder')}
                keyboardType="phone-pad"
              />
            </View>

            {/* Destination toggle */}
            <Text style={[styles.sectionTitle, styles.sectionSpaced]}>{t('addModal.destination')}</Text>
            {isDirectoryMode ? (
              <>
                <View style={styles.destRow}>
                  <TouchableOpacity
                    style={[styles.destChip, destination === 'directory' && styles.destChipSelected]}
                    onPress={() => { setDestination('directory'); setSelectedDay(''); }}
                  >
                    <Text style={[styles.destChipText, destination === 'directory' && styles.destChipTextSelected]}>
                      {t('addModal.directoryOnly')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.destChip, destination === 'day' && styles.destChipSelected]}
                    onPress={() => setDestination('day')}
                  >
                    <Text style={[styles.destChipText, destination === 'day' && styles.destChipTextSelected]}>
                      {t('addModal.scheduleToDay')}
                    </Text>
                  </TouchableOpacity>
                </View>
                {destination === 'day' && (
                  <View style={[styles.dayChipsRow, styles.dayChipsSpaced]}>
                    {ALL_DAYS.map((d) => (
                      <TouchableOpacity
                        key={d}
                        style={[styles.dayChip, selectedDay === d && styles.dayChipSelected]}
                        onPress={() => setSelectedDay(d)}
                      >
                        <Text style={[styles.dayChipText, selectedDay === d && styles.dayChipTextSelected]}>
                          {getDayLabel(d).slice(0, 3)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </>
            ) : (
              <View style={styles.destRow}>
                <TouchableOpacity
                  style={[styles.destChip, destination === 'day' && styles.destChipSelected]}
                  onPress={() => setDestination('day')}
                >
                  <Text style={[styles.destChipText, destination === 'day' && styles.destChipTextSelected]}>
                    {getDayLabel(day)}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.destChip, destination === 'directory' && styles.destChipSelected]}
                  onPress={() => setDestination('directory')}
                >
                  <Text style={[styles.destChipText, destination === 'directory' && styles.destChipTextSelected]}>
                    {t('addModal.directoryOnly')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Frequency: agendar a un día es siempre recurrente, que se vea. */}
            {destination === 'day' ? (
              <>
                <Text style={[styles.sectionTitle, styles.sectionSpaced]}>{t('addModal.frequency')}</Text>
                <View style={styles.dayChipsRow}>
                  {RECURRING_FREQUENCIES.map((f) => (
                    <TouchableOpacity
                      key={f}
                      style={[styles.dayChip, frequency === f && styles.dayChipSelected]}
                      onPress={() => setFrequency(f)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: frequency === f }}
                    >
                      <Text style={[styles.dayChipText, frequency === f && styles.dayChipTextSelected]}>
                        {t(`freq.${f}`)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.hintText}>{t('addModal.frequencyHint')}</Text>
              </>
            ) : (
              <Text style={styles.hintText}>{t('addModal.directoryHint')}</Text>
            )}

            {/* Products */}
            <Text style={[styles.sectionTitle, styles.sectionSpaced]}>{t('addModal.products')}</Text>
            {catalogProducts.map((p) => (
              <ProductQuantityRow
                key={p.id}
                icon={p.emoji}
                label={p.label}
                quantity={products[p.id] || 0}
                onAdjust={(delta) => adjustQty(p.id, delta)}
              />
            ))}

            <View style={styles.notes}>
              <FormField
                label={t('addModal.notes')}
                value={notes}
                onChangeText={setNotes}
                placeholder={t('addModal.notesPlaceholder')}
                onFocus={onFocus}
                multiline
              />
            </View>

            {/* Datos que se usan poco: plegados para que Productos quede a mano. */}
            <TouchableOpacity
              style={styles.moreToggle}
              onPress={() => {
                scrollToMoreRef.current = !showMoreDetails;
                setShowMoreDetails((v) => !v);
              }}
              accessibilityRole="button"
              accessibilityState={{ expanded: showMoreDetails }}
            >
              <Ionicons
                name="options-outline"
                size={Math.round(22 * fontScale)}
                color={colors.primary}
              />
              <View style={{ flex: 1 }}>
                <Text style={styles.moreToggleTitle}>{t('addModal.moreDetails')}</Text>
                {!showMoreDetails && (
                  <Text style={styles.moreToggleHint}>{t('addModal.moreDetailsHint')}</Text>
                )}
              </View>
              <Ionicons
                name={showMoreDetails ? 'chevron-up' : 'chevron-down'}
                size={Math.round(18 * fontScale)}
                color={colors.textHint}
              />
            </TouchableOpacity>
            {showMoreDetails && (
              <View style={styles.moreBody}>
                <FormField
                  label={t('addModal.mapsUrl')}
                  value={mapsLink}
                  onChangeText={setMapsLink}
                  placeholder="https://maps.app.goo.gl/..."
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text style={styles.hintText}>{t('addModal.mapsHelp')}</Text>

                {/* Billing (optional) */}
                <Text style={[styles.sectionTitle, styles.sectionSpaced]}>{t('clientBilling.title')}</Text>
                <ClientBillingInfoEditor value={billing} onChange={setBilling} />
              </View>
            )}
          </ScrollView>

          {/* Save button */}
          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.saveBtn, saving && styles.saveBtnDisabled]}
              onPress={handleSave}
              disabled={saving}
            >
              <Text style={styles.saveBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {saving
                  ? t('addModal.saving')
                  : destination === 'directory'
                    ? t('addModal.saveToDirectory')
                    : isDirectoryMode
                      ? (selectedDay
                        ? t('addModal.scheduleIn', { day: getDayLabel(selectedDay), every: t(`addModal.every.${frequency}`) })
                        : t('addModal.selectDay'))
                      : t('addModal.addTo', { day: getDayLabel(day), every: t(`addModal.every.${frequency}`) })}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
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
    alignSelf: 'center' as const,
    width: isTablet ? modalWidth : ('100%' as const),
    overflow: 'hidden' as const,
  },
  body: {
    paddingHorizontal: s(16),
  },
  bodyContent: { paddingBottom: s(20) },
  fields: { gap: s(14), paddingTop: s(4) },
  notes: { marginTop: s(18) },
  sectionTitle: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary, marginBottom: s(6) },
  sectionSpaced: { marginTop: s(20) },
  destRow: {
    flexDirection: 'row',
    padding: s(3),
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  destChip: {
    flex: 1,
    minHeight: s(44),
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: s(8),
    borderRadius: s(10),
  },
  destChipSelected: { backgroundColor: colors.primary },
  destChipText: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary },
  destChipTextSelected: { color: colors.textWhite, fontWeight: '700' },
  dayChip: {
    minHeight: s(44),
    justifyContent: 'center',
    paddingHorizontal: s(14),
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  moreToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(12),
    minHeight: s(56),
    marginTop: s(18),
    paddingVertical: s(10),
    paddingHorizontal: s(14),
    borderRadius: s(12),
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  dayChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: s(8),
  },
  dayChipSelected: {
    backgroundColor: colors.primary,
  },
  dayChipText: {
    fontSize: s(15),
    fontWeight: '600',
    color: colors.textSecondary,
  },
  dayChipTextSelected: {
    color: colors.textWhite,
  },
  dayChipsSpaced: { marginTop: s(10) },
  moreToggleTitle: {
    fontSize: s(15),
    fontWeight: '700',
    color: colors.textSecondary,
  },
  moreToggleHint: {
    fontSize: s(12),
    color: colors.textMuted,
    marginTop: s(2),
  },
  moreBody: {
    marginTop: s(14),
  },
  hintText: {
    fontSize: s(13),
    lineHeight: s(18),
    color: colors.textMuted,
    marginTop: s(8),
  },
  footer: {
    padding: s(16),
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    paddingVertical: s(14),
    paddingHorizontal: s(12),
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

export default React.memo(AddClientModal);
