import React, { useState, useMemo, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Linking, Pressable, ScrollView, Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { Client, ClientAddressType } from '../types';
import { useAllProducts } from '../stores/productCatalogStore';
import { normalizePhone } from '../utils/helpers';
import { formatMoney, formatShortDate } from '../utils/format';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { shareStyles } from '../utils/sharedStyles';
import PromptModal from './PromptModal';
import ModalOverlay from './ModalOverlay';
import ClientDetailsModal from './ClientDetailsModal';
import HousePhotoButton from './HousePhotoButton';
import { ProductIcon } from './ProductIcon';
import { getDayLabel, getFreqLabel } from '../constants/products';
import { WIDE_CONTENT_MAX_WIDTH } from '../constants/layout';
import {
  buildWhatsAppMessageUrl,
  resolveClientCardWhatsAppMessage,
} from '../utils/whatsAppTemplates';
import { normalizeGoogleMapsLink } from '../utils/googleMapsLink';
import {
  clientAtDayLocation,
  getClientAddresses,
  getClientLocationForDay,
} from '../utils/clientAddresses';
import { getClientProductsForDay, isClientStarredOnDay } from '../utils/clientDays';
import { startEnCaminoLink } from '../services/liveTracking';
import { withTrackingLink } from '../utils/liveTracking';
import { useContentRail } from '../stores/contentRailStore';
import { splitNoteLinks } from '../utils/noteLinks';
import NoteLinkChips, { useNoteLinkActions } from './NoteLinkChips';

const ADDRESS_TYPE_ICONS: Record<ClientAddressType, string> = {
  home: 'home-outline',
  work: 'briefcase-outline',
  other: 'location-outline',
};

const HEADER_HIT_SLOP = { top: 4, bottom: 4, left: 3, right: 3 };
const BADGE_HIT_SLOP = { top: 6, bottom: 6, left: 3, right: 3 };

const formatClientName = (name: string) => name
  .trim()
  .toLocaleLowerCase()
  .replace(/(^|[\s'-])\S/g, (letter) => letter.toLocaleUpperCase());

// Los enlaces de la nota se abren al tocarlos y se copian al mantenerlos
// apretados; el resto del texto deja pasar el toque a la fila (que abre el
// editor de la nota).
const parseTextWithLinks = (
  text: string,
  linkColor: string,
  onOpen: (url: string) => void,
  onCopy: (url: string) => void,
) =>
  splitNoteLinks(text).map((segment, i) => {
    const { url } = segment;
    if (!url) return segment.text;
    return (
      <Text
        key={i}
        style={{ color: linkColor, textDecorationLine: 'underline' }}
        accessibilityRole="link"
        onPress={() => onOpen(url)}
        onLongPress={() => onCopy(url)}
      >
        {segment.text}
      </Text>
    );
  });

interface ClientCardProps {
  client: Client;
  index: number;
  isAdmin: boolean;
  hasDebt?: boolean;
  // Saldo a favor del cliente; 0 o nada si no tiene.
  creditTotal?: number;
  hasPendingTransfer?: boolean;
  hasRelationships?: boolean;
  enCaminoMessage?: string;
  tomorrowVisitMessage?: string;
  isTomorrowVisit?: boolean;
  onMarkDone: () => void;
  // Completes the visit like Listo, recorded as «no delivery».
  onMarkNotNeeded?: () => void;
  onEdit: () => void;
  onEditProducts?: () => void;
  onEditNotes?: () => void;
  onDelete: () => void;
  onDebt?: () => void;
  onToggleStar?: () => void;
  onTransfer?: () => void;
  onAlarm?: () => void;
  onRelationships?: () => void;
  onChangePosition?: (newPosition: number) => void;
  // Día de la lista en la que está la tarjeta: define qué ubicación muestra.
  visitDay?: string;
  // Elige cuál de las ubicaciones guardadas se usa ese día.
  onChangeDayAddress?: (addressId: string) => void;
  fontScale?: number;
  wideLayout?: boolean;
}

const ClientCard: React.FC<ClientCardProps> = ({
  client,
  index,
  isAdmin,
  hasDebt,
  creditTotal = 0,
  hasPendingTransfer,
  hasRelationships,
  onMarkDone,
  onMarkNotNeeded,
  onEdit,
  onEditProducts,
  onEditNotes,
  onDelete,
  onDebt,
  onToggleStar,
  onTransfer,
  onAlarm,
  onRelationships,
  onChangePosition,
  visitDay,
  onChangeDayAddress,
  enCaminoMessage,
  tomorrowVisitMessage,
  isTomorrowVisit = false,
  fontScale = 1,
  wideLayout = false,
}) => {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const contentRail = useContentRail();
  const { open: openNoteLink, copy: copyNoteLink } = useNoteLinkActions();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = getSharedStyles(colors, fontScale);
  const [showPositionPrompt, setShowPositionPrompt] = useState(false);
  // Mounted on first use (then kept for its close animation) so hundreds of
  // cards don't each carry a hidden native modal.
  const [positionPromptMounted, setPositionPromptMounted] = useState(false);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  // Igual que el prompt de posición: se monta al primer uso.
  const [showDetails, setShowDetails] = useState(false);
  const [detailsMounted, setDetailsMounted] = useState(false);
  const [showAddressPicker, setShowAddressPicker] = useState(false);
  const [addressPickerMounted, setAddressPickerMounted] = useState(false);
  const allProducts = useAllProducts();
  // Un cliente puede recibir en lugares distintos según el día (casa/trabajo).
  const savedAddresses = useMemo(() => getClientAddresses(client), [client]);
  const dayLocation = useMemo(() => getClientLocationForDay(client, visitDay), [client, visitDay]);
  const canPickAddress = !!onChangeDayAddress && !!visitDay && savedAddresses.length > 1;
  // En español y portugués los días van en minúscula dentro de una frase.
  const dayLabel = visitDay
    ? (i18n.language?.startsWith('en') ? getDayLabel(visitDay) : getDayLabel(visitDay).toLocaleLowerCase())
    : '';
  const openAddressPicker = () => {
    setAddressPickerMounted(true);
    setShowAddressPicker(true);
  };
  const relationshipCount = Object.keys(client.relationships || {}).length;

  // Con varios días de visita, cada tarjeta lleva sus productos y su estrella.
  const dayProducts = useMemo(() => getClientProductsForDay(client, visitDay), [client, visitDay]);
  const starred = isClientStarredOnDay(client, visitDay);
  const productList = React.useMemo(() => {
    return Object.keys(dayProducts)
      .filter((k) => parseInt(String(dayProducts[k] || 0), 10) > 0)
      .map((k) => {
        const p = allProducts.find((prod) => prod.id === k);
        return {
          id: k,
          qty: parseInt(String(dayProducts[k]), 10),
          emoji: p?.emoji || '📦',
          short: p?.short || k,
        };
      });
  }, [dayProducts, allProducts]);

  const hasActiveBadges = (!!onDebt && (!!hasDebt || creditTotal > 0))
    || (!!hasPendingTransfer && !!onTransfer)
    || (!!client.alarm && !!onAlarm)
    || (!!hasRelationships && !!onRelationships);

  const handleOrderTap = () => {
    if (!onChangePosition) return;
    setPositionPromptMounted(true);
    setShowPositionPrompt(true);
  };

  const sendingRef = useRef(false);
  const sendContextualWhatsAppMessage = async () => {
    if (!client.phone || sendingRef.current) return;
    sendingRef.current = true;
    try {
      const cleanPhone = normalizePhone(client.phone);
      let message = resolveClientCardWhatsAppMessage(
        isTomorrowVisit,
        enCaminoMessage,
        tomorrowVisitMessage,
      );
      // «En camino» suma un link para ver el camión en vivo 20 minutos.
      if (!isTomorrowVisit) {
        const url = await startEnCaminoLink();
        message = withTrackingLink(message, url, t('clientCard.trackingLinkLine', { url }));
      }
      await Linking.openURL(buildWhatsAppMessageUrl(cleanPhone, message)).catch(() => {
        Alert.alert(t('error'), t('directory.errorWhatsApp'));
      });
    } finally {
      sendingRef.current = false;
    }
  };

  const openWhatsAppCamera = () => {
    if (!client.phone) return;
    const cleanPhone = normalizePhone(client.phone);
    Linking.openURL(`whatsapp://send?phone=${cleanPhone}`).catch(() => {
      Alert.alert(t('error'), t('directory.errorWhatsApp'));
    });
  };

  const callClient = () => {
    if (!client.phone) return;
    Linking.openURL(`tel:${client.phone}`).catch(() => {
      Alert.alert(t('error'), t('directory.errorCall'));
    });
  };

  const openMaps = () => {
    if (dayLocation.lat && dayLocation.lng) {
      Linking.openURL(
        `https://www.google.com/maps/dir/?api=1&destination=${dayLocation.lat},${dayLocation.lng}`,
      ).catch(() => {
        Alert.alert(t('error'), t('directory.errorMaps'));
      });
    } else if (dayLocation.mapsLink) {
      const mapsLink = normalizeGoogleMapsLink(dayLocation.mapsLink);
      if (!mapsLink) {
        Alert.alert(t('error'), t('directory.errorMapsLink'));
        return;
      }
      Linking.openURL(mapsLink).catch(() => {
        Alert.alert(t('error'), t('directory.errorMapsLink'));
      });
    }
  };

  const hasLocation = !!(dayLocation.lat && dayLocation.lng) || !!normalizeGoogleMapsLink(dayLocation.mapsLink);

  const runMenuAction = (action?: () => void) => {
    setShowActionsMenu(false);
    action?.();
  };

  // Se arma recién al abrirlo, no en cada dibujo de cada tarjeta.
  const renderActionsMenu = () => (
    <ModalOverlay
      visible={showActionsMenu}
      onClose={() => setShowActionsMenu(false)}
      animationType="fade"
      escapeParent
    >
      <View style={styles.menuOverlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => setShowActionsMenu(false)}
          accessibilityRole="button"
          accessibilityLabel={t('close')}
        />
        <View style={styles.menuSheet}>
          <View style={styles.menuHeader}>
            <View style={styles.menuHeaderText}>
              <Text style={styles.menuTitle}>{formatClientName(client.name || '')}</Text>
              <Text style={styles.menuSubtitle}>{t('clientCard.moreActions')}</Text>
            </View>
            <TouchableOpacity
              style={styles.menuCloseButton}
              onPress={() => setShowActionsMenu(false)}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={s(20)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.menuScroll} contentContainerStyle={styles.menuItems}>
            {onDebt && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(onDebt)}
                accessibilityRole="button"
                accessibilityLabel={hasDebt ? t('clientCard.manageDebt') : t('clientCard.addDebt')}
              >
                <View style={[styles.menuItemIcon, hasDebt && styles.menuItemIconDanger]}>
                  <Ionicons name="cash-outline" size={s(20)} color={hasDebt ? colors.danger : colors.textSecondary} />
                </View>
                <Text style={styles.menuItemText}>
                  {hasDebt ? t('clientCard.manageDebt') : t('clientCard.addDebt')}
                </Text>
                <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
              </TouchableOpacity>
            )}
            {onTransfer && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(onTransfer)}
                accessibilityRole="button"
                accessibilityLabel={hasPendingTransfer ? t('clientCard.manageTransfer') : t('clientCard.addTransfer')}
              >
                <View style={[styles.menuItemIcon, hasPendingTransfer && styles.menuItemIconSuccess]}>
                  <Ionicons name="swap-horizontal-outline" size={s(20)} color={hasPendingTransfer ? colors.successText : colors.textSecondary} />
                </View>
                <Text style={styles.menuItemText}>
                  {hasPendingTransfer ? t('clientCard.manageTransfer') : t('clientCard.addTransfer')}
                </Text>
                <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
              </TouchableOpacity>
            )}
            {onMarkNotNeeded && !client.isNote && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(onMarkNotNeeded)}
                accessibilityRole="button"
                accessibilityLabel={t('clientCard.markNotNeeded')}
                accessibilityHint={t('clientCard.markNotNeededHint')}
              >
                <View style={styles.menuItemIcon}>
                  <Ionicons name="checkmark-done-outline" size={s(20)} color={colors.textSecondary} />
                </View>
                <View style={styles.menuItemTextBlock}>
                  <Text style={[styles.menuItemText, styles.menuItemTextStacked]}>{t('clientCard.markNotNeeded')}</Text>
                  <Text style={styles.menuItemHint}>{t('clientCard.markNotNeededHint')}</Text>
                </View>
              </TouchableOpacity>
            )}
            {onAlarm && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(onAlarm)}
                accessibilityRole="button"
                accessibilityLabel={t('clientCard.manageAlarm')}
              >
                <View style={[styles.menuItemIcon, client.alarm && styles.menuItemIconWarning]}>
                  <Ionicons name="notifications-outline" size={s(20)} color={client.alarm ? colors.warningDark : colors.textSecondary} />
                </View>
                <Text style={styles.menuItemText}>{t('clientCard.manageAlarm')}</Text>
                <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
              </TouchableOpacity>
            )}
            {onRelationships && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(onRelationships)}
                accessibilityRole="button"
                accessibilityLabel={t('clientCard.manageFamily')}
              >
                <View style={[styles.menuItemIcon, hasRelationships && styles.menuItemIconPrimary]}>
                  <Ionicons name="people-outline" size={s(20)} color={hasRelationships ? colors.primary : colors.textSecondary} />
                </View>
                <Text style={styles.menuItemText}>{t('clientCard.manageFamily')}</Text>
                <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
              </TouchableOpacity>
            )}
            {canPickAddress && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => runMenuAction(openAddressPicker)}
                accessibilityRole="button"
                accessibilityLabel={t('clientCard.changeDayAddress', { day: dayLabel })}
              >
                <View style={styles.menuItemIcon}>
                  <Ionicons name="swap-horizontal-outline" size={s(20)} color={colors.textSecondary} />
                </View>
                <Text style={styles.menuItemText}>{t('clientCard.changeDayAddress', { day: dayLabel })}</Text>
                <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => runMenuAction(() => {
                setDetailsMounted(true);
                setShowDetails(true);
              })}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.viewDetails')}
            >
              <View style={[styles.menuItemIcon, !!client.rut && styles.menuItemIconPrimary]}>
                <Ionicons name="id-card-outline" size={s(20)} color={client.rut ? colors.primary : colors.textSecondary} />
              </View>
              <Text style={styles.menuItemText}>{t('clientCard.viewDetails')}</Text>
              <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => runMenuAction(onEdit)}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.editClient')}
            >
              <View style={styles.menuItemIcon}>
                <Ionicons name="create-outline" size={s(20)} color={colors.textSecondary} />
              </View>
              <Text style={styles.menuItemText}>{t('clientCard.editClient')}</Text>
              <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </ModalOverlay>
  );

  const addressPicker = (
    <ModalOverlay
      visible={showAddressPicker}
      onClose={() => setShowAddressPicker(false)}
      animationType="fade"
      escapeParent
    >
      <View style={styles.menuOverlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => setShowAddressPicker(false)}
          accessibilityRole="button"
          accessibilityLabel={t('close')}
        />
        <View style={styles.menuSheet}>
          <View style={styles.menuHeader}>
            <View style={styles.menuHeaderText}>
              <Text style={styles.menuTitle}>{t('clientCard.dayAddressTitle', { day: dayLabel })}</Text>
              <Text style={styles.menuSubtitle}>{formatClientName(client.name || '')}</Text>
            </View>
            <TouchableOpacity
              style={styles.menuCloseButton}
              onPress={() => setShowAddressPicker(false)}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={s(20)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          <View style={styles.menuItems}>
            {savedAddresses.map((location) => {
              const selected = location.id === dayLocation.addressId;
              return (
                <TouchableOpacity
                  key={location.id}
                  style={[styles.menuItem, styles.addressOption, selected && styles.addressOptionSelected]}
                  onPress={() => {
                    setShowAddressPicker(false);
                    if (!selected) onChangeDayAddress?.(location.id);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${t(`clientAddresses.${location.type}`)}: ${location.address}`}
                >
                  <View style={[styles.menuItemIcon, selected && styles.menuItemIconPrimary]}>
                    <Ionicons
                      name={ADDRESS_TYPE_ICONS[location.type]}
                      size={s(20)}
                      color={selected ? colors.primary : colors.textSecondary}
                    />
                  </View>
                  <View style={styles.menuItemTextBlock}>
                    <Text style={[styles.menuItemText, styles.menuItemTextStacked]}>
                      {t(`clientAddresses.${location.type}`)}
                    </Text>
                    <Text style={styles.menuItemHint} numberOfLines={2}>
                      {location.address || t('scheduleModal.savedMapLocation')}
                    </Text>
                  </View>
                  {selected && <Ionicons name="checkmark-circle" size={s(22)} color={colors.primary} />}
                </TouchableOpacity>
              );
            })}
          </View>
          <Text style={styles.addressPickerHelp}>{t('clientCard.dayAddressHelp', { day: dayLabel })}</Text>
        </View>
      </View>
    </ModalOverlay>
  );

  // --- NOTE CARD ---
  if (client.isNote) {
    const noteScheduleLabel = client.freq === 'once'
      ? (client.specificDate ? formatShortDate(client.specificDate) : t('clientCard.onceLabel'))
      : getFreqLabel(client.freq);
    const noteDoneBtn = (
      <TouchableOpacity style={[styles.doneButton, wideLayout && styles.doneButtonWide]} onPress={onMarkDone}>
        <Text style={styles.doneButtonText}><Ionicons name="checkmark" size={s(15)} /> {t('done')}</Text>
      </TouchableOpacity>
    );
    return (
      <View style={[styles.card, styles.noteCard, wideLayout && [styles.cardWide, contentRail.rail]]}>
        {positionPromptMounted && (
          <PromptModal
            visible={showPositionPrompt}
            title={t('clientCard.changePosition')}
            message={t('clientCard.currentPosition', { pos: index + 1 })}
            defaultValue={String(index + 1)}
            keyboardType="number-pad"
            onSubmit={(text) => {
              setShowPositionPrompt(false);
              const num = parseInt(text, 10);
              if (num > 0 && onChangePosition) {
                onChangePosition(num);
              }
            }}
            onCancel={() => setShowPositionPrompt(false)}
          />
        )}
        <TouchableOpacity style={styles.orderBadge} onPress={handleOrderTap} activeOpacity={0.6}>
          <Text style={styles.orderText}>{index + 1}</Text>
        </TouchableOpacity>
        <View style={[styles.cardBody, wideLayout && styles.cardBodyWide]}>
          <View style={styles.headerRow}>
            <Text style={styles.noteLabel}><Ionicons name="document-text" size={s(13)} /> {t('clientCard.note')}</Text>
            <View style={styles.actions}>
              <TouchableOpacity
                onPress={onEdit}
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel={t('clientCard.editNote')}
              >
                <Ionicons name="pencil" size={s(18)} color={colors.textMuted} />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={onDelete}
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel={t('noteModal.deleteTitle')}
              >
                <Ionicons name="trash-outline" size={s(18)} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
          </View>
          <Text style={styles.noteText}>
            {parseTextWithLinks(client.notes || '', colors.primary, openNoteLink, copyNoteLink)}
          </Text>
          {wideLayout ? (
            <View style={styles.freqRow}>
              <Text style={styles.badge}>{noteScheduleLabel}</Text>
            </View>
          ) : (
            <View style={styles.actionBar}>
              <Text style={styles.badge}>{noteScheduleLabel}</Text>
              <View style={{ flex: 1 }} />
              {noteDoneBtn}
            </View>
          )}
        </View>
        {wideLayout && <View style={styles.rightPanel}>{noteDoneBtn}</View>}
      </View>
    );
  }

  // --- CLIENT CARD ---
  return (
    <View
      style={[
        styles.card,
        wideLayout && [styles.cardWide, contentRail.rail],
        (client.freq === 'once') && styles.cardOnce,
        starred && styles.cardStarred,
      ]}
    >
      {positionPromptMounted && (
        <PromptModal
          visible={showPositionPrompt}
          title={t('clientCard.changePosition')}
          message={t('clientCard.currentPosition', { pos: index + 1 })}
          defaultValue={String(index + 1)}
          keyboardType="number-pad"
          onSubmit={(text) => {
            setShowPositionPrompt(false);
            const num = parseInt(text, 10);
            if (num > 0 && onChangePosition) {
              onChangePosition(num);
            }
          }}
          onCancel={() => setShowPositionPrompt(false)}
        />
      )}
      {showActionsMenu && renderActionsMenu()}
      {addressPickerMounted && addressPicker}
      {detailsMounted && (
        <ClientDetailsModal
          visible={showDetails}
          client={clientAtDayLocation(client, visitDay)}
          onClose={() => setShowDetails(false)}
          onEdit={onEdit}
          fontScale={fontScale}
        />
      )}
      <View style={[styles.cardBody, wideLayout && styles.cardBodyWide]}>
        {/* Client identity and high-priority controls */}
        <View style={styles.clientHeader}>
          <TouchableOpacity
            style={styles.orderCircle}
            onPress={handleOrderTap}
            hitSlop={{ top: 7, bottom: 7, left: 7, right: 4 }}
            activeOpacity={onChangePosition ? 0.65 : 1}
            accessibilityRole="button"
            accessibilityLabel={t('clientCard.position', { position: index + 1 })}
          >
            <Text style={styles.orderCircleText}>{index + 1}</Text>
          </TouchableOpacity>

          <View style={styles.identity}>
            <Text style={styles.clientName} numberOfLines={1}>
              {formatClientName(client.name || '')}
            </Text>
            <Text style={[styles.clientFrequency, client.freq === 'once' && styles.clientFrequencyOnce]} numberOfLines={1}>
              {client.freq === 'once'
                ? (client.specificDate ? t('clientCard.onceWithDate', { date: formatShortDate(client.specificDate) }) : t('clientCard.onceLabel'))
                : t(`freq.${client.freq}`)}
            </Text>
          </View>

          {onToggleStar && (
            <TouchableOpacity
              onPress={onToggleStar}
              style={[styles.headerIconButton, starred && styles.headerIconButtonStarred]}
              hitSlop={HEADER_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={starred ? t('clientCard.removeFavorite') : t('clientCard.addFavorite')}
            >
              <Ionicons
                name={starred ? 'star' : 'star-outline'}
                size={s(20)}
                color={starred ? colors.warningAmber : colors.textMuted}
              />
            </TouchableOpacity>
          )}

          <TouchableOpacity
            onPress={() => setShowActionsMenu(true)}
            style={styles.headerIconButton}
            hitSlop={HEADER_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={t('clientCard.moreActions')}
          >
            <Ionicons name="ellipsis-horizontal" size={s(21)} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Solo lo que el cliente tiene hoy; lo que falta se agrega desde la fila de abajo. */}
        {hasActiveBadges && (
        <View style={styles.badgesRow}>
          {hasDebt && onDebt && (
            <TouchableOpacity
              onPress={onDebt}
              style={[styles.statusBadge, styles.debtBadge]}
              hitSlop={BADGE_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.manageDebt')}
            >
              <Ionicons name="cash-outline" size={s(15)} color={colors.danger} />
              <Text style={[styles.statusBadgeText, styles.debtBadgeText]}>{t('clientCard.debt')}</Text>
            </TouchableOpacity>
          )}
          {creditTotal > 0 && onDebt && (
            <TouchableOpacity
              onPress={onDebt}
              style={[styles.statusBadge, styles.creditBadge]}
              hitSlop={BADGE_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={t('credit.badge', { amount: formatMoney(creditTotal) })}
            >
              <Ionicons name="wallet-outline" size={s(13)} color={colors.successText} />
              <Text style={[styles.statusBadgeText, styles.creditBadgeText]}>
                {t('credit.badge', { amount: formatMoney(creditTotal) })}
              </Text>
            </TouchableOpacity>
          )}
          {hasPendingTransfer && onTransfer && (
            <TouchableOpacity onPress={onTransfer} style={[styles.statusBadge, styles.transferBadge]} hitSlop={BADGE_HIT_SLOP}>
              <MaterialCommunityIcons name="bank-transfer" size={s(14)} color={colors.successText} />
              <Text style={[styles.statusBadgeText, styles.transferBadgeText]}>{t('clientCard.transfer')}</Text>
            </TouchableOpacity>
          )}
          {client.alarm && onAlarm ? (
            <TouchableOpacity onPress={onAlarm} style={[styles.statusBadge, styles.alarmBadge]} hitSlop={BADGE_HIT_SLOP}>
              <Ionicons name="notifications-outline" size={s(13)} color={colors.warningDark} />
              <Text style={[styles.statusBadgeText, styles.alarmBadgeText]} numberOfLines={1}>{client.alarm}</Text>
            </TouchableOpacity>
          ) : null}
          {hasRelationships && onRelationships && (
            <TouchableOpacity onPress={onRelationships} style={[styles.statusBadge, styles.familyBadge]} hitSlop={BADGE_HIT_SLOP}>
              <Ionicons name="people-outline" size={s(13)} color={colors.primaryText} />
              <Text style={[styles.statusBadgeText, styles.familyBadgeText]}>{t('relationships.badge')} · {relationshipCount}</Text>
            </TouchableOpacity>
          )}
        </View>
        )}

        {/* Address with location button */}
        {dayLocation.address ? (
          hasLocation ? (
            <TouchableOpacity
              onPress={openMaps}
              style={styles.addressButton}
              activeOpacity={0.6}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityRole="link"
              accessibilityLabel={`${t('clientCard.openMaps')}: ${dayLocation.address}`}
            >
              <Ionicons name="location-sharp" size={s(18)} color={colors.primary} />
              <Text style={styles.clientAddressLink} numberOfLines={wideLayout ? 1 : 3}>
                {dayLocation.address}
              </Text>
              <Ionicons name="chevron-forward" size={s(16)} color={colors.textHint} />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity onPress={onEdit} style={styles.addressRow} activeOpacity={0.6}>
              <Ionicons name="location-outline" size={s(16)} color={colors.textHint} />
              <Text style={styles.clientAddress}>{dayLocation.address}</Text>
            </TouchableOpacity>
          )
        ) : null}

        {/* Products: the visible order is also its quickest edit affordance. */}
        {productList.length > 0 ? (
          <TouchableOpacity
            style={styles.editableProductsRow}
            onPress={onEditProducts || onEdit}
            activeOpacity={0.65}
            accessibilityRole="button"
            accessibilityLabel={t('clientCard.editProducts')}
          >
            <View style={styles.productsRow}>
              {productList.map((p) => (
                <View key={p.id} style={styles.productChip}>
                  <ProductIcon value={p.emoji} size={s(17)} style={styles.productEmoji} />
                  <Text style={styles.productQty}>{p.qty}</Text>
                  <Text style={styles.productShort}>{p.short}</Text>
                </View>
              ))}
              {/* Pegado al último producto: se lee como "editar productos", no el cliente. */}
              <View style={styles.inlineEditChip}>
                <Ionicons name="pencil" size={s(15)} color={colors.primary} />
              </View>
            </View>
          </TouchableOpacity>
        ) : null}

        {/* Notes */}
        {client.notes ? (
          <TouchableOpacity
            style={styles.notesRow}
            onPress={onEditNotes || onEdit}
            activeOpacity={0.65}
            accessibilityRole="button"
            accessibilityLabel={t('clientCard.editNote')}
          >
            <Ionicons name="document-text-outline" size={s(16)} color={colors.warningDarker} />
            <Text style={styles.notesText} numberOfLines={3}>
              {parseTextWithLinks(client.notes, colors.primary, openNoteLink, copyNoteLink)}
            </Text>
            <Ionicons name="pencil" size={s(15)} color={colors.primary} />
          </TouchableOpacity>
        ) : null}
        {/* Fuera de la fila de la nota: un toque que erra no abre el editor. */}
        {client.notes ? <NoteLinkChips text={client.notes} scale={fontScale} /> : null}

        {/* Agregar: todo en una fila, y solo lo que todavía no tiene. */}
        <View style={styles.quickAddRow}>
          {!hasDebt && onDebt && (
            <TouchableOpacity
              style={styles.quickAddButton}
              onPress={onDebt}
              activeOpacity={0.65}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.addDebt')}
            >
              <Ionicons name="add" size={s(16)} color={colors.primary} />
              <Text style={styles.quickAddText}>{t('clientCard.debt')}</Text>
            </TouchableOpacity>
          )}
          {productList.length === 0 && (
            <TouchableOpacity
              style={styles.quickAddButton}
              onPress={onEditProducts || onEdit}
              activeOpacity={0.65}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.addProducts')}
            >
              <Ionicons name="add" size={s(16)} color={colors.primary} />
              <Text style={styles.quickAddText}>{t('clientCard.productsShort')}</Text>
            </TouchableOpacity>
          )}
          {!client.notes && (
            <TouchableOpacity
              style={styles.quickAddButton}
              onPress={onEditNotes || onEdit}
              activeOpacity={0.65}
              accessibilityRole="button"
              accessibilityLabel={t('clientCard.addNote')}
            >
              <Ionicons name="add" size={s(16)} color={colors.primary} />
              <Text style={styles.quickAddText}>{t('clientCard.noteShort')}</Text>
            </TouchableOpacity>
          )}
          {/* Siempre en el mismo lugar: si cambiara de fila al guardar la primera
              foto, la ventana se cerraría sola. */}
          <HousePhotoButton key={client.id} client={client} visitDay={visitDay} fontScale={fontScale} compact />
        </View>

        {/* Action bar: tomorrow swaps "En camino" for the visit reminder. */}
        {!wideLayout && (
          <View style={styles.actionBar}>
            {client.phone ? (
              <>
                <TouchableOpacity
                  onPress={callClient}
                  style={styles.actionBtnDark}
                  accessibilityRole="button"
                  accessibilityLabel={t('clientCard.call')}
                >
                  <Ionicons name="call-outline" size={s(19)} color={colors.textSecondary} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={openWhatsAppCamera}
                  style={styles.actionBtnDark}
                  accessibilityRole="button"
                  accessibilityLabel={t('clientCard.whatsapp')}
                >
                  <Ionicons name="logo-whatsapp" size={s(20)} color={colors.successMedium} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={sendContextualWhatsAppMessage}
                  style={[styles.enCaminoBtn, isTomorrowVisit && styles.tomorrowVisitBtn]}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={isTomorrowVisit
                    ? t('clientCard.notifyTomorrowFor', { name: client.name })
                    : t('clientCard.onTheWay')}
                  accessibilityHint={isTomorrowVisit
                    ? t('clientCard.notifyTomorrowHint')
                    : undefined}
                  hitSlop={isTomorrowVisit ? { top: 2, bottom: 2 } : undefined}
                >
                  <Ionicons
                    name={isTomorrowVisit ? 'calendar-outline' : 'navigate-outline'}
                    size={s(15)}
                    color={isTomorrowVisit ? colors.primaryText : colors.successText}
                  />
                  <Text style={[
                    styles.enCaminoText,
                    isTomorrowVisit && styles.tomorrowVisitText,
                  ]}>
                    {t(isTomorrowVisit ? 'clientCard.notify' : 'clientCard.onTheWay')}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity onPress={onEdit} style={styles.addPhoneBtn} activeOpacity={0.6}>
                <Ionicons name="call-outline" size={s(14)} color={colors.textHint} />
                <Text style={styles.addPhoneText}>{t('clientCard.addPhone')}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.doneButton}
              onPress={onMarkDone}
              accessibilityRole="button"
              accessibilityLabel={t('done')}
            >
              <Ionicons name="checkmark" size={s(17)} color={colors.textWhite} />
              <Text style={styles.doneButtonText}>{t('done')}</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
      {/* Action panel (wide screens): stacked on the right so the card stays short */}
      {wideLayout && (
        <View style={styles.rightPanel}>
          {client.phone ? (
            <>
              <View style={styles.wideIconRow}>
                <TouchableOpacity onPress={callClient} style={styles.actionBtnDarkWide}>
                  <Ionicons name="call-outline" size={s(18)} color={colors.textSecondary} />
                </TouchableOpacity>
                <TouchableOpacity onPress={openWhatsAppCamera} style={styles.actionBtnDarkWide}>
                  <Ionicons name="logo-whatsapp" size={s(19)} color={colors.successMedium} />
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                onPress={sendContextualWhatsAppMessage}
                style={[styles.enCaminoBtnWide, isTomorrowVisit && styles.tomorrowVisitBtn]}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={isTomorrowVisit
                  ? t('clientCard.notifyTomorrowFor', { name: client.name })
                  : t('clientCard.onTheWay')}
                accessibilityHint={isTomorrowVisit
                  ? t('clientCard.notifyTomorrowHint')
                  : undefined}
                hitSlop={isTomorrowVisit ? { top: 2, bottom: 2 } : undefined}
              >
                <Ionicons
                  name={isTomorrowVisit ? 'calendar-outline' : 'navigate-outline'}
                  size={s(15)}
                  color={isTomorrowVisit ? colors.primaryText : colors.successText}
                />
                <Text style={[
                  styles.enCaminoText,
                  isTomorrowVisit && styles.tomorrowVisitText,
                ]}>
                  {t(isTomorrowVisit ? 'clientCard.notify' : 'clientCard.onTheWay')}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <TouchableOpacity onPress={onEdit} style={styles.addPhoneBtnWide} activeOpacity={0.6}>
              <Ionicons name="call-outline" size={s(14)} color={colors.textHint} />
              <Text style={styles.addPhoneText}>{t('clientCard.addPhone')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.doneButtonWide} onPress={onMarkDone}>
            <Ionicons name="checkmark" size={s(17)} color={colors.textWhite} />
            <Text style={styles.doneButtonText}>{t('done')}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number = 1) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderRadius: s(16),
      marginBottom: s(10),
      flexDirection: 'row',
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.cardBorder,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.06,
      shadowRadius: 6,
      elevation: 2,
      maxWidth: 800,
      width: '100%',
      alignSelf: 'center',
    },
    noteCard: {
      borderLeftWidth: 4,
      borderLeftColor: colors.warningYellow,
    },
    cardOnce: {
      borderWidth: 2,
      borderColor: colors.warning,
    },
    cardStarred: {
      borderWidth: 2,
      borderColor: colors.warningAmber,
    },
    orderBadge: {
      width: s(36),
      backgroundColor: colors.background,
      justifyContent: 'center',
      alignItems: 'center',
      borderRightWidth: 1,
      borderRightColor: colors.sectionBackground,
    },
    orderText: {
      fontSize: s(14),
      fontWeight: '700',
      color: colors.textMuted,
    },
    cardBody: {
      flex: 1,
      padding: s(12),
      gap: s(8),
    },
    headerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    noteLabel: {
      fontSize: s(13),
      fontWeight: '800',
      color: colors.warningDarker,
      textTransform: 'uppercase',
    },
    noteText: {
      fontSize: s(16),
      color: colors.textSecondary,
      lineHeight: s(20),
    },
    clientHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(8),
      minHeight: s(36),
    },
    orderCircle: {
      width: s(30),
      height: s(30),
      borderRadius: s(15),
      backgroundColor: colors.sectionBackground,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      justifyContent: 'center',
      alignItems: 'center',
    },
    orderCircleText: {
      fontSize: s(13),
      fontWeight: '800',
      color: colors.textSecondary,
    },
    headerIconButton: {
      width: s(34),
      height: s(34),
      borderRadius: s(10),
      backgroundColor: colors.sectionBackground,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      justifyContent: 'center',
      alignItems: 'center',
    },
    headerIconButtonStarred: {
      backgroundColor: colors.warningAmberBg,
      borderColor: colors.warningAmberBorder,
    },
    actions: {
      flexDirection: 'row',
      gap: s(6),
    },
    iconBtn: {
      width: s(44),
      height: s(44),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: s(6),
    },
    identity: {
      flex: 1,
      minWidth: 0,
    },
    clientName: {
      fontSize: s(18),
      fontWeight: '800',
      color: colors.textPrimary,
    },
    clientFrequency: {
      fontSize: s(13),
      fontWeight: '600',
      color: colors.textMuted,
    },
    clientFrequencyOnce: {
      color: colors.warningDarker,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(5),
      minHeight: s(32),
      paddingHorizontal: s(10),
      borderRadius: s(10),
      borderWidth: 1,
    },
    badgesRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: s(6),
    },
    statusBadgeText: {
      fontSize: s(12),
      fontWeight: '700',
    },
    debtBadge: {
      backgroundColor: colors.dangerLight,
      borderColor: colors.dangerBorder,
    },
    debtBadgeText: {
      color: colors.danger,
    },
    creditBadge: {
      backgroundColor: colors.successLighter,
      borderColor: colors.successBorder,
    },
    creditBadgeText: {
      color: colors.successText,
    },
    transferBadge: {
      backgroundColor: colors.successLighter,
      borderColor: colors.successBorder,
    },
    transferBadgeText: {
      color: colors.successText,
    },
    alarmBadge: {
      backgroundColor: colors.warningAmberBg,
      borderColor: colors.warningAmberBorder,
      maxWidth: '100%',
    },
    alarmBadgeText: {
      color: colors.warningDark,
      flexShrink: 1,
    },
    familyBadge: {
      backgroundColor: colors.primaryLight,
      borderColor: colors.primaryBorder,
    },
    familyBadgeText: {
      color: colors.primaryText,
    },
    clientAddress: {
      fontSize: s(14),
      color: colors.textMuted,
    },
    addressRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(4),
    },
    addressButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(8),
      minHeight: s(44),
      backgroundColor: colors.sectionBackground,
      borderRadius: s(12),
      paddingVertical: s(9),
      paddingHorizontal: s(12),
    },
    mapsPinIcon: {
      fontSize: s(16),
    },
    clientAddressLink: {
      fontSize: s(14),
      fontWeight: '600',
      color: colors.textPrimary,
      flex: 1,
    },
    editableProductsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(8),
      marginTop: s(4),
    },
    productsRow: {
      flex: 1,
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: s(6),
    },
    productChip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.primaryLighter,
      minHeight: s(36),
      paddingHorizontal: s(12),
      borderRadius: s(12),
      gap: s(5),
    },
    productEmoji: {
      fontSize: s(14),
    },
    productQty: {
      fontSize: s(17),
      fontWeight: '800',
      color: colors.primaryText,
    },
    productShort: {
      fontSize: s(14),
      fontWeight: '600',
      color: colors.textSecondary,
    },
    notesRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: s(8),
      minHeight: s(40),
      backgroundColor: colors.warningAmberBg,
      borderRadius: s(12),
      paddingVertical: s(10),
      paddingHorizontal: s(12),
    },
    notesText: {
      flex: 1,
      fontSize: s(14),
      color: colors.textSecondary,
      fontWeight: '500',
      lineHeight: s(18),
    },
    inlineEditChip: {
      width: s(36),
      height: s(36),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
      alignItems: 'center',
      justifyContent: 'center',
    },
    quickAddButton: {
      minHeight: s(36),
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(3),
      paddingLeft: s(8),
      paddingRight: s(11),
      borderRadius: s(10),
      backgroundColor: colors.sectionBackground,
    },
    quickAddRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: s(7),
      marginTop: s(3),
    },
    quickAddText: {
      fontSize: s(13),
      fontWeight: '700',
      color: colors.primary,
    },
    freqRow: {
      marginTop: s(2),
    },
    badge: {
      fontSize: s(12),
      fontWeight: '700',
      color: colors.textMuted,
      backgroundColor: colors.sectionBackground,
      paddingHorizontal: s(8),
      paddingVertical: s(3),
      borderRadius: s(6),
      overflow: 'hidden',
      alignSelf: 'flex-start',
    },
    actionBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(7),
      marginTop: s(8),
      paddingTop: s(10),
      borderTopWidth: 1,
      borderTopColor: colors.sectionBackground,
    },
    actionBtnDark: {
      width: s(46),
      height: s(46),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      justifyContent: 'center',
      alignItems: 'center',
    },
    actionBtnIcon: {
      fontSize: s(18),
    },
    enCaminoBtn: {
      flex: 1.2,
      height: s(46),
      borderRadius: s(12),
      backgroundColor: colors.successLighter,
      borderWidth: 1,
      borderColor: colors.successBorder,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: s(4),
    },
    enCaminoText: {
      color: colors.successText,
      fontSize: s(14),
      fontWeight: '700',
    },
    tomorrowVisitBtn: {
      backgroundColor: colors.primaryLighter,
      borderColor: colors.primaryBorder,
    },
    tomorrowVisitText: {
      color: colors.primaryText,
    },
    addPhoneBtn: {
      flex: 1,
      height: s(46),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: s(4),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      borderStyle: 'dashed',
    },
    addPhoneText: {
      fontSize: s(13),
      color: colors.textHint,
      fontWeight: '600',
    },
    doneButton: {
      flex: 0.9,
      height: s(46),
      backgroundColor: colors.primary,
      paddingHorizontal: s(10),
      borderRadius: s(11),
      flexDirection: 'row',
      gap: s(4),
      justifyContent: 'center',
      alignItems: 'center',
    },
    doneButtonText: {
      color: colors.textWhite,
      fontSize: s(15),
      fontWeight: '700',
    },
    menuOverlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: colors.overlay,
      padding: s(16),
      paddingBottom: s(24),
    },
    menuSheet: {
      width: '100%',
      maxWidth: s(440),
      maxHeight: '100%',
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      padding: s(14),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -3 },
      shadowOpacity: 0.16,
      shadowRadius: 14,
      elevation: 12,
    },
    menuHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: s(10),
      paddingHorizontal: s(2),
    },
    menuHeaderText: {
      flex: 1,
    },
    menuTitle: {
      color: colors.textPrimary,
      fontSize: s(17),
      fontWeight: '800',
    },
    menuSubtitle: {
      color: colors.textMuted,
      fontSize: s(12),
      marginTop: s(2),
    },
    menuCloseButton: {
      width: s(36),
      height: s(36),
      borderRadius: s(18),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    // En pantallas bajas las opciones se deslizan dentro de la hoja.
    menuScroll: {
      flexGrow: 0,
      flexShrink: 1,
    },
    menuItems: {
      gap: s(4),
    },
    menuItem: {
      minHeight: s(52),
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(10),
      paddingHorizontal: s(8),
      borderRadius: s(12),
    },
    menuItemIcon: {
      width: s(36),
      height: s(36),
      borderRadius: s(10),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    menuItemIconDanger: {
      backgroundColor: colors.dangerLight,
    },
    menuItemIconSuccess: {
      backgroundColor: colors.successLighter,
    },
    menuItemIconWarning: {
      backgroundColor: colors.warningAmberBg,
    },
    menuItemIconPrimary: {
      backgroundColor: colors.primaryLight,
    },
    menuItemText: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: s(15),
      fontWeight: '600',
    },
    menuItemTextBlock: {
      flex: 1,
      justifyContent: 'center',
    },
    menuItemTextStacked: {
      flex: 0,
    },
    menuItemHint: {
      color: colors.textSecondary,
      fontSize: s(12),
      marginTop: s(2),
    },
    addressOption: {
      paddingVertical: s(8),
      borderWidth: 1,
      borderColor: 'transparent',
    },
    addressOptionSelected: {
      backgroundColor: colors.primaryLight,
      borderColor: colors.primaryBorder,
    },
    addressPickerHelp: {
      color: colors.textMuted,
      fontSize: s(12),
      marginTop: s(10),
      paddingHorizontal: s(8),
    },
    // --- Wide-screen (Mac/iPad) horizontal layout ---
    // Wider card so a single full-width row uses the extra space; the action
    // buttons move into a right-hand panel (rightPanel) instead of a bottom bar,
    // which also keeps the card short ("más fina").
    cardWide: {
      maxWidth: WIDE_CONTENT_MAX_WIDTH,
    },
    cardBodyWide: {
      paddingVertical: s(12),
      justifyContent: 'center',
    },
    rightPanel: {
      width: s(210),
      paddingVertical: s(10),
      paddingHorizontal: s(10),
      justifyContent: 'center',
      gap: s(6),
      borderLeftWidth: 1,
      borderLeftColor: colors.sectionBackground,
    },
    wideIconRow: {
      flexDirection: 'row',
      gap: s(6),
    },
    actionBtnDarkWide: {
      flex: 1,
      height: s(40),
      borderRadius: s(8),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    enCaminoBtnWide: {
      height: s(40),
      borderRadius: s(10),
      backgroundColor: colors.successLighter,
      borderWidth: 1,
      borderColor: colors.successBorder,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: s(4),
    },
    doneButtonWide: {
      height: s(40),
      backgroundColor: colors.primary,
      borderRadius: s(10),
      flexDirection: 'row',
      gap: s(4),
      justifyContent: 'center',
      alignItems: 'center',
    },
    addPhoneBtnWide: {
      height: s(40),
      borderRadius: s(8),
      backgroundColor: colors.sectionBackground,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: s(4),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      borderStyle: 'dashed',
    },
  });
};

const getSharedStyles = shareStyles(getStyles);

export default React.memo(ClientCard);
