import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, Pressable, ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import ModalOverlay from './ModalOverlay';
import SheetHeader from './SheetHeader';
import { ProductLabel } from './ProductIcon';
import { useProducts } from '../stores/productCatalogStore';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';

interface Props {
  visible: boolean;
  activeFilters: ReadonlySet<string>;
  /** Cuántos quedan en la lista con los filtros elegidos. */
  resultCount: number;
  onToggle: (filterId: string) => void;
  onClearFrequency: () => void;
  onClearAll: () => void;
  onClose: () => void;
  fontScale?: number;
}

const FREQUENCIES = ['weekly', 'biweekly', 'triweekly', 'monthly', 'once'] as const;

/** Filtros de Inicio. Se pueden combinar, así que la hoja queda abierta al elegir. */
const HomeFilterSheet: React.FC<Props> = ({
  visible, activeFilters, resultCount, onToggle, onClearFrequency, onClearAll, onClose, fontScale = 1,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const products = useProducts();
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const hasFrequency = [...activeFilters].some((filter) => filter.startsWith('freq_'));

  const renderChip = (key: string, label: string, selected: boolean, onPress: () => void, icon?: string) => (
    <TouchableOpacity
      key={key}
      style={[styles.chip, selected && styles.chipSelected]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
    >
      {icon ? (
        <ProductLabel
          value={icon}
          label={label}
          size={Math.round(17 * fontScale)}
          style={[styles.chipText, selected && styles.chipTextSelected]}
        />
      ) : (
        <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
      )}
    </TouchableOpacity>
  );
  const renderFilter = (id: string, label: string, icon?: string) => (
    renderChip(id, label, activeFilters.has(id), () => onToggle(id), icon)
  );

  return (
    <ModalOverlay visible={visible} onClose={onClose} animationType="fade" escapeParent>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('close')}
        />
        <View style={styles.sheet}>
          <SheetHeader title={t('home.filters')} onClose={onClose} />
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            <Text style={styles.groupTitle}>{t('home.filterType')}</Text>
            <View style={styles.chips}>
              {renderFilter('once_starred', t('home.filterOnceStarred'))}
              {renderFilter('con_deuda', t('home.filterWithDebt'))}
            </View>
            <Text style={styles.groupTitle}>{t('home.filterFrequency')}</Text>
            <View style={styles.chips}>
              {renderChip('freq_all', t('home.filterFreqAll'), !hasFrequency, onClearFrequency)}
              {FREQUENCIES.map((freq) => renderFilter(`freq_${freq}`, t(`freq.${freq}`)))}
            </View>
            <Text style={styles.groupTitle}>{t('home.filterProducts')}</Text>
            <View style={styles.chips}>
              {products.map((product) => renderFilter(product.id, product.short, product.emoji))}
            </View>
          </ScrollView>
          <View style={styles.footer}>
            {activeFilters.size > 0 && (
              <TouchableOpacity style={styles.clearButton} onPress={onClearAll} accessibilityRole="button">
                <Text style={styles.clearText}>{t('home.clearFilters')}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.showButton} onPress={onClose} accessibilityRole="button">
              <Text style={styles.showText}>{t('home.showResults', { count: resultCount })}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </ModalOverlay>
  );
};

const getStyles = (colors: ThemeColors, scale: number) => {
  const s = (v: number) => Math.round(v * scale);
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: colors.overlay,
      padding: s(16),
      paddingBottom: s(24),
    },
    sheet: {
      width: '100%',
      maxWidth: s(440),
      maxHeight: '90%',
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      overflow: 'hidden',
    },
    body: { flexGrow: 0, flexShrink: 1 },
    bodyContent: { paddingHorizontal: s(16), paddingBottom: s(16) },
    groupTitle: {
      marginTop: s(12),
      marginBottom: s(8),
      fontSize: s(15),
      fontWeight: '600',
      color: colors.textSecondary,
    },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: s(8) },
    chip: {
      minHeight: s(44),
      justifyContent: 'center',
      paddingHorizontal: s(14),
      borderRadius: s(12),
      backgroundColor: colors.sectionBackground,
    },
    chipSelected: { backgroundColor: colors.primary },
    chipText: { fontSize: s(15), fontWeight: '600', color: colors.textSecondary },
    chipTextSelected: { color: colors.textWhite, fontWeight: '700' },
    footer: {
      flexDirection: 'row',
      gap: s(10),
      padding: s(16),
      borderTopWidth: 1,
      borderTopColor: colors.cardBorder,
    },
    clearButton: {
      minHeight: s(48),
      paddingHorizontal: s(16),
      borderRadius: s(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.sectionBackground,
    },
    clearText: { fontSize: s(16), fontWeight: '600', color: colors.textSecondary },
    showButton: {
      flex: 1,
      minHeight: s(48),
      borderRadius: s(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primary,
    },
    showText: { fontSize: s(16), fontWeight: '700', color: colors.textWhite },
  });
};

export default HomeFilterSheet;
