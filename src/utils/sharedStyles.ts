import { ThemeColors } from '../theme/colors';

/**
 * Una sola hoja de estilos por tema y escala para todas las filas de una lista.
 * Armarla en cada tarjeta repetía el mismo trabajo al desplazar.
 */
export const shareStyles = <T>(build: (colors: ThemeColors, scale: number) => T) => {
  const cache = new WeakMap<ThemeColors, Map<number, T>>();
  return (colors: ThemeColors, scale: number): T => {
    let byScale = cache.get(colors);
    if (!byScale) {
      byScale = new Map();
      cache.set(colors, byScale);
    }
    let styles = byScale.get(scale);
    if (!styles) {
      styles = build(colors, scale);
      byScale.set(scale, styles);
    }
    return styles;
  };
};
