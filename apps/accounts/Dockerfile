FROM ghcr.io/jhector1/zoeskoul-node-base:22-bookworm-slim AS app

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN corepack enable
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*
COPY . .
RUN DATABASE_URL="postgresql://zoeskoul:zoeskoul@localhost:5432/zoeskoul?schema=public" \
    NODE_ENV=development \
    pnpm install --frozen-lockfile --prod=false
ENV NODE_ENV=production
RUN DATABASE_URL="postgresql://zoeskoul:zoeskoul@localhost:5432/zoeskoul?schema=public" \
    pnpm --filter @zoeskoul/accounts... build
RUN NODE_ENV=test pnpm --filter @zoeskoul/accounts test
# Runtime invokes the installed Next.js binary directly, without Corepack.
RUN chown -R node:node /app/apps/accounts/.next
EXPOSE 3005
USER node
CMD ["node", "apps/accounts/node_modules/next/dist/bin/next", "start", "apps/accounts", "--hostname", "0.0.0.0", "--port", "3005"]
