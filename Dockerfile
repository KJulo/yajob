FROM node:24-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
WORKDIR /workspace
RUN npm install --global pnpm@12.25.1
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @yajob/shared --filter @yajob/api build
# Legacy deployment supports workspaces without inject-workspace-packages.
RUN pnpm --filter @yajob/api deploy --prod --legacy --ignore-scripts /deploy \
    && mkdir -p /deploy/dist /deploy/node_modules/@yajob/shared/dist \
    && cp -a --remove-destination apps/api/dist/. /deploy/dist/ \
    && cp -a --remove-destination packages/shared/dist/. /deploy/node_modules/@yajob/shared/dist/ \
    && mkdir -p /deploy/src/config \
    && cp apps/api/src/config/database-url.ts /deploy/src/config/database-url.ts

# Deploy skips lifecycle scripts; copy the installed native addon and Prisma engine.
RUN node docker/copy-runtime-dependencies.mjs && node docker/prune-runtime-dependencies.mjs

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 DATABASE_URL=file:/data/yajob.db \
    CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app
COPY --from=build --chown=node:node /deploy/node_modules ./node_modules
COPY --from=build --chown=node:node /deploy/dist ./dist
COPY --from=build --chown=node:node /deploy/prisma ./prisma
COPY --from=build --chown=node:node /deploy/prisma.config.ts /deploy/package.json ./
COPY --from=build --chown=node:node /deploy/src/config/database-url.ts ./src/config/database-url.ts
COPY docker/entrypoint.sh /usr/local/bin/entrypoint
COPY docker/yajob /usr/local/bin/yajob
COPY docker/backup /usr/local/bin/backup
COPY docker/restore /usr/local/bin/restore
COPY docker/lib /usr/local/bin/lib
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3001
ENTRYPOINT ["entrypoint"]
