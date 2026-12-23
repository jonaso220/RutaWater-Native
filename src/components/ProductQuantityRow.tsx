import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { ProductLabel } from './ProductIcon';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props {
  icon: string;
  label: string;
  quantity: number;
  onAdjust: (delta: number) => void;
  disabled?: boolean;
}

/** Un producto con sus botones de menos y más. Se destaca si lleva alguno. */
const ProductQuantityRow: React.FC<Props> = ({ icon, label, quantity, onAdjust, disabled }) => {
  const { colors } = useTheme();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const s = (v: number) => Math.round(v * fontScale);
  const selected = quantity > 0;

  return (
    <View style={[styles.row, selected && styles.rowSelected]}>
      <ProductLabel
        value={icon}
        label={label}
        size={s(20)}
        style={[styles.label, selected && styles.labelSelected]}
        containerStyle={styles.labelContainer}
      />
      <TouchableOpacity
        onPress={() => onAdjust(-1)}
        disabled={disabled || !selected}
        style={[styles.button, !selected && styles.buttonOff]}
        accessibilityRole="button"
        accessibilityLabel={`${label}: -1`}
      >
        <Ionicons name="remove" size={s(22)} color={colors.textSecondary} />
      </TouchableOpacity>
      <Text style={[styles.quantity, !selected && styles.quantityZero]}>{quantity}</Text>
      <TouchableOpacity
        onPress={() => onAdjust(1)}
        disabled={disabled}
        style={[styles.button, styles.buttonAdd]}
        accessibilityRole="button"
        accessibilityLabel={`${label}: +1`}
      >
        <Ionicons name="add" size={s(22)} color={colors.primaryText} />
      </TouchableOpacity>
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(6),
      minHeight: s(56),
      paddingLeft: s(12),
      paddingRight: s(6),
      borderRadius: s(12),
    },
    rowSelected: { backgroundColor: colors.primaryLighter },
    labelContainer: { flex: 1, minWidth: 0 },
    label: { flexShrink: 1, fontSize: s(16), color: colors.textSecondary },
    labelSelected: { fontWeight: '700', color: colors.textPrimary },
    button: {
      width: s(44),
      height: s(44),
      borderRadius: s(12),
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.sectionBackground,
    },
    buttonOff: { opacity: 0.4 },
    buttonAdd: { backgroundColor: colors.primaryLight },
    quantity: {
      minWidth: s(32),
      textAlign: 'center',
      fontSize: s(20),
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    quantityZero: { color: colors.textHint, fontWeight: '600' },
  });
};

export default ProductQuantityRow;
