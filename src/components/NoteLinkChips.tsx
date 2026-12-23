import React, { useCallback, useMemo } from 'react';
import {
  Alert, Clipboard, Linking, Platform, StyleSheet, Text, ToastAndroid, TouchableOpacity, View,
  StyleProp, ViewStyle,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { shareStyles } from '../utils/sharedStyles';
import { splitNoteLinks } from '../utils/noteLinks';

// Abrir y copiar un enlace de una nota, con los mismos avisos en todos lados.
export const useNoteLinkActions = () => {
  const { t } = useTranslation();
  const open = useCallback((url: string) => {
    Linking.openURL(url).catch(() => Alert.alert(t('error'), t('directory.errorLink')));
  }, [t]);
  const copy = useCallback((url: string) => {
    Clipboard.setString(url);
    if (Platform.OS !== 'android') {
      Alert.alert(t('directory.linkCopied'));
    } else if (Number(Platform.Version) < 33) {
      // Desde Android 13 el sistema ya muestra su propio aviso al copiar.
      ToastAndroid.show(t('directory.linkCopied'), ToastAndroid.SHORT);
    }
  }, [t]);
  return { open, copy };
};

interface NoteLinkChipsProps {
  text: string;
  scale?: number;
  style?: StyleProp<ViewStyle>;
}

// Un botón por cada enlace de la nota. Hace falta además del enlace dentro del
// texto: la tarjeta corta la nota a tres renglones y el editor es un campo de
// texto, así que un enlace al final de una nota larga no se podía tocar.
const NoteLinkChips: React.FC<NoteLinkChipsProps> = ({ text, scale = 1, style }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { open, copy } = useNoteLinkActions();
  const styles = getSharedStyles(colors, scale);
  const urls = useMemo(() => {
    const found = splitNoteLinks(text).map((segment) => segment.url).filter(Boolean) as string[];
    return Array.from(new Set(found));
  }, [text]);

  if (urls.length === 0) return null;
  return (
    <View style={[styles.list, style]}>
      {urls.map((url) => (
        <TouchableOpacity
          key={url}
          style={styles.chip}
          onPress={() => open(url)}
          onLongPress={() => copy(url)}
          activeOpacity={0.65}
          accessibilityRole="link"
          accessibilityLabel={`${t('directory.openLink')}: ${url}`}
          accessibilityHint={t('directory.linkHint')}
        >
          <Ionicons name="link" size={Math.round(15 * scale)} color={colors.primary} />
          <Text style={styles.label} numberOfLines={1} ellipsizeMode="middle">
            {url.replace(/^https?:\/\/(www\.)?/i, '')}
          </Text>
          <Ionicons name="open-outline" size={Math.round(14 * scale)} color={colors.primary} />
        </TouchableOpacity>
      ))}
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (value: number) => Math.round(value * scale);
  return StyleSheet.create({
    list: { gap: s(6) },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(6),
      minHeight: s(36),
      paddingVertical: s(6),
      paddingHorizontal: s(10),
      borderRadius: s(10),
      borderWidth: 1,
      borderColor: colors.primaryBorder,
      backgroundColor: colors.card,
    },
    label: {
      flex: 1,
      color: colors.primary,
      fontSize: s(13),
      fontWeight: '600',
      textDecorationLine: 'underline',
    },
  });
};

const getSharedStyles = shareStyles(getStyles);

export default React.memo(NoteLinkChips);
