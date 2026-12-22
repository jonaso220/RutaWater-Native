import { useCallback, useEffect, useRef } from 'react';
import {
  Keyboard, NativeScrollEvent, NativeSyntheticEvent, Platform, ScrollView, TextInput,
} from 'react-native';

const MARGIN = 16;

/**
 * iOS sube solo los campos de un renglón cuando aparece el teclado; uno de
 * varios renglones, como Notas, queda tapado. Este hook desliza el formulario
 * hasta el campo que se está escribiendo. Android ya lo hace.
 */
export const useRevealFocusedInput = (scrollRef: React.RefObject<ScrollView | null>, enabled: boolean) => {
  const offsetRef = useRef(0);

  const reveal = useCallback(() => {
    const input = TextInput.State.currentlyFocusedInput();
    const scroll = scrollRef.current;
    if (!input || !scroll) return;
    // Existe en React Native, pero falta en sus tipos.
    const viewport = (scroll as unknown as { getNativeScrollRef: () => typeof input | null }).getNativeScrollRef();
    viewport?.measureInWindow((_x, top, _width, height) => {
      input.measureInWindow((_ix, inputTop, _iw, inputHeight) => {
        const hidden = inputTop + inputHeight + MARGIN - (top + height);
        if (hidden <= 0) return;
        // Un campo más alto que lo visible se alinea arriba, donde empieza el texto.
        const delta = Math.min(hidden, inputTop - top - MARGIN);
        if (delta > 0) scroll.scrollTo({ y: offsetRef.current + delta, animated: true });
      });
    });
  }, [scrollRef]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !enabled) return;
    offsetRef.current = 0;
    const subscription = Keyboard.addListener('keyboardDidShow', reveal);
    return () => subscription.remove();
  }, [enabled, reveal]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetRef.current = event.nativeEvent.contentOffset.y;
  }, []);

  // Con el teclado ya abierto, pasar a otro campo no vuelve a avisar.
  const onFocus = useCallback(() => {
    if (Platform.OS === 'ios' && Keyboard.isVisible()) setTimeout(reveal, 50);
  }, [reveal]);

  return { onScroll, onFocus };
};
