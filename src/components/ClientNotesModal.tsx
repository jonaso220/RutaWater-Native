import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { Client } from '../types';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { getModalWidth } from '../utils/helpers';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import NoteLinkChips from './NoteLinkChips';

interface ClientNotesModalProps {
  visible: boolean;
  client: Client | null;
  onSave: (clientId: string, data: Partial<Client>) => Promise<boolean>;
  onClose: () => void;
}

const ClientNotesModal: React.FC<ClientNotesModalProps> = ({
  visible,
  client,
  onSave,
  onClose,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { fontScale } = useLayout();
  const styles = useMemo(
    () => getStyles(colors, getModalWidth(width), fontScale),
    [colors, fontScale, width],
  );
  const inputRef = useRef<TextInput>(null);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!visible || !client) return;
    setNotes(client.notes || '');
    setSaving(false);
    savingRef.current = false;
    const timer = setTimeout(() => inputRef.current?.focus(), 240);
    return () => clearTimeout(timer);
  }, [client?.id, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!client) return null;

  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    let saved = false;
    try {
      saved = await onSave(client.id, { notes });
    } catch {
      saved = false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    if (!saved) {
      Alert.alert(t('error'), t('clientNotesModal.saveError'));
      return;
    }
    onClose();
  };

  const requestClose = () => {
    if (savingRef.current) return;
    if (notes === (client.notes || '')) {
      onClose();
      return;
    }
    Alert.alert(t('editModal.discardTitle'), t('editModal.discardMsg'), [
      { text: t('editModal.keepEditing'), style: 'cancel' },
      { text: t('editModal.discard'), style: 'destructive', onPress: onClose },
    ]);
  };

  return (
    <ModalOverlay visible={visible} onClose={requestClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <View style={styles.modal}>
          <SheetHeader
            title={client.name}
            subtitle={t('clientNotesModal.eyebrow')}
            onClose={requestClose}
            closeDisabled={saving}
          />

          <View style={styles.body}>
            <View style={styles.inputContainer}>
              <TextInput
                ref={inputRef}
                accessibilityLabel={t('clientNotesModal.label')}
                style={styles.input}
                value={notes}
                onChangeText={setNotes}
                placeholder={t('clientNotesModal.placeholder')}
                placeholderTextColor={colors.textHint}
                multiline
                numberOfLines={6}
                textAlignVertical="top"
                editable={!saving}
              />
              {notes.length > 0 && (
                <TouchableOpacity
                  onPress={() => setNotes('')}
                  disabled={saving}
                  style={styles.clearButton}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('clientNotesModal.clear')}
                >
                  <Ionicons name="close-circle" size={20} color={colors.textMuted} />
                </TouchableOpacity>
              )}
            </View>
            <NoteLinkChips text={notes} scale={fontScale} style={styles.links} />
          </View>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.saveButton, saving && styles.buttonDisabled]}
              onPress={handleSave}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel={t('clientNotesModal.save')}
            >
              <Text style={styles.saveButtonText}>{t('clientNotesModal.save')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, modalWidth: number | undefined, scale: number) => {
  const s = (value: number) => Math.round(value * scale);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.overlay,
      padding: s(16),
    },
    modal: {
      width: modalWidth || '100%',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    body: { padding: s(16), paddingTop: s(4) },
    inputContainer: {
      minHeight: s(150),
      borderRadius: s(14),
      backgroundColor: colors.inputBackground,
      borderWidth: 1,
      borderColor: colors.inputBorder,
      padding: s(12),
    },
    input: {
      minHeight: s(126),
      color: colors.textPrimary,
      fontSize: s(16),
      lineHeight: s(22),
      padding: 0,
      paddingRight: s(28),
    },
    clearButton: {
      position: 'absolute',
      top: s(8),
      right: s(8),
      padding: s(4),
    },
    links: { marginTop: s(10) },
    footer: {
      padding: s(16),
      borderTopWidth: 1,
      borderTopColor: colors.cardBorder,
    },
    saveButton: {
      minHeight: s(48),
      borderRadius: s(12),
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.primary,
    },
    saveButtonText: {
      color: colors.textWhite,
      fontSize: s(16),
      fontWeight: '800',
    },
    buttonDisabled: { opacity: 0.6 },
  });
};

export default React.memo(ClientNotesModal);
