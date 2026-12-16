#!/bin/sh
set -eu
./node_modules/.bin/prisma migrate deploy
if [ "$#" -gt 0 ]; then
  exec "$@"
fi
exec node dist/main.js
