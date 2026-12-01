# ---------- Build stage: install all deps, compile server (tsc) + client (vite) ----------
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---------- Runtime stage: production deps + build output only ----------
FROM node:22-slim AS runtime
WORKDIR /app
# AUTH_DISABLED is intentionally NOT set here: the image must default to authentication ON
# (see src/server/config.ts). Deployments opt out explicitly via the environment.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=60628 \
    STORAGE_DRIVER=local \
    WORKFLOW_SEED_ON_INIT=true

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Compiled server (dist/src/...) + bundled client (dist/client)
COPY --from=build /app/dist ./dist
# Bundled workbooks used by the transfer-plan parser and Excel-loading tests.
COPY database ./database

EXPOSE 60628
# Relocate product files onto the three-root layout before the server reads any path. The migration is
# idempotent (and a no-op on a fresh database), so running it on every start is safe — and it closes
# the window where new code looks in `ledger/…` while the data is still at the old path.
CMD ["sh", "-c", "node dist/src/server/tools/migrateProductPaths.js && exec node dist/src/server/server.js"]
