import React, { useEffect, useRef, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  Alert,
  Platform,
  useWindowDimensions,
} from 'react-native';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import { Client, Transfer } from '../types';
import { getModalWidth } from '../utils/helpers';
import { openWhatsAppChat } from '../utils/whatsAppChat';
import {
  buildClientIdentityIndex,
  getRelatedRecordStableClientId,
  resolveClientForRelatedRecord,
  resolveClientForStableId,
} from '../utils/clientIdentity';
import { displayClientName, formatMoney, formatShortDateTime } from '../utils/format';
import { parseDate } from '../utils/helpers';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useValueWhileVisible } from '../hooks/useValueWhileVisible';

interface TransfersSheetProps {
  visible: boolean;
  transfers: Transfer[];
  // Para encontrar el teléfono del cliente (la transferencia no lo guarda).
  clients: Client[];
  // Deuda actual del cliente: para transferencias viejas que no guardaron el monto.
  getDebtTotal: (clientId: string) => number;
  // Tocar la tarjeta abre la ficha del cliente.
  onOpenClient: (client: Client) => void;
  onReview: (transfer: Transfer) => Promise<void>;
  onClose: () => void;
}

const OLD_DAYS = 7;
const UNDO_MS = 5000;

const daysSince = (value: unknown): number | null => {
  const date = parseDate(value as any);
  return date ? Math.floor((Date.now() - date.getTime()) / 86400000) : null;
};

const TransfersSheet: React.FC<TransfersSheetProps> = ({
  visible,
  transfers,
  clients: liveClients,
  getDebtTotal,
  onOpenClient,
  onReview,
  onClose,
}) => {
  const { t } = useTranslation();
  const { colors, isDark } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const { fontScale } = useLayout();
  const isTablet = windowWidth >= 600;
  const modalWidth = getModalWidth(windowWidth);
  const styles = useMemo(
    () => getStyles(colors, isTablet, modalWidth, fontScale),
    [colors, isTablet, modalWidth, fontScale],
  );
  // Revisadas que se están guardando: siguen ocultas hasta que Firestore las
  // borra. Son independientes entre sí, así que sin señal ninguna se pierde ni
  // bloquea el cierre de la ventana.
  const [committingIds, setCommittingIds] = useState<ReadonlySet<string>>(() => new Set());

  // «Revisada» se aplica a los 5 s: mientras tanto la tarjeta se oculta y abajo
  // aparece «Deshacer» (Jonathan, 24/10/2026; antes pedía confirmar cada una).
  const [pendingReview, setPendingReview] = useState<Transfer | null>(null);
  const pendingRef = useRef<{ transfer: Transfer; timer: ReturnType<typeof setTimeout> } | null>(null);

  const commitReview = async (transfer: Transfer) => {
    setCommittingIds((ids) => new Set(ids).add(transfer.id));
    try {
      await onReview(transfer);
    } catch {
      Alert.alert(t('error'), t('transfers.reviewError'));
    } finally {
      setCommittingIds((ids) => {
        const next = new Set(ids);
        next.delete(transfer.id);
        return next;
      });
    }
  };

  const flushPending = () => {
    const pending = pendingRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRef.current = null;
    setPendingReview(null);
    commitReview(pending.transfer);
  };

  const handleReview = (transfer: Transfer) => {
    flushPending();
    const timer = setTimeout(flushPending, UNDO_MS);
    pendingRef.current = { transfer, timer };
    setPendingReview(transfer);
  };

  const undoReview = () => {
    if (pendingRef.current) clearTimeout(pendingRef.current.timer);
    pendingRef.current = null;
    setPendingReview(null);
  };

  // Al cerrar (o desmontar) se aplica lo que estaba esperando el «Deshacer».
  useEffect(() => () => flushPending(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const requestClose = () => {
    flushPending();
    onClose();
  };

  // Cerrada no rehace el índice con cada cambio de clientes.
  const clients = useValueWhileVisible(liveClients, visible);
  const identityIndex = useMemo(() => buildClientIdentityIndex(clients), [clients]);
  const clientFor = (transfer: Transfer): Client | null => (
    resolveClientForStableId(getRelatedRecordStableClientId(transfer, identityIndex), identityIndex)
      || resolveClientForRelatedRecord(transfer, identityIndex)
      || null
  );

  // Las más viejas primero: son las que quedaron colgadas.
  const visibleTransfers = useMemo(() => transfers
    .filter((transfer) => transfer.id !== pendingReview?.id && !committingIds.has(transfer.id))
    .sort((a, b) => (parseDate(a.createdAt as any)?.getTime() || 0) - (parseDate(b.createdAt as any)?.getTime() || 0)),
  [transfers, pendingReview, committingIds]);

  // Abre el chat del cliente, por ejemplo para responder al comprobante (Jonathan, 24/10/2026).
  const openChat = (phone: string) => {
    openWhatsAppChat(phone, () => Alert.alert(t('error'), t('directory.errorWhatsApp')));
  };

  const renderTransfer = ({ item }: { item: Transfer }) => {
    const client = clientFor(item);
    const phone = client?.phone || '';
    const days = daysSince(item.createdAt);
    const isOld = days !== null && days > OLD_DAYS;
    const currentDebt = !item.amount && client ? getDebtTotal(client.id) : 0;
    return (
      <View style={styles.card}>
        <TouchableOpacity
          style={styles.cardContent}
          onPress={client ? () => { flushPending(); onOpenClient(client); } : undefined}
          disabled={!client}
          accessibilityRole="button"
        >
          <Text style={styles.clientName}>{displayClientName(item.clientName || '')}</Text>
          {item.amount ? (
            <Text style={styles.amount}>
              {formatMoney(item.amount)}{item.account ? ` · ${item.account}` : ''}
            </Text>
          ) : currentDebt > 0 ? (
            <Text style={styles.amountMuted}>{t('transfers.currentDebt', { amount: formatMoney(currentDebt) })}</Text>
          ) : null}
          {item.clientAddress ? (
            <Text style={styles.clientAddress}>{item.clientAddress}</Text>
          ) : null}
          <Text style={[styles.date, isOld && styles.dateOld]}>
            {formatShortDateTime(item.createdAt)}
            {days !== null ? ` · ${days === 0 ? t('transfers.today') : t('transfers.daysAgo', { count: days })}` : ''}
          </Text>
        </TouchableOpacity>
        <View style={styles.cardActions}>
          {phone ? (
            <TouchableOpacity
              onPress={() => openChat(phone)}
              style={styles.actionBtn}
              accessibilityRole="button"
              accessibilityLabel={t('debtsSheet.openChat')}
            >
              <Ionicons name="logo-whatsapp" size={Math.round(22 * fontScale)} color={colors.successText} />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={() => handleReview(item)}
            style={styles.reviewBtn}
            accessibilityRole="button"
          >
            <Ionicons name="checkmark" size={Math.round(18 * fontScale)} color={colors.textWhite} />
            <Text style={styles.reviewBtnText}>{t('transfers.reviewed')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <ModalOverlay visible={visible} onClose={requestClose} animationType="slide">
      <View style={styles.overlay}>
        <View style={styles.modal}>
          <SheetHeader
            title={t('transfers.title')}
            subtitle={t('transfers.pendingCount', { count: visibleTransfers.length })}
            onClose={requestClose}
          />

          <FlatList
            data={visibleTransfers}
            renderItem={renderTransfer}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            ListEmptyComponent={
              <View style={styles.empty}>
                <MaterialCommunityIcons name="bank-outline" size={40} color={colors.textHint} style={{ marginBottom: 8 }} />
                <Text style={styles.emptyText}>
                  {t('transfers.noTransfers')}
                </Text>
              </View>
            }
          />
          {pendingReview ? (
            <View style={styles.undoBar}>
              <Text style={styles.undoText} numberOfLines={1}>
                {t('transfers.markedReviewed', { name: displayClientName(pendingReview.clientName || '') })}
              </Text>
              <TouchableOpacity onPress={undoReview} accessibilityRole="button" style={styles.undoBtn}>
                <Text style={styles.undoBtnText}>{t('transfers.undo')}</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      </View>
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
    maxHeight: Platform.OS === 'android' ? '100%' : isTablet ? '85%' : '80%',
    maxWidth: isTablet ? undefined : 600,
    alignSelf: 'center' as const,
    width: isTablet ? modalWidth : ('100%' as const),
    overflow: 'hidden' as const,
  },
  list: { padding: s(12), paddingTop: s(4) },
  card: {
    backgroundColor: colors.card,
    borderRadius: s(16),
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: s(14),
    marginBottom: s(8),
    gap: s(12),
  },
  cardContent: { minHeight: s(44) },
  actionBtn: {
    width: s(46),
    height: s(46),
    borderRadius: s(12),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.successLighter,
  },
  reviewBtn: {
    flex: 1,
    height: s(46),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: s(6),
    borderRadius: s(12),
    backgroundColor: colors.primary,
  },
  clientName: {
    fontSize: s(16),
    fontWeight: '700',
    color: colors.textPrimary,
  },
  clientAddress: {
    fontSize: s(14),
    color: colors.textMuted,
    marginTop: s(2),
  },
  date: {
    fontSize: s(13),
    color: colors.textMuted,
    marginTop: s(4),
  },
  dateOld: {
    color: colors.dangerBright,
    fontWeight: '600',
  },
  amount: {
    fontSize: s(20),
    fontWeight: '700',
    color: colors.successText,
    marginTop: s(2),
  },
  amountMuted: {
    fontSize: s(14),
    color: colors.textSecondary,
    marginTop: s(2),
  },
  undoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: s(12),
    marginBottom: s(12),
    paddingHorizontal: s(14),
    paddingVertical: s(10),
    borderRadius: s(10),
    backgroundColor: colors.sectionBackground,
  },
  undoText: { flex: 1, fontSize: s(14), color: colors.textPrimary, marginRight: s(12) },
  undoBtn: { paddingHorizontal: s(8), minHeight: s(44), justifyContent: 'center' },
  undoBtnText: { fontSize: s(15), fontWeight: '700', color: colors.primary },
  cardActions: {
    flexDirection: 'row',
    gap: s(8),
    alignItems: 'center',
  },
  reviewBtnText: {
    color: colors.textWhite,
    fontWeight: '700',
    fontSize: s(15),
  },
  empty: {
    alignItems: 'center',
    paddingVertical: s(40),
  },
  emptyText: {
    fontSize: s(16),
    color: colors.textHint,
  },
  });
};

export default React.memo(TransfersSheet);
