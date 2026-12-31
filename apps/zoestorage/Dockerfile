ARG NODE_BASE_DIGEST
FROM ghcr.io/jhector1/zoeskoul-node-base@sha256:${NODE_BASE_DIGEST}
ARG SOURCE_REVISION
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ ./packages/
COPY apps/zoestorage/ ./apps/zoestorage/
RUN test -n "$SOURCE_REVISION" && corepack enable \
    && node -e 'if(process.versions.node.split(".")[0]!=="22")process.exit(1)' \
    && pnpm install --filter @zoeskoul/zoestorage... --prod --frozen-lockfile --ignore-scripts \
    && cd apps/zoestorage && node --import tsx -e 'Promise.all([import("./src/authority.ts"),import("./src/http.ts"),import("./src/objectAuthority.ts"),import("./src/retirementAuthority.ts")])'
WORKDIR /app/apps/zoestorage
ENV NODE_ENV=production
USER node
EXPOSE 8078
HEALTHCHECK --interval=15s --timeout=6s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8078/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--import","tsx","src/main.ts"]
