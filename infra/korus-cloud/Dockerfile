FROM node:24-alpine

WORKDIR /app

# Zero external npm dependencies: runs natively on Node 24 built-in TypeScript, SQLite, and Crypto.
COPY packages/shared/src/korusTunnelProtocol.ts ./packages/shared/src/korusTunnelProtocol.ts
COPY packages/shared/src/korusDeviceApproval.ts ./packages/shared/src/korusDeviceApproval.ts
COPY infra/korus-cloud/src ./infra/korus-cloud/src

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV KORUS_CLOUD_DATA_DIR=/data

EXPOSE 8787
VOLUME ["/data"]

CMD ["node", "infra/korus-cloud/src/main.ts"]
