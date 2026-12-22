import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { joinByCode, JoinResult } from '../services/joinByCode';
import { readCopiedText } from '../utils/clipboard';
import {
  findInviteCode,
  hasImpossibleCharacter,
  INVITE_CODE_LENGTH,
  isCompleteInviteCode,
  readInviteCode,
} from '../utils/inviteCode';

type JoinedRoute = Extract<JoinResult, { route: string }>;

interface Props {
  /** Ya comparte su reparto principal con un grupo. */
  isInGroup: boolean;
  onJoined: (code: string, result: JoinedRoute) => void;
  onPremiumRequired: () => void;
  onBusyChange: (busy: boolean) => void;
}

const ERROR_TEXT = {
  not_found: 'routes.joinNotFound',
  has_personal_data: 'routes.joinHasPersonalData',
  in_other_group: 'routes.joinInOtherGroup',
  too_many: 'routes.joinTooMany',
  offline: 'routes.joinOffline',
  error: 'routes.joinFailed',
} as const;

/** Escribir o pegar el código que mandó otra persona. */
const JoinRouteForm: React.FC<Props> = ({ isInGroup, onJoined, onPremiumRequired, onBusyChange }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const [code, setCode] = useState('');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const joiningRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const changeCode = (text: string) => {
    const next = readInviteCode(text);
    setCode(next);
    setErrorKey(hasImpossibleCharacter(next) ? 'routes.joinImpossibleCharacter' : null);
  };

  const handlePaste = async () => {
    const text = await readCopiedText().catch(() => '');
    if (!mountedRef.current) return;
    const pasted = findInviteCode(text);
    if (pasted) changeCode(pasted);
    else setErrorKey('routes.pasteEmpty');
  };

  const handleJoin = async () => {
    if (joiningRef.current || !isCompleteInviteCode(code)) return;
    joiningRef.current = true;
    setJoining(true);
    setErrorKey(null);
    onBusyChange(true);
    const result = await joinByCode(code, isInGroup);
    joiningRef.current = false;
    onBusyChange(false);
    if (!mountedRef.current) return;
    setJoining(false);
    if ('route' in result) onJoined(code, result);
    else if (result.status === 'premium_required') onPremiumRequired();
    else setErrorKey(ERROR_TEXT[result.status]);
  };

  const canJoin = isCompleteInviteCode(code) && !joining;

  return (
    <View>
      <Text style={styles.intro}>{t('routes.joinIntro')}</Text>
      <TextInput
        style={[styles.input, !!errorKey && styles.inputError]}
        value={code}
        onChangeText={changeCode}
        placeholder={t('routes.joinPlaceholder')}
        placeholderTextColor={colors.textHint}
        accessibilityLabel={t('routes.codeLabel')}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        editable={!joining}
        returnKeyType="join"
        onSubmitEditing={handleJoin}
        // Sin maxLength: cortaría la invitación entera al pegarla.
      />
      {errorKey ? (
        <View style={styles.error} accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle" size={Math.round(18 * fontScale)} color={colors.danger} />
          <Text style={styles.errorText}>{t(errorKey)}</Text>
        </View>
      ) : (
        <Text style={styles.hint}>
          {code.length === 0
            ? t('routes.joinHint')
            : t('routes.joinProgress', { count: code.length, total: INVITE_CODE_LENGTH })}
        </Text>
      )}
      <TouchableOpacity
        style={[styles.primaryBtn, !canJoin && styles.btnDisabled]}
        onPress={handleJoin}
        disabled={!canJoin}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canJoin, busy: joining }}
      >
        {joining
          ? <ActivityIndicator color={colors.textWhite} />
          : <Text style={styles.primaryBtnText}>{t('routes.joinAction')}</Text>}
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.pasteBtn}
        onPress={handlePaste}
        disabled={joining}
        accessibilityRole="button"
      >
        <Ionicons name="clipboard-outline" size={Math.round(20 * fontScale)} color={colors.primary} />
        <Text style={styles.pasteText}>{t('routes.pasteCode')}</Text>
      </TouchableOpacity>
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    intro: { fontSize: s(15), lineHeight: s(21), color: colors.textSecondary, marginBottom: s(14) },
    input: {
      minHeight: s(64),
      borderRadius: s(14),
      borderWidth: 1.5,
      borderColor: colors.inputBorder,
      backgroundColor: colors.inputBackground,
      color: colors.textPrimary,
      fontSize: s(28),
      fontWeight: '800',
      // Sin letterSpacing: iOS reutiliza el campo nativo y el siguiente que se
      // abre, como el buscador del Directorio, quedaba con las letras separadas.
      textAlign: 'center',
      paddingVertical: s(8),
      paddingHorizontal: s(12),
    },
    inputError: { borderColor: colors.danger },
    hint: { fontSize: s(14), lineHeight: s(19), color: colors.textMuted, marginTop: s(8), textAlign: 'center' },
    error: { flexDirection: 'row', gap: s(8), marginTop: s(10) },
    errorText: { flex: 1, fontSize: s(15), lineHeight: s(21), color: colors.danger },
    primaryBtn: {
      minHeight: s(50),
      marginTop: s(18),
      borderRadius: s(12),
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    primaryBtnText: { fontSize: s(17), fontWeight: '700', color: colors.textWhite },
    btnDisabled: { opacity: 0.5 },
    pasteBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(8),
      minHeight: s(48),
      marginTop: s(8),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
    },
    pasteText: { fontSize: s(16), fontWeight: '700', color: colors.primary },
  });
};

export default JoinRouteForm;
