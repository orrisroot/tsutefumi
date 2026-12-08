# TsuteFumi

**TsuteFumi** is a web-based contextual translation workspace powered by **backend-managed, OpenAI-compatible LLM providers**. It provides bidirectional streaming translation, structured document translation (`.md`, `.txt`, `.docx`, `.pdf`, `.srt`), auxiliary back-translation, tone and style customization, Markdown saving and AI-assisted formatting, scoped follow-up Q&A with inline selection actions, browser text-to-speech, reasoning-model output separation, frontend UI internationalization, and browser-persisted translation history (IndexedDB) with export support.

A single **Node.js 26 + Hono** server process serves the compiled frontend SPA at `/` and the backend API at `/api/*` on the same hostname and port. Both the frontend (`dist/client/`) and backend (`dist/server/index.mjs`) are bundled at build time, so production deployments need only `dist/` and `providers.json`.

## Features

- **Bidirectional Streaming Translation (Two-Pane UI)**
  - Supports automatic source language detection and bidirectional translation across Japanese, English, Simplified Chinese, Traditional Chinese, Korean, French, German, and Spanish (up to 20,000 characters per request).
  - Supports both manual triggering (`Ctrl / Cmd + Enter`) and an opt-in debounced **Auto-translate** toggle (persisted in `localStorage`, paused during IME composition).
  - Uses context-aware prompts with XML delimiter separation (`<source_text>`, `<previous_translation>`) to preserve tone, politeness, interpersonal distance, and cultural nuance while resisting embedded prompt-injection instructions.
- **Structured Document Translation**
  - Switch to **Document** mode in the workspace card to drag and drop or browse `.md`, `.txt`, `.docx`, `.pdf`, and `.srt` files (up to 10 MB) parsed client-side and translated in bounded chunks with real-time progress, cancellation, and session checkpoint resume for interrupted runs.
  - Preserves YAML frontmatter and fenced code blocks in Markdown, subtitle indices and timecodes in `.srt`, Word XML styles/headings/tables/media in `.docx` (rebuilt directly as downloadable `.docx`), and inferred headings/paragraphs in `.pdf` (extracted on demand via `pdfjs-dist` and exported as structured `.md`).
- **Back-Translation Verification**
  - Streams an auxiliary translation of the generated output back into the original language directly inside the translation card without modifying saved history.
  - Infers a default target language from source-text script when `auto` detection is active and allows switching the back-translation target language on demand.
- **Tone & Style Adaptation**
  - Switch between presets (`Standard`, `Casual`, `Polite`, `Business`, `Concise`, `Native`) or supply free-form style instructions (up to 1,000 characters) to re-translate with one click.
- **Markdown Save & AI Formatting**
  - Open the save modal from any completed translation to format output via streaming AI templates (`document`, `summary_bullets`, `bilingual`, `notes`) with optional custom formatting instructions (up to 1,000 characters) or export directly in `translation`, `bilingual`, or `detailed` layouts.
  - Switch between live Markdown preview (blocking `<img>` elements to prevent external image data exfiltration) and raw Markdown editing, customize the suggested `.md` filename, copy to clipboard, or download as a `.md` file.
  - Download individual Q&A assistant responses directly as `.md` files.
- **Scoped Follow-up Q&A Chat & Inline Selection Actions**
  - Ask follow-up questions directly below the translation while preserving context (source text, translated output, selected tone, and up to the latest 12 context messages).
  - Highlight any phrase in the translated output to open a floating toolbar with one-click actions to request alternative phrasings, explain nuance, or prefill a scoped Q&A question referencing that excerpt.
  - Enforces a translation-only scope policy and prompt-injection defense in the system prompt, plus input limits (`1,000`-character questions, `8,000`-character past messages) and optional per-provider completion caps (`qa_max_tokens`, falling back to `max_tokens`).
  - Supports Markdown formatting (including tables) and streaming responses.
- **Browser Text-to-Speech (TTS)**
  - Reads source text, translated output, and back-translations aloud using the browser Web Speech API (`speechSynthesis`) with automatic BCP 47 language resolution, local-voice preference, and sentence-boundary chunking for long text. Controls hide automatically in unsupported browsers.
- **Reasoning Model Support**
  - Separates `reasoning_content` / `reasoning` deltas as well as `<think>...</think>` / `<thought>...</thought>` blocks (including prefilled templates emitting only a closing tag) from the output text and renders them in a collapsible disclosure panel.
  - Supports per-model `reasoning_effort` and provider-specific `extra_body` request fields in `providers.json`, so reasoning-capable models can be tuned individually without changing the provider defaults.
- **Backend-Managed OpenAI-Compatible Providers**
  - Provider endpoints (`base_url`), API keys, and custom HTTP headers are configured exclusively on the backend via `providers.json` (or `LLM_PROVIDERS_FILE` / `LLM_PROVIDERS_JSON`) and are never exposed to frontend clients.
  - Changes to `providers.json` hot-reload automatically without restarting the server.
  - Upstream HTTP `429` responses trigger a bounded per-provider/model cooldown (honouring `Retry-After` up to 300s) so a rate-limited model is skipped temporarily without blocking unrelated models on the same provider.
  - Real upstream model IDs always stay on the backend; clients receive display names (`name` / nested `variants`) paired with opaque HMAC-derived IDs (`m_...`) keyed by `MODEL_ID_SECRET` (or an ephemeral random secret per process).
- **Usage Telemetry & Structured Logging**
  - Emits structured NDJSON (or `pretty`) logs with `X-Request-Id` correlation, request latency, time-to-first-token (TTFT), provider health events, and token counts while redacting secrets and omitting user text.
  - Exposes optional in-memory metrics at `GET /api/metrics` (JSON or Prometheus exposition format via `?format=prometheus`) when `METRICS_ENABLED=true`, with optional Bearer token protection (`METRICS_AUTH_TOKEN`).
- **Browser-Persisted History (IndexedDB), Private Mode & Export**
  - Translation records, reasoning output, favorites, and attached Q&A conversations are stored locally in the browser via IndexedDB (synced across tabs and projected as lightweight summaries in the sidebar), with search, favorite filtering, restoration, and cleanup actions. The backend is stateless and requires no database.
  - Toggle **Private Mode** from the header to keep new translations, Q&A exchanges, custom instructions, and document chunks strictly in memory without persisting them to browser storage.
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
    "models": [],
    "discover_models": true,
    "temperature": 0.3,
    "max_tokens": null,
    "qa_max_tokens": null,
    "timeout_seconds": 120,
    "rate_limit_cooldown_seconds": 60,
    "extra_headers": {},
    "is_default": true
  },
  {
    "id": "private-llm",
    "name": "Private OpenAI-Compatible Server",
    "description": "Authenticated server with a curated model allowlist",
    "base_url": "http://192.168.1.100:8000/v1",
    "api_key": "sk-replace-with-your-api-key",
    "models": ["qwen3-32b", "gemma-3-27b-it"],
    "discover_models": false,
    "temperature": 0.3,
    "max_tokens": 4096,
    "qa_max_tokens": 2048,
    "timeout_seconds": 120,
    "rate_limit_cooldown_seconds": 60,
    "extra_headers": {},
    "is_default": false
  }
]
```

Configuration notes:

- Leave `models` empty with `"discover_models": true` to fetch models dynamically from the provider's `/v1/models` endpoint (or list specific entries in `models` alongside `"discover_models": true` to pin a default model or customize display names/variants while still discovering remaining models).
- Specify an explicit `models` list with `"discover_models": false` to restrict frontend users to an approved set of models.
- `models` entries may be strings or objects. Object entries accept an optional display `name`, `default: true`, per-model request settings (`reasoning_effort`, `extra_body`), and nested `variants`:

  ```json
  "models": [
    "qwen3-32b",
    {
      "id": "gemma-3-27b-it",
      "name": "Standard",
      "reasoning_effort": "low",
      "default": true
    },
    {
      "id": "qwen3-8b",
      "extra_body": { "enable_thinking": true }
    }
  ]
  ```

  `name` sets the client-facing display name. Real upstream model IDs are always hidden behind stable server-generated opaque IDs (`m_...`) and direct requests using real IDs are rejected; unnamed models (including models discovered via `/v1/models`) display using their opaque ID. `reasoning_effort` is sent as the top-level `reasoning_effort` field (string or number). `extra_body` is merged into the chat completion request for provider-specific options; `model`, `messages`, `temperature`, `stream`, `max_tokens`, and `reasoning_effort` cannot be overridden through `extra_body`. These settings apply only when that model or variant is selected and are never exposed via `/api/providers`.
- Use nested `variants` inside a model object to expose multiple reasoning-effort or `extra_body` presets for the same upstream model without repeating its `id`:

  ```json
  "discover_models": false,
  "models": [
    {
      "id": "qwen4-35b-a3b",
      "name": "Standard",
      "variants": [
        { "name": "Fast", "reasoning_effort": "low", "default": true },
        { "name": "Deep", "reasoning_effort": "high" }
      ]
    }
  ]
  ```

  Variants appear in the model selector as combined labels (for example `Standard (Fast)` and `Standard (Deep)`) with opaque client IDs. Parent model `extra_body` and `reasoning_effort` are inherited by child variants and can be overridden per variant (set `"reasoning_effort": null` on a variant to clear an inherited effort). Mark any model or variant with `"default": true` to make it the default selection; if omitted, the first configured entry in `models` is used (or the first discovered model when `models` is empty).
- `temperature` is clamped to `0.0`–`2.0` (default `0.3`); `timeout_seconds` is clamped to `5`–`600` (default `120`).
- `rate_limit_cooldown_seconds` controls how long a rate-limited model/discovery endpoint is skipped after an upstream `429` response (default `60`, clamped to `0`–`300`; `0` disables the cooldown). An upstream `Retry-After` header takes precedence when present (also capped at `300`s by default), and cooldowns expire automatically.
- `qa_max_tokens` overrides the Q&A completion token limit for that provider. When omitted or `null`, Q&A falls back to `max_tokens` (or leaves `max_tokens` unset when both are `null`, which is recommended for reasoning models so thinking tokens are not truncated before the final answer).
- Set `"enabled": false` to hide a provider entry temporarily.
- Override the config file path via `LLM_PROVIDERS_FILE` or pass a JSON array directly via `LLM_PROVIDERS_JSON`.

## Environment Variables

Copy `.env.example` to `.env` if needed (`.env` is loaded automatically at server startup when present).

| Variable                        | Default                    | Description                                                                                                         |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `HOST`                          | `127.0.0.1`                | Bind address for the HTTP server (container image sets `0.0.0.0` internally while `compose.yml` binds `127.0.0.1`)  |
| `PORT`                          | `8000`                     | Listen port for `/` and `/api/*`                                                                                    |
| `BASE_PATH`                     | _(empty)_                  | Optional URL subpath prefix (e.g. `/translate`) when a reverse proxy preserves the prefix                           |
| `ALLOWED_HOSTS`                 | _(loopback when local)_    | Comma-separated allowed `Host` headers to mitigate DNS rebinding (`*` disables; loopback `/api/health` is exempt)   |
| `LLM_PROVIDERS_FILE`            | `./providers.json`         | Path to the JSON provider configuration file (hot-reloaded on change)                                               |
| `LLM_PROVIDERS_JSON`            | _(empty)_                  | Inline JSON array taking precedence over `LLM_PROVIDERS_FILE` (cached; prefer mounted files/secrets in prod)        |
| `MODEL_ID_SECRET`               | _(random per process)_     | Optional HMAC secret for stable opaque model IDs (`m_...`) across server restarts and multiple replicas             |
| `STATIC_DIR`                    | `./dist/client`            | Path to the compiled frontend static assets directory                                                               |
| `CORS_ALLOWED_ORIGINS`          | _(empty)_                  | Comma-separated allowed origins for `/api/*` when serving the frontend from a different origin                      |
| `CORS_ALLOW_ALL_ORIGINS`        | `false`                    | Set `true` to allow all CORS origins on `/api/*`                                                                    |
| `TRUST_PROXY`                   | `false`                    | Set `true` behind a trusted reverse proxy so per-IP limits read `X-Forwarded-For` / `X-Real-IP`                     |
| `TRUST_PROXY_HOPS`              | `1`                        | Number of trusted reverse proxies in front of TsuteFumi (selects rightmost untrusted XFF IP)                        |
| `TRUSTED_PROXY_IPS`             | _(loopback + RFC1918/ULA)_ | Comma-separated proxy IPs/CIDRs permitted to supply `X-Forwarded-For` / `X-Forwarded-Proto` when `TRUST_PROXY=true` |
| `TRUSTED_AUTH_USER_HEADER`      | _(empty)_                  | Optional trusted reverse-proxy identity header (e.g. `X-Forwarded-User`) for per-user rate-limit scoping and logs   |
| `TRUSTED_AUTH_REQUIRED`         | `false`                    | Set `true` (with `TRUST_PROXY=true` & `TRUSTED_AUTH_USER_HEADER`) to reject unauthenticated `/api/*` with `401`     |
| `RATE_LIMIT_WINDOW_SECONDS`     | `60`                       | Sliding window duration in seconds for per-IP API rate limiting (IPv6 clients are bucketed by `/64` prefix)         |
| `RATE_LIMIT_MAX_REQUESTS`       | `60`                       | Maximum `/api/*` upstream requests per IP per window (`0` disables)                                                 |
| `MAX_CONCURRENT_STREAMS`        | `10`                       | Maximum active SSE streams across all clients (`0` disables)                                                        |
| `MAX_CONCURRENT_STREAMS_PER_IP` | `3`                        | Maximum active SSE streams per client IP (`0` disables)                                                             |
| `LOG_LEVEL`                     | `info`                     | Structured log verbosity (`debug`, `info`, `warn`, `error`, `silent`)                                               |
| `LOG_FORMAT`                    | `json`                     | Structured log output format (`json` NDJSON or human-readable `pretty`)                                             |
| `METRICS_ENABLED`               | `false`                    | Set `true` to expose `GET /api/metrics` (JSON and Prometheus formats)                                               |
| `METRICS_AUTH_TOKEN`            | _(empty)_                  | Optional Bearer token required for `GET /api/metrics` when `METRICS_ENABLED=true`                                   |
| `VITE_BACKEND_ORIGIN`           | `http://127.0.0.1:${PORT}` | Development-only Vite proxy target for `/api/*`                                                                     |

## API Overview

All API endpoints are mounted under `/api`; unmatched `/api/*` paths return JSON `404`. All backend error and system messages are returned in English. `POST` endpoints enforce `Content-Type: application/json`, same-origin / `Sec-Fetch-Site` verification (unless CORS is explicitly configured), a `512 KB` request body limit, per-IP rate limiting, and concurrent stream caps.

| Method & Path                           | Description                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`                       | Health check (`{"status": "ok"}`)                                                                                              |
| `GET /api/metrics`                      | Telemetry metrics in JSON or Prometheus (`?format=prometheus`) format when `METRICS_ENABLED=true`                              |
| `GET /api/meta`                         | Supported languages, tone presets, and default English Q&A suggestions                                                         |
| `GET /api/providers`                    | Read-only public provider metadata (`base_url`, `api_key`, and `extra_headers` are never exposed)                              |
| `GET /api/providers/:providerId/models` | Static and/or upstream-discovered models for a provider                                                                        |
| `POST /api/translate/stream`            | Server-Sent Events (`text/event-stream`) streaming translation endpoint                                                        |
| `POST /api/qa/stream`                   | Server-Sent Events (`text/event-stream`) scoped follow-up Q&A endpoint (accepts optional `ui_lang`)                            |
| `POST /api/format/stream`               | Server-Sent Events (`text/event-stream`) AI Markdown formatting endpoint (`document`, `summary_bullets`, `bilingual`, `notes`) |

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

## Deployment

In production, a single Node.js 26 process serves compiled frontend assets (`dist/client/`) at `/` and the backend API at `/api/*` on the same hostname and port (`PORT`, default `8000`), requiring only `dist/` and `providers.json`.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for full production setup instructions, including:

- Direct Node.js deployment and `systemd` service configuration
- Docker / Podman container deployment (`Dockerfile` and `compose.yml`)
- HTTPS reverse proxy configuration for Caddy, Nginx, and Apache HTTP Server (`httpd`) with SSE streaming support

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

See [CHANGELOG.md](./CHANGELOG.md) for the release history.

## License

This project is licensed under the [MIT License](./LICENSE).
