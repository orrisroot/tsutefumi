# Development

## Tech Stack

- **Runtime & Language**: Node.js 26+, TypeScript 7
- **Backend**: Hono (`@hono/node-server`), native async `fetch` SSE streaming
- **Frontend**: React 19, Vite 8 (client and server bundling), Tailwind CSS v4
- **Quality & Testing**: Vitest 5, Biome

## Local Development

Create `providers.json` first (see [Provider Configuration Reference](./providers.md)). Install dependencies and start both the Hono API server (`http://127.0.0.1:8000`) and the Vite dev server (`http://localhost:5173`, proxying `/api/*` to the backend):

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. A `branding.json` applies here too; reload the page after editing it.

To run processes individually or attach a Node Inspector debugger:

```bash
npm run dev:server
npm run dev:client

# Run backend directly with Node Inspector attached
node --inspect --watch src/server/index.ts
```

## Testing, Linting & Formatting

```bash
# Lint & format check (Biome)
npm run check

# Auto-fix lint & formatting
npm run check:fix

# Typecheck (client, server, shared, configs)
npm run typecheck

# Run all unit & API tests (Vitest)
npm test

# Full production build (dist/client + dist/server/index.mjs)
npm run build
```
