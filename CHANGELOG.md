# Changelog

All notable changes to **TsuteFumi** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[0.2.0]: https://github.com/orrisroot/tsutefumi/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orrisroot/tsutefumi/releases/tag/v0.1.0
