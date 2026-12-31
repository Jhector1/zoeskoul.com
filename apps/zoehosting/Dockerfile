ARG NODE_BASE_DIGEST
FROM ghcr.io/jhector1/zoeskoul-node-base@sha256:${NODE_BASE_DIGEST}
ARG SOURCE_REVISION
ARG NODE_BASE_DIGEST
LABEL org.opencontainers.image.revision=$SOURCE_REVISION org.zoeskoul.hosting.protocol="1" org.zoeskoul.node-base=$NODE_BASE_DIGEST
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /app
COPY packages/app-config/postgres-policy.json /tmp/zoe-postgres-policy.json
COPY packages/app-config/install-postgres-client.sh /tmp/
RUN echo "$SOURCE_REVISION" | grep -Eq '^[a-f0-9]{40}$' && corepack enable \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl openssh-client curl gpg python3 \
    && sh /tmp/install-postgres-client.sh && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ ./packages/
COPY apps/zoebuild/ ./apps/zoebuild/
COPY apps/payment/ ./apps/payment/
COPY apps/zoehosting/ ./apps/zoehosting/
RUN export DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder \
    && pnpm install --frozen-lockfile --ignore-scripts --filter @zoeskoul/zoehosting... --filter @zoeskoul/zoebuild... --filter @zoeskoul/payment... \
    && pnpm --filter @zoeskoul/db exec prisma generate \
    && pnpm --filter @zoeskoul/db --filter @zoeskoul/curriculum-contracts --filter @zoeskoul/curriculum-core run build
WORKDIR /app/apps/zoehosting
ENV NODE_ENV=production HOME=/home/node
USER node
EXPOSE 8079
HEALTHCHECK --interval=15s --timeout=6s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8079/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--import","tsx","src/main.ts"]
