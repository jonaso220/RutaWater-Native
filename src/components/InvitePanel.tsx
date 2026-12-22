import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AccessibilityInfo, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { reportError } from '../lib/crashReporting';
import { copyText } from '../utils/clipboard';
import { APP_STORE_URL, PLAY_STORE_URL } from '../constants/storeLinks';

export interface RoutePerson {
  id: string;
  name: string;
  isOwner: boolean;
  isSelf: boolean;
}

interface Props {
  routeName: string;
  /** Falta unos segundos cuando el servidor todavía lo está asignando. */
  code?: string;
  people: RoutePerson[];
  /** Sin esto no se puede quitar a nadie. */
  onRemove?: (person: RoutePerson) => void;
  disabled?: boolean;
  /** Qué ve la otra persona al entrar. */
  scopeHint: string;
}

const COPIED_MS = 2500;

/** Código de un reparto con los pasos para usarlo, y quiénes están adentro. */
const InvitePanel: React.FC<Props> = ({ routeName, code, people, onRemove, disabled, scopeHint }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
  }, []);

  const handleCopy = () => {
    if (!code) return;
    copyText(code);
    setCopied(true);
    AccessibilityInfo.announceForAccessibility(t('routes.codeCopied'));
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const handleShare = () => {
    if (!code) return;
    const message = t('routes.inviteMessage', {
      name: routeName,
      code,
      ios: APP_STORE_URL,
      android: PLAY_STORE_URL,
    });
    Share.share({ message }).catch((error) => reportError(error, 'Share route invite'));
  };

  const steps = [t('routes.step1'), t('routes.step2'), t('routes.step3')];

  return (
    <View>
      <View style={styles.codeCard}>
        <Text style={styles.codeLabel}>{t('routes.codeLabel')}</Text>
        {code ? (
          <Text
            style={styles.code}
            selectable
            numberOfLines={1}
            adjustsFontSizeToFit
            // Que el lector de pantalla lo deletree en vez de leer una palabra.
            accessibilityLabel={`${t('routes.codeLabel')}: ${code.split('').join(' ')}`}
          >
            {code}
          </Text>
        ) : (
          <View style={styles.codeLoading}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.hint}>{t('routes.codePreparing')}</Text>
          </View>
        )}
      </View>

      <TouchableOpacity
        style={[styles.primaryBtn, !code && styles.btnDisabled]}
        onPress={handleShare}
        disabled={!code}
        accessibilityRole="button"
      >
        <Ionicons name="paper-plane-outline" size={s(20)} color={colors.textWhite} />
        <Text style={styles.primaryBtnText}>{t('routes.sendInvite')}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.secondaryBtn, !code && styles.btnDisabled]}
        onPress={handleCopy}
        disabled={!code}
        accessibilityRole="button"
      >
        <Ionicons
          name={copied ? 'checkmark' : 'copy-outline'}
          size={s(20)}
          color={copied ? colors.successDark : colors.primary}
        />
        <Text style={[styles.secondaryBtnText, copied && styles.copiedText]}>
          {t(copied ? 'routes.codeCopied' : 'routes.copyCode')}
        </Text>
      </TouchableOpacity>

      <Text style={styles.section}>{t('routes.stepsTitle')}</Text>
      {steps.map((step, index) => (
        <View key={step} style={styles.step}>
          <View style={styles.stepNumber}>
            <Text style={styles.stepNumberText}>{index + 1}</Text>
          </View>
          <Text style={styles.stepText}>{step}</Text>
        </View>
      ))}
      <View style={styles.note}>
        <Ionicons name="diamond-outline" size={s(18)} color={colors.textMuted} />
        <Text style={styles.noteText}>{t('routes.guestPremium')}</Text>
      </View>
      <View style={styles.note}>
        <Ionicons name="eye-outline" size={s(18)} color={colors.textMuted} />
        <Text style={styles.noteText}>{scopeHint}</Text>
      </View>

      <Text style={styles.section}>{t('routes.peopleTitle', { count: people.length })}</Text>
      {people.map((person) => (
        <View key={person.id} style={styles.person}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{person.name.trim().charAt(0).toUpperCase() || '?'}</Text>
          </View>
          <View style={styles.personCopy}>
            <Text style={styles.personName} numberOfLines={1}>
              {person.name}{person.isSelf ? ` ${t('settings.youSuffix')}` : ''}
            </Text>
            <Text style={styles.personRole}>
              {t(person.isOwner ? 'settings.roleAdmin' : 'settings.roleMember')}
            </Text>
          </View>
          {onRemove && !person.isSelf && !person.isOwner && (
            <TouchableOpacity
              style={styles.removeBtn}
              onPress={() => onRemove(person)}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`${t('settings.removeMember')}: ${person.name}`}
            >
              <Text style={styles.removeText}>{t('settings.removeMember')}</Text>
            </TouchableOpacity>
          )}
        </View>
      ))}
      {people.length < 2 && <Text style={styles.hint}>{t('routes.peopleEmpty')}</Text>}
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    codeCard: {
      backgroundColor: colors.primaryLighter,
      borderRadius: s(16),
      paddingVertical: s(18),
      paddingHorizontal: s(12),
      alignItems: 'center',
      minHeight: s(108),
      justifyContent: 'center',
      marginBottom: s(12),
    },
    codeLabel: { fontSize: s(14), fontWeight: '600', color: colors.textSecondary },
    code: {
      fontSize: s(38),
      fontWeight: '800',
      letterSpacing: s(6),
      // El espacio entre letras también va después de la última.
      paddingLeft: s(6),
      color: colors.primaryDark,
      marginTop: s(4),
    },
    codeLoading: { flexDirection: 'row', alignItems: 'center', gap: s(8), marginTop: s(10) },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(8),
      minHeight: s(50),
      paddingHorizontal: s(16),
      borderRadius: s(12),
      backgroundColor: colors.primary,
    },
    primaryBtnText: { fontSize: s(17), fontWeight: '700', color: colors.textWhite },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s(8),
      minHeight: s(48),
      marginTop: s(8),
      paddingHorizontal: s(16),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
    },
    secondaryBtnText: { fontSize: s(16), fontWeight: '700', color: colors.primary },
    copiedText: { color: colors.successDark },
    btnDisabled: { opacity: 0.5 },
    section: {
      fontSize: s(16),
      fontWeight: '700',
      color: colors.textPrimary,
      marginTop: s(24),
      marginBottom: s(10),
    },
    step: { flexDirection: 'row', gap: s(12), marginBottom: s(12) },
    stepNumber: {
      width: s(26),
      height: s(26),
      borderRadius: s(13),
      backgroundColor: colors.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepNumberText: { fontSize: s(14), fontWeight: '800', color: colors.primaryDark },
    stepText: { flex: 1, fontSize: s(15), lineHeight: s(21), color: colors.textSecondary, paddingTop: s(2) },
    note: { flexDirection: 'row', gap: s(10), marginTop: s(6), paddingLeft: s(4) },
    noteText: { flex: 1, fontSize: s(14), lineHeight: s(19), color: colors.textMuted },
    hint: { fontSize: s(14), lineHeight: s(19), color: colors.textMuted },
    person: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      minHeight: s(56),
    },
    avatar: {
      width: s(36),
      height: s(36),
      borderRadius: s(18),
      backgroundColor: colors.sectionBackground,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: { fontSize: s(16), fontWeight: '700', color: colors.textSecondary },
    personCopy: { flex: 1, minWidth: 0 },
    personName: { fontSize: s(16), fontWeight: '600', color: colors.textPrimary },
    personRole: { fontSize: s(13), color: colors.textMuted, marginTop: s(1) },
    removeBtn: { minHeight: s(44), paddingHorizontal: s(10), justifyContent: 'center' },
    removeText: { fontSize: s(15), fontWeight: '600', color: colors.danger },
  });
};

export default InvitePanel;
