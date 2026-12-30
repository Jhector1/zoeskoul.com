# Build from the repository root. Supply a reviewed Node 22 Bookworm image by digest.
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN DATABASE_URL=postgresql://localhost:5432/build_only pnpm --filter @zoeskoul/db prisma:generate \
    && pnpm --filter @zoeskoul/db build \
    && pnpm -r --filter @zoeskoul/curriculum-runtime... run build \
    && pnpm -r --filter @zoeskoul/curriculum-registry... run build \
    && pnpm --filter @zoeskoul/progress-contracts --filter @zoeskoul/pty-auth --filter @zoeskoul/curriculum-compiler run build \
    && pnpm --filter @zoeskoul/provider-contracts typecheck
RUN --network=none pnpm --filter @zoeskoul/payment typecheck \
    && pnpm --filter @zoeskoul/payment test
ARG NEXT_PUBLIC_ZOEBUILD_ORIGIN
ARG NEXT_PUBLIC_WEBSITE_ORIGIN
RUN DATABASE_URL=postgresql://localhost:5432/build_only pnpm --filter @zoeskoul/payment build

FROM ${NODE_IMAGE}
ARG VCS_REF
RUN echo "$VCS_REF" | grep -Eq '^[a-f0-9]{40}$'
LABEL org.opencontainers.image.revision=$VCS_REF
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3010 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/payment/.next/standalone/ ./
COPY --from=build --chown=node:node /app/apps/payment/.next/static/ ./apps/payment/.next/static/
COPY --chown=node:node zoe-infra/hosts/web/payment-upstash/relay.cjs /app/payment-upstash-relay.cjs
USER node
EXPOSE 3010
CMD ["node","apps/payment/server.js"]
