import { Alert, Linking, Share } from 'react-native';
import i18n from '../i18n';
import { reportError } from '../lib/crashReporting';
import { normalizePhone } from '../utils/helpers';
import { buildWhatsAppMessageUrl } from '../utils/whatsAppTemplates';
import { startEnCaminoLink } from './liveTracking';

/**
 * Crea un link de 20 minutos, igual que «En camino», y lo manda: al WhatsApp
 * de ese teléfono, o sin teléfono por el menú de compartir del sistema.
 */
export const shareTruckLocation = async (phone?: string): Promise<void> => {
  const url = await startEnCaminoLink();
  if (!url) {
    Alert.alert(i18n.t('settings.liveTrackingTitle'), i18n.t('settings.liveTrackingNoPermission'), [
      { text: i18n.t('cancel'), style: 'cancel' },
      { text: i18n.t('settings.liveTrackingOpenSettings'), onPress: () => { Linking.openSettings().catch(() => {}); } },
    ]);
    return;
  }
  const message = i18n.t('settings.liveTrackingShareMessage', { url });
  if (phone) {
    await Linking.openURL(buildWhatsAppMessageUrl(normalizePhone(phone), message)).catch(() => {
      Alert.alert(i18n.t('error'), i18n.t('directory.errorWhatsApp'));
    });
    return;
  }
  await Share.share({ message }).catch((error) => reportError(error, 'Share tracking link'));
};
