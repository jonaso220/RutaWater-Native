import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { useAuthContext } from '../context/AuthContext';
import { useGroupManagement } from '../hooks/useGroupManagement';
import InvitePanel, { RoutePerson } from './InvitePanel';

interface Props {
  routeName: string;
  isPremium: boolean;
  onSeePremium: () => void;
  onJoin: () => void;
  /** Dejó de compartirlo o salió: ya no hay nada que mostrar acá. */
  onStopped: () => void;
}

/**
 * El reparto principal se comparte con un grupo, que hay que activar una vez.
 * Los demás repartos ya nacen con su código.
 */
const PrimaryRoutePanel: React.FC<Props> = ({ routeName, isPremium, onSeePremium, onJoin, onStopped }) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const { user, groupData, isAdmin, setGroupData } = useAuthContext();
  const [loading, setLoading] = useState(false);
  const uid = user?.uid || '';

  const {
    members,
    handleCreateGroup,
    handleLeaveGroup,
    handleRemoveMember,
    handleDissolveGroup,
  } = useGroupManagement(
    { uid, email: user?.email || '', displayName: user?.displayName || '' },
    groupData,
    setGroupData,
    setLoading,
  );

  // Al dejar de compartir, los clientes pasan a un reparto aparte. Si esta
  // pantalla siguiera abierta, ofrecería el código de un principal ya vacío.
  const wasSharedRef = useRef(!!groupData);
  const isShared = !!groupData;
  useEffect(() => {
    if (wasSharedRef.current && !isShared) onStopped();
    wasSharedRef.current = isShared;
  }, [isShared, onStopped]);

  const people = useMemo<RoutePerson[]>(
    () => members.map((member) => ({
      id: member.id,
      name: member.displayName || member.email || t('settings.roleMember'),
      isOwner: member.role === 'admin',
      isSelf: member.id === uid,
    })),
    [members, uid, t],
  );

  if (groupData) {
    return (
      <View>
        <InvitePanel
          routeName={routeName}
          code={groupData.code}
          people={people}
          onRemove={isAdmin ? (person) => handleRemoveMember(person.id, person.name) : undefined}
          disabled={loading}
          scopeHint={t('routes.primaryScopeHint')}
        />
        <TouchableOpacity
          style={styles.dangerBtn}
          onPress={isAdmin ? handleDissolveGroup : handleLeaveGroup}
          disabled={loading}
          accessibilityRole="button"
        >
          {loading ? (
            <ActivityIndicator color={colors.danger} />
          ) : (
            <Text style={styles.dangerText}>
              {t(isAdmin ? 'settings.dissolveGroup' : 'settings.leaveGroup')}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View>
      <View style={styles.hero}>
        <Ionicons name="people" size={s(34)} color={colors.primary} />
        <Text style={styles.heroText}>{t('routes.primaryIntro')}</Text>
      </View>
      {isPremium ? (
        <>
          <TouchableOpacity
            style={[styles.primaryBtn, loading && styles.btnDisabled]}
            onPress={handleCreateGroup}
            disabled={loading}
            accessibilityRole="button"
            accessibilityState={{ disabled: loading, busy: loading }}
          >
            {loading
              ? <ActivityIndicator color={colors.textWhite} />
              : <Text style={styles.primaryBtnText}>{t('routes.getCode')}</Text>}
          </TouchableOpacity>
          <Text style={styles.hint}>{t('routes.getCodeHint')}</Text>
          <TouchableOpacity
            style={styles.linkBtn}
            onPress={onJoin}
            disabled={loading}
            accessibilityRole="button"
          >
            <Text style={styles.linkText}>{t('routes.haveCode')}</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <Text style={styles.hint}>{t('settings.groupsPremiumMsg')}</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={onSeePremium} accessibilityRole="button">
            <Text style={styles.primaryBtnText}>{t('settings.getPremium')}</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    hero: {
      alignItems: 'center',
      gap: s(10),
      padding: s(18),
      borderRadius: s(16),
      backgroundColor: colors.primaryLighter,
      marginBottom: s(14),
    },
    heroText: { fontSize: s(16), lineHeight: s(22), color: colors.textSecondary, textAlign: 'center' },
    primaryBtn: {
      minHeight: s(50),
      borderRadius: s(12),
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    primaryBtnText: { fontSize: s(17), fontWeight: '700', color: colors.textWhite },
    btnDisabled: { opacity: 0.6 },
    hint: {
      fontSize: s(14),
      lineHeight: s(19),
      color: colors.textMuted,
      textAlign: 'center',
      marginVertical: s(10),
    },
    linkBtn: { minHeight: s(44), alignItems: 'center', justifyContent: 'center' },
    linkText: { fontSize: s(16), fontWeight: '700', color: colors.primary },
    dangerBtn: {
      minHeight: s(48),
      marginTop: s(20),
      borderRadius: s(12),
      backgroundColor: colors.dangerLight,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    dangerText: { fontSize: s(16), fontWeight: '700', color: colors.danger },
  });
};

export default PrimaryRoutePanel;
