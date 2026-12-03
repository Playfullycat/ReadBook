#!/bin/sh
set -e

DATA_DIR="${DATA_DIR:-/app/data}"
TARGET_UID="${PUID:-1001}"
TARGET_GID="${PGID:-1001}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R "${TARGET_UID}:${TARGET_GID}" "$DATA_DIR"

  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid="$TARGET_UID" --regid="$TARGET_GID" --clear-groups -- "$@"
  elif command -v runuser >/dev/null 2>&1; then
    exec runuser -u readbook -- "$@"
  else
    exec su -s /bin/sh readbook -c 'exec "$0" "$@"' -- "$@"
  fi
fi

exec "$@"
