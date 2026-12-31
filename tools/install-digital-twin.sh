#!/usr/bin/env bash
set -euo pipefail

repo="$1"
mode="$2"
target=/opt/re3d-digital-twin
filesystem="$repo/src/modules/fullpageos/filesystem"
stage="$(mktemp -d /var/tmp/re3d-digital-twin.XXXXXX)"
trap 'rm -rf -- "$stage"' EXIT
umask 022

case "$mode" in
  offline)
    bundle="$repo/re3d-digital-twin.tar.gz"
    ;;
  online)
    revision="$(git -C "$repo" rev-parse HEAD)"
    bundle="$stage/re3d-digital-twin.tar.gz"
    echo "Downloading Digital Twin for ${revision}..."
    if ! curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --retry 2 --connect-timeout 15 --max-time 300 --max-filesize 536870912 \
      --output "$bundle" \
      "https://github.com/re3Dprinting/re3D-Klipper-OS/releases/download/digital-twin-updates/re3d-digital-twin-${revision}.tar.gz"; then
      echo "Digital Twin bundle could not be downloaded for ${revision}. Check the 'Publish Digital Twin Update' workflow for that commit, or use a matching USB bundle." >&2
      exit 1
    fi
    ;;
  *)
    echo "Unknown Digital Twin installation mode: $mode" >&2
    exit 1
    ;;
esac

python3 "$repo/tools/unpack_digital_twin.py" "$bundle" "$stage/payload"
if ! python3 -c 'import ensurepip'; then
  if [[ "$mode" == offline ]]; then
    echo "Digital Twin needs python3-venv from the USB bundle." >&2
    exit 1
  fi
  apt-get update
  apt-get install -y --no-install-recommends python3-venv
fi

install -d -m 0755 "$target/gateway" "$target/www/digital-twin"
if [[ ! -x "$target/venv/bin/python" ]]; then
  python3 -m venv "$target/venv"
fi
"$target/venv/bin/python" -m pip --isolated install --no-index --only-binary=:all: \
  --find-links "$stage/payload/wheels" -r "$repo/digital-twin/gateway/requirements.txt"
for file in os_host.py telemetry.py active_gcode.py extruder_drives.py jog.py requirements.txt; do
  install -m 0644 "$repo/digital-twin/gateway/$file" "$target/gateway/$file"
done
rsync -a --delete -- "$stage/payload/www/digital-twin/" "$target/www/digital-twin/"
install -d -m 0755 /etc/nginx/re3d-digital-twin.d
install -m 0644 "$filesystem/opt/mconfig/nginx/digital-twin.conf" /etc/nginx/re3d-digital-twin.d/viewer.conf
sed 's|REPLACE_USER|pi|g' \
  "$filesystem/root_init/etc/systemd/system/re3d-digital-twin.service" > "$stage/re3d-digital-twin.service"
install -m 0644 "$stage/re3d-digital-twin.service" /etc/systemd/system/re3d-digital-twin.service
systemctl enable re3d-digital-twin.service
