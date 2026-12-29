#!/bin/sh
set -e

DATA_DIR="${DATA_DIR:-/app/data}"
TARGET_UID="${PUID:-1001}"
TARGET_GID="${PGID:-1001}"

case "$TARGET_UID" in
  ''|*[!0-9]*)
    echo "Error: PUID must be a numeric UID (got '${TARGET_UID}')." >&2
    exit 1
    ;;
esac

case "$TARGET_GID" in
  ''|*[!0-9]*)
    echo "Error: PGID must be a numeric GID (got '${TARGET_GID}')." >&2
    exit 1
    ;;
esac

if [ "$(id -u)" = "0" ]; then
  if [ -L "$DATA_DIR" ]; then
    echo "Error: DATA_DIR must not be a symlink (${DATA_DIR})." >&2
    exit 1
  fi
  mkdir -p "$DATA_DIR"
  if [ ! -L "$DATA_DIR" ]; then
    NEED_CHOWN="$(find "$DATA_DIR" -maxdepth 2 \( ! -user "$TARGET_UID" -o ! -group "$TARGET_GID" \) 2>/dev/null | head -n 1 || true)"
    if [ -n "$NEED_CHOWN" ]; then
      if ! chown -R "${TARGET_UID}:${TARGET_GID}" "$DATA_DIR" 2>/dev/null; then
        if [ -w "$DATA_DIR" ]; then
          echo "Warning: chown to ${TARGET_UID}:${TARGET_GID} failed on ${DATA_DIR}, continuing because directory is writable." >&2
        else
          echo "Error: failed to chown ${DATA_DIR} to ${TARGET_UID}:${TARGET_GID} and directory is not writable." >&2
          exit 1
        fi
      fi
    fi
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
