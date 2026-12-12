# Candidate only: pin an approved digest before deploying.
FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node transport.mjs gateway.mjs ./
USER node
EXPOSE 8080
CMD ["node", "gateway.mjs"]
