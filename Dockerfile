# ==============================================================================
# Stage 1: Build shared package, Hono server, and Vite frontend
# ==============================================================================
FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci

COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web

RUN npm run build \
 && npm prune --omit=dev

# ==============================================================================
# Stage 2: Minimal production runtime (Single-container Server + Static SPA)
# ==============================================================================
FROM node:24-slim AS runner

WORKDIR /app

RUN groupadd --system --gid 1001 readbook \
 && useradd --system --uid 1001 --gid readbook --create-home readbook \
 && mkdir -p /app/data \
 && chown -R readbook:readbook /app

COPY --from=builder --chown=readbook:readbook /app/package.json ./package.json
COPY --from=builder --chown=readbook:readbook /app/node_modules ./node_modules
COPY --from=builder --chown=readbook:readbook /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=readbook:readbook /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=readbook:readbook /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder --chown=readbook:readbook /app/apps/server/dist ./apps/server/dist
COPY --from=builder --chown=readbook:readbook /app/apps/server/assets ./apps/server/assets
COPY --from=builder --chown=readbook:readbook /app/apps/web/dist ./apps/web/dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
 && chmod +x /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    WEB_DIST_DIR=/app/apps/web/dist \
    TZ=Asia/Shanghai \
    PUID=1001 \
    PGID=1001

EXPOSE 8787
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "apps/server/dist/index.js"]
