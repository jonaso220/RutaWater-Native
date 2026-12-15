import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { useNavigation } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useAuthContext } from '../context/AuthContext';
import { reportError } from '../lib/crashReporting';
import { fetchMapToken, isRouteMapUrl, ROUTE_MAP_URL } from '../services/mapSession';
import { PRIMARY_PROFILE_ID, useProfileStore } from '../stores/profileStore';
import { useTheme } from '../theme/ThemeContext';

// El mapa llama «principal» al Reparto 1 (src/data.ts en RutaWater-Mapa).
const MAP_PRIMARY_ROUTE_ID = 'principal';

/**
 * Mapa del reparto: la misma página de rutawater-mapa.web.app, abierta con la
 * cuenta y el reparto de la app. Las mejoras del mapa llegan sin versión nueva.
 */
const RouteMapScreen = () => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user } = useAuthContext();
  const uid = user?.uid;
  // El reparto con el que se abrió: cambiarlo después no tiene que recargar el mapa.
  const [routeId] = useState(() => {
    const id = useProfileStore.getState().activeProfile?.id;
    return !id || id === PRIMARY_PROFILE_ID ? MAP_PRIMARY_ROUTE_ID : id;
  });
  const webView = useRef<WebView<{}>>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const openOutside = useCallback((url: string) => {
    if (!/^https:\/\//i.test(url)) return;
    Linking.openURL(url).catch(() => Alert.alert(t('error'), t('directory.errorMaps')));
  }, [t]);

  const answer = (value: unknown) => webView.current?.injectJavaScript(
    `window.rutawaterAnswer && window.rutawaterAnswer(${JSON.stringify(value)}); true;`,
  );

  const onMessage = useCallback(async ({ nativeEvent }: WebViewMessageEvent) => {
    if (!isRouteMapUrl(nativeEvent.url)) return;
    let message: { type?: unknown; text?: unknown };
    try {
      message = JSON.parse(nativeEvent.data) || {};
    } catch {
      return;
    }
    if (message.type === 'context') {
      answer({ uid, routeId });
    } else if (message.type === 'session') {
      answer(await fetchMapToken());
    } else if (message.type === 'share' && typeof message.text === 'string') {
      Share.share({ message: message.text }).catch((error) => reportError(error, 'Share map order'));
    }
  }, [uid, routeId]);

  return (
    <View
      style={[styles.screen, {
        backgroundColor: colors.background,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }]}
    >
      {/* Barra propia: la nativa de iOS tapaba la parte de arriba del mapa con el teléfono en horizontal. */}
      <View
        style={[styles.header, {
          marginLeft: -insets.left,
          marginRight: -insets.right,
          paddingTop: insets.top,
          paddingLeft: insets.left + 4,
          paddingRight: insets.right + 12,
          backgroundColor: colors.headerBackground,
        }]}
      >
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Ionicons name={Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back'} size={26} color={colors.headerText} />
        </TouchableOpacity>
        <Text numberOfLines={1} style={[styles.title, { color: colors.headerText }]} accessibilityRole="header">
          {t('routeMap.title')}
        </Text>
      </View>
      <WebView<{}>
        key={reloadKey}
        ref={webView}
        source={{ uri: ROUTE_MAP_URL }}
        onMessage={onMessage}
        originWhitelist={['https://*']}
        // Google Maps y los créditos del mapa se abren afuera; acá adentro queda solo el mapa.
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          if (isRouteMapUrl(url) || isTopFrame === false) return true;
          openOutside(url);
          return false;
        }}
        onOpenWindow={({ nativeEvent }) => openOutside(nativeEvent.targetUrl)}
        onContentProcessDidTerminate={reload}
        onRenderProcessGone={reload}
        geolocationEnabled
        bounces={false}
        overScrollMode="never"
        contentInsetAdjustmentBehavior="never"
        textZoom={100}
        startInLoadingState
        renderLoading={() => (
          <View style={[styles.cover, { backgroundColor: colors.background }]}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        )}
        renderError={() => (
          <View style={[styles.cover, { backgroundColor: colors.background }]}>
            <Text style={[styles.errorText, { color: colors.textPrimary }]}>{t('routeMap.loadError')}</Text>
            <TouchableOpacity
              onPress={reload}
              style={[styles.retry, { backgroundColor: colors.primary }]}
              accessibilityRole="button"
            >
              <Text style={[styles.retryText, { color: colors.textWhite }]}>{t('routeMap.retry')}</Text>
            </TouchableOpacity>
          </View>
        )}
        style={{ backgroundColor: colors.background }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center' },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 17, fontWeight: '700' },
  cover: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorText: { fontSize: 16, textAlign: 'center', marginBottom: 16 },
  retry: { minHeight: 44, paddingHorizontal: 24, borderRadius: 10, justifyContent: 'center' },
  retryText: { fontSize: 16, fontWeight: '700' },
});

export default RouteMapScreen;
