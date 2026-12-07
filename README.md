# TsuteFumi

**TsuteFumi** is a web-based contextual translation workspace powered by **backend-managed, OpenAI-compatible LLM providers**. It provides bidirectional streaming translation, auxiliary back-translation, tone and style customization, scoped follow-up Q&A with inline selection actions, browser text-to-speech, reasoning-model output separation, frontend UI internationalization, and browser-persisted translation history (IndexedDB) with export support.

A single **Node.js 26 + Hono** server process serves the compiled frontend SPA at `/` and the backend API at `/api/*` on the same hostname and port. Both the frontend (`dist/client/`) and backend (`dist/server/index.mjs`) are bundled at build time, so production deployments need only `dist/` and `providers.json`.

## Features

- **Bidirectional Streaming Translation (Two-Pane UI)**
  - Supports automatic source language detection and bidirectional translation across Japanese, English, Simplified Chinese, Traditional Chinese, Korean, French, German, and Spanish (up to 20,000 characters per request).
  - Uses context-aware prompts with XML delimiter separation (`<source_text>`, `<previous_translation>`) to preserve tone, politeness, interpersonal distance, and cultural nuance while resisting embedded prompt-injection instructions.
- **Back-Translation Verification**
  - Streams an auxiliary translation of the generated output back into the original language directly inside the translation card without modifying saved history.
  - Infers a default target language from source-text script when `auto` detection is active and allows switching the back-translation target language on demand.
- **Tone & Style Adaptation**
  - Switch between presets (`Standard`, `Casual`, `Polite`, `Business`, `Concise`, `Native`) or supply free-form style instructions (up to 1,000 characters) to re-translate with one click.
- **Scoped Follow-up Q&A Chat & Inline Selection Actions**
  - Ask follow-up questions directly below the translation while preserving context (source text, translated output, selected tone, and up to the latest 12 context messages).
  - Highlight any phrase in the translated output to open a floating toolbar with one-click actions to request alternative phrasings, explain nuance, or prefill a scoped Q&A question referencing that excerpt.
  - Enforces a translation-only scope policy and prompt-injection defense in the system prompt, plus input limits (`1,000`-character questions, `8,000`-character past messages) and optional per-provider completion caps (`qa_max_tokens`, falling back to `max_tokens`).
  - Supports Markdown formatting (including tables) and streaming responses.
- **Browser Text-to-Speech (TTS)**
  - Reads source text, translated output, and back-translations aloud using the browser Web Speech API (`speechSynthesis`) with automatic BCP 47 language resolution, local-voice preference, and sentence-boundary chunking for long text. Controls hide automatically in unsupported browsers.
- **Reasoning Model Support**
  - Separates `reasoning_content` / `reasoning` deltas as well as `<think>...</think>` / `<thought>...</thought>` blocks (including prefilled templates emitting only a closing tag) from the output text and renders them in a collapsible disclosure panel.
- **Backend-Managed OpenAI-Compatible Providers**
  - Provider endpoints (`base_url`), API keys, and custom HTTP headers are configured exclusively on the backend via `providers.json` (or `LLM_PROVIDERS_FILE` / `LLM_PROVIDERS_JSON`) and are never exposed to frontend clients.
  - Changes to `providers.json` hot-reload automatically without restarting the server.
- **Browser-Persisted History (IndexedDB) & Export**
  - Translation records, reasoning output, favorites, and attached Q&A conversations are stored locally in the browser via IndexedDB (synced across tabs), with a collapsible history sidebar (closed by default), search, favorite filtering, restoration, and cleanup actions. The backend is stateless and requires no database.
  - Export currently displayed history records (including attached Q&A transcripts) as `JSON`, `CSV` (UTF-8 BOM with spreadsheet formula-injection neutralization), or `Markdown`.
- **Internationalized UI & Theming**
  - Switch between English (`en`) and Japanese (`ja`) from the header (auto-detected from browser language and persisted in `localStorage`) and toggle light or dark mode with matching responsive washi-and-watercolor backdrop assets (`src/client/assets/`).
  - Locale files reside in `src/client/i18n/locales/` (`en.json`, `ja.json`). Backend system and error responses are always in English, while Q&A prompts receive the active UI display language (`ui_lang`).

## Tech Stack

- **Runtime & Language**: Node.js 26+, TypeScript 7
- **Backend**: Hono (`@hono/node-server`), native async `fetch` SSE streaming
- **Frontend**: React 19, Vite 8 (client and server bundling), Tailwind CSS v4
- **Quality & Testing**: Vitest 5, Biome

## Backend Provider Configuration

Copy `providers.example.json` to `providers.json` (`providers.json` is git-ignored) and configure your OpenAI-compatible LLM providers.

```bash
cp providers.example.json providers.json
```

```json
[
  {
    "id": "lm-studio",
    "name": "LM Studio (Local)",
    "description": "Local LM Studio OpenAI-compatible server",
    "base_url": "http://localhost:1234/v1",
    "api_key": "",
    "default_model": "",
    "models": [],
    "discover_models": true,
    "allow_custom_model": false,
    "temperature": 0.3,
    "max_tokens": null,
    "qa_max_tokens": null,
    "timeout_seconds": 120,
    "extra_headers": {},
    "is_default": true
  },
  {
    "id": "private-llm",
    "name": "Private OpenAI-Compatible Server",
    "description": "Authenticated server with a curated model allowlist",
    "base_url": "http://192.168.1.100:8000/v1",
    "api_key": "sk-replace-with-your-api-key",
    "default_model": "qwen3-32b",
    "models": ["qwen3-32b", "gemma-3-27b-it"],
    "discover_models": false,
    "allow_custom_model": false,
    "temperature": 0.3,
    "max_tokens": 4096,
    "qa_max_tokens": 2048,
    "timeout_seconds": 120,
    "extra_headers": {},
    "is_default": false
  }
]
```

Configuration notes:

- Leave `models` empty with `"discover_models": true` to fetch models dynamically from the provider's `/v1/models` endpoint.
- Specify an explicit `models` list with `"discover_models": false` to restrict frontend users to an approved set of models.
- `temperature` is clamped to `0.0`–`2.0` (default `0.3`); `timeout_seconds` is clamped to `5`–`600` (default `120`).
- `qa_max_tokens` overrides the Q&A completion token limit for that provider. When omitted or `null`, Q&A falls back to `max_tokens` (or leaves `max_tokens` unset when both are `null`, which is recommended for reasoning models so thinking tokens are not truncated before the final answer).
- Set `"enabled": false` to hide a provider entry temporarily.
- Override the config file path via `LLM_PROVIDERS_FILE` or pass a JSON array directly via `LLM_PROVIDERS_JSON`.

## Environment Variables

Copy `.env.example` to `.env` if needed (`.env` is loaded automatically at server startup when present).

| Variable                        | Default                    | Description                                                                                     |
| ------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------- |
| `HOST`                          | `0.0.0.0`                  | Bind address for the HTTP server                                                                |
| `PORT`                          | `8000`                     | Listen port for `/` and `/api/*`                                                                |
| `LLM_PROVIDERS_FILE`            | `./providers.json`         | Path to the JSON provider configuration file (hot-reloaded on change)                           |
| `LLM_PROVIDERS_JSON`            | _(empty)_                  | Inline JSON array (or `{"providers": [...]}`) taking precedence over `LLM_PROVIDERS_FILE`       |
| `STATIC_DIR`                    | `./dist/client`            | Path to the compiled frontend static assets directory                                           |
| `CORS_ALLOWED_ORIGINS`          | _(empty)_                  | Comma-separated allowed origins for `/api/*` when serving the frontend from a different origin  |
| `CORS_ALLOW_ALL_ORIGINS`        | `false`                    | Set `true` to allow all CORS origins on `/api/*`                                                |
| `TRUST_PROXY`                   | `false`                    | Set `true` behind a trusted reverse proxy so per-IP limits read `X-Forwarded-For` / `X-Real-IP` |
| `RATE_LIMIT_WINDOW_SECONDS`     | `60`                       | Fixed window duration in seconds for per-IP API rate limiting                                   |
| `RATE_LIMIT_MAX_REQUESTS`       | `60`                       | Maximum `/api/*` upstream requests per IP per window (`0` disables)                             |
| `MAX_CONCURRENT_STREAMS`        | `10`                       | Maximum active SSE streams across all clients (`0` disables)                                    |
| `MAX_CONCURRENT_STREAMS_PER_IP` | `3`                        | Maximum active SSE streams per client IP (`0` disables)                                         |
| `VITE_BACKEND_ORIGIN`           | `http://127.0.0.1:${PORT}` | Development-only Vite proxy target for `/api/*`                                                 |

## API Overview

All API endpoints are mounted under `/api` (both with and without trailing slashes); unmatched `/api/*` paths return JSON `404`. All backend error and system messages are returned in English. `POST` endpoints enforce `Content-Type: application/json`, same-origin / `Sec-Fetch-Site` verification (unless CORS is explicitly configured), a `512 KB` request body limit, per-IP rate limiting, and concurrent stream caps.

| Method & Path                           | Description                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /api/health`                       | Health check (`{"status": "ok"}`)                                                                   |
| `GET /api/meta`                         | Supported languages, tone presets, and default English Q&A suggestions                              |
| `GET /api/providers`                    | Read-only public provider metadata (`base_url`, `api_key`, and `extra_headers` are never exposed)   |
| `GET /api/providers/:providerId/models` | Static and/or upstream-discovered models for a provider                                             |
| `POST /api/translate/stream`            | Server-Sent Events (`text/event-stream`) streaming translation endpoint                             |
| `POST /api/qa/stream`                   | Server-Sent Events (`text/event-stream`) scoped follow-up Q&A endpoint (accepts optional `ui_lang`) |

## Local Development

Install dependencies and start both the Hono API server (`http://127.0.0.1:8000`) and the Vite dev server (`http://localhost:5173`, proxying `/api/*` to the backend):

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

To run processes individually or attach a Node Inspector debugger:

```bash
npm run dev:server
npm run dev:client

# Run backend directly with Node Inspector attached
node --inspect --watch src/server/index.ts
```

## Single-Server Production Deployment

In production, a single Node.js 26 process serves compiled frontend assets at `/` (immutable caching for `/assets/*`, `no-cache` for `index.html`) and the backend API at `/api/*` on the same hostname and port (`PORT`, default `8000`).

### Option 1: Direct Deployment (Node.js)

```bash
npm ci
npm run build
cp providers.example.json providers.json # edit with your LLM endpoints
PORT=8000 npm start
```

Because `npm run build` bundles both the frontend (`dist/client/`) and the Hono server (`dist/server/index.mjs`), you can deploy by copying only `dist/` and `providers.json` to the target server without `node_modules`, then running `node dist/server/index.mjs`.

Open `http://<server-host>:8000` (API is available at `http://<server-host>:8000/api/*`).

#### Optional: `systemd` Service Example

```ini
[Unit]
Description=TsuteFumi Translation Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/tsutefumi
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8000
Environment=LLM_PROVIDERS_FILE=/opt/tsutefumi/providers.json
ExecStart=/usr/bin/node /opt/tsutefumi/dist/server/index.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

#### Optional: HTTPS Reverse Proxy

Because `/api/translate/stream` and `/api/qa/stream` use Server-Sent Events (SSE), disable proxy response buffering and set a generous upstream read timeout so streamed tokens flush immediately.

- **Caddy**:

  ```caddyfile
  translate.example.com {
      reverse_proxy 127.0.0.1:8000
  }
  ```

- **Nginx**:

  ```nginx
  server {
      listen 443 ssl http2;
      server_name translate.example.com;

      ssl_certificate     /etc/ssl/certs/translate.example.com.crt;
      ssl_certificate_key /etc/ssl/private/translate.example.com.key;

      location / {
          proxy_pass http://127.0.0.1:8000;
          proxy_http_version 1.1;
          proxy_set_header Connection "";
          proxy_set_header Host $host;
          proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto $scheme;
          proxy_buffering off;
          proxy_cache off;
          proxy_read_timeout 600s;
      }
  }
  ```

- **Apache HTTP Server (`httpd`)**:

  Enable `mod_proxy`, `mod_proxy_http`, `mod_headers`, `mod_ssl`, and `mod_setenvif`. Use `flushpackets=on` and disable gzip compression on the SSE stream routes so chunks are forwarded immediately without buffering.

  ```apache
  <VirtualHost *:443>
      ServerName translate.example.com

      SSLEngine on
      SSLCertificateFile /etc/ssl/certs/translate.example.com.crt
      SSLCertificateKeyFile /etc/ssl/private/translate.example.com.key

      ProxyPreserveHost On
      RequestHeader set X-Forwarded-Proto "https"

      # Prevent output compression buffering on SSE streaming endpoints
      SetEnvIf Request_URI "^/api/(translate|qa)/stream" no-gzip=1

      ProxyPass / http://127.0.0.1:8000/ flushpackets=on timeout=600
      ProxyPassReverse / http://127.0.0.1:8000/
  </VirtualHost>
  ```

### Option 2: Container Deployment (Docker / Podman)

The multi-stage `Dockerfile` builds on `node:26-slim`, copies only `dist/` (without `node_modules`) into the runtime image, runs as the non-root `node` user, and defines a built-in `HEALTHCHECK` against `/api/health`.

Create `providers.json` (to reach an LLM running on the host machine from inside a container, use `http://host.docker.internal:1234/v1`), then run:

```bash
docker compose up -d --build
# or with Podman:
podman compose up -d --build
```

The container listens on port `8000` (override with `PORT=... docker compose up -d`). On SELinux-enabled Linux hosts using Podman, append `,Z` to the `providers.json` volume mount in `compose.yml` (`./providers.json:/app/providers.json:ro,Z`).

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

## Changelog

### [0.1.0] - 2026-12-07

#### Added

- Initial TsuteFumi single-server contextual translation workspace (Node.js 26 + Hono backend and React 19 + Vite 8 + Tailwind CSS v4 frontend).
- Bidirectional streaming translation across 9 language options (including auto-detection), tone presets, custom style instructions, and scoped follow-up Q&A chat.
- Backend-managed OpenAI-compatible provider registry with hot-reloading, model discovery, rate limiting, concurrent stream caps, and CSP security headers.
- Browser-persisted translation and Q&A history via IndexedDB with cross-tab synchronization, search, and favorite filtering.
- English and Japanese UI localization and footer metadata links (version, license, GitHub repository, and issues).

#### Fixed

- Prevented empty responses with reasoning models by leaving completion token caps unset unless explicitly configured and handling prefilled reasoning blocks cleanly.

## License

This project is licensed under the [MIT License](./LICENSE).
