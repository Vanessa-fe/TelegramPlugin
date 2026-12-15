# syntax=docker/dockerfile:1
# Image of the public site (sublynk.fr) for Coolify. Netlify keeps building
# with netlify.toml: this file is only used by the Coolify app.

FROM node:20-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/api/package.json packages/api/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/bot/package.json packages/bot/package.json
COPY packages/frontend/package.json packages/frontend/package.json
COPY packages/worker/package.json packages/worker/package.json
RUN pnpm install --frozen-lockfile --filter frontend...

FROM deps AS build
# NEXT_PUBLIC_* values are inlined into the JS bundle at build time, so they
# must be build arguments (Coolify: variables marked "Build Variable").
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ARG NEXT_PUBLIC_GTM_ID
ARG NEXT_PUBLIC_CMP_ID
ARG NEXT_PUBLIC_ANALYTICS_CONSENT_COOKIE
ARG NEXT_PUBLIC_ANALYTICS_CONSENT_VALUE
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_TELEGRAM_BOT_USERNAME
ARG NEXT_PUBLIC_DISCORD_CLIENT_ID
ARG NEXT_PUBLIC_IS_INTERNAL
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ENV NEXT_TELEMETRY_DISABLED=1
COPY tsconfig.base.json tsconfig.base.json
COPY packages/frontend packages/frontend
RUN pnpm --filter frontend build

FROM base AS runner
WORKDIR /app/packages/frontend
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/packages/frontend /app/packages/frontend
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
