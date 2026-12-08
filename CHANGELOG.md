# Changelog

All notable changes to **TsuteFumi** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-08

### Added

- **Model Variants & Safe Labels**: Expose multiple reasoning presets for one upstream model through nested `variants` with inherited `reasoning_effort` / `extra_body`, show client-facing `name` labels (`Standard (Fast)`), and always replace real upstream model IDs with HMAC-derived opaque IDs (`m_...`) protected by `MODEL_ID_SECRET`.
- **Provider Rate-Limit Cooldown**: Skip a provider or individual model after an upstream `429` for `rate_limit_cooldown_seconds`, honour `Retry-After`, and keep unrelated models on the same provider available.
- **Subdirectory Deployment**: Serve the same build under any URL subpath such as `/translate` via `BASE_PATH`, supporting both prefix-preserving and prefix-stripping reverse proxies.
- **Private Mode**: Keep new translations, Q&A exchanges, custom instructions, and document chunks strictly in memory without writing them to IndexedDB, `localStorage`, or any other browser storage.
- **Document Checkpoint Resume**: Resume interrupted document translations from a session checkpoint after reloads or navigation.
- **Trusted Proxy Auth & Pluggable Stores**: Optionally consume an authenticating proxy's identity header (`TRUSTED_AUTH_USER_HEADER`, `TRUSTED_AUTH_REQUIRED`) and scope rate, concurrency, and cooldown limits per hashed user through pluggable stores.
- **Persisted Workspace Preferences**: Persist workspace mode, languages, tone preset, custom instruction, and sidebar state, and centralize all browser storage keys under the `tsutefumi_` prefix.
- **Unapplied Setting Notices**: Show when the model, language, tone, or instruction differs from the settings used for the displayed translation or document run.
- **Full Provider Reference**: Add `docs/providers.md` documenting every `providers.json` field, default, and validation rule, with annotated examples.

### Changed

- **Security Hardening**: Bind to `127.0.0.1` by default, add `ALLOWED_HOSTS`, CIDR-based `TRUSTED_PROXY_IPS`, strict environment parsing, `/64` IPv6 rate-limit bucketing, and fail-closed Host/Origin checks.
- **Prompt-Injection Defense**: Isolate untrusted source text and custom instructions in per-request nonced XML tags outside the system prompt, and wrap Q&A history in a nonced block to block assistant-prefill jailbreaks.
- **Stream & Input Limits**: Enforce total stream duration and output character caps, tighten Q&A history and field validation with length/control-character bounds, and keep the existing body-size and per-IP rate limits.
- **Secret Redaction**: Remove configured API keys, `base_url` values, custom headers, real model IDs, and IPv6 addresses from upstream errors, SSE errors, logs, and metrics.
- **Unified `is_default` Flag**: Use `is_default` for provider, model, and variant defaults; the removed model/variant `default` key is now ignored with a configuration warning, and non-boolean flag values warn and fall back instead of silently flipping behaviour.
- **Provider Config Examples**: Streamline `providers.example.json` (explicit `enabled`, object-form models, no redundant defaults) and document all options in a dedicated reference.
- **Stricter Configuration**: Accept only a top-level JSON array for provider definitions, reject trailing-slash API paths, and remove the legacy `custom` tone and `allow_custom_model`.
- **Modular Architecture**: Split `api.ts` into a model discovery cache and shared SSE stream handler, decompose `App.tsx` and `TranslatorWorkspace` into focused hooks and components, and add an `ErrorBoundary` with rAF-batched stream updates.
- **Compact UI**: Reduce header and panel chrome, unify result action buttons and tone controls, and use fluid layouts with viewport-aware pane heights.
- **Deployment Hardening**: Run the container read-only with dropped capabilities, `no-new-privileges`, resource limits, loopback-only binding, and improved health checks.
- **Documentation Layout**: Move deployment and roadmap guides into `docs/` and add a documentation index to `README.md`.
- Upgraded Hono to `5.0.0`.

### Fixed

- Prevented stale streaming updates from aborted or superseded requests from overwriting newer state.
- Hardened ZIP, DOCX, PDF, SSE, CSV, and Markdown parsing against malformed input, duplicate entries, size mismatches, and unbounded buffers.
- Kept the last known good provider configuration across transient invalid JSON during hot-reloads.
- Expanded the collapsed Q&A panel before focusing its input.
- Simplified footer attribution and removed the redundant Issues link.

## [0.2.0] - 2026-12-07

### Added

- **Structured Document Translation**: Client-side parsing, bounded chunk/batch streaming translation, progress tracking, cancellation, and format-preserving export for `.md`, `.txt`, `.docx`, `.pdf` (on-demand via `pdfjs-dist`), and `.srt` files (up to 10 MB), with one-click transfer into the text workspace for follow-up Q&A.
- **Markdown Save Modal & AI Formatting**: Streaming `POST /api/format/stream` endpoint with four Markdown templates (`document`, `summary_bullets`, `bilingual`, `notes`) and optional custom formatting instructions, direct Markdown export variants (`translation`, `bilingual`, `detailed`), live preview with raw editing, suggested filenames, and one-click `.md` download on Q&A assistant responses.
- **Auxiliary Back-Translation Verification**: Inline streaming back-translation panel beneath the translation output with automatic target-language inference from source text and on-demand target switching without modifying saved history.
- **Optional Auto-Translate Mode**: Opt-in debounced auto-translation toggle persisted in `localStorage` that pauses during IME composition and skips already-translated or restored records.
- **Inline Selection Actions**: Floating toolbar on highlighted translation excerpts to request alternative phrasings, explain nuance, or prefill scoped Q&A questions.
- **Browser Text-to-Speech (TTS)**: Web Speech API playback for source text, translated output, and back-translations with BCP 47 language resolution, local-voice preference, and sentence-boundary chunking.
- **History Export**: Export displayed IndexedDB history records (including attached Q&A transcripts) to JSON, CSV (UTF-8 BOM with spreadsheet formula-injection neutralization), and Markdown.
- **Structured Logging & Usage Telemetry**: NDJSON and `pretty` structured logging (`LOG_LEVEL`, `LOG_FORMAT`) with `X-Request-Id` correlation, request/TTFT latency, token tracking, and secret/user-text redaction, plus optional `GET /api/metrics` (JSON and Prometheus formats via `METRICS_ENABLED` and `METRICS_AUTH_TOKEN`).
- **Deployment & Visual Assets**: Dedicated `DEPLOYMENT.md` guide, responsive light/dark washi watercolor backdrops, and redesigned brand icon, `/favicon.svg`, and `/apple-touch-icon.png`.

### Changed

- Collapsed the history sidebar by default to maximize workspace focus on initial load.
- Extracted deployment documentation into `DEPLOYMENT.md` and release history into `CHANGELOG.md`.

### Fixed

- Kept the desktop history sidebar sticky while scrolling long translations and Q&A threads.

## [0.1.0] - 2026-12-07

### Added

- Initial TsuteFumi single-server contextual translation workspace (Node.js 26 + Hono backend and React 19 + Vite 8 + Tailwind CSS v4 frontend).
- Bidirectional streaming translation across 9 language options (including automatic source-language detection), tone presets, custom style instructions, and scoped follow-up Q&A chat.
- Backend-managed OpenAI-compatible provider registry (`providers.json`, `LLM_PROVIDERS_FILE`, `LLM_PROVIDERS_JSON`) with hot-reloading, model discovery, rate limiting, concurrent stream caps, and CSP security headers.
- Browser-persisted translation and Q&A history via IndexedDB with cross-tab synchronization, search, favorite filtering, and cleanup actions.
- English and Japanese UI localization (`src/client/i18n/locales/`) and footer metadata links (version, license, GitHub repository, and issues).
- Production single-server bundling (`dist/client/` and `dist/server/index.mjs`) and multi-stage container setup (`Dockerfile` and `compose.yml`).

### Fixed

- Prevented empty responses with reasoning models by leaving completion token caps unset unless explicitly configured and handling prefilled reasoning blocks cleanly.

[0.3.0]: https://github.com/orrisroot/tsutefumi/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/orrisroot/tsutefumi/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orrisroot/tsutefumi/releases/tag/v0.1.0
