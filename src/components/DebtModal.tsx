import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ScrollView,
  StyleSheet,
  Alert,
  Linking,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
  useWindowDimensions,
} from 'react-native';
import ModalOverlay from './ModalOverlay';
import { Client, CreditMovement, Debt } from '../types';
import { normalizePhone, getModalWidth, parseMoneyInput } from '../utils/helpers';
import {
  buildClientIdentityIndex,
  relatedRecordBelongsToClient,
} from '../utils/clientIdentity';
import { formatMoney, formatShortDate } from '../utils/format';
import { buildDebtTotalWhatsAppUrl } from '../utils/debtTotalMessage';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useValueWhileVisible } from '../hooks/useValueWhileVisible';
import { CreditAction, planCreditAction } from '../hooks/useCredits';
import { CreditPlan, creditBalance } from '../utils/creditMath';

interface DebtModalProps {
  visible: boolean;
  client: Client | null;
  debts: Debt[];
  // La lista completa permite resolver clientId legacy y customerId estable
  // entre varias agendas explícitamente vinculadas del mismo cliente.
  allClients?: Client[];
  debtTemplate?: string;
  reminderTemplate?: string;
  onClose: () => void;
  onAddDebt: (client: Client, amount: number) => Promise<void>;
  onMarkPaid: (debt: Debt) => Promise<void>;
  onMarkAllPaid: (clientId: string, debtIds: string[]) => Promise<void>;
  onEditDebt: (debtId: string, newAmount: number) => Promise<void>;
  // Saldo a favor: movimientos del reparto y la acción que los guarda.
  credits?: CreditMovement[];
  onApplyCredit?: (client: Client, action: CreditAction) => Promise<CreditPlan | null>;
}

const HISTORY_PREVIEW = 5;

const DebtModal: React.FC<DebtModalProps> = ({
  visible,
  client,
  debts,
  allClients,
  debtTemplate,
  reminderTemplate,
  onClose,
  onAddDebt,
  onMarkPaid,
  onMarkAllPaid,
  onEditDebt,
  credits,
  onApplyCredit,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const { fontScale } = useLayout();
  const isTablet = windowWidth >= 600;
  const modalWidth = getModalWidth(windowWidth);
  const styles = useMemo(
    () => getStyles(colors, isTablet, modalWidth, fontScale),
    [colors, isTablet, modalWidth, fontScale],
  );
  const [newAmount, setNewAmount] = useState('');
  const [editingDebt, setEditingDebt] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Pie: anotar deuda / descontar del saldo, o «dejó plata».
  const [depositMode, setDepositMode] = useState(false);
  const [editingCredit, setEditingCredit] = useState(false);
  const [creditEditAmount, setCreditEditAmount] = useState('');
  const [showAllHistory, setShowAllHistory] = useState(false);

  // The modal stays mounted with client=null between opens; reset the form
  // whenever the target client changes so an amount typed for client A can't
  // be submitted against client B with one tap.
  useEffect(() => {
    setNewAmount('');
    setEditingDebt(null);
    setEditAmount('');
    setDepositMode(false);
    setEditingCredit(false);
    setCreditEditAmount('');
    setShowAllHistory(false);
    savingRef.current = false;
  }, [client?.id]);

  // En Android la ventana se dibuja debajo del encabezado y
  // KeyboardAvoidingView hace la cuenta como si empezara arriba de todo: sin
  // este corrimiento, el pie queda detrás del teclado cuando el contenido crece.
  const overlayRef = useRef<View>(null);
  const [overlayTop, setOverlayTop] = useState(0);
  const measureOverlayTop = () => {
    if (Platform.OS !== 'android') return;
    overlayRef.current?.measureInWindow((_x, y) => {
      // measureInWindow no cuenta la barra de estado; el teclado sí.
      const top = y + (StatusBar.currentHeight || 0);
      if (Number.isFinite(top) && top >= 0) setOverlayTop((current) => (Math.abs(current - top) < 1 ? current : top));
    });
  };

  // Don't rebuild the identity index on every snapshot while closed.
  const visibleAllClients = useValueWhileVisible(allClients, visible);
  const identityClients = useMemo(
    () => visibleAllClients && visibleAllClients.length > 0 ? visibleAllClients : client ? [client] : [],
    [visibleAllClients, client],
  );
  const identityIndex = useMemo(
    () => buildClientIdentityIndex(identityClients),
    [identityClients],
  );

  if (!client) return null;

  const clientDebts = debts.filter(
    (debt) => relatedRecordBelongsToClient(debt, client, identityIndex),
  );
  const total = clientDebts.reduce((sum, d) => sum + (Number(d.amount) || 0), 0);

  const clientCredits = onApplyCredit
    ? (credits || []).filter((movement) => relatedRecordBelongsToClient(movement, client, identityIndex))
    : [];
  const credit = creditBalance(clientCredits);
  // Con saldo, lo que se le deja sale de ahí; sin saldo, es una deuda.
  const footerMode: 'debt' | 'use' | 'deposit' = !onApplyCredit
    ? 'debt'
    : depositMode ? 'deposit' : credit > 0 ? 'use' : 'debt';
  const typedAmount = parseMoneyInput(newAmount);
  const footerPlan = footerMode !== 'debt' && typedAmount > 0
    ? planCreditAction({ type: footerMode, amount: typedAmount }, clientCredits, clientDebts)
    : null;

  const footerPreview = (): string => {
    if (!footerPlan) return '';
    if (footerMode === 'use') {
      if (footerPlan.newDebtAmount > 0) {
        return t('credit.previewUseShort', {
          used: formatMoney(credit),
          debt: formatMoney(footerPlan.newDebtAmount),
        });
      }
      return footerPlan.balanceAfter > 0
        ? t('credit.previewUseLeft', { amount: formatMoney(footerPlan.balanceAfter) })
        : t('credit.previewUseAll');
    }
    const paid = total - footerPlan.debtAfter;
    if (!footerPlan.movement) {
      return footerPlan.debtAfter > 0
        ? t('credit.previewDepositDebtLeft', { debt: formatMoney(footerPlan.debtAfter) })
        : t('credit.previewDepositDebtPaid');
    }
    return paid > 0
      ? t('credit.previewDepositPaysDebt', {
        paid: formatMoney(paid),
        amount: formatMoney(footerPlan.balanceAfter),
      })
      : t('credit.previewDepositLeft', { amount: formatMoney(footerPlan.balanceAfter) });
  };

  const runCredit = async (action: CreditAction): Promise<boolean> => {
    if (!onApplyCredit || savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      return (await onApplyCredit(client, action)) !== null;
    } catch {
      Alert.alert(t('error'), t('debtsSheet.operationError'));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleSaveCreditEdit = async () => {
    const amount = parseMoneyInput(creditEditAmount);
    if (!Number.isFinite(amount) || amount < 0) return;
    if (await runCredit({ type: 'adjust', amount })) {
      setEditingCredit(false);
      setCreditEditAmount('');
    }
  };

  const describeMovement = (movement: CreditMovement): string => {
    const entered = formatMoney(movement.entered ?? Math.abs(movement.amount));
    if (movement.kind === 'deposit') {
      return movement.debtPaid
        ? t('credit.historyDepositDebt', { entered, debt: formatMoney(movement.debtPaid) })
        : t('credit.historyDeposit', { entered });
    }
    if (movement.kind === 'adjust') return t('credit.historyAdjust', { entered });
    if (movement.debtPaid) return t('credit.historySettle');
    return movement.debtAdded
      ? t('credit.historyUseDebt', { entered, debt: formatMoney(movement.debtAdded) })
      : t('credit.historyUse');
  };

  const handleAdd = async () => {
    const amount = parseMoneyInput(newAmount);
    if (!amount || amount <= 0 || savingRef.current) return;
    if (footerMode !== 'debt') {
      if (await runCredit({ type: footerMode, amount })) {
        setNewAmount('');
        setDepositMode(false);
        // El saldo y el historial aparecen arriba: sin teclado se ven enteros.
        Keyboard.dismiss();
      }
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await onAddDebt(client, amount);
      setNewAmount('');
    } catch {
      Alert.alert(t('error'), t('debtsSheet.operationError'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handlePaid = (debt: Debt) => {
    if (savingRef.current) return;
    Alert.alert(
      t('debtModal.confirmPayment'),
      t('debtModal.paidConfirm', { name: debt.clientName, amount: formatMoney(debt.amount) }),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('debtModal.paid'),
          onPress: async () => {
            if (savingRef.current) return;
            savingRef.current = true;
            setSaving(true);
            try {
              await onMarkPaid(debt);
            } catch {
              Alert.alert(t('error'), t('debtsSheet.operationError'));
            } finally {
              savingRef.current = false;
              setSaving(false);
            }
          },
        },
      ],
    );
  };

  const handleMarkAllPaid = () => {
    if (savingRef.current || clientDebts.length < 2) return;
    Alert.alert(
      t('debtsSheet.allPaidTitle'),
      t('debtsSheet.allPaidMsg', {
        name: client.name,
        count: clientDebts.length,
        total: formatMoney(total),
      }),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('debtsSheet.allPaid'),
          onPress: async () => {
            if (savingRef.current) return;
            savingRef.current = true;
            setSaving(true);
            try {
              await onMarkAllPaid(client.id, clientDebts.map((d) => d.id));
            } catch {
              Alert.alert(t('error'), t('debtsSheet.operationError'));
            } finally {
              savingRef.current = false;
              setSaving(false);
            }
          },
        },
      ],
    );
  };

  const handleSaveEdit = async (debtId: string) => {
    const amount = parseMoneyInput(editAmount);
    if (!amount || amount <= 0 || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await onEditDebt(debtId, amount);
      setEditingDebt(null);
      setEditAmount('');
    } catch {
      Alert.alert(t('error'), t('debtsSheet.operationError'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const sendDebtTotal = () => {
    const url = buildDebtTotalWhatsAppUrl(client.phone, total, debtTemplate);
    if (!url) return;
    Linking.openURL(url).catch(() => {
      Alert.alert(t('error'), t('directory.errorWhatsApp'));
    });
  };

  const sendDebtReminder = () => {
    if (!client.phone) return;
    const cleanPhone = normalizePhone(client.phone);
    const defaultMsg = 'Hola, buenas \nEste es un mensaje automatico para informarle que, segun nuestros registros, quedo pendiente un saldo por regularizar.\nCuando pueda, le agradecemos que nos indique en que fecha podriamos saldarlo. Si necesita nuevamente los datos de la cuenta, con gusto se los enviamos.\nMuchas gracias.';
    const msg = encodeURIComponent(reminderTemplate || defaultMsg);
    Linking.openURL(`whatsapp://send?phone=${cleanPhone}&text=${msg}`).catch(() => {
      Alert.alert(t('error'), t('directory.errorWhatsApp'));
    });
  };

  const requestClose = () => {
    if (!savingRef.current) onClose();
  };

  return (
    <ModalOverlay visible={visible} onClose={requestClose} animationType="slide">
      <View ref={overlayRef} onLayout={measureOverlayTop} style={styles.overlayHost} collapsable={false}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'android' ? overlayTop : 0}
        style={styles.overlay}
      >
        <View style={styles.modal}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerTitle}>
                {(client.name || '').toUpperCase()}
              </Text>
              {total > 0 && (
                <Text style={styles.totalText}>
                  {t('total')}: {formatMoney(total)}
                </Text>
              )}
              {credit > 0 && (
                <Text style={[styles.totalText, styles.creditTotalText]}>
                  {t('credit.balance')}: {formatMoney(credit)}
                </Text>
              )}
            </View>
            <TouchableOpacity onPress={requestClose} style={styles.closeBtn} disabled={saving}>
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* Saldo a favor y su historial */}
            {clientCredits.length > 0 && (
              <View style={styles.creditCard}>
                {editingCredit ? (
                  <View style={styles.editRow}>
                    <TextInput
                      style={styles.editInput}
                      value={creditEditAmount}
                      onChangeText={setCreditEditAmount}
                      keyboardType="numeric"
                      placeholder={t('credit.balance')}
                      placeholderTextColor={colors.textHint}
                      autoFocus
                    />
                    <TouchableOpacity
                      onPress={handleSaveCreditEdit}
                      style={[styles.saveEditBtn, saving && { opacity: 0.6 }]}
                      disabled={saving}
                    >
                      <Text style={styles.saveEditText}>OK</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setEditingCredit(false);
                        setCreditEditAmount('');
                      }}
                      style={styles.cancelEditBtn}
                    >
                      <Text style={styles.cancelEditText}>X</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.debtRow}>
                    <View>
                      <Text style={styles.creditLabel}>{t('credit.balance')}</Text>
                      <Text style={styles.creditAmount}>{formatMoney(credit)}</Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => {
                        setEditingCredit(true);
                        setCreditEditAmount(String(credit || ''));
                      }}
                      style={styles.debtActionBtn}
                      accessibilityRole="button"
                      accessibilityLabel={t('credit.edit')}
                    >
                      <Ionicons name="pencil" size={16} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                )}

                {credit > 0 && total > 0 && !editingCredit && (
                  <TouchableOpacity
                    onPress={() => runCredit({ type: 'settle' })}
                    style={[styles.settleBtn, saving && { opacity: 0.6 }]}
                    disabled={saving}
                  >
                    <Text style={styles.settleBtnText}>{t('credit.settle')}</Text>
                  </TouchableOpacity>
                )}

                <Text style={styles.historyTitle}>{t('credit.history')}</Text>
                {(showAllHistory ? clientCredits : clientCredits.slice(0, HISTORY_PREVIEW)).map((movement) => (
                  <View key={movement.id} style={styles.historyRow}>
                    <View style={styles.historyInfo}>
                      <Text style={styles.historyText}>{describeMovement(movement)}</Text>
                      <Text style={styles.debtDate}>{formatShortDate(movement.createdAt)}</Text>
                    </View>
                    <Text style={[styles.historyAmount, movement.amount < 0 && styles.historyAmountOut]}>
                      {movement.amount < 0 ? '−' : '+'}{formatMoney(Math.abs(movement.amount))}
                    </Text>
                  </View>
                ))}
                {clientCredits.length > HISTORY_PREVIEW && (
                  <TouchableOpacity onPress={() => setShowAllHistory((value) => !value)} style={styles.historyMoreBtn}>
                    <Text style={styles.historyMoreText}>
                      {showAllHistory
                        ? t('credit.historyLess')
                        : t('credit.historyMore', { count: clientCredits.length - HISTORY_PREVIEW })}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* Existing debts */}
            {clientDebts.length > 0 ? (
              clientDebts.map((debt) => (
                <View key={debt.id} style={styles.debtCard}>
                  {editingDebt === debt.id ? (
                    <View style={styles.editRow}>
                      <TextInput
                        style={styles.editInput}
                        value={editAmount}
                        onChangeText={setEditAmount}
                        keyboardType="numeric"
                        placeholder={t('amount')}
                        placeholderTextColor={colors.textHint}
                        autoFocus
                      />
                      <TouchableOpacity
                        onPress={() => handleSaveEdit(debt.id)}
                        style={[styles.saveEditBtn, saving && { opacity: 0.6 }]}
                        disabled={saving}
                      >
                        <Text style={styles.saveEditText}>OK</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          setEditingDebt(null);
                          setEditAmount('');
                        }}
                        style={styles.cancelEditBtn}
                      >
                        <Text style={styles.cancelEditText}>X</Text>
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={styles.debtRow}>
                      <View>
                        <Text style={styles.debtAmount}>
                          {formatMoney(debt.amount)}
                        </Text>
                        <Text style={styles.debtDate}>
                          {formatShortDate(debt.createdAt)}
                        </Text>
                      </View>
                      <View style={styles.debtActions}>
                        <TouchableOpacity
                          onPress={() => {
                            setEditingDebt(debt.id);
                            setEditAmount(String(debt.amount || ''));
                          }}
                          style={styles.debtActionBtn}
                        >
                          <Ionicons name="pencil" size={16} color={colors.textMuted} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => handlePaid(debt)}
                          style={[styles.debtActionBtn, styles.paidBtn, saving && { opacity: 0.6 }]}
                          disabled={saving}
                        >
                          <Text style={styles.paidBtnText}>{t('debtModal.paid')}</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}
                </View>
              ))
            ) : clientCredits.length > 0 ? null : (
              <View style={styles.emptyState}>
                <Ionicons name="cash-outline" size={40} color={colors.textHint} style={{ marginBottom: 8 }} />
                <Text style={styles.emptyText}>{t('debtModal.noDebts')}</Text>
              </View>
            )}

            {/* Pay all button - solo si hay más de 1 deuda */}
            {clientDebts.length > 1 && (
              <TouchableOpacity
                onPress={handleMarkAllPaid}
                style={[styles.payAllBtn, saving && { opacity: 0.5 }]}
                disabled={saving}
              >
                <Text style={styles.payAllBtnText}>
                  <Ionicons name="checkmark" size={14} /> {t('debtsSheet.payAll', { count: clientDebts.length })}
                </Text>
              </TouchableOpacity>
            )}

            {/* WhatsApp buttons */}
            {total > 0 && client.phone && (
              <View style={styles.whatsappSection}>
                <TouchableOpacity
                  onPress={sendDebtTotal}
                  style={styles.whatsappBtn}
                >
                  <Text style={styles.whatsappBtnText}>
                    <Ionicons name="chatbubble" size={16} /> {t('debtModal.sendTotal', { amount: formatMoney(total) })}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={sendDebtReminder}
                  style={[styles.whatsappBtn, styles.whatsappBtnSecondary]}
                >
                  <Text style={styles.whatsappBtnSecondaryText}>
                    <Ionicons name="chatbubble" size={16} /> {t('debtModal.sendReminder')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>

          {/* Add new debt */}
          <View style={styles.footer}>
            {onApplyCredit && (
              <View style={styles.modeRow}>
                <TouchableOpacity
                  onPress={() => setDepositMode(false)}
                  style={[styles.modeChip, !depositMode && styles.modeChipActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: !depositMode }}
                >
                  <Text style={[styles.modeChipText, !depositMode && styles.modeChipTextActive]}>
                    {credit > 0 ? t('credit.modeUse') : t('credit.modeDebt')}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setDepositMode(true)}
                  style={[styles.modeChip, depositMode && styles.modeChipActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: depositMode }}
                >
                  <Text style={[styles.modeChipText, depositMode && styles.modeChipTextActive]}>
                    {t('credit.modeDeposit')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            {/* Arriba del monto: debajo, el teclado de Android lo tapa. */}
            {footerPlan ? <Text style={styles.previewText}>{footerPreview()}</Text> : null}
            <View style={styles.addRow}>
              <Text style={styles.currencySign}>$</Text>
              <TextInput
                style={styles.amountInput}
                value={newAmount}
                onChangeText={setNewAmount}
                keyboardType="numeric"
                placeholder={t('amount')}
                placeholderTextColor={colors.textHint}
              />
              <TouchableOpacity
                onPress={handleAdd}
                style={[
                  styles.addBtn,
                  footerMode === 'deposit' && styles.addBtnDeposit,
                  footerMode === 'use' && styles.addBtnUse,
                  (!newAmount || saving) && styles.addBtnDisabled,
                ]}
                disabled={!newAmount || saving}
              >
                <Text style={styles.addBtnText}>
                  {footerMode === 'use' ? t('credit.use') : t('add')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
      </View>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, isTablet: boolean, modalWidth?: number, scale: number = 1) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
  overlayHost: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    paddingHorizontal: isTablet ? 24 : 16,
    paddingVertical: isTablet ? 24 : 0,
  },
  modal: {
    backgroundColor: colors.modalBackground,
    borderRadius: s(20),
    maxHeight: Platform.OS === 'android' ? '100%' : isTablet ? '90%' : '80%',
    maxWidth: isTablet ? undefined : 500,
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
  },
  totalText: {
    fontSize: s(22),
    fontWeight: '800',
    color: colors.danger,
    marginTop: s(4),
  },
  creditTotalText: {
    color: colors.successDark,
  },
  creditCard: {
    backgroundColor: colors.successLighter,
    borderRadius: s(12),
    padding: s(12),
    marginBottom: s(12),
    borderWidth: 1,
    borderColor: colors.successBorder,
  },
  creditLabel: {
    fontSize: s(13),
    fontWeight: '700',
    color: colors.successText,
  },
  creditAmount: {
    fontSize: s(22),
    fontWeight: '800',
    color: colors.successText,
  },
  settleBtn: {
    backgroundColor: colors.success,
    paddingVertical: s(10),
    borderRadius: s(10),
    alignItems: 'center',
    marginTop: s(10),
  },
  settleBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(15),
  },
  historyTitle: {
    fontSize: s(12),
    fontWeight: '700',
    color: colors.textMuted,
    textTransform: 'uppercase',
    marginTop: s(12),
    marginBottom: s(2),
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: s(8),
    paddingVertical: s(6),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.successBorder,
  },
  historyInfo: {
    flex: 1,
  },
  historyText: {
    fontSize: s(14),
    fontWeight: '600',
    color: colors.textPrimary,
  },
  historyAmount: {
    fontSize: s(15),
    fontWeight: '800',
    color: colors.successText,
  },
  historyAmountOut: {
    color: colors.textSecondary,
  },
  historyMoreBtn: {
    paddingTop: s(8),
    alignItems: 'center',
  },
  historyMoreText: {
    fontSize: s(14),
    fontWeight: '700',
    color: colors.primary,
  },
  modeRow: {
    flexDirection: 'row',
    gap: s(8),
    marginBottom: s(10),
  },
  modeChip: {
    flex: 1,
    minHeight: s(36),
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: s(10),
    backgroundColor: colors.sectionBackground,
    paddingHorizontal: s(8),
  },
  modeChipActive: {
    backgroundColor: colors.primaryLight,
  },
  modeChipText: {
    fontSize: s(14),
    fontWeight: '700',
    color: colors.textMuted,
  },
  modeChipTextActive: {
    color: colors.primaryText,
  },
  previewText: {
    fontSize: s(14),
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: s(8),
  },
  addBtnDeposit: {
    backgroundColor: colors.success,
  },
  addBtnUse: {
    backgroundColor: colors.primary,
  },
  closeBtn: {
    width: s(32),
    height: s(32),
    borderRadius: s(16),
    backgroundColor: colors.sectionBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeBtnText: {
    fontSize: s(18),
    color: colors.textMuted,
  },
  body: {
    padding: s(16),
  },
  debtCard: {
    backgroundColor: colors.dangerLight,
    borderRadius: s(12),
    padding: s(12),
    marginBottom: s(8),
    borderWidth: 1,
    borderColor: colors.dangerBorder,
  },
  debtRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  debtAmount: {
    fontSize: s(20),
    fontWeight: '800',
    color: colors.danger,
  },
  debtDate: {
    fontSize: s(13),
    color: colors.textHint,
    marginTop: s(2),
  },
  debtActions: {
    flexDirection: 'row',
    gap: s(8),
  },
  debtActionBtn: {
    padding: s(8),
    borderRadius: s(8),
  },
  paidBtn: {
    backgroundColor: colors.success,
    paddingHorizontal: s(12),
  },
  paidBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(15),
  },
  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(8),
  },
  editInput: {
    flex: 1,
    backgroundColor: colors.card,
    borderRadius: s(8),
    padding: s(10),
    fontSize: s(18),
    fontWeight: '700',
    color: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.textDisabled,
  },
  saveEditBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: s(14),
    paddingVertical: s(10),
    borderRadius: s(8),
  },
  saveEditText: {
    color: colors.textWhite,
    fontWeight: '700',
  },
  cancelEditBtn: {
    paddingHorizontal: s(10),
    paddingVertical: s(10),
  },
  cancelEditText: {
    color: colors.textMuted,
    fontWeight: '700',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: s(20),
  },
  emptyEmoji: {
    fontSize: s(40),
    marginBottom: s(8),
  },
  emptyText: {
    fontSize: s(16),
    color: colors.textHint,
  },
  payAllBtn: {
    backgroundColor: colors.success,
    paddingVertical: s(12),
    borderRadius: s(10),
    alignItems: 'center',
    marginTop: s(16),
  },
  payAllBtnText: {
    color: colors.textWhite,
    fontWeight: '800',
    fontSize: s(16),
  },
  whatsappSection: {
    marginTop: s(16),
    gap: s(8),
  },
  whatsappBtn: {
    backgroundColor: '#25D366',
    paddingVertical: s(12),
    borderRadius: s(10),
    alignItems: 'center',
  },
  whatsappBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(16),
  },
  whatsappBtnSecondary: {
    backgroundColor: colors.sectionBackground,
  },
  whatsappBtnSecondaryText: {
    color: colors.textSecondary,
    fontWeight: '700',
    fontSize: s(16),
  },
  footer: {
    padding: s(16),
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: s(8),
  },
  currencySign: {
    fontSize: s(22),
    fontWeight: '700',
    color: colors.textMuted,
  },
  amountInput: {
    flex: 1,
    backgroundColor: colors.inputBackground,
    borderRadius: s(10),
    padding: s(12),
    fontSize: s(18),
    fontWeight: '700',
    color: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.inputBorder,
  },
  addBtn: {
    backgroundColor: colors.danger,
    paddingHorizontal: s(20),
    paddingVertical: s(12),
    borderRadius: s(10),
  },
  addBtnDisabled: {
    opacity: 0.6,
  },
  addBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(16),
  },
  });
};

export default React.memo(DebtModal);
