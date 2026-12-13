#!/bin/sh
set -eu

export SERVER_PORT="${SERVER_PORT:-${PORT:-8080}}"

if [ "${DB_CONNECTION:-}" = "sqlite" ]; then
    mkdir -p /data
fi

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
    capiscehub migrate --force
fi

# Any arguments run that command instead of the server (e.g. `migrate`, `queue:work`).
if [ "$#" -gt 0 ] || [ "${RUN_QUEUE_WORKER:-true}" != "true" ]; then
    exec capiscehub "$@"
fi

# Run the web server and a queue worker side by side. Queued jobs (such as
# "Merge stack") only run while a worker is up. When either process exits, stop
# the other so the container exits and its restart policy brings both back.
capiscehub &
server=$!
# An idle worker checks the database queue every second (the default is 3), so a
# merge starts promptly after it is queued.
capiscehub queue:work --sleep 1 &
worker=$!

stop() {
    kill -TERM "$server" "$worker" 2>/dev/null || true
}
trap stop TERM INT

while kill -0 "$server" 2>/dev/null && kill -0 "$worker" 2>/dev/null; do
    sleep 1 &
    wait $! || true
done
stop

status=0
wait "$server" || status=$?
worker_status=0
wait "$worker" || worker_status=$?
if [ "$status" -eq 0 ]; then
    status=$worker_status
fi
exit "$status"
