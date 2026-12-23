# Dedicated isolated hosted application runtime. Never used by editor or learner runtimes.
FROM ghcr.io/jhector1/zoeskoul-node-base:22-bookworm-slim
WORKDIR /workspace
# Standard Node TLS trust, without a Worker runtime.
RUN apt-get -o Acquire::Retries=5 update  && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates  && update-ca-certificates  && test -s /etc/ssl/certs/ca-certificates.crt  && rm -rf /var/lib/apt/lists/*
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
ENV SSL_CERT_DIR=/etc/ssl/certs
COPY apps/runner/src/services/build/tanstackWorkerRuntimePolicy.ts /opt/zoebuild/tanstackWorkerRuntimePolicy.ts
COPY packages/build-contracts/src/websiteBinaryAssets.ts /opt/zoebuild/websiteBinaryAssets.ts
COPY zoe-infra/hosts/zoebuild/publish-control/launch.mjs /opt/zoebuild/launch.mjs
COPY apps/runner/src/services/build/runtimeDependencyTreeWorker.ts /opt/zoebuild/runtimeDependencyTreeWorker.ts
COPY zoe-infra/hosts/zoebuild/publish-control/verify-dependencies.mjs /opt/zoebuild/verify-dependencies.mjs
RUN mkdir -p /workspace/dist && chmod -R a+rX /opt/zoebuild /workspace
ENV HOME=/tmp NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node","--experimental-strip-types","/opt/zoebuild/launch.mjs"]
