import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props {
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** Vuelve al paso anterior dentro de la misma ventana. */
  onBack?: () => void;
  closeDisabled?: boolean;
  /** Acción a la izquierda del botón de cerrar. */
  action?: React.ReactNode;
  /** Datos debajo del título, como un total. */
  children?: React.ReactNode;
}

/** Encabezado común de las ventanas que se abren desde Inicio. */
const SheetHeader: React.FC<Props> = ({ title, subtitle, onClose, onBack, closeDisabled, action, children }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);

  return (
    <View style={styles.header}>
      {!!onBack && (
        <TouchableOpacity
          onPress={onBack}
          style={styles.closeButton}
          disabled={closeDisabled}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Ionicons name="chevron-back" size={Math.round(20 * fontScale)} color={colors.textMuted} />
        </TouchableOpacity>
      )}
      <View style={styles.copy}>
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">{title}</Text>
        {!!subtitle && <Text style={styles.subtitle} numberOfLines={2}>{subtitle}</Text>}
        {children}
      </View>
      {action}
      <TouchableOpacity
        onPress={onClose}
        style={styles.closeButton}
        disabled={closeDisabled}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        accessibilityRole="button"
        accessibilityLabel={t('close')}
      >
        <Ionicons name="close" size={Math.round(20 * fontScale)} color={colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(10),
      paddingHorizontal: s(16),
      paddingTop: s(16),
      paddingBottom: s(12),
    },
    copy: { flex: 1, minWidth: 0 },
    title: { fontSize: s(20), fontWeight: '800', color: colors.textPrimary },
    subtitle: { fontSize: s(15), color: colors.textMuted, marginTop: s(2) },
    closeButton: {
      width: s(36),
      height: s(36),
      borderRadius: s(18),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
};

export default SheetHeader;
