import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import SheetKeyboardView from './SheetKeyboardView';
import FormField from './FormField';
import InvitePanel, { RoutePerson } from './InvitePanel';
import JoinRouteForm from './JoinRouteForm';
import PrimaryRoutePanel from './PrimaryRoutePanel';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { getModalWidth } from '../utils/helpers';
import { useLayout } from '../hooks/useLayout';
import { CreatedProfile, PRIMARY_PROFILE_ID, Profile, useProfileStore } from '../stores/profileStore';
import { useAuthContext } from '../context/AuthContext';
import { useSubscriptionStore } from '../stores/subscriptionStore';

type Step =
  | { name: 'list' }
  | { name: 'create' }
  | { name: 'join' }
  | { name: 'edit'; id: string }
  // `created`: recién creado; sirve hasta que el reparto llega a la lista.
  | { name: 'invite'; id: string; created?: CreatedProfile }
  | { name: 'joined'; code: string; route: 'profile' | 'primary'; already: boolean };

interface ProfilesModalProps {
  visible: boolean;
  onClose: () => void;
  // 'manage' (Ajustes): cada reparto muestra sus opciones.
  // 'quick' (chip del Inicio): lista corta para cambiar; opciones solo en el activo.
  mode?: 'manage' | 'quick';
  /** Abre directo en invitar al reparto en uso. */
  startOnInvite?: boolean;
}

const MAX_NAME_LENGTH = 80;

type SheetProps = Required<Omit<ProfilesModalProps, 'visible'>> & {
  backRef: React.MutableRefObject<(() => void) | null>;
};

const ProfilesSheet: React.FC<SheetProps> = ({ onClose, mode, startOnInvite, backRef }) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { user, groupData } = useAuthContext();
  const navigation = useNavigation<any>();
  const { width: windowWidth } = useWindowDimensions();
  const { fontScale } = useLayout();
  const s = (v: number) => Math.round(v * fontScale);
  const isTablet = windowWidth >= 600;
  const modalWidth = getModalWidth(windowWidth);
  const styles = useMemo(
    () => getStyles(colors, isTablet, modalWidth, fontScale),
    [colors, isTablet, modalWidth, fontScale],
  );

  const profiles = useProfileStore((st) => st.profiles);
  const activeProfileId = useProfileStore((st) => st.activeProfileId);
  const activeProfile = useProfileStore((st) => st.activeProfile);
  const setActiveProfile = useProfileStore((st) => st.setActiveProfile);
  const createProfile = useProfileStore((st) => st.createProfile);
  const renameProfile = useProfileStore((st) => st.renameProfile);
  const deleteProfile = useProfileStore((st) => st.deleteProfile);
  const removeMember = useProfileStore((st) => st.removeMember);
  const leaveProfile = useProfileStore((st) => st.leaveProfile);
  const isPremium = useSubscriptionStore((st) => st.isPremium);
  const subscriptionLoading = useSubscriptionStore((st) => st.loading || st.promoLoading);

  // La primera pantalla de esta apertura: desde ahí, Atrás cierra.
  const [entry] = useState<Step>(
    startOnInvite ? { name: 'invite', id: activeProfileId } : { name: 'list' },
  );
  const [view, setView] = useState<Step>(entry);
  const [nameDraft, setNameDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const scrollRef = useRef<ScrollView>(null);

  const myUid = user?.uid || '';
  const profile = 'id' in view ? profiles.find((p) => p.id === view.id) || null : null;

  const show = (next: Step) => {
    setNameDraft(next.name === 'edit' ? profiles.find((p) => p.id === next.id)?.name || '' : '');
    setView(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const setBusyState = (value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  };

  const runMutation = async (mutation: () => Promise<void>): Promise<boolean> => {
    if (busyRef.current) return false;
    setBusyState(true);
    try {
      await mutation();
      return true;
    } catch {
      Alert.alert(t('error'), t('settings.profileOperationError'));
      return false;
    } finally {
      setBusyState(false);
    }
  };

  // El reparto que se estaba mirando dejó de existir o ya no es suyo.
  const lostProfile = 'id' in view && !profile && !('created' in view && view.created);
  useEffect(() => {
    if (lostProfile) setView({ name: 'list' });
  }, [lostProfile]);

  /** El nombre se guarda también al salir sin tocar «Guardar». */
  const saveName = async (): Promise<boolean> => {
    if (view.name !== 'edit' || !profile) return true;
    const name = nameDraft.trim();
    if (!name || name === profile.name) return true;
    return runMutation(() => renameProfile(profile.id, name));
  };

  const handleClose = async () => {
    if (busyRef.current || !await saveName()) return;
    onClose();
  };

  const isEntryView = view.name === 'list' || view === entry;

  const handleBack = async () => {
    if (busyRef.current || !await saveName()) return;
    if (isEntryView) onClose();
    else show(entry);
  };

  useEffect(() => {
    backRef.current = () => { void handleBack(); };
    return () => { backRef.current = null; };
  });

  const goToPaywall = () => {
    onClose();
    // iOS no presenta el Paywall mientras esta ventana se está cerrando.
    setTimeout(() => navigation.navigate('Paywall'), 350);
  };

  const askForPremium = () => {
    Alert.alert(t('settings.profilesPremiumTitle'), t('settings.profilesPremiumMsg'), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('home.seePremium'), onPress: goToPaywall },
    ]);
  };

  const openPremiumView = (next: Step) => {
    // Mientras se consulta el plan se deja pasar: el servidor lo controla igual.
    if (!isPremium && !subscriptionLoading) askForPremium();
    else show(next);
  };

  const switchTo = (id: string) => {
    if (id !== activeProfileId) {
      // El cambio de perfil es optimista: se aplica localmente en el mismo toque.
      void setActiveProfile(id).catch(() => {
        Alert.alert(t('error'), t('settings.profileOperationError'));
      });
    }
    onClose();
  };

  const openRoute = (id: string) => {
    switchTo(id);
    navigation.navigate('Inicio');
  };

  const handleCreate = async () => {
    const name = nameDraft.trim();
    if (!name) return;
    if (!isPremium) {
      askForPremium();
      return;
    }
    await runMutation(async () => {
      const created = await createProfile(name);
      show(created ? { name: 'invite', id: created.id, created } : { name: 'list' });
    });
  };

  const handleSaveName = async () => {
    if (await saveName()) show({ name: 'list' });
  };

  const handleDelete = (target: Profile) => {
    Alert.alert(t('settings.deleteProfileTitle'), t('settings.deleteProfileMsg', { name: target.name }), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('delete'),
        style: 'destructive',
        onPress: () => {
          void runMutation(async () => {
            await deleteProfile(target.id);
            show({ name: 'list' });
          });
        },
      },
    ]);
  };

  const handleRemoveMember = (person: RoutePerson) => {
    if (!profile) return;
    Alert.alert(t('settings.removeMemberTitle'), t('settings.removeProfileMemberMsg', { name: person.name }), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('settings.removeMember'),
        style: 'destructive',
        onPress: () => { void runMutation(() => removeMember(profile.id, person.id)); },
      },
    ]);
  };

  const handleLeave = (target: Profile) => {
    Alert.alert(t('settings.leaveProfileTitle'), t('settings.leaveProfileMsg', { name: target.name }), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('settings.leaveProfileAction'),
        style: 'destructive',
        onPress: () => {
          void runMutation(async () => {
            await leaveProfile(target.id);
            show({ name: 'list' });
          });
        },
      },
    ]);
  };

  const describe = (p: Profile): string => {
    if (p.isPrimary) return t(groupData ? 'routes.primaryShared' : 'routes.primary');
    const count = Object.keys(p.members || {}).length;
    const people = count > 1 ? t('routes.peopleTitle', { count }) : t('routes.onlyYou');
    if (p.isOwner) return people;
    const owner = p.ownerId ? p.members?.[p.ownerId] : undefined;
    const ownerName = owner?.name || owner?.email;
    return ownerName ? `${t('routes.ownedBy', { name: ownerName })} · ${people}` : people;
  };

  const renderRoute = (p: Profile) => {
    const isActive = p.id === activeProfileId;
    const canEdit = p.isPrimary || !!p.isOwner;
    return (
      <View key={p.id} style={[styles.route, isActive && styles.routeActive]}>
        <TouchableOpacity
          style={styles.routeMain}
          onPress={() => switchTo(p.id)}
          disabled={busy}
          accessibilityRole="radio"
          accessibilityState={{ checked: isActive, disabled: busy }}
        >
          <Ionicons
            name={isActive ? 'radio-button-on' : 'radio-button-off'}
            size={s(24)}
            color={isActive ? colors.primary : colors.textHint}
          />
          <View style={styles.routeCopy}>
            <Text style={styles.routeName} numberOfLines={2}>{p.name}</Text>
            <Text style={styles.routeInfo} numberOfLines={2}>{describe(p)}</Text>
          </View>
          {isActive && <Text style={styles.activeTag}>{t('routes.active')}</Text>}
        </TouchableOpacity>
        {(mode === 'manage' || isActive) && (
          <View style={styles.routeActions}>
            <TouchableOpacity
              style={styles.routeAction}
              onPress={() => show({ name: 'invite', id: p.id })}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={`${t('routes.invite')}: ${p.name}`}
            >
              <Ionicons name="person-add-outline" size={s(18)} color={colors.primary} />
              <Text style={styles.routeActionText}>{t('routes.invite')}</Text>
            </TouchableOpacity>
            {canEdit && (
              <TouchableOpacity
                style={styles.routeAction}
                onPress={() => show({ name: 'edit', id: p.id })}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`${t('routes.edit')}: ${p.name}`}
              >
                <Ionicons name="create-outline" size={s(18)} color={colors.primary} />
                <Text style={styles.routeActionText}>{t('routes.edit')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>
    );
  };

  const renderOption = (icon: string, title: string, subtitle: string, next: Step) => (
    <TouchableOpacity
      style={styles.option}
      onPress={() => openPremiumView(next)}
      disabled={busy}
      accessibilityRole="button"
    >
      <View style={styles.optionIcon}>
        <Ionicons name={icon} size={s(22)} color={colors.primary} />
      </View>
      <View style={styles.routeCopy}>
        <Text style={styles.optionTitle}>{title}</Text>
        <Text style={styles.routeInfo}>{subtitle}</Text>
      </View>
      <Ionicons
        name={!isPremium && !subscriptionLoading ? 'lock-closed' : 'chevron-forward'}
        size={s(18)}
        color={colors.textHint}
      />
    </TouchableOpacity>
  );

  const renderPrimaryButton = (label: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      style={[styles.primaryBtn, disabled && styles.btnDisabled]}
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
    >
      {busy
        ? <ActivityIndicator color={colors.textWhite} />
        : <Text style={styles.primaryBtnText}>{label}</Text>}
    </TouchableOpacity>
  );

  const renderInvite = (id: string, created?: CreatedProfile) => {
    if (id === PRIMARY_PROFILE_ID) {
      return (
        <PrimaryRoutePanel
          routeName={profile?.name || t('settings.defaultPrimaryProfile')}
          isPremium={isPremium}
          onSeePremium={goToPaywall}
          onJoin={() => show({ name: 'join' })}
          onStopped={onClose}
        />
      );
    }
    const people: RoutePerson[] = Object.entries(profile?.members || {})
      .map(([uid, member]) => ({
        id: uid,
        name: member.name || member.email || t('settings.roleMember'),
        isOwner: uid === profile?.ownerId,
        isSelf: uid === myUid,
      }))
      .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || a.name.localeCompare(b.name));
    return (
      <>
        {created && (
          <View style={styles.success}>
            <View style={styles.successRow}>
              <Ionicons name="checkmark-circle" size={s(24)} color={colors.successDark} />
              <Text style={styles.successText}>{t('routes.createdMsg')}</Text>
            </View>
            {id !== activeProfileId && (
              <TouchableOpacity
                style={styles.successBtn}
                onPress={() => openRoute(id)}
                disabled={busy}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryBtnText}>{t('routes.openRoute')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        <InvitePanel
          routeName={profile?.name || created?.name || ''}
          code={profile?.code || created?.code}
          people={people}
          onRemove={profile?.isOwner ? handleRemoveMember : undefined}
          disabled={busy}
          scopeHint={t('routes.scopeHint')}
        />
        {profile && !profile.isOwner && (
          <TouchableOpacity
            style={styles.dangerBtn}
            onPress={() => handleLeave(profile)}
            disabled={busy}
            accessibilityRole="button"
          >
            <Text style={styles.dangerText}>{t('settings.leaveProfileAction')}</Text>
          </TouchableOpacity>
        )}
      </>
    );
  };

  const renderJoined = (code: string, route: 'profile' | 'primary', already: boolean) => {
    // El código dice cuál es: el servidor solo contesta que entró.
    const joined = route === 'primary'
      ? profiles.find((p) => p.isPrimary)
      : profiles.find((p) => p.code === code);
    return (
      <View style={styles.joined}>
        <Ionicons name="checkmark-circle" size={s(64)} color={colors.success} />
        <Text style={styles.joinedTitle} accessibilityRole="header">
          {t(already ? 'routes.alreadyTitle' : 'routes.joinedTitle')}
        </Text>
        {joined ? (
          <>
            <Text style={styles.joinedName}>{joined.name}</Text>
            <Text style={styles.joinedText}>{t('routes.joinedMsg')}</Text>
            <View style={styles.joinedActions}>
              {joined.id === activeProfileId
                ? renderPrimaryButton(t('done'), () => openRoute(joined.id))
                : (
                  <>
                    {renderPrimaryButton(t('routes.openRoute'), () => openRoute(joined.id))}
                    <TouchableOpacity
                      style={styles.secondaryBtn}
                      onPress={onClose}
                      accessibilityRole="button"
                    >
                      <Text style={styles.secondaryBtnText}>
                        {t('routes.stayIn', {
                          name: activeProfile?.name || t('settings.defaultPrimaryProfile'),
                        })}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
            </View>
          </>
        ) : (
          <View style={styles.joinedLoading}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.joinedText}>{t('routes.joinedLoading')}</Text>
          </View>
        )}
      </View>
    );
  };

  const titles: Record<Step['name'], string> = {
    list: t('settings.profilesTitle'),
    create: t('settings.createProfileTitle'),
    join: t('settings.joinProfileTitle'),
    edit: t('routes.editTitle'),
    invite: t('routes.inviteTitle'),
    joined: t('settings.joinProfileTitle'),
  };
  const subtitle = view.name === 'invite'
    ? profile?.name || view.created?.name
    : view.name === 'list' ? t('settings.profilesSubtitle') : undefined;

  return (
    <SheetKeyboardView style={styles.overlay}>
      <View style={styles.modal}>
        <SheetHeader
          title={titles[view.name]}
          subtitle={subtitle}
          onBack={isEntryView || view.name === 'joined' ? undefined : handleBack}
          onClose={handleClose}
          closeDisabled={busy}
        />
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          // Android solo deja a la vista el campo: el botón de abajo quedaba
          // cortado por el teclado.
          onLayout={Platform.OS === 'android' && view.name === 'create'
            ? () => scrollRef.current?.scrollToEnd({ animated: false })
            : undefined}
        >
          {view.name === 'list' && (
            <>
              {profiles.map(renderRoute)}
              {mode === 'quick' && profiles.length > 1 && (
                <Text style={styles.hint}>{t('routes.quickHint')}</Text>
              )}
              <View style={styles.options}>
                {renderOption(
                  'enter-outline', t('settings.joinProfileTitle'), t('routes.joinSubtitle'), { name: 'join' },
                )}
                {renderOption(
                  'add', t('settings.createProfileTitle'), t('routes.createSubtitle'), { name: 'create' },
                )}
              </View>
            </>
          )}

          {view.name === 'create' && (
            <>
              <Text style={styles.intro}>{t('routes.createIntro')}</Text>
              <FormField
                label={t('settings.newProfilePlaceholder')}
                value={nameDraft}
                onChangeText={setNameDraft}
                placeholder={t('routes.nameExample')}
                maxLength={MAX_NAME_LENGTH}
                editable={!busy}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleCreate}
              />
              {renderPrimaryButton(t('settings.createProfileTitle'), handleCreate, !nameDraft.trim())}
            </>
          )}

          {view.name === 'join' && (
            <JoinRouteForm
              isInGroup={!!groupData}
              onJoined={(code, result) => show({
                name: 'joined', code, route: result.route, already: result.status === 'already',
              })}
              onPremiumRequired={askForPremium}
              onBusyChange={setBusyState}
            />
          )}

          {view.name === 'edit' && profile && (
            <>
              <FormField
                label={t('settings.newProfilePlaceholder')}
                value={nameDraft}
                onChangeText={setNameDraft}
                maxLength={MAX_NAME_LENGTH}
                editable={!busy}
                returnKeyType="done"
                onSubmitEditing={handleSaveName}
              />
              {renderPrimaryButton(
                t('save'),
                handleSaveName,
                !nameDraft.trim() || nameDraft.trim() === profile.name,
              )}
              {!profile.isPrimary && (
                <TouchableOpacity
                  style={[styles.dangerBtn, styles.deleteBtn]}
                  onPress={() => handleDelete(profile)}
                  disabled={busy}
                  accessibilityRole="button"
                >
                  <Text style={styles.dangerText}>{t('routes.delete')}</Text>
                </TouchableOpacity>
              )}
            </>
          )}

          {view.name === 'invite' && renderInvite(view.id, view.created)}
          {view.name === 'joined' && renderJoined(view.code, view.route, view.already)}
        </ScrollView>
      </View>
    </SheetKeyboardView>
  );
};

/**
 * Repartos: cambiar, crear, invitar y unirse con un código. Todo pasa dentro de
 * la misma ventana porque iOS no puede abrir un segundo modal encima.
 */
const ProfilesModal: React.FC<ProfilesModalProps> = ({
  visible, onClose, mode = 'manage', startOnInvite = false,
}) => {
  // El botón Atrás de Android vuelve un paso; en la primera pantalla, cierra.
  const backRef = useRef<(() => void) | null>(null);
  // Cada vez que se abre empieza de cero. No alcanza con desmontar al cerrar:
  // en iOS el contenido tiene que seguir ahí mientras la ventana baja.
  const [session, setSession] = useState({ visible, count: 0 });
  if (session.visible !== visible) {
    setSession({ visible, count: session.count + (visible ? 1 : 0) });
  }
  return (
    <ModalOverlay
      visible={visible}
      onClose={() => (backRef.current ? backRef.current() : onClose())}
      animationType="slide"
    >
      <ProfilesSheet
        key={session.count}
        onClose={onClose}
        mode={mode}
        startOnInvite={startOnInvite}
        backRef={backRef}
      />
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, isTablet: boolean, modalWidth: number | undefined, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: colors.overlay,
      justifyContent: isTablet ? 'center' : 'flex-end',
      alignItems: 'center',
      paddingHorizontal: isTablet ? s(24) : s(8),
      paddingVertical: isTablet ? s(24) : 0,
    },
    modal: {
      backgroundColor: colors.card,
      borderTopLeftRadius: s(20),
      borderTopRightRadius: s(20),
      borderBottomLeftRadius: isTablet ? s(20) : 0,
      borderBottomRightRadius: isTablet ? s(20) : 0,
      maxHeight: Platform.OS === 'android' ? '100%' : '90%',
      maxWidth: isTablet ? undefined : 600,
      alignSelf: 'center',
      width: isTablet ? modalWidth : '100%',
    },
    body: { paddingHorizontal: s(16), paddingTop: s(4), paddingBottom: s(32) },
    intro: { fontSize: s(15), lineHeight: s(21), color: colors.textSecondary, marginBottom: s(16) },
    hint: { fontSize: s(14), lineHeight: s(19), color: colors.textMuted, marginTop: s(2) },
    route: {
      borderRadius: s(14),
      backgroundColor: colors.sectionBackground,
      marginBottom: s(8),
      overflow: 'hidden',
    },
    routeActive: { backgroundColor: colors.primaryLighter },
    routeMain: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      minHeight: s(60),
      paddingVertical: s(10),
      paddingHorizontal: s(14),
    },
    routeCopy: { flex: 1, minWidth: 0 },
    routeName: { fontSize: s(17), fontWeight: '700', color: colors.textPrimary },
    routeInfo: { fontSize: s(14), lineHeight: s(19), color: colors.textMuted, marginTop: s(1) },
    activeTag: { fontSize: s(13), fontWeight: '700', color: colors.primaryDark },
    routeActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      paddingLeft: s(38),
      paddingRight: s(8),
      paddingBottom: s(4),
    },
    routeAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(6),
      minHeight: s(44),
      paddingHorizontal: s(12),
    },
    routeActionText: { fontSize: s(15), fontWeight: '700', color: colors.primary },
    options: { marginTop: s(12), borderTopWidth: 1, borderTopColor: colors.cardBorder, paddingTop: s(6) },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: s(12),
      minHeight: s(68),
      paddingVertical: s(8),
    },
    optionIcon: {
      width: s(42),
      height: s(42),
      borderRadius: s(12),
      backgroundColor: colors.primaryLighter,
      alignItems: 'center',
      justifyContent: 'center',
    },
    optionTitle: { fontSize: s(16), fontWeight: '700', color: colors.textPrimary },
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
    secondaryBtn: {
      minHeight: s(48),
      marginTop: s(10),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    secondaryBtnText: { fontSize: s(16), fontWeight: '700', color: colors.primary, textAlign: 'center' },
    dangerBtn: {
      minHeight: s(48),
      marginTop: s(20),
      borderRadius: s(12),
      backgroundColor: colors.dangerLight,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    deleteBtn: { marginTop: s(48) },
    dangerText: { fontSize: s(16), fontWeight: '700', color: colors.danger },
    success: {
      padding: s(12),
      borderRadius: s(12),
      backgroundColor: colors.successBg,
      marginBottom: s(12),
    },
    successRow: { flexDirection: 'row', alignItems: 'center', gap: s(10) },
    successBtn: {
      minHeight: s(44),
      marginTop: s(10),
      borderRadius: s(10),
      backgroundColor: colors.card,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: s(16),
    },
    successText: { flex: 1, fontSize: s(15), lineHeight: s(21), color: colors.successText },
    joined: { alignItems: 'center', paddingTop: s(8) },
    joinedTitle: { fontSize: s(18), fontWeight: '600', color: colors.textSecondary, marginTop: s(8), textAlign: 'center' },
    joinedName: { fontSize: s(24), fontWeight: '800', color: colors.textPrimary, marginTop: s(4), textAlign: 'center' },
    joinedText: { fontSize: s(15), lineHeight: s(21), color: colors.textMuted, marginTop: s(10), textAlign: 'center' },
    joinedActions: { alignSelf: 'stretch' },
    joinedLoading: { alignItems: 'center', marginTop: s(16) },
  });
};

export default React.memo(ProfilesModal);
