# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

FROM --platform=$BUILDPLATFORM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY index.html tsconfig*.json vite*.config.ts vitest.config.ts ./
COPY public ./public
COPY src ./src

RUN npm run build

FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="TsuteFumi" \
      org.opencontainers.image.description="Contextual translation workspace with backend-managed local LLM providers" \
      org.opencontainers.image.url="https://github.com/orrisroot/tsutefumi" \
      org.opencontainers.image.source="https://github.com/orrisroot/tsutefumi" \
      org.opencontainers.image.documentation="https://github.com/orrisroot/tsutefumi/blob/main/docs/deployment.md" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8000 \
    LLM_PROVIDERS_FILE=/app/providers.json \
    STATIC_DIR=/app/dist/client

COPY --from=builder /app/dist/client ./dist/client
COPY --from=builder /app/dist/server/index.mjs ./dist/server/index.mjs

USER node
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const bp=(process.env.BASE_PATH||'').trim().replace(/^\/+|\/+$/g,'');fetch('http://127.0.0.1:'+(process.env.PORT||8000)+(bp?'/'+bp:'')+'/api/health',{signal:AbortSignal.timeout(4000)}).then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server/index.mjs"]
