import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Pressable, ScrollView } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import ModalOverlay from './ModalOverlay';
import { useTheme } from '../theme/ThemeContext';
import { ThemeColors } from '../theme/colors';

export interface DirectoryFilterGroup {
  title: string;
  options: { key: string; label: string; count: number }[];
}

interface Props {
  visible: boolean;
  groups: DirectoryFilterGroup[];
  activeFilter: string;
  onSelect: (key: string) => void;
  onClose: () => void;
  fontScale?: number;
}

/** Filtros del Directorio que no están a la vista, agrupados por tema. */
const DirectoryFilterSheet: React.FC<Props> = ({
  visible, groups, activeFilter, onSelect, onClose, fontScale = 1,
}) => {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const s = (v: number) => Math.round(v * fontScale);
  const styles = useMemo(() => getStyles(colors, fontScale), [colors, fontScale]);
  const select = (key: string) => {
    onSelect(key);
    onClose();
  };
  const hasActive = groups.some((group) => group.options.some((option) => option.key === activeFilter));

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
          <View style={styles.header}>
            <Text style={styles.title}>{t('directory.filters')}</Text>
            <TouchableOpacity
              style={styles.closeButton}
              onPress={onClose}
              hitSlop={{ top: 5, bottom: 5, left: 5, right: 5 }}
              accessibilityRole="button"
              accessibilityLabel={t('close')}
            >
              <Ionicons name="close" size={s(20)} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.body} bounces={false}>
            {groups.map((group) => (
              <View key={group.title} style={styles.group}>
                <Text style={styles.groupTitle}>{group.title}</Text>
                <View style={styles.card}>
                  {group.options.map((option, index) => {
                    const selected = option.key === activeFilter;
                    return (
                      <TouchableOpacity
                        key={option.key}
                        style={[styles.row, index > 0 && styles.rowDivider]}
                        onPress={() => select(option.key)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        accessibilityLabel={`${option.label}: ${option.count}`}
                      >
                        <Text style={[styles.rowLabel, selected && styles.rowLabelSelected]}>{option.label}</Text>
                        <Text style={styles.rowCount}>{option.count}</Text>
                        <View style={styles.check}>
                          {selected && <Ionicons name="checkmark" size={s(20)} color={colors.primary} />}
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
          </ScrollView>
          {hasActive && (
            <TouchableOpacity style={styles.clearButton} onPress={() => select('all')} accessibilityRole="button">
              <Text style={styles.clearButtonText}>{t('directory.clearFilter')}</Text>
            </TouchableOpacity>
          )}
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
      maxHeight: '85%',
      alignSelf: 'center',
      backgroundColor: colors.modalBackground,
      borderRadius: s(20),
      padding: s(16),
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: s(4),
    },
    title: {
      color: colors.textPrimary,
      fontSize: s(18),
      fontWeight: '800',
    },
    closeButton: {
      width: s(34),
      height: s(34),
      borderRadius: s(17),
      backgroundColor: colors.sectionBackground,
      justifyContent: 'center',
      alignItems: 'center',
    },
    body: {
      flexGrow: 0,
    },
    group: {
      marginTop: s(12),
    },
    groupTitle: {
      color: colors.textMuted,
      fontSize: s(13),
      fontWeight: '700',
      marginBottom: s(6),
      marginLeft: s(4),
    },
    card: {
      borderRadius: s(12),
      borderWidth: 1,
      borderColor: colors.cardBorder,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: s(48),
      paddingHorizontal: s(14),
      gap: s(8),
    },
    rowDivider: {
      borderTopWidth: 1,
      borderTopColor: colors.cardBorder,
    },
    rowLabel: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: s(16),
    },
    rowLabelSelected: {
      color: colors.primaryText,
      fontWeight: '700',
    },
    rowCount: {
      color: colors.textMuted,
      fontSize: s(14),
      fontVariant: ['tabular-nums'],
    },
    check: {
      width: s(22),
      alignItems: 'flex-end',
    },
    clearButton: {
      minHeight: s(48),
      marginTop: s(12),
      borderRadius: s(12),
      backgroundColor: colors.primaryLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    clearButtonText: {
      color: colors.primaryText,
      fontSize: s(16),
      fontWeight: '700',
    },
  });
};

export default DirectoryFilterSheet;
