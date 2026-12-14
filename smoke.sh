#!/bin/bash
set -eu
export COURSECAL_DB="$(mktemp)" PORT=3109 COURSECAL_AUTO_BACKUP=0
node server.ts &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; unlink "$COURSECAL_DB"' EXIT
curl --retry 4 --retry-connrefused -fs http://127.0.0.1:3109/ >/dev/null
kill -0 "$pid"
node smoke.mjs
node backup.test.mjs
