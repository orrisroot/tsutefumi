<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg" />
    <img alt="TsuteFumi — Translation with Context &amp; Nuance" src="./docs/assets/logo-light.svg" width="520" />
  </picture>
</div>

**TsuteFumi** is a web-based contextual translation workspace powered by **backend-managed LLM providers**. It offers bidirectional streaming translation, structured document translation (`.md`, `.txt`, `.docx`, `.pdf`, `.srt`, `.vtt`, `.pptx`, `.xlsx`, `.html`, `.po`, `.xliff`), auxiliary back-translation, tone and style customization, personalization with preference rules, glossaries, and profiles, Markdown saving and AI formatting, scoped follow-up Q&A with inline selection actions, microphone speech-to-text and text-to-speech, reasoning output separation, UI internationalization, Private Mode, and translation history saved in the browser with export support.

A single **Node.js 26 + Hono** server process serves the compiled frontend SPA at `/` and the backend API at `/api/*` on the same hostname and port. Production builds bundle both the frontend (`dist/client/`) and backend (`dist/server/index.mjs`), so deployments need only `dist/` and `providers.json`.

## Screenshots

|                                  Light Mode                                   |                                  Dark Mode                                  |
| :---------------------------------------------------------------------------: | :-------------------------------------------------------------------------: |
| ![TsuteFumi main workspace in light mode](./docs/assets/screenshot-light.png) | ![TsuteFumi main workspace in dark mode](./docs/assets/screenshot-dark.png) |

_Main workspace (shown in Japanese UI) featuring two-pane contextual translation, back-translation verification, tone presets with custom instructions, scoped follow-up Q&A, and translation history saved in the browser._

## Features

- **Bidirectional Streaming Translation (Two-Pane UI)**
  - Automatic source language detection and bidirectional translation across Japanese, English, Simplified Chinese, Traditional Chinese, Korean, French, German, and Spanish (up to 20,000 characters per request).
  - Manual triggering (`Ctrl / Cmd + Enter`) and an opt-in debounced **Auto-translate** toggle persisted in `localStorage` and paused during IME composition.
  - **Image & Screenshot Transcription**: Paste an image into the source pane (or use the Image button) to transcribe its text with a vision-capable model (`"input": ["text", "image"]` in `providers.json`, or discovery metadata that includes image input); the extracted text lands in the source pane for the normal text workflow. Images are downscaled in the browser before sending. Vision-capable models are badged in the model picker. Text routes require `text` in a model's `input` and `output`.
  - Context-aware prompts with nonced XML delimiters (`<source_text_...>`, `<previous_translation_...>`, `<style_instruction_...>`), the same for the same content so that provider prompt caches can reuse them, to preserve tone, politeness, interpersonal distance, and cultural nuance while isolating untrusted input.
- **Structured Document Translation**
  - Client-side parsing and bounded chunk streaming for `.md`, `.txt`, `.docx`, `.pdf`, `.srt`, `.vtt`, `.pptx`, `.xlsx`, `.html`, `.po`, and `.xliff` files (plus the `.markdown`, `.htm`, and `.xlf` aliases; up to 10 MB) in **Document** mode, with live progress, cancellation, session checkpoint resume for interrupted runs, and one-click transfer into the text workspace for follow-up Q&A.
  - Preserves YAML frontmatter and fenced code blocks in Markdown, subtitle indices and timecodes in `.srt` (and cue identifiers, settings, and `NOTE`/`STYLE`/`REGION` blocks in `.vtt`), Word XML styles/headings/tables/media in `.docx` and slide shapes/speaker notes in `.pptx` (rebuilt as downloadable `.docx`/`.pptx`), shared and inline text cells in `.xlsx` (formulas and numbers untouched), markup, scripts, styles, and code in `.html` (only visible text and `alt`/`title`/`placeholder`/`aria-label` attributes are translated), inferred headings/paragraphs in `.pdf` (extracted on demand via `pdfjs-dist` and exported as structured `.md`), and source entries with inline placeholders in `.po`/`.xliff` (translations written to `msgstr`/`target`).
- **Back-Translation Verification**
  - Streams an auxiliary back-translation of the translated output inline inside the translation card for quick verification.
  - Infers the default target language from source-text script when `auto` detection is active and lets you switch the target language on demand.
- **Tone & Style Adaptation**
  - Combines tone presets (`Standard`, `Casual`, `Polite`, `Business`, `Concise`, `Native`) with optional free-form style instructions (up to 1,000 characters).
  - Displays an unapplied-settings notice whenever the model, languages, tone, custom instructions, or applied personalization change on an existing text or document result so you can re-translate on demand (or press `Enter` in the instruction field).
- **Markdown Save & AI Formatting**
  - Formats completed translations via streaming AI templates (`document`, `summary_bullets`, `bilingual`, `notes`) with optional formatting instructions (up to 1,000 characters), or exports directly in `translation`, `bilingual`, or `detailed` layouts.
  - Switches between sanitized live Markdown preview and raw Markdown editing, customizes the `.md` filename, copies to clipboard, or downloads as `.md`. Individual Q&A assistant responses also support direct `.md` download.
- **Scoped Follow-up Q&A Chat & Inline Selection Actions**
  - Answers follow-up questions below the translation using the source text, translated output, tone, custom instruction, and up to the latest 12 conversation messages wrapped in a nonced data block.
  - Highlighting any phrase in the translated output opens a floating toolbar with quick actions to request alternative phrasings, explain nuance, prefill a scoped Q&A question, or remember the phrase as a glossary term or preference rule.
  - Enforces a translation-only scope policy, input bounds (`1,000`-character questions, `8,000`-character past messages, `24,000`-character combined history budget), optional per-provider completion caps (`qa_max_tokens`, defaulting to `max_tokens`), and streaming Markdown rendering.
- **Personalization, Glossaries & Profiles**
  - Saves preference rules (style, tone, terminology, and Q&A style, each scoped by language pair, tone, and target) and glossary entries (target terms, do-not-translate terms, case sensitivity, and context notes) in the browser, grouped into profiles that can be active at the same time.
  - Sends only the matching rules (up to 20) and the glossary terms found in the source text (up to 50) with translation, document, and Q&A requests, inside nonced prompt sections.
  - Extracts preference and glossary candidates from a Q&A thread for review (`POST /api/preferences/extract/stream`), optionally offers extraction through an opt-in auto-suggest banner, and proposes AI merges of overlapping rules that are applied only after review (`POST /api/preferences/consolidate/stream`).
  - Exports and imports settings as JSON and glossaries as CSV/TSV (with spreadsheet formula neutralization on export).
- **Speech-to-Text & Text-to-Speech (STT/TTS)**
  - Live microphone input streams 16 kHz mono PCM16 audio from the browser over `GET /api/audio/realtime` (WebSocket) while speaking. The server detects speech/silence boundaries, requests partial transcripts for the active utterance, finalizes each utterance in order through the configured speech-to-text service (`/audio/transcriptions` with the selected source language), and updates the source pane as text arrives. Browsers without `AudioWorklet` or WebSocket support fall back to the recorded-clip `POST /api/audio/transcribe` endpoint (capped at 120 seconds and 16 MB).
  - Reads source text, translated output, and back-translations aloud in a voice each user chooses, through the configured text-to-speech service via `POST /api/audio/speech` (OpenAI-compatible `/audio/speech`), split at sentences into parts of up to 300 characters, each requested while the one before it plays and, with `streaming`, played as it arrives; falling back to the browser Web Speech API (`speechSynthesis`) with BCP 47 language resolution, on-device voices only (online voices would receive the text), and sentence-boundary chunking when no backend TTS is configured.
- **Reasoning Model Support**
  - Separates `reasoning_content` / `reasoning` deltas and `<think>...</think>` / `<thought>...</thought>` blocks (including templates emitting only a closing tag) into a collapsible disclosure panel.
  - Supports per-model and per-variant `reasoning_effort` and provider-specific `extra_body` fields in `providers.json`.
- **Backend-Managed LLM Providers**
  - Keeps provider endpoints (`base_url`), API keys, and custom HTTP headers exclusively on the backend via `providers.json` (or `LLM_PROVIDERS_FILE` / `LLM_PROVIDERS_JSON`), with automatic hot-reloading on file changes.
  - Maps upstream model IDs to server-generated opaque IDs (`m_...`) derived with HMAC-SHA256 using `MODEL_ID_SECRET` (or a per-process random secret), paired with optional client-facing display names (`name` and nested `variants`).
  - Applies bounded per-provider/model cooldowns after upstream HTTP `429` responses (honouring `Retry-After` up to 300 seconds) while keeping other models on the same provider available.
- **Usage Telemetry & Structured Logging**
  - Emits structured NDJSON or `pretty` logs with `X-Request-Id` correlation, request latency, time-to-first-token (TTFT), provider health events, and token counts, with secrets redacted and user text omitted.
  - Exposes optional in-memory metrics at `GET /api/metrics` (JSON or Prometheus exposition format via `?format=prometheus`) when `METRICS_ENABLED=true` and a Bearer token is set in `METRICS_AUTH_TOKEN`.
- **Browser-Persisted History, Private Mode & Export**
  - Stores translation records, reasoning output, favorites, and Q&A threads locally in the browser (synced across tabs via `BroadcastChannel` and projected as lightweight sidebar summaries), with search, favorite filtering, restoration, and cleanup. Workspace preferences persist in `localStorage` under `tsutefumi_*` keys. The backend is stateless and needs no database.
  - **Private Mode** (toggled from the header) keeps new translations, Q&A exchanges, custom instructions, and document runs strictly in memory.
  - Asks for confirmation before deleting a history record, preference rule, glossary term, or profile, clearing a translation's Q&A, or discarding saved document progress.
  - Exports displayed history records (including Q&A transcripts) as `JSON`, `CSV` (UTF-8 BOM with spreadsheet formula neutralization), or `Markdown`.
- **Internationalized UI, Theming & Usage Notices**
  - Supports English (`en`) and Japanese (`ja`) UI locales (`src/client/i18n/locales/`), auto-detected from browser language, plus light and dark themes with matching washi-and-watercolor backdrops (`src/client/assets/`).
  - Lets administrators replace the title, tagline, logo, accent color, and background for all users with an optional `branding.json` ([docs/branding.md](./docs/branding.md), sample in [`examples/branding/`](./examples/branding/)).
  - API errors carry an English `detail` (or stream `message`) plus, for errors users can meet, a stable `code`; the UI shows coded errors and model-list warnings in the active display language. Q&A, Markdown formatting, preference extraction, and rule consolidation prompts receive the active UI display language (`ui_lang`).
  - Provides a localized usage disclaimer modal accessible from the footer covering AI output accuracy, liability, input data handling, and usage responsibility.

## Tech Stack

- **Runtime & Language**: Node.js 26+, TypeScript 7
- **Backend**: Hono (`@hono/node-server`), native async `fetch` SSE streaming
- **Frontend**: React 19, Vite 8 (client and server bundling), Tailwind CSS v4
- **Quality & Testing**: Vitest 5, Biome

## Backend Provider Configuration

Copy `providers.example.json` to `providers.json` (`providers.json` is git-ignored) and configure your LLM providers. The example enables the local LM Studio and Ollama entries; to use the private server entry, replace its `base_url` and `api_key` (and `models` if your server differs), then set `enabled` to `true`.

```bash
cp providers.example.json providers.json
```

```json
[
  {
    "id": "lm-studio",
    "name": "LM Studio (Local)",
    "description": "Local LM Studio server",
    "base_url": "http://localhost:1234/v1",
    "api_key": "",
    "models": [],
    "discover_models": true,
    "is_default": true,
    "enabled": true
  },
  {
    "id": "ollama",
    "name": "Ollama (Local)",
    "description": "Local Ollama endpoint",
    "base_url": "http://localhost:11434/v1",
    "api_key": "",
    "models": [],
    "discover_models": true,
    "is_default": false,
    "enabled": true
  },
  {
    "id": "private-llm",
    "name": "Private LLM Server",
    "description": "Authenticated server with a curated model allowlist",
    "base_url": "https://llm.example.com/v1",
    "api_key": "REPLACE_WITH_YOUR_API_KEY",
    "models": [
      {
        "id": "qwen4-35b-a3b",
        "name": "Small",
        "variants": [
          {
            "name": "Fast",
            "reasoning_effort": "off",
            "extra_body": { "enable_thinking": false },
            "is_default": true
          },
          { "name": "Deep", "reasoning_effort": "xhigh" }
        ]
      },
      {
        "id": "qwen3.8-flash-next",
        "name": "Medium",
        "variants": [
          { "name": "Fast", "extra_body": { "enable_thinking": false } },
          { "name": "Deep", "reasoning_effort": "xhigh" }
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "Large",
        "variants": [
          {
            "name": "Fast",
            "reasoning_effort": "none",
            "extra_body": { "enable_thinking": false }
          },
          { "name": "Deep", "reasoning_effort": "max" }
        ]
      }
    ],
    "discover_models": false,
    "is_default": false,
    "enabled": false
  }
]
```

Configuration notes:

- Leave `models` empty with `"discover_models": true` to discover models from the provider's `/v1/models` endpoint, or combine explicit entries in `models` with `"discover_models": true` to pin defaults and custom labels ahead of discovered models.
- Specify an explicit `models` list with `"discover_models": false` to expose only approved models.
- `models` entries accept a model ID string or an object with `id`, optional display `name`, `is_default: true`, per-model request settings (`reasoning_effort`, `extra_body`), and nested `variants`. The private entry above uses the object form throughout: `Small (Fast)` combines `reasoning_effort: "off"` with `extra_body: { "enable_thinking": false }`, while a bare string such as `"deepseek-v4.1-flash-1017"` is accepted too and displays using its opaque ID.
- Use nested `variants` inside a model object to define multiple `reasoning_effort` or `extra_body` presets for one upstream model:

  ```json
  "discover_models": false,
  "models": [
    {
      "id": "qwen4-35b-a3b",
      "name": "Small",
      "variants": [
        {
          "name": "Fast",
          "reasoning_effort": "off",
          "extra_body": { "enable_thinking": false },
          "is_default": true
        },
        { "name": "Deep", "reasoning_effort": "xhigh" }
      ]
    }
  ]
  ```
- Set `"is_default": true` on a provider, model, or variant to choose the default. When omitted, the first enabled provider and the first configured (or discovered) model are used.
- Voice input and read-aloud use their own services, independent of the LLM provider a user selects: set `speech.stt` and `speech.tts` next to `providers` (each with `name`, `base_url`, `api_key`, and `model`). Users choose the voice from `speech.tts.voices`. Without `speech.tts`, text is read by on-device browser voices. See [Speech services](./docs/providers.md#speech-services).
- Upstream model IDs are exposed to clients as server-generated opaque IDs (`m_...`); models without a display `name` show their opaque ID.
- `temperature` is clamped to `0.0`–`2.0` (default `0.3`); `timeout_seconds` is clamped to `5`–`600` (default `120`).
- Set `"enabled": false` to exclude a provider entry.

See [docs/providers.md](./docs/providers.md) for the full field reference, validation rules, request-setting precedence, and annotated examples. Override the config file path via `LLM_PROVIDERS_FILE` or pass the same JSON via `LLM_PROVIDERS_JSON`.

## Environment Variables

Copy `.env.example` to `.env` if needed. The server loads `.env` at startup when present, and `compose.yml` passes it to the container.

| Variable                        | Default                    | Description                                                                                                        |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `HOST`                          | `127.0.0.1`                | Bind address for the HTTP server (container image sets `0.0.0.0` internally while `compose.yml` binds `127.0.0.1`) |
| `PORT`                          | `8000`                     | Listen port for `/` and `/api/*`                                                                                   |
| `BASE_PATH`                     | _(empty)_                  | Optional URL subpath prefix (e.g. `/translate`) when a reverse proxy preserves the prefix                          |
| `ALLOWED_HOSTS`                 | _(loopback names)_         | Comma-separated allowed `Host` headers for DNS rebinding defense (`*` disables; loopback `/api/health` is exempt)  |
| `LLM_PROVIDERS_FILE`            | `./providers.json`         | Path to the JSON provider configuration file (hot-reloaded on change)                                              |
| `LLM_PROVIDERS_JSON`            | _(empty)_                  | Inline JSON taking precedence over `LLM_PROVIDERS_FILE` (cached; prefer mounted files or secrets in prod)          |
| `BRANDING_FILE`                 | _(next to providers file)_ | Path to the optional site branding file, `branding.json` by default (hot-reloaded on change)                       |
| `MODEL_ID_SECRET`               | _(random per process)_     | Optional HMAC secret for stable opaque model IDs (`m_...`) across server restarts and multiple replicas            |
| `STATIC_DIR`                    | `./dist/client`            | Path to the compiled frontend static assets directory                                                              |
| `CORS_ALLOWED_ORIGINS`          | _(empty)_                  | Comma-separated allowed origins for `/api/*` when serving the frontend from a different origin                     |
| `CORS_ALLOW_ALL_ORIGINS`        | `false`                    | Set `true` to allow all CORS origins on `/api/*`                                                                   |
| `TRUST_PROXY`                   | `false`                    | Set `true` behind a trusted reverse proxy so client IP detection reads `X-Forwarded-For` / `X-Real-IP`             |
| `TRUST_PROXY_HOPS`              | `1`                        | Number of trusted reverse proxies in front of TsuteFumi (selects rightmost untrusted `X-Forwarded-For` IP)         |
| `TRUSTED_PROXY_IPS`             | _(loopback)_               | Proxy IPs/CIDRs whose `X-Forwarded-*` and identity headers are believed when `TRUST_PROXY=true`                    |
| `TRUSTED_AUTH_USER_HEADER`      | _(empty)_                  | Identity header set by an authenticating proxy (e.g. `X-Forwarded-User`)                                           |
| `TRUSTED_AUTH_REQUIRED`         | _(auto)_                   | `401` for `/api/*` without the identity header; `true` when `TRUSTED_AUTH_USER_HEADER` is set                      |
| `RATE_LIMIT_WINDOW_SECONDS`     | `60`                       | Sliding window duration in seconds for API rate limiting (IPv6 clients are bucketed by `/64` prefix)               |
| `RATE_LIMIT_MAX_REQUESTS`       | `60`                       | Maximum rate-limited `/api/*` requests per client key per window (`0` disables)                                    |
| `MAX_CONCURRENT_STREAMS`        | `10`                       | Maximum active SSE streams across all clients; speech and uploads have the same limit separately (`0` disables)    |
| `MAX_CONCURRENT_STREAMS_PER_IP` | `3`                        | Maximum active SSE streams per client key; speech and uploads have the same limit separately (`0` disables)        |
| `LOG_LEVEL`                     | `info`                     | Structured log verbosity (`debug`, `info`, `warn`, `error`, `silent`)                                              |
| `LOG_FORMAT`                    | `json`                     | Structured log output format (`json` NDJSON or human-readable `pretty`)                                            |
| `METRICS_ENABLED`               | `false`                    | Set `true` to enable `GET /api/metrics` (JSON and Prometheus); requires `METRICS_AUTH_TOKEN`                       |
| `METRICS_AUTH_TOKEN`            | _(empty)_                  | Bearer token for `GET /api/metrics`; the endpoint stays disabled without it                                        |
| `VITE_BACKEND_ORIGIN`           | `http://127.0.0.1:${PORT}` | Development-only Vite proxy target for `/api/*`                                                                    |

## API Overview

All API endpoints are mounted under `/api` (or `<BASE_PATH>/api`). Unmatched paths return JSON `404`, unsupported HTTP methods return JSON `405` with an `Allow` header, and error responses carry an English `detail` plus an optional machine-readable `code`. `POST` endpoints enforce `Content-Type: application/json`, same-origin / `Sec-Fetch-Site` verification (unless CORS is configured), a `512 KB` request body limit (`24 MB` for audio transcription), per-client rate limiting, and concurrent stream caps (speech endpoints, including the live transcription WebSocket, have a separate allowance of the same size); `GET /api/providers/:providerId/models` also enforces same-origin verification and rate limiting.

| Method & Path                              | Description                                                                                                                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                          | Health check (`{"status": "ok"}`, or `503` `{"status": "shutting_down"}` during shutdown draining)                                                                                                                                     |
| `GET /api/metrics`                         | In-memory telemetry in JSON or Prometheus (`?format=prometheus`) format when `METRICS_ENABLED=true` and `METRICS_AUTH_TOKEN` is set                                                                                                    |
| `GET /api/meta`                            | Supported languages, tone presets, and default English Q&A suggestions                                                                                                                                                                 |
| `GET /api/providers`                       | Public provider metadata (display names and opaque model IDs)                                                                                                                                                                          |
| `GET /api/speech`                          | Names of the speech-to-text and text-to-speech services and the voices to choose from (`null` when not configured)                                                                                                                     |
| `GET /api/providers/:providerId/models`    | Configured and/or upstream-discovered models for a provider (discovery cached 5 min; `?refresh=1` refetches)                                                                                                                           |
| `POST /api/translate/stream`               | Server-Sent Events (`text/event-stream`) streaming translation endpoint                                                                                                                                                                |
| `GET /api/audio/realtime`                  | WebSocket live transcription session (`source_lang`); streams PCM16 audio and returns `ready` / `partial` / `final` / `error` / `heartbeat` / `done` JSON events; closes after 30 seconds without audio and finalizes after 30 minutes |
| `POST /api/audio/transcribe`               | Transcribe a recorded audio clip (`audio_data_url`, optional `source_lang`) with the speech-to-text service                                                                                                                            |
| `POST /api/audio/speech`                   | Synthesize speech for `text` with the text-to-speech service (optional `language`, `voice`, and `stream`)                                                                                                                              |
| `POST /api/qa/stream`                      | Server-Sent Events (`text/event-stream`) scoped follow-up Q&A endpoint (accepts optional `ui_lang`)                                                                                                                                    |
| `POST /api/format/stream`                  | Server-Sent Events (`text/event-stream`) AI Markdown formatting endpoint (`document`, `summary_bullets`, `bilingual`, `notes`, `ui_lang`)                                                                                              |
| `POST /api/preferences/extract/stream`     | Server-Sent Events (`text/event-stream`) extraction of preference-rule and glossary candidates from a Q&A thread (accepts optional `ui_lang`)                                                                                          |
| `POST /api/preferences/consolidate/stream` | Server-Sent Events (`text/event-stream`) AI consolidation proposals for overlapping preference rules (accepts optional `ui_lang`)                                                                                                      |

## Local Development

Install dependencies and start both the Hono API server (`http://127.0.0.1:8000`) and the Vite dev server (`http://localhost:5173`, proxying `/api/*` to the backend):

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

## Deployment

In production, a single Node.js 26 process serves compiled frontend assets (`dist/client/`) at `/` and the backend API at `/api/*` on the same hostname and port (`PORT`, default `8000`), requiring only `dist/` and `providers.json`.

See [docs/deployment.md](./docs/deployment.md) for production setup instructions, including:

- Direct Node.js deployment and `systemd` service configuration
- Docker / Podman container deployment using prebuilt multi-architecture GHCR images (`ghcr.io/orrisroot/tsutefumi`, `linux/amd64` and `linux/arm64`) or local builds (`Dockerfile` and `compose.yml`)
- HTTPS reverse proxy configuration for Caddy, Nginx, and Apache HTTP Server (`httpd`) with SSE streaming and subdirectory support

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

## Documentation

- [docs/manual.en.md](./docs/manual.en.md) — User manual (English)
- [docs/manual.ja.md](./docs/manual.ja.md) — ユーザーマニュアル（日本語）
- [docs/deployment.md](./docs/deployment.md) — production deployment (Node.js, `systemd`, Docker / Podman, reverse proxies)
- [docs/providers.md](./docs/providers.md) — complete `providers.json` field reference, validation rules, and examples
- [docs/branding.md](./docs/branding.md) — site title, tagline, logo, accent color, and background
- [docs/roadmap.md](./docs/roadmap.md) — candidate enhancements and future capabilities
- [SECURITY.md](./SECURITY.md) — how to report a vulnerability, and the security model

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for the release history.

## License

This project is licensed under the [MIT License](./LICENSE).
