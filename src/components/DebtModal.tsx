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
import SheetHeader from './SheetHeader';
import AmountEditRow from './AmountEditRow';
import { Client, CreditMovement, Debt } from '../types';
import { normalizePhone, getModalWidth, parseMoneyInput } from '../utils/helpers';
import {
  buildClientIdentityIndex,
  relatedRecordBelongsToClient,
} from '../utils/clientIdentity';
import { displayClientName, formatMoney, formatShortDate } from '../utils/format';
import { buildDebtTotalWhatsAppUrl } from '../utils/debtTotalMessage';
import { buildCreditTotalWhatsAppUrl } from '../utils/creditTotalMessage';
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
  const creditWhatsAppUrl = buildCreditTotalWhatsAppUrl(client.phone, credit, total);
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

  const sendCreditTotal = () => {
    if (!creditWhatsAppUrl) return;
    Linking.openURL(creditWhatsAppUrl).catch(() => {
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
          <SheetHeader
            title={displayClientName(client.name || '')}
            subtitle={t('debtModal.title')}
            onClose={requestClose}
            closeDisabled={saving}
          >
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
          </SheetHeader>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* Saldo a favor y su historial */}
            {clientCredits.length > 0 && (
              <View style={styles.creditCard}>
                {editingCredit ? (
                  <AmountEditRow
                    value={creditEditAmount}
                    onChangeText={setCreditEditAmount}
                    placeholder={t('credit.balance')}
                    onSave={handleSaveCreditEdit}
                    onCancel={() => {
                      setEditingCredit(false);
                      setCreditEditAmount('');
                    }}
                    saving={saving}
                  />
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
                      <Ionicons name="pencil" size={Math.round(18 * fontScale)} color={colors.textSecondary} />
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
                    <AmountEditRow
                      value={editAmount}
                      onChangeText={setEditAmount}
                      placeholder={t('amount')}
                      onSave={() => handleSaveEdit(debt.id)}
                      onCancel={() => {
                        setEditingDebt(null);
                        setEditAmount('');
                      }}
                      saving={saving}
                    />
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
                          accessibilityRole="button"
                          accessibilityLabel={t('debtsSheet.editDebt')}
                        >
                          <Ionicons name="pencil" size={Math.round(18 * fontScale)} color={colors.textSecondary} />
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
                  <Ionicons name="logo-whatsapp" size={Math.round(20 * fontScale)} color={colors.successText} />
                  <Text style={styles.whatsappBtnText}>
                    {t('debtModal.sendTotal', { amount: formatMoney(total) })}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={sendDebtReminder}
                  style={[styles.whatsappBtn, styles.whatsappBtnSecondary]}
                >
                  <Ionicons name="notifications-outline" size={Math.round(20 * fontScale)} color={colors.textSecondary} />
                  <Text style={styles.whatsappBtnSecondaryText}>
                    {t('debtModal.sendReminder')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            {creditWhatsAppUrl && (
              <View style={styles.whatsappSection}>
                <TouchableOpacity
                  onPress={sendCreditTotal}
                  style={styles.whatsappBtn}
                  accessibilityRole="button"
                >
                  <Ionicons name="logo-whatsapp" size={Math.round(20 * fontScale)} color={colors.successText} />
                  <Text style={styles.whatsappBtnText}>
                    {t('credit.sendTotal', { amount: formatMoney(credit) })}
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
    backgroundColor: colors.successDark,
    paddingVertical: s(13),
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
    fontSize: s(14),
    fontWeight: '700',
    color: colors.textMuted,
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
    padding: s(3),
    marginBottom: s(12),
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  modeChip: {
    flex: 1,
    minHeight: s(44),
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: s(10),
    paddingHorizontal: s(8),
  },
  modeChipActive: { backgroundColor: colors.primaryLight },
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
    backgroundColor: colors.successDark,
  },
  addBtnUse: {
    backgroundColor: colors.primary,
  },
  body: {
    paddingHorizontal: s(16),
    paddingBottom: s(12),
  },
  debtCard: {
    borderRadius: s(14),
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.card,
    padding: s(12),
    marginBottom: s(8),
  },
  debtActionBtn: {
    minWidth: s(44),
    height: s(44),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: s(12),
    backgroundColor: colors.sectionBackground,
  },
  paidBtn: { backgroundColor: colors.successDark, paddingHorizontal: s(16) },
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
    color: colors.textMuted,
    marginTop: s(2),
  },
  debtActions: {
    flexDirection: 'row',
    gap: s(8),
  },
  paidBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(15),
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: s(20),
  },
  emptyText: {
    fontSize: s(16),
    color: colors.textHint,
  },
  payAllBtn: {
    backgroundColor: colors.successDark,
    paddingVertical: s(14),
    borderRadius: s(12),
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: s(8),
    minHeight: s(48),
    paddingHorizontal: s(12),
    borderRadius: s(12),
    backgroundColor: colors.successLighter,
  },
  whatsappBtnText: {
    color: colors.successText,
    fontWeight: '700',
    fontSize: s(16),
    flexShrink: 1,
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
    borderRadius: s(12),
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
    minHeight: s(48),
    justifyContent: 'center',
    borderRadius: s(12),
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
