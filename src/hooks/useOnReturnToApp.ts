import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/**
 * Mientras `enabled` sea true, llama a `onReturn` cada vez que el usuario
 * vuelve a la app después de haber salido de ella (por ejemplo, a WhatsApp).
 * Un paso por «inactive» (un diálogo del sistema) no cuenta como salida.
 */
export const useOnReturnToApp = (enabled: boolean, onReturn: () => void, delayMs = 600): void => {
  const callbackRef = useRef(onReturn);
  callbackRef.current = onReturn;

  useEffect(() => {
    if (!enabled) return undefined;
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        left = true;
      } else if (state === 'active' && left) {
        left = false;
        // Un respiro para que la app termine de volver antes de salir otra vez.
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => callbackRef.current(), delayMs);
      }
    });
    return () => {
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [enabled, delayMs]);
};
