# Phase 4F2B5E3C6: independent ZoeBuild image on the EXISTING runner host.
# Build from monorepo root; no payment secrets are passed at image build time.
FROM ghcr.io/jhector1/zoeskoul-node-base:22-bookworm-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY packages/app-config/postgres-policy.json /tmp/zoe-postgres-policy.json
RUN corepack enable \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl openssh-client ffmpeg curl gpg python3 poppler-utils fonts-dejavu-core \
    && /usr/bin/python3 --version \
    && /usr/bin/pdftotext -v \
    && install -d -m 0755 /usr/share/keyrings \
    && curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/zoebuild-pgdg.asc \
    && test "$(gpg --batch --show-keys --with-colons /usr/share/keyrings/zoebuild-pgdg.asc | awk -F: '$1=="fpr" {print $10; exit}')" = B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 \
    && printf '%s\n' 'Types: deb' 'URIs: https://apt.postgresql.org/pub/repos/apt' 'Suites: bookworm-pgdg' 'Components: main' 'Signed-By: /usr/share/keyrings/zoebuild-pgdg.asc B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8' > /etc/apt/sources.list.d/zoebuild-pgdg.sources \
    && apt-get update \
    && PG_MAJOR="$(python3 -c 'import json; p=json.load(open("/tmp/zoe-postgres-policy.json")); assert type(p["targetMajor"]) is int and 10 <= p["targetMajor"] <= 99; print(p["targetMajor"])')" \
    && apt-get install -y --no-install-recommends "postgresql-client-$PG_MAJOR" \
    && "/usr/lib/postgresql/$PG_MAJOR/bin/pg_dump" --version \
    && "/usr/lib/postgresql/$PG_MAJOR/bin/pg_restore" --version \
    && rm -f /tmp/zoe-postgres-policy.json \
    && rm -rf /var/lib/apt/lists/*
COPY . .
RUN export NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_PUBLIC_ORIGIN="https://runner.zoeskoul.com" \
    && export DATABASE_URL="postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder?schema=public" \
    && NODE_ENV=development pnpm install --frozen-lockfile --prod=false \
    && pnpm --filter @zoeskoul/db exec prisma generate \
    && NODE_ENV=development pnpm --filter '@zoeskoul/zoebuild^...' --filter '@zoeskoul/db...' --filter '@zoeskoul/curriculum-registry...' --filter '@zoeskoul/curriculum-runtime...' --fail-if-no-match run --if-present build \
    && NODE_ENV=production pnpm --filter @zoeskoul/zoebuild build \
    && mkdir -p /app/apps/zoebuild/.next/cache \
    && chown -R node:node /app/apps/zoebuild/.next

ENV NODE_ENV=production
USER node
EXPOSE 3004
CMD ["pnpm", "--filter", "@zoeskoul/zoebuild", "start"]
