import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props {
  icon: string;
  title: string;
  onPress: () => void;
  subtitle?: string;
  // Valor actual, a la derecha.
  value?: string;
  // Actúa en el momento en vez de abrir otra pantalla: va sin flecha.
  action?: boolean;
  // Función Premium: candado en lugar de flecha.
  locked?: boolean;
  loading?: boolean;
  disabled?: boolean;
  color?: string;
  // La primera de la tarjeta no lleva línea arriba.
  first?: boolean;
}

/** Fila de Ajustes: ícono, título y, según el caso, descripción, valor y flecha. */
const SettingsRow: React.FC<Props> = ({
  icon, title, onPress, subtitle, value, action, locked, loading, disabled, color, first,
}) => {
  const { colors } = useTheme();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);

  return (
    <TouchableOpacity
      style={styles.row}
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.6}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
    >
      {!first && <View style={styles.divider} />}
      <Ionicons name={icon} size={s(22)} color={color || colors.primary} style={styles.icon} />
      <View style={styles.text}>
        <Text style={[styles.title, !!color && { color }]}>{title}</Text>
        {!!subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
      </View>
      {!!value && <Text style={styles.value} numberOfLines={1}>{value}</Text>}
      {loading ? (
        <ActivityIndicator size="small" color={colors.primary} />
      ) : locked ? (
        <Ionicons name="lock-closed" size={s(18)} color={colors.textHint} />
      ) : !action ? (
        <Ionicons name="chevron-forward" size={s(18)} color={colors.textHint} />
      ) : null}
    </TouchableOpacity>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      minHeight: s(52),
      paddingVertical: s(12),
      paddingHorizontal: s(16),
    },
    divider: {
      position: 'absolute',
      top: 0,
      right: 0,
      left: s(52),
      height: 1,
      backgroundColor: colors.cardBorder,
    },
    icon: {
      width: s(24),
      textAlign: 'center',
    },
    text: {
      flex: 1,
    },
    title: {
      fontSize: s(16),
      fontWeight: '600',
      color: colors.textPrimary,
    },
    subtitle: {
      fontSize: s(13),
      color: colors.textMuted,
      marginTop: s(2),
    },
    value: {
      fontSize: s(14),
      color: colors.textMuted,
      maxWidth: s(120),
    },
  });
};

export default SettingsRow;
