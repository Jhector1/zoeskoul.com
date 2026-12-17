FROM node:22-bookworm-slim AS build

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates python3 \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

# Fetching is keyed only by the dependency contract. Source-only Runner
# changes reuse the verified pnpm store; a lockfile change necessarily rebuilds
# this layer and the offline install below.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile

COPY . .
RUN DATABASE_URL="postgresql://zoeskoul:zoeskoul@localhost:5432/zoeskoul?schema=public" \
      pnpm install --offline --frozen-lockfile \
  && DATABASE_URL="postgresql://zoeskoul:zoeskoul@localhost:5432/zoeskoul?schema=public" \
      pnpm --filter @zoeskoul/runner... build

FROM node:22-bookworm-slim AS app

ARG RUNTIME_UID=1001
ARG RUNTIME_GID=1001
ENV NODE_ENV=production

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl python3 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=0:0 /app /app

# Local archives and Git checkouts can carry a restrictive umask (0600 files,
# 0700 directories). Normalize read/traverse permission in the image itself so
# the canonical 1001:1001 runtime never depends on a manual repair layer.
RUN chmod -R a+rX /app \
  && test -r /app/apps/runner/dist/server.js \
  && test -x /app/apps/runner

EXPOSE 4001

WORKDIR /app/apps/runner
USER ${RUNTIME_UID}:${RUNTIME_GID}
RUN test -r dist/server.js && node --import=tsx dist/runtimeWorkspaceSmoke.js
CMD ["node", "--import=tsx", "dist/server.js"]
