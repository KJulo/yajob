#!/bin/sh
set -eu
cd /app
if [ "$#" -gt 0 ]; then
  exec "$@"
fi
./node_modules/.bin/prisma migrate deploy 1>&2
exec node dist/main.js
