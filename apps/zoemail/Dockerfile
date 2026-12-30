# Build only from the reviewed source archive. Supply the bare verified base digest.
ARG NODE_BASE_DIGEST
FROM ghcr.io/jhector1/zoeskoul-node-base@sha256:${NODE_BASE_DIGEST} AS dependencies
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN corepack enable && node -e 'if(process.versions.node.split(".")[0]!=="22")process.exit(1)'
COPY . .
RUN export DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid \
    && pnpm install --filter @zoeskoul/zoemail... --frozen-lockfile --prod=false --ignore-scripts \
    && pnpm --filter @zoeskoul/db prisma:generate \
    && pnpm --filter @zoeskoul/db build \
    && pnpm --filter @zoeskoul/zoemail typecheck
WORKDIR /app/apps/zoemail
EXPOSE 3006
# The same image runs workers with node --import tsx src/worker.ts.
# Release build is reserved for verified main. Runtime gates remain closed.
FROM dependencies AS release
ARG SOURCE_REVISION
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
RUN test -n "$SOURCE_REVISION" && DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid \
    node node_modules/next/dist/bin/next build --webpack && chown -R node:node .next
ENV NODE_ENV=production
USER node
CMD ["node","node_modules/next/dist/bin/next","start","--hostname","0.0.0.0","--port","3006"]

# Local acceptance only, loopback in a shared private network namespace.
FROM dependencies AS acceptance
RUN chown node:node . tsconfig.json
USER node
ENV NODE_ENV=development
CMD ["node","node_modules/next/dist/bin/next","dev","--webpack","--hostname","127.0.0.1","--port","3006"]
