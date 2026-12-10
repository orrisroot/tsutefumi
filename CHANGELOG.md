# Changelog

All notable changes to **TsuteFumi** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0]

### Added

- **Preference Learning & Personalization Rules**: Extract reusable preferences from follow-up Q&A exchanges via `POST /api/preferences/extract/stream`, review candidates in the inline PreferenceExtractPanel, and manage saved rules (add, edit, delete, enable/disable, JSON export/import) in the new Personalization modal; enabled rules are sanitized and injected as nonced sections into translate and Q&A prompts.
- **IndexedDB v2 Storage**: Upgrade `tsutefumi_db` in place to v2 with profiles, preference rules, glossary entries, and meta stores — with JSON bundle import/export — as the foundation for glossaries and profiles, respecting Private Mode pause/block guards, stale-setting checks, and document checkpoint fingerprinting.
- **User Manuals**: Add English and Japanese user manuals (`docs/manual.en.md`, `docs/manual.ja.md`) covering screen layout, text and document translation workflows, history management, and personalization settings, with localized UI screenshots linked from the README.

### Changed

- **Dependencies**: Upgrade `hono` to `5.0.1` and `@types/node` to `26.6.12`.

## [0.3.1] - 2026-12-09

### Added

- **Unified Dropdown Component**: Consolidate all selectors — input mode, source and target languages, extra languages, provider and model, display language, and back-translation target — into a shared custom dropdown with option icons, keyboard navigation, portal rendering, viewport-aware placement, and automatic left/right alignment.
- **Responsive Language Bar**: Keep the workspace language bar on one row by switching to compact language dropdowns below a 1056px container width while preserving quick-switch pills on wider layouts.

### Changed

- **Submit Button Hierarchy**: Enlarge the primary translate, stop, and document export actions to `h-9` with `text-sm`, and restyle the Q&A submit to use emerald at the same size as the primary translate action.
- **Selected Tone Styling**: Render the active tone with a tinted emerald background, emerald text, and a subtle border instead of a solid emerald fill.
- **Panel Surfaces**: Increase the main translation card and Q&A panel background opacity from 60% to 80% so the washi backdrop interferes less with reading.
- **Dependencies**: Upgrade `lucide-react` to `1.89.0` and `vite` to `8.4.2`, including transitive `rolldown` updates.

### Fixed

- **Narrow Mobile Header**: Prevent header controls from exceeding the layout viewport at widths such as 320px, which widened the document and produced an oversized right margin on Mobile S.
- **Q&A Input Layout**: Stack the Q&A input and submit action below 426px so the input uses the full width, with the submit aligned right; keep the inline row on wider screens.
- **Mobile Modals**: Use full-screen dialogs for the disclaimer and Markdown save modals on mobile, removing the large top gap and the detached bottom-sheet footer.
- **Disclaimer Copy**: Revise the Japanese and English notice headings and paragraphs, and refer to the deployed site generically so alternate site names do not conflict with the TsuteFumi software name.

## [0.3.0] - 2026-12-08

### Added

- **Model Variants & Opaque Model IDs**: Support object-form model entries with display `name` labels, per-model `reasoning_effort` and `extra_body`, nested `variants` with inherited settings, and HMAC-derived opaque model IDs (`m_...`) keyed by `MODEL_ID_SECRET`.
- **Provider Rate-Limit Cooldown**: Pause requests for a rate-limited model or discovery endpoint after an upstream HTTP `429` using `rate_limit_cooldown_seconds` and `Retry-After` (capped at 300s) while keeping unrelated models on the same provider available.
- **Subdirectory Deployment**: Serve the same build under any URL subpath such as `/translate` via `BASE_PATH`, supporting both prefix-preserving and prefix-stripping reverse proxies.
- **Private Mode**: Keep new translations, Q&A exchanges, custom instructions, and document runs strictly in memory.
- **Document Checkpoint Resume**: Resume interrupted document translations from session checkpoints stored in `sessionStorage`.
- **Trusted Proxy Auth & Pluggable Stores**: Consume an authenticating proxy identity header (`TRUSTED_AUTH_USER_HEADER`, `TRUSTED_AUTH_REQUIRED`) and scope rate, concurrency, and cooldown limits per hashed user through pluggable backend store interfaces.
- **Persisted Workspace Preferences**: Persist workspace mode, languages, tone preset, custom instruction, and sidebar state under unified `tsutefumi_*` `localStorage` keys.
- **Unapplied Setting Notices**: Highlight when model, language, tone, or custom instructions differ from the settings used for the displayed translation or document output.
- **Disclaimer Modal**: Add a localized usage disclaimer modal accessible from the footer covering AI output accuracy, liability, input data handling, and usage responsibility.
- **Provider Configuration Reference**: Add `docs/providers.md` documenting all `providers.json` fields, defaults, validation rules, and examples.

### Changed

- **Security Hardening**: Bind to `127.0.0.1` by default, add `ALLOWED_HOSTS`, CIDR-based `TRUSTED_PROXY_IPS`, strict environment parsing, `/64` IPv6 rate-limit bucketing, sliding-window rate limiting, and fail-closed Host/Origin checks.
- **Prompt-Injection Defense**: Isolate untrusted source text, previous translations, custom instructions, and Q&A history inside per-request nonced XML blocks outside the system prompt.
- **Stream & Input Limits**: Enforce total stream duration and output character caps, tighten Q&A history and field validation bounds, and add SSE keepalive heartbeats and graceful shutdown draining.
- **Secret Redaction**: Redact configured API keys, `base_url` values, custom headers, real model IDs, and IPv6 addresses from upstream errors, SSE errors, logs, and metrics.
- **Provider Configuration Format**: Select defaults via `is_default` across providers, models, and variants; require literal JSON booleans for configuration flags; and accept a top-level JSON array for provider definitions.
- **Modular Architecture**: Split `api.ts` into a singleflight model discovery cache and shared SSE stream handler, decompose `App.tsx` and `TranslatorWorkspace` into focused hooks and components, and add `ErrorBoundary` with rAF-batched stream updates.
- **Compact UI**: Streamline header and panel chrome, combine tone presets with inline custom instructions, unify result action buttons, and adopt fluid viewport-aware pane layouts.
- **Deployment Hardening**: Run the container read-only with dropped capabilities, `no-new-privileges`, resource limits, loopback port binding, and `ETag`/gzip static serving.
- **Documentation Layout**: Organize deployment, provider, and roadmap guides under `docs/` and add theme-aware logos and screenshots to `README.md`.
- Upgraded Hono to `5.0.0`.

### Removed

- Removed provider-level `default_model`, `allow_custom_model`, `{"providers": [...]}` wrapper parsing, trailing-slash API route tolerance, `?format=prom`/`?format=text` metrics aliases, and the `custom` tone ID.

### Fixed

- Prevented stale streaming updates from aborted or superseded requests from overwriting newer state.
- Hardened ZIP, DOCX, PDF, SSE, CSV, and Markdown parsing against malformed input, duplicate entries, size mismatches, and unbounded buffers.
- Preserved the last valid provider configuration across transient invalid JSON during hot-reloads.
- Expanded the collapsed Q&A panel before focusing its input.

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

[0.4.0]: https://github.com/orrisroot/tsutefumi/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/orrisroot/tsutefumi/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/orrisroot/tsutefumi/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/orrisroot/tsutefumi/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orrisroot/tsutefumi/releases/tag/v0.1.0
