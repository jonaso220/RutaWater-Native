import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Linking, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import {
  ImageLibraryOptions, launchCamera, launchImageLibrary,
} from 'react-native-image-picker';
import { fbAuth } from '../config/firebase';
import { reportError } from '../lib/crashReporting';
import {
  HousePhotoTooLargeError, loadHousePhoto, removeHousePhoto, retryHousePhotoUpload, saveHousePhoto,
} from '../services/housePhotos';
import { useHousePhotoUploadsStore } from '../stores/housePhotoUploadsStore';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { shareStyles } from '../utils/sharedStyles';
import { Client } from '../types';
import { getClientLocationForDay } from '../utils/clientAddresses';
import { shownHousePhotos } from '../utils/housePhotoLinks';
import { MAX_HOUSE_PHOTOS } from '../utils/housePhotos';
import ModalOverlay from './ModalOverlay';

// Achicada y recomprimida: pesa poco, entra en un documento de Firestore y
// pierde los datos del archivo original (fecha, GPS).
const PICKER_OPTIONS: ImageLibraryOptions = {
  mediaType: 'photo', maxWidth: 1280, maxHeight: 1280, quality: 0.6, includeBase64: true, selectionLimit: 1,
};

interface Props {
  client: Client;
  // Día de la lista en la que está la tarjeta: la foto es la de la dirección de ese día.
  visitDay?: string;
  fontScale?: number;
  // Botón de la fila «agregar» de Inicio: más alto y con el texto corto.
  compact?: boolean;
}

/** Fotos de la tarjeta, contando las que este teléfono todavía no terminó de subir. */
const useCardPhotos = (client: Client, visitDay?: string) => {
  const uploads = useHousePhotoUploadsStore(
    useShallow((state) => state.uploads.filter(({ clientId }) => clientId === client.id)),
  );
  return { photos: shownHousePhotos(client, visitDay, uploads), uploads };
};

const HousePhotoPage: React.FC<{
  photoId: string;
  width: number;
  label: string;
  fontScale: number;
}> = ({ photoId, width, label, fontScale }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = getSharedStyles(colors, fontScale);
  // undefined: cargando; null: no se pudo.
  const [uri, setUri] = useState<string | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setUri(undefined);
    loadHousePhoto(photoId)
      .catch(() => null)
      .then((loaded) => { if (active) setUri(loaded); });
    return () => { active = false; };
  }, [photoId, attempt]);

  return (
    <View style={[styles.page, { width }]}>
      {uri === undefined && <ActivityIndicator size="large" color={colors.primary} />}
      {!!uri && (
        <Image
          source={{ uri }}
          style={styles.image}
          resizeMode="contain"
          accessible
          accessibilityRole="image"
          accessibilityLabel={label}
        />
      )}
      {uri === null && (
        <View style={styles.empty}>
          <Ionicons name="cloud-offline-outline" size={Math.round(40 * fontScale)} color={colors.textHint} />
          <Text style={styles.emptyText}>{t('housePhoto.loadError')}</Text>
          <TouchableOpacity onPress={() => setAttempt((n) => n + 1)} style={styles.retry} accessibilityRole="button">
            <Text style={styles.retryText}>{t('housePhoto.retry')}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const HousePhotoModal: React.FC<Props & { visible: boolean; onClose: () => void }> = ({
  client, visitDay, fontScale = 1, visible, onClose,
}) => {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = getSharedStyles(colors, fontScale);
  const { photos, uploads } = useCardPhotos(client, visitDay);
  const address = getClientLocationForDay(client, visitDay).address;
  const [page, setPage] = useState(0);
  const [pageWidth, setPageWidth] = useState(0);
  const [busy, setBusy] = useState(false);
  const pager = useRef<ScrollView>(null);
  // Foto recién guardada: se muestra apenas aparece en la ficha.
  const showId = useRef<string | null>(null);
  const total = photos.length;
  const full = total >= MAX_HOUSE_PHOTOS;
  const index = Math.min(page, Math.max(total - 1, 0));
  const photo = total ? photos[index] : null;
  const upload = uploads.find(({ id, status }) => id === photo?.id && status !== 'done');
  const photoIds = photos.map(({ id }) => id).join('|');

  const pageRef = useRef(0);
  const markPage = (target: number) => {
    pageRef.current = target;
    setPage(target);
  };
  const goTo = (target: number, animated: boolean) => {
    markPage(target);
    pager.current?.scrollTo({ x: target * pageWidth, animated });
  };

  useEffect(() => {
    if (!visible) markPage(0);
  }, [visible]);

  // Al sumar, quitar o girar el teléfono, el carrusel queda en la foto que corresponde.
  const syncPager = () => {
    const added = showId.current ? photos.findIndex(({ id }) => id === showId.current) : -1;
    if (added >= 0) showId.current = null;
    goTo(added >= 0 ? added : index, false);
  };
  useEffect(() => {
    if (visible && pageWidth && !busy) syncPager();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, photoIds, pageWidth, busy]);

  const change = () => ({
    client,
    day: visitDay,
    userId: fbAuth.currentUser?.uid || client.userId,
    // La foto queda en el mismo reparto que la ficha.
    groupId: client.groupId || undefined,
  });

  const pick = async (source: 'camera' | 'library', replaceId: string | null = null) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = source === 'camera'
        ? await launchCamera({ ...PICKER_OPTIONS, cameraType: 'back', saveToPhotos: false })
        : await launchImageLibrary(PICKER_OPTIONS);
      if (result.didCancel) return;
      if (result.errorCode === 'permission') {
        Alert.alert(t('housePhoto.title'), t('housePhoto.cameraPermission'), [
          { text: t('cancel'), style: 'cancel' },
          { text: t('housePhoto.openSettings'), onPress: () => { Linking.openSettings().catch(() => undefined); } },
        ]);
        return;
      }
      if (result.errorCode === 'camera_unavailable') {
        Alert.alert(t('housePhoto.title'), t('housePhoto.cameraUnavailable'));
        return;
      }
      const base64 = result.assets?.[0]?.base64;
      if (result.errorCode || !base64) throw new Error(result.errorMessage || result.errorCode || 'No image data');
      showId.current = await saveHousePhoto(change(), base64, replaceId);
    } catch (error) {
      if (error instanceof HousePhotoTooLargeError) {
        Alert.alert(t('error'), t('housePhoto.tooLarge'));
      } else {
        reportError(error, 'Error saving house photo');
        Alert.alert(t('error'), t('housePhoto.saveError'));
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = () => {
    if (!photo) return;
    const { id } = photo;
    const isLast = total === 1;
    Alert.alert(t('housePhoto.removeTitle'), t('housePhoto.removeMessage'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('housePhoto.remove'),
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            await removeHousePhoto(client, id);
            if (isLast) onClose();
          } catch (error) {
            reportError(error, 'Error removing house photo');
            Alert.alert(t('error'), t('housePhoto.removeError'));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  const confirmChange = () => {
    if (!photo) return;
    const { id } = photo;
    Alert.alert(t('housePhoto.change'), undefined, [
      { text: t('housePhoto.take'), onPress: () => { pick('camera', id); } },
      { text: t('housePhoto.choose'), onPress: () => { pick('library', id); } },
      { text: t('cancel'), style: 'cancel' },
    ]);
  };

  const renderPhotos = () => {
    if (busy) return <ActivityIndicator size="large" color={colors.primary} />;
    if (!total) {
      return (
        <View style={styles.empty}>
          <Ionicons name="home-outline" size={s(40)} color={colors.textHint} />
          <Text style={styles.emptyText}>{t('housePhoto.empty')}</Text>
        </View>
      );
    }
    if (!pageWidth) return null;
    return (
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        scrollEnabled={total > 1}
        showsHorizontalScrollIndicator={false}
        style={styles.pager}
        // Recién montado todavía no tiene ancho y descarta el scrollTo de arriba:
        // sin esto se vería una foto y los botones actuarían sobre otra.
        onContentSizeChange={() => {
          pager.current?.scrollTo({ x: pageRef.current * pageWidth, animated: false });
        }}
        onMomentumScrollEnd={({ nativeEvent }) => {
          markPage(Math.max(0, Math.min(total - 1, Math.round(nativeEvent.contentOffset.x / pageWidth))));
        }}
      >
        {photos.map(({ id }, position) => (
          <HousePhotoPage
            key={id}
            photoId={id}
            width={pageWidth}
            fontScale={fontScale}
            label={[
              `${t('housePhoto.title')}: ${client.name}`,
              ...(total > 1 ? [t('housePhoto.position', { n: position + 1, total })] : []),
            ].join('. ')}
          />
        ))}
      </ScrollView>
    );
  };

  return (
    <ModalOverlay visible={visible} onClose={onClose} animationType="fade" escapeParent>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('close')}
        />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title} numberOfLines={1}>{(client.name || '').trim()}</Text>
              <Text style={styles.subtitle} numberOfLines={2}>{address || t('housePhoto.title')}</Text>
            </View>
            <TouchableOpacity
              style={styles.closeButton}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={s(20)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          <View
            style={styles.frame}
            onLayout={({ nativeEvent }) => setPageWidth(nativeEvent.layout.width)}
          >
            {renderPhotos()}
          </View>
          {total > 1 && (
            <View style={styles.dots}>
              {photos.map(({ id }, position) => (
                <TouchableOpacity
                  key={id}
                  onPress={() => goTo(position, true)}
                  disabled={busy}
                  style={styles.dotTarget}
                  accessibilityRole="button"
                  accessibilityState={{ selected: position === index }}
                  accessibilityLabel={t('housePhoto.position', { n: position + 1, total })}
                >
                  <View style={[styles.dot, position === index && styles.dotActive]} />
                </TouchableOpacity>
              ))}
            </View>
          )}
          {upload?.status === 'uploading' && <Text style={styles.date}>{t('housePhoto.uploading')}</Text>}
          {upload?.status === 'failed' && (
            <View style={styles.failed}>
              <Text style={styles.failedText}>{t('housePhoto.failed')}</Text>
              <TouchableOpacity
                onPress={() => retryHousePhotoUpload(upload.id)}
                style={styles.retry}
                accessibilityRole="button"
              >
                <Text style={styles.retryText}>{t('housePhoto.retry')}</Text>
              </TouchableOpacity>
            </View>
          )}
          {!!photo?.at && !upload && (
            <Text style={styles.date}>
              {t('housePhoto.savedOn', { date: new Date(photo.at).toLocaleDateString(i18n.language) })}
            </Text>
          )}

          {full ? (
            <Text style={styles.limit}>{t('housePhoto.limit', { max: MAX_HOUSE_PHOTOS })}</Text>
          ) : (
            <View style={styles.buttons}>
              <TouchableOpacity
                style={[styles.button, !total && styles.buttonPrimary, busy && styles.disabled]}
                onPress={() => pick('camera')}
                disabled={busy}
                accessibilityRole="button"
              >
                <Ionicons name="camera-outline" size={s(19)} color={total ? colors.primary : colors.textWhite} />
                <Text style={[styles.buttonText, !total && styles.buttonTextPrimary]}>
                  {t(total ? 'housePhoto.takeAnother' : 'housePhoto.take')}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, busy && styles.disabled]}
                onPress={() => pick('library')}
                disabled={busy}
                accessibilityRole="button"
              >
                <Ionicons name="images-outline" size={s(19)} color={colors.primary} />
                <Text style={styles.buttonText}>{t(total ? 'housePhoto.chooseAnother' : 'housePhoto.choose')}</Text>
              </TouchableOpacity>
            </View>
          )}
          {!!photo && (
            <View style={styles.photoActions}>
              <TouchableOpacity
                style={[styles.photoAction, busy && styles.disabled]}
                onPress={confirmChange}
                disabled={busy}
                accessibilityRole="button"
              >
                <Ionicons name="sync-outline" size={s(17)} color={colors.primary} />
                <Text style={styles.changeText}>{t('housePhoto.change')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.photoAction, busy && styles.disabled]}
                onPress={confirmRemove}
                disabled={busy}
                accessibilityRole="button"
              >
                <Ionicons name="trash-outline" size={s(17)} color={colors.danger} />
                <Text style={styles.removeText}>{t('housePhoto.remove')}</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    </ModalOverlay>
  );
};

/** Etiqueta de la tarjeta: «Añadir foto», «Ver casa» si ya la tiene, o que falta subirla. */
const HousePhotoButton: React.FC<Props> = ({ client, visitDay, fontScale = 1, compact = false }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = getSharedStyles(colors, fontScale);
  const [open, setOpen] = useState(false);
  // Se monta al primer uso: cientos de tarjetas no cargan cada una su modal.
  const [mounted, setMounted] = useState(false);
  const { photos, uploads } = useCardPhotos(client, visitDay);
  const hasPhoto = photos.length > 0;
  const waiting = uploads.filter(({ id, status }) => status !== 'done' && photos.some((photo) => photo.id === id));
  const failed = waiting.some(({ status }) => status === 'failed');
  const label = t(failed ? 'housePhoto.failedShort'
    : waiting.length ? 'housePhoto.uploadingShort' : hasPhoto ? 'housePhoto.view' : 'housePhoto.add');

  return (
    <>
      <TouchableOpacity
        style={[styles.badge, compact && styles.badgeCompact, hasPhoto && styles.badgeFilled]}
        onPress={() => { setMounted(true); setOpen(true); }}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${client.name}`}
      >
        <Ionicons
          name={failed ? 'alert-circle-outline'
            : waiting.length ? 'cloud-upload-outline' : hasPhoto ? 'image' : 'camera-outline'}
          size={Math.round((compact ? 16 : 13) * fontScale)}
          color={hasPhoto ? colors.primaryText : colors.primary}
        />
        <Text style={[styles.badgeText, compact && styles.badgeTextCompact, hasPhoto && styles.badgeTextFilled]}>
          {compact && !hasPhoto ? t('housePhoto.short') : label}
        </Text>
      </TouchableOpacity>
      {mounted && (
        <HousePhotoModal
          client={client}
          visitDay={visitDay}
          fontScale={fontScale}
          visible={open}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(4),
      minHeight: s(26),
      paddingHorizontal: s(8),
      borderRadius: s(8),
      borderWidth: 1,
      borderColor: colors.primaryInactiveBorder,
      backgroundColor: colors.card,
    },
    badgeCompact: {
      minHeight: s(36),
      paddingHorizontal: s(11),
      borderRadius: s(10),
      borderColor: 'transparent',
      backgroundColor: colors.sectionBackground,
    },
    badgeTextCompact: { fontSize: s(13) },
    badgeFilled: { backgroundColor: colors.primaryLighter },
    badgeText: { fontSize: s(12), fontWeight: '700', color: colors.primary },
    badgeTextFilled: { color: colors.primaryText },
    overlay: {
      flex: 1,
      justifyContent: 'center',
      backgroundColor: colors.overlay,
      padding: s(16),
    },
    sheet: {
      width: '100%',
      maxWidth: s(520),
      maxHeight: '92%',
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      padding: s(14),
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    header: { flexDirection: 'row', alignItems: 'center', gap: s(10), marginBottom: s(12) },
    headerText: { flex: 1 },
    title: { color: colors.textPrimary, fontSize: s(17), fontWeight: '800' },
    subtitle: { color: colors.textMuted, fontSize: s(13), marginTop: s(2) },
    closeButton: {
      width: s(34),
      height: s(34),
      borderRadius: s(17),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    frame: {
      height: s(380),
      flexShrink: 1,
      minHeight: s(120),
      borderRadius: s(14),
      overflow: 'hidden',
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    pager: { alignSelf: 'stretch', flex: 1 },
    page: { height: '100%', justifyContent: 'center', alignItems: 'center' },
    image: { width: '100%', height: '100%' },
    empty: { alignItems: 'center', gap: s(10), paddingHorizontal: s(24) },
    emptyText: { color: colors.textMuted, fontSize: s(14), lineHeight: s(20), textAlign: 'center' },
    retry: { paddingVertical: s(8), paddingHorizontal: s(14) },
    retryText: { color: colors.primary, fontSize: s(15), fontWeight: '700' },
    failed: { alignItems: 'center', marginTop: s(8) },
    failedText: { color: colors.danger, fontSize: s(13), lineHeight: s(18), textAlign: 'center' },
    date: { color: colors.textMuted, fontSize: s(12), marginTop: s(8), textAlign: 'center' },
    buttons: { flexDirection: 'row', gap: s(10), marginTop: s(12) },
    button: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(7),
      minHeight: s(46),
      paddingHorizontal: s(8),
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.primary,
    },
    buttonPrimary: { backgroundColor: colors.primary },
    buttonText: { color: colors.primary, fontSize: s(15), fontWeight: '700', flexShrink: 1 },
    buttonTextPrimary: { color: colors.textWhite },
    dots: { flexDirection: 'row', justifyContent: 'center', marginTop: s(4) },
    dotTarget: { width: s(32), height: s(24), justifyContent: 'center', alignItems: 'center' },
    dot: { width: s(8), height: s(8), borderRadius: s(4), backgroundColor: colors.textHint, opacity: 0.5 },
    dotActive: { width: s(10), height: s(10), borderRadius: s(5), backgroundColor: colors.primary, opacity: 1 },
    limit: { color: colors.textMuted, fontSize: s(13), lineHeight: s(18), marginTop: s(12), textAlign: 'center' },
    photoActions: { flexDirection: 'row', gap: s(10), marginTop: s(4) },
    photoAction: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(6),
      minHeight: s(44),
    },
    changeText: { color: colors.primary, fontSize: s(14), fontWeight: '600' },
    removeText: { color: colors.danger, fontSize: s(14), fontWeight: '600' },
    disabled: { opacity: 0.5 },
  });
};

const getSharedStyles = shareStyles(getStyles);

export default HousePhotoButton;
