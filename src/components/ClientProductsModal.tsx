import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Client } from '../types';
import { useAllProducts, useProducts } from '../stores/productCatalogStore';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';
import { useLayout } from '../hooks/useLayout';
import { getModalWidth } from '../utils/helpers';
import { getClientProductsForDay, hasSeparateDays, productsUpdateForDay } from '../utils/clientDays';
import { getDayLabel } from '../constants/products';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import ProductQuantityRow from './ProductQuantityRow';

interface ClientProductsModalProps {
  visible: boolean;
  client: Client | null;
  // Día de la tarjeta desde la que se abrió: con varios días de visita se
  // editan solo los productos de ese día.
  day?: string;
  onSave: (clientId: string, data: Partial<Client>) => Promise<boolean>;
  onClose: () => void;
}

const ClientProductsModal: React.FC<ClientProductsModalProps> = ({
  visible,
  client,
  day,
  onSave,
  onClose,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { fontScale } = useLayout();
  const visibleProducts = useProducts();
  const allProducts = useAllProducts();
  // Un producto oculto del catálogo se sigue pudiendo corregir si el cliente lo tiene.
  const productsCatalog = useMemo(() => {
    const visibleIds = new Set(visibleProducts.map((product) => product.id));
    const saved = client ? getClientProductsForDay(client, day) : {};
    return [
      ...visibleProducts,
      ...allProducts.filter((product) => (
        !visibleIds.has(product.id) && (parseInt(String(saved[product.id] || 0), 10) || 0) > 0
      )),
    ];
  }, [allProducts, client, day, visibleProducts]);
  const styles = useMemo(
    () => getStyles(colors, width >= 600, getModalWidth(width), fontScale),
    [colors, fontScale, width],
  );
  const [products, setProducts] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!visible || !client) return;
    const nextProducts: Record<string, number> = {};
    Object.entries(getClientProductsForDay(client, day)).forEach(([id, quantity]) => {
      nextProducts[id] = parseInt(String(quantity || 0), 10) || 0;
    });
    visibleProducts.forEach((product) => {
      if (nextProducts[product.id] === undefined) nextProducts[product.id] = 0;
    });
    setProducts(nextProducts);
    setSaving(false);
    savingRef.current = false;
  }, [client?.id, day, visibleProducts, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!client) return null;

  const adjustQuantity = (productId: string, delta: number) => {
    setProducts((current) => ({
      ...current,
      [productId]: Math.max(0, (current[productId] || 0) + delta),
    }));
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const cleanProducts: Record<string, number> = {};
    Object.entries(products).forEach(([id, quantity]) => {
      if (quantity > 0) cleanProducts[id] = quantity;
    });
    let saved = false;
    try {
      saved = await onSave(client.id, productsUpdateForDay(client, day, cleanProducts) as Partial<Client>);
    } catch {
      saved = false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    if (!saved) {
      Alert.alert(t('error'), t('clientProductsModal.saveError'));
      return;
    }
    onClose();
  };

  const requestClose = () => {
    if (!savingRef.current) onClose();
  };

  return (
    <ModalOverlay visible={visible} onClose={requestClose}>
      <View style={styles.overlay}>
        <View style={styles.modal}>
          <SheetHeader
            title={client.name}
            subtitle={`${t('editModal.products')}${day && hasSeparateDays(client) ? ` · ${getDayLabel(day)}` : ''}`}
            onClose={requestClose}
            closeDisabled={saving}
          />

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            {productsCatalog.map((product) => (
              <ProductQuantityRow
                key={product.id}
                icon={product.emoji}
                label={product.label}
                quantity={products[product.id] || 0}
                onAdjust={(delta) => adjustQuantity(product.id, delta)}
                disabled={saving}
              />
            ))}
          </ScrollView>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.saveButton, saving && styles.buttonDisabled]}
              onPress={handleSave}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel={t('clientProductsModal.save')}
            >
              <Text style={styles.saveButtonText}>{t('clientProductsModal.save')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, isTablet: boolean, modalWidth: number | undefined, scale: number) => {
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
      maxHeight: isTablet ? '82%' : '88%',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    body: { paddingHorizontal: s(8), paddingBottom: s(8) },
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

export default React.memo(ClientProductsModal);
