#!/bin/sh
set -eu

export SERVER_PORT="${SERVER_PORT:-${PORT:-8080}}"

if [ "${DB_CONNECTION:-}" = "sqlite" ]; then
    mkdir -p /data
fi

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
    capiscehub migrate --force
fi

exec capiscehub "$@"
