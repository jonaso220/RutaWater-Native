import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, StatusBar, StyleProp, View, ViewStyle } from 'react-native';

interface Props {
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

/**
 * Deja una ventana entera por encima del teclado. En Android las ventanas no
 * ocupan toda la pantalla: empiezan debajo del encabezado. Sin restar ese alto,
 * el teclado tapa justo esa parte de abajo, donde está el botón principal.
 */
const SheetKeyboardView: React.FC<Props> = ({ style, children }) => {
  const viewRef = useRef<View>(null);
  const [offset, setOffset] = useState(0);

  if (Platform.OS === 'ios') {
    return <KeyboardAvoidingView behavior="padding" style={style}>{children}</KeyboardAvoidingView>;
  }

  return (
    <View
      ref={viewRef}
      style={{ flex: 1 }}
      onLayout={() => {
        viewRef.current?.measureInWindow((_x, y) => {
          // measureInWindow cuenta desde abajo de la barra de estado; la
          // posición del teclado, desde el borde de la pantalla.
          setOffset(Math.max(0, y || 0) + (StatusBar.currentHeight || 0));
        });
      }}
    >
      <KeyboardAvoidingView behavior="height" keyboardVerticalOffset={offset} style={style}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
};

export default SheetKeyboardView;
