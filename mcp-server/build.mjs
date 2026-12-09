import { build } from 'esbuild';

// Un solo archivo con el SDK de MCP, zod y la lógica compartida de src/.
// firebase-admin queda externo y se resuelve desde node_modules de la app.
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['firebase-admin', 'firebase-admin/*', '@react-native-firebase/*'],
  logLevel: 'info',
};

await build({ ...shared, entryPoints: ['src/index.ts'], outfile: 'dist/server.cjs' });
// Script de una sola vez: completa lat/lng de las fichas existentes.
await build({ ...shared, entryPoints: ['scripts/completar-coordenadas.ts'], outfile: 'dist/completar-coordenadas.cjs' });
// Script de una sola vez: nombres y direcciones con el mismo formato.
await build({ ...shared, entryPoints: ['scripts/formato-nombres.ts'], outfile: 'dist/formato-nombres.cjs' });
// Script de una sola vez: direcciones rehechas a partir de las coordenadas.
await build({ ...shared, entryPoints: ['scripts/direcciones-coordenadas.ts'], outfile: 'dist/direcciones-coordenadas.cjs' });
// Lo corre el vigilante en cada vuelta: ubica los pedidos de una vez cargados desde la app.
await build({ ...shared, entryPoints: ['scripts/ordenar-una-vez.ts'], outfile: 'dist/ordenar-una-vez.cjs' });
// Lo corre el vigilante: arma la lista de avisos y recordatorios y la compara con la pasada.
await build({ ...shared, entryPoints: ['scripts/lista-avisos.ts'], outfile: 'dist/lista-avisos.cjs' });
// Lo corre el vigilante a las 9 y a las 18: manda los avisos y los recordatorios, sin Claude.
await build({ ...shared, entryPoints: ['scripts/enviar-avisos.ts'], outfile: 'dist/enviar-avisos.cjs' });
// Lo corre el vigilante: feriados (visitas que pasan de fecha) y orden de un reparto especial.
await build({ ...shared, entryPoints: ['scripts/fechas-especiales.ts'], outfile: 'dist/fechas-especiales.cjs' });
// Escucha del bot de Telegram (launchd la mantiene viva): despierta al vigilante cuando escribe Jonathan.
await build({ ...shared, entryPoints: ['src/telegramListener.ts'], outfile: 'dist/telegram-escucha.cjs' });
