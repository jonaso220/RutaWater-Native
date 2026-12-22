import type { ClipboardStatic } from 'react-native';

// Se pide directo al módulo: por el índice de react-native es el mismo, pero
// deja un aviso en la consola cada vez que arranca la app.
const Clipboard: ClipboardStatic = require('react-native/Libraries/Components/Clipboard/Clipboard');

export const copyText = (text: string): void => Clipboard.setString(text);

export const readCopiedText = (): Promise<string> => Clipboard.getString();
