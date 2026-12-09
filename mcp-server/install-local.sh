#!/bin/zsh
# Instala una copia autónoma del servidor MCP en el disco interno del Mac
# (~/.rutawater-mcp/server), para que no dependa de que el repo o un disco
# externo estén montados. Volver a correrlo después de cambiar el servidor.
#
#   cd mcp-server && ./install-local.sh
set -euo pipefail

SRC_DIR="${0:A:h}"
DEST="${RUTAWATER_MCP_HOME:-$HOME/.rutawater-mcp}/server"
FIREBASE_ADMIN_VERSION="$(node -p "require('$SRC_DIR/../package.json').dependencies['firebase-admin']")"
MCP_SDK_VERSION="$(node -p "require('$SRC_DIR/package.json').devDependencies['@modelcontextprotocol/sdk']")"

cd "$SRC_DIR"
node build.mjs

mkdir -p "$DEST"
cat > "$DEST/package.json" <<EOF
{
  "name": "rutawater-mcp-local",
  "private": true,
  "description": "Copia instalada del servidor MCP de RutaWater (generada por mcp-server/install-local.sh; no editar).",
  "dependencies": {
    "firebase-admin": "$FIREBASE_ADMIN_VERSION",
    "@modelcontextprotocol/sdk": "$MCP_SDK_VERSION"
  }
}
EOF
# El SDK solo lo usa el cliente de respaldo de la skill; el servidor lo lleva empaquetado.
(cd "$DEST" && npm install --omit=dev --no-audit --no-fund --loglevel=error)

cp dist/server.cjs "$DEST/server.cjs.tmp"
mv "$DEST/server.cjs.tmp" "$DEST/server.cjs"
# Programas que el vigilante corre en cada vuelta, sin Claude: ubicar los pedidos
# de una vez cargados desde la app, armar o comparar la lista de avisos y mandar
# los avisos y recordatorios. Y la escucha del bot de Telegram: si ya estaba
# corriendo, toma la versión nueva recién al reiniciarla
# (launchctl kickstart -k gui/$(id -u)/com.olivera.rutawater-telegram).
for programa in ordenar-una-vez lista-avisos enviar-avisos fechas-especiales telegram-escucha; do
  cp "dist/$programa.cjs" "$DEST/$programa.cjs.tmp"
  mv "$DEST/$programa.cjs.tmp" "$DEST/$programa.cjs"
done
echo "Instalado en $DEST/server.cjs (más ordenar-una-vez.cjs, lista-avisos.cjs, enviar-avisos.cjs, fechas-especiales.cjs y telegram-escucha.cjs)"
