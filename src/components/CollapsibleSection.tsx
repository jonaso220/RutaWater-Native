import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props {
  icon: string;
  title: string;
  // Lo cargado en la sección, a la vista mientras está cerrada.
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

/** Tarjeta de formulario que se abre y se cierra tocando su título. */
const CollapsibleSection: React.FC<Props> = ({ icon, title, summary, open, onToggle, children }) => {
  const { colors } = useTheme();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);

  return (
    <View style={styles.card}>
      <TouchableOpacity
        style={styles.header}
        onPress={onToggle}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Ionicons name={icon} size={s(22)} color={colors.primary} style={styles.icon} />
        <View style={styles.headerText}>
          <Text style={styles.title}>{title}</Text>
          {!open && !!summary && <Text style={styles.summary} numberOfLines={2}>{summary}</Text>}
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={s(18)} color={colors.textHint} />
      </TouchableOpacity>
      {open && <View style={styles.content}>{children}</View>}
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    card: {
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      marginBottom: s(10),
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      minHeight: s(56),
      paddingVertical: s(10),
      paddingHorizontal: s(14),
    },
    icon: {
      width: s(24),
      textAlign: 'center',
    },
    headerText: {
      flex: 1,
    },
    title: {
      fontSize: s(16),
      fontWeight: '700',
      color: colors.textPrimary,
    },
    summary: {
      fontSize: s(14),
      color: colors.textMuted,
      marginTop: s(2),
    },
    content: {
      paddingHorizontal: s(14),
      paddingBottom: s(14),
    },
  });
};

export default CollapsibleSection;
