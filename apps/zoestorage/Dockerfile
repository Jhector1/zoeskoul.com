ARG NODE_BASE_DIGEST
FROM ghcr.io/jhector1/zoeskoul-node-base@sha256:${NODE_BASE_DIGEST}
ARG SOURCE_REVISION
ARG NODE_BASE_DIGEST
LABEL org.opencontainers.image.revision=$SOURCE_REVISION org.zoeskoul.storage.protocol="1" org.zoeskoul.node-base=$NODE_BASE_DIGEST
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/app-config/ ./packages/app-config/
COPY packages/build-contracts/ ./packages/build-contracts/
COPY packages/build-executor-contracts/ ./packages/build-executor-contracts/
COPY packages/storage-client/ ./packages/storage-client/
COPY packages/storage-core/ ./packages/storage-core/
COPY apps/zoestorage/ ./apps/zoestorage/
RUN echo "$SOURCE_REVISION" | grep -Eq '^[a-f0-9]{40}$' && corepack enable \
    && node -e 'if(process.versions.node.split(".")[0]!=="22")process.exit(1)' \
    && pnpm install --filter @zoeskoul/zoestorage... --prod --frozen-lockfile --ignore-scripts \
    && cd apps/zoestorage && node --import tsx -e 'Promise.all([import("./src/authority.ts"),import("./src/http.ts"),import("./src/objectAuthority.ts"),import("./src/retirementAuthority.ts")])'
WORKDIR /app/apps/zoestorage
ENV NODE_ENV=production
USER node
EXPOSE 8078
HEALTHCHECK --interval=15s --timeout=6s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8078/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--import","tsx","src/main.ts"]
