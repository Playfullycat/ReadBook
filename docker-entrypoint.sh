#!/bin/sh
set -e

DATA_DIR="${DATA_DIR:-/app/data}"
TARGET_UID="${PUID:-1001}"
TARGET_GID="${PGID:-1001}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  CURRENT_OWNER="$(stat -c '%u:%g' "$DATA_DIR" 2>/dev/null || echo '')"
  if [ "$CURRENT_OWNER" != "${TARGET_UID}:${TARGET_GID}" ]; then
    chown -R "${TARGET_UID}:${TARGET_GID}" "$DATA_DIR"
  fi

  export HOME="$DATA_DIR"

  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid="$TARGET_UID" --regid="$TARGET_GID" --clear-groups -- "$@"
  elif [ "$TARGET_UID" = "1001" ] && [ "$TARGET_GID" = "1001" ]; then
    if command -v runuser >/dev/null 2>&1; then
      exec runuser -u readbook -- "$@"
    else
      exec su -s /bin/sh readbook -c 'exec "$0" "$@"' -- "$@"
    fi
  else
    echo "Error: setpriv is required when using custom PUID/PGID (${TARGET_UID}:${TARGET_GID})." >&2
    exit 1
  fi
fi

exec "$@"
