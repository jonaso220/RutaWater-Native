import React, { useMemo } from 'react';
import { View, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  onSave: () => void;
  onCancel: () => void;
  saving?: boolean;
}

/** Corregir un monto en su misma fila. */
const AmountEditRow: React.FC<Props> = ({ value, onChangeText, placeholder, onSave, onCancel, saving }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const iconSize = Math.round(22 * fontScale);

  return (
    <View style={styles.row}>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        keyboardType="numeric"
        placeholder={placeholder}
        placeholderTextColor={colors.textHint}
        autoFocus
      />
      <TouchableOpacity
        onPress={onCancel}
        style={styles.button}
        accessibilityRole="button"
        accessibilityLabel={t('cancel')}
      >
        <Ionicons name="close" size={iconSize} color={colors.textSecondary} />
      </TouchableOpacity>
      <TouchableOpacity
        onPress={onSave}
        style={[styles.button, styles.save, saving && styles.disabled]}
        disabled={saving}
        accessibilityRole="button"
        accessibilityLabel={t('save')}
      >
        <Ionicons name="checkmark" size={iconSize} color={colors.textWhite} />
      </TouchableOpacity>
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    row: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: s(8) },
    input: {
      flex: 1,
      height: s(46),
      paddingHorizontal: s(12),
      paddingVertical: 0,
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.inputBorder,
      backgroundColor: colors.card,
      fontSize: s(18),
      fontWeight: '700',
      color: colors.textPrimary,
    },
    button: {
      width: s(46),
      height: s(46),
      borderRadius: s(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.sectionBackground,
    },
    save: { backgroundColor: colors.primary },
    disabled: { opacity: 0.6 },
  });
};

export default AmountEditRow;
