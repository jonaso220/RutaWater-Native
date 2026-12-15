import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Linking, Pressable, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import {
  ImageLibraryOptions, launchCamera, launchImageLibrary,
} from 'react-native-image-picker';
import { fbAuth } from '../config/firebase';
import { reportError } from '../lib/crashReporting';
import {
  HousePhotoTooLargeError, loadHousePhoto, removeHousePhoto, saveHousePhoto,
} from '../services/housePhotos';
import { useClientsStore } from '../stores/clientsStore';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { Client } from '../types';
import { getClientLocationForDay } from '../utils/clientAddresses';
import { getHousePhoto } from '../utils/housePhotos';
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
}

type ImageState = { id: string; uri: string | null; status: 'loading' | 'ready' | 'missing' };

const HousePhotoModal: React.FC<Props & { visible: boolean; onClose: () => void }> = ({
  client, visitDay, fontScale = 1, visible, onClose,
}) => {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const photo = getHousePhoto(client, visitDay);
  const photoId = photo?.id;
  const address = getClientLocationForDay(client, visitDay).address;
  const [image, setImage] = useState<ImageState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible || !photoId) return undefined;
    let active = true;
    setImage({ id: photoId, uri: null, status: 'loading' });
    loadHousePhoto(photoId)
      .catch(() => null)
      .then((uri) => {
        if (active) setImage({ id: photoId, uri, status: uri ? 'ready' : 'missing' });
      });
    return () => { active = false; };
  }, [visible, photoId, attempt]);

  const change = () => ({
    client,
    day: visitDay,
    clients: useClientsStore.getState().clients,
    userId: fbAuth.currentUser?.uid || client.userId,
    // La foto queda en el mismo reparto que la ficha.
    groupId: client.groupId || undefined,
  });

  const pick = async (source: 'camera' | 'library') => {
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
      await saveHousePhoto(change(), base64);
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
    Alert.alert(t('housePhoto.removeTitle'), t('housePhoto.removeMessage'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('housePhoto.remove'),
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            await removeHousePhoto(change());
            onClose();
          } catch (error) {
            reportError(error, 'Error removing house photo');
            Alert.alert(t('error'), t('housePhoto.saveError'));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  // Al reemplazarla, la imagen anterior no debe verse como si fuera la nueva.
  const current = image && image.id === photoId ? image : null;
  const loading = busy || (!!photoId && (!current || current.status === 'loading'));

  const renderPhoto = () => {
    if (loading) return <ActivityIndicator size="large" color={colors.primary} />;
    if (current?.uri) {
      return (
        <Image
          source={{ uri: current.uri }}
          style={styles.image}
          resizeMode="contain"
          accessibilityRole="image"
          accessibilityLabel={`${t('housePhoto.title')}: ${client.name}`}
        />
      );
    }
    return (
      <View style={styles.empty}>
        <Ionicons name={photoId ? 'cloud-offline-outline' : 'home-outline'} size={s(40)} color={colors.textHint} />
        <Text style={styles.emptyText}>{t(photoId ? 'housePhoto.loadError' : 'housePhoto.empty')}</Text>
        {!!photoId && (
          <TouchableOpacity onPress={() => setAttempt((n) => n + 1)} style={styles.retry} accessibilityRole="button">
            <Text style={styles.retryText}>{t('housePhoto.retry')}</Text>
          </TouchableOpacity>
        )}
      </View>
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

          <View style={styles.frame}>{renderPhoto()}</View>
          {!!photo?.at && (
            <Text style={styles.date}>
              {t('housePhoto.savedOn', { date: new Date(photo.at).toLocaleDateString(i18n.language) })}
            </Text>
          )}

          <View style={styles.buttons}>
            <TouchableOpacity
              style={[styles.button, !photoId && styles.buttonPrimary, busy && styles.disabled]}
              onPress={() => pick('camera')}
              disabled={busy}
              accessibilityRole="button"
            >
              <Ionicons name="camera-outline" size={s(19)} color={photoId ? colors.primary : colors.textWhite} />
              <Text style={[styles.buttonText, !photoId && styles.buttonTextPrimary]}>
                {t(photoId ? 'housePhoto.retake' : 'housePhoto.take')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, busy && styles.disabled]}
              onPress={() => pick('library')}
              disabled={busy}
              accessibilityRole="button"
            >
              <Ionicons name="images-outline" size={s(19)} color={colors.primary} />
              <Text style={styles.buttonText}>{t('housePhoto.choose')}</Text>
            </TouchableOpacity>
          </View>
          {!!photoId && (
            <TouchableOpacity
              style={[styles.removeButton, busy && styles.disabled]}
              onPress={confirmRemove}
              disabled={busy}
              accessibilityRole="button"
            >
              <Ionicons name="trash-outline" size={s(17)} color={colors.danger} />
              <Text style={styles.removeText}>{t('housePhoto.remove')}</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </ModalOverlay>
  );
};

/** Etiqueta de la tarjeta: «Añadir foto», o «Ver casa» si ya la tiene. */
const HousePhotoButton: React.FC<Props> = ({ client, visitDay, fontScale = 1 }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const [open, setOpen] = useState(false);
  // Se monta al primer uso: cientos de tarjetas no cargan cada una su modal.
  const [mounted, setMounted] = useState(false);
  const hasPhoto = !!getHousePhoto(client, visitDay);
  const label = t(hasPhoto ? 'housePhoto.view' : 'housePhoto.add');

  return (
    <>
      <TouchableOpacity
        style={[styles.badge, hasPhoto && styles.badgeFilled]}
        onPress={() => { setMounted(true); setOpen(true); }}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${client.name}`}
      >
        <Ionicons
          name={hasPhoto ? 'image' : 'camera-outline'}
          size={Math.round(13 * fontScale)}
          color={hasPhoto ? colors.primaryText : colors.primary}
        />
        <Text style={[styles.badgeText, hasPhoto && styles.badgeTextFilled]}>{label}</Text>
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
    image: { width: '100%', height: '100%' },
    empty: { alignItems: 'center', gap: s(10), paddingHorizontal: s(24) },
    emptyText: { color: colors.textMuted, fontSize: s(14), lineHeight: s(20), textAlign: 'center' },
    retry: { paddingVertical: s(8), paddingHorizontal: s(14) },
    retryText: { color: colors.primary, fontSize: s(15), fontWeight: '700' },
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
    removeButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(6),
      minHeight: s(44),
      marginTop: s(4),
    },
    removeText: { color: colors.danger, fontSize: s(14), fontWeight: '600' },
    disabled: { opacity: 0.5 },
  });
};

export default HousePhotoButton;
