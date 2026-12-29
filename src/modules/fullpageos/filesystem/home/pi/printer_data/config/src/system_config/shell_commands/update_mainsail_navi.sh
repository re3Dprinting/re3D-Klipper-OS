#!/usr/bin/env bash
set -euo pipefail

# --- Settings ---
TITLE="Configurator"
ICON_PATH='M3,17V19H9V17H3M3,5V7H13V5H3M13,21V19H21V17H13V15H11V21H13M7,9V11H3V13H7V15H9V9H7M21,13V11H11V13H21M15,9H17V7H21V5H17V3H15V9Z'
POSITION=90
TARGET="_self"
USER_HOME="/home/pi"                       # change if your user isn't 'pi'

# Detect where Mainsail reads config
if [ -d "$USER_HOME/printer_data/config" ]; then
  THEME_DIR="$USER_HOME/printer_data/config/.theme"
elif [ -d "$USER_HOME/klipper_config" ]; then
  THEME_DIR="$USER_HOME/klipper_config/.theme"
else
  # default to printer_data path
  THEME_DIR="$USER_HOME/printer_data/config/.theme"
fi

mkdir -p "$THEME_DIR"

URL="/configurator/"

TMP="$(mktemp "$THEME_DIR/.navi.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
cat >"$TMP" <<JSON
[
  {
    "title": "${TITLE}",
    "href": "${URL}",
    "position": ${POSITION},
    "target": "${TARGET}",
    "icon": "${ICON_PATH}"
  },
  {
    "title": "Digital Twin",
    "href": "/digital-twin/",
    "position": 91,
    "target": "_self",
    "icon": "M12,2L3,7V17L12,22L21,17V7L12,2M12,4.3L18,7.6L12,11L6,7.6L12,4.3M5,9.3L11,12.7V19.2L5,15.8V9.3M19,9.3V15.8L13,19.2V12.7L19,9.3Z"
  }
]
JSON

if [ -f "$THEME_DIR/navi.json" ] && cmp -s "$TMP" "$THEME_DIR/navi.json"; then
  exit 0
fi

chown pi:pi "$TMP"
chmod 0644 "$TMP"
mv -f "$TMP" "$THEME_DIR/navi.json"

# Optional: write a tiny marker for debugging
echo "navi.json -> ${URL}, /digital-twin/ ($(date -Is))" | tee "$THEME_DIR/.navi.last"