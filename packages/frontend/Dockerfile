# syntax=docker/dockerfile:1
# Image de production du frontend sublynk.fr (déployée par Coolify sur le VPS OVH).
# Contexte de build : la RACINE du monorepo (Base Directory "/" dans Coolify).

FROM node:20-alpine AS base
RUN corepack enable
WORKDIR /app

# 1. Dépendances du frontend uniquement (pnpm workspace)
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/frontend/package.json packages/frontend/package.json
RUN pnpm install --frozen-lockfile --filter frontend...

# 2. Build Next.js
FROM base AS builder
# Les variables NEXT_PUBLIC_* sont figées dans le JavaScript au moment du build :
# Coolify les transmet en "build args", Docker ne les expose au build que si elles sont déclarées ici.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ARG NEXT_PUBLIC_GTM_ID
ARG NEXT_PUBLIC_CMP_ID
ARG NEXT_PUBLIC_ANALYTICS_CONSENT_COOKIE
ARG NEXT_PUBLIC_ANALYTICS_CONSENT_VALUE
ARG NEXT_PUBLIC_TELEGRAM_BOT_USERNAME
ARG NEXT_PUBLIC_DISCORD_CLIENT_ID
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_IS_INTERNAL
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app ./
COPY packages/frontend packages/frontend
RUN pnpm --filter frontend build

# 3. Image finale : serveur autonome + fichiers statiques, utilisateur non-root
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=builder --chown=nextjs:nodejs /app/packages/frontend/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/packages/frontend/.next/static ./packages/frontend/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/packages/frontend/public ./packages/frontend/public
USER nextjs
EXPOSE 3000
CMD ["node", "packages/frontend/server.js"]
