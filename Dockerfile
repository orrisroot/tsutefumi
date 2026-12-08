# syntax=docker/dockerfile:1

FROM node:26-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig*.json vite*.config.ts vitest.config.ts ./
COPY public ./public
COPY src ./src

RUN npm run build

FROM node:26-slim AS runner
WORKDIR /app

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
