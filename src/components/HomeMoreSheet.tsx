import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Pressable } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import ModalOverlay from './ModalOverlay';
import SettingsRow from './SettingsRow';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';

interface Props {
  visible: boolean;
  pendingTransferCount: number;
  onTransfers: () => void;
  onCalendar: () => void;
  onClose: () => void;
  fontScale?: number;
}

/** Atajos de Inicio que no se usan todos los días. */
const HomeMoreSheet: React.FC<Props> = ({
  visible, pendingTransferCount, onTransfers, onCalendar, onClose, fontScale = 1,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);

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
            <Text style={styles.title}>{t('home.more')}</Text>
            <TouchableOpacity
              style={styles.closeButton}
              onPress={onClose}
              hitSlop={{ top: 5, bottom: 5, left: 5, right: 5 }}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={Math.round(20 * fontScale)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
          <View style={styles.card}>
            <SettingsRow
              icon="swap-horizontal-outline"
              title={t('home.transfers')}
              value={pendingTransferCount > 0 ? t('home.transfersPending', { count: pendingTransferCount }) : undefined}
              onPress={onTransfers}
              first
            />
            <SettingsRow icon="calendar-outline" title={t('home.calendar')} onPress={onCalendar} />
          </View>
        </View>
      </View>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: colors.overlay,
      padding: s(16),
      paddingBottom: s(24),
    },
    sheet: {
      width: '100%',
      maxWidth: s(440),
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      padding: s(16),
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: s(12),
    },
    title: {
      color: colors.textPrimary,
      fontSize: s(18),
      fontWeight: '800',
    },
    closeButton: {
      width: s(34),
      height: s(34),
      borderRadius: s(17),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    card: {
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      overflow: 'hidden',
    },
  });
};

export default HomeMoreSheet;
