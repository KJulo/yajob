#!/bin/sh
set -eu
cd /app
./node_modules/.bin/prisma migrate deploy 1>&2
if [ "$#" -gt 0 ]; then
  exec "$@"
fi
exec node dist/main.js
