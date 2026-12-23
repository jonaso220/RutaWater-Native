import React, { useMemo } from 'react';
import { View, Text, TextInput, TextInputProps, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';

interface Props extends Omit<TextInputProps, 'style' | 'value' | 'onChangeText'> {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
}

/** Campo de texto con su título arriba y un botón para vaciarlo. */
const FormField: React.FC<Props> = ({ label, value, onChangeText, multiline, ...inputProps }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={[styles.box, multiline && styles.boxMultiline]}>
        <TextInput
          {...inputProps}
          multiline={multiline}
          style={[styles.input, multiline && styles.inputMultiline]}
          value={value}
          onChangeText={onChangeText}
          placeholderTextColor={colors.textHint}
          accessibilityLabel={label}
        />
        {value.length > 0 && (
          <TouchableOpacity
            onPress={() => onChangeText('')}
            style={styles.clear}
            accessibilityRole="button"
            accessibilityLabel={`${t('clearField')}: ${label}`}
          >
            <Ionicons name="close-circle" size={Math.round(20 * fontScale)} color={colors.textHint} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    label: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary, marginBottom: s(6) },
    box: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: s(48),
      paddingLeft: s(14),
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.inputBorder,
      backgroundColor: colors.inputBackground,
    },
    boxMultiline: { alignItems: 'flex-start' },
    input: { flex: 1, padding: 0, paddingRight: s(8), fontSize: s(17), color: colors.textPrimary },
    inputMultiline: { minHeight: s(96), paddingVertical: s(12), textAlignVertical: 'top' },
    clear: { width: s(44), height: s(46), alignItems: 'center', justifyContent: 'center' },
  });
};

export default FormField;
