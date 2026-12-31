ARG NODE_BASE_DIGEST
FROM ghcr.io/jhector1/zoeskoul-node-base@sha256:${NODE_BASE_DIGEST}
ARG SOURCE_REVISION
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ ./packages/
COPY apps/zoeai/ ./apps/zoeai/
RUN test -n "$SOURCE_REVISION" && corepack enable \
    && node -e 'if(process.versions.node.split(".")[0]!=="22")process.exit(1)' \
    && pnpm install --filter @zoeskoul/zoeai... --frozen-lockfile --prod=false --ignore-scripts \
    && export DATABASE_URL=postgresql://unused@127.0.0.1:1/zoeai_invalid \
    && pnpm --filter @zoeskoul/db prisma:generate \
    && pnpm --filter @zoeskoul/db build \
    && pnpm --filter @zoeskoul/zoeai typecheck \
    && cd apps/zoeai && node --import tsx -e 'import("./src/registry.ts")'
WORKDIR /app/apps/zoeai
USER node
ENV NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8080/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--import","tsx","src/main.ts"]
