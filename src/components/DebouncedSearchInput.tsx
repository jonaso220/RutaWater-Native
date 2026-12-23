import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  StyleProp,
  TextInput,
  TextStyle,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';

export interface DebouncedSearchInputHandle {
  clear: () => void;
}

interface DebouncedSearchInputProps {
  onDebouncedChange: (term: string) => void;
  placeholder: string;
  placeholderTextColor: string;
  delayMs?: number;
  wrapperStyle: StyleProp<ViewStyle>;
  iconStyle: StyleProp<TextStyle>;
  inputStyle: StyleProp<TextStyle>;
  clearButtonStyle: StyleProp<ViewStyle>;
}

/**
 * Search box that owns its keystroke state. Only the debounced term reaches
 * the parent, so typing re-renders this input instead of the whole screen
 * (and its list) on every character.
 */
const DebouncedSearchInput = forwardRef<DebouncedSearchInputHandle, DebouncedSearchInputProps>(({
  onDebouncedChange,
  placeholder,
  placeholderTextColor,
  delayMs = 300,
  wrapperStyle,
  iconStyle,
  inputStyle,
  clearButtonStyle,
}, ref) => {
  const [value, setValue] = useState('');
  const onDebouncedChangeRef = useRef(onDebouncedChange);
  onDebouncedChangeRef.current = onDebouncedChange;
  const { t } = useTranslation();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPending = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleChangeText = useCallback((text: string) => {
    setValue(text);
    cancelPending();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onDebouncedChangeRef.current(text);
    }, delayMs);
  }, [delayMs]);

  const clear = useCallback(() => {
    cancelPending();
    setValue('');
    onDebouncedChangeRef.current('');
  }, []);

  useImperativeHandle(ref, () => ({ clear }), [clear]);

  useEffect(() => cancelPending, []);

  return (
    <View style={wrapperStyle}>
      <Ionicons name="search" size={18} color={placeholderTextColor} style={iconStyle} />
      <TextInput
        style={inputStyle}
        value={value}
        onChangeText={handleChangeText}
        placeholder={placeholder}
        placeholderTextColor={placeholderTextColor}
        autoCorrect={false}
      />
      {value.length > 0 && (
        <TouchableOpacity
          onPress={clear}
          style={clearButtonStyle}
          accessibilityRole="button"
          accessibilityLabel={t('directory.clearSearch')}
        >
          <Ionicons name="close" size={18} color={placeholderTextColor} />
        </TouchableOpacity>
      )}
    </View>
  );
});

export default React.memo(DebouncedSearchInput);
