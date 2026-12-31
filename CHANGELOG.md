# Changelog

All notable changes to **TsuteFumi** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.0] - 2026-12-31

### Added

- **Browsers in Use**: Report in the metrics how many browsers were in use during the last five minutes, as `tsutefumi_browsers_active` in Prometheus format and `browsers.active` in JSON. While metrics are enabled, each browser sends a random ID with `POST` requests. The server keeps it in memory for five minutes and never logs or exposes it.

### Changed

- **Read-Aloud without Streaming**: Split the start of a text into shorter parts when `speech.tts.streaming` is off, so reading starts sooner. Streamed reading and on-device voices are unchanged.
- **Dependencies**: Upgrade `hono` to `5.0.7`, `lucide-react` to `1.98.0`, and `unified` to `11.0.6`.

## [0.8.0] - 2026-12-26

### Added

- **Site Branding**: Replace the title, tagline, logo, accent color, and background for all users with an optional `branding.json` next to `providers.json` (or `BRANDING_FILE`). The title and tagline can differ by display language, backgrounds can differ between light and dark mode, and edits apply without a restart. Without the file, the default look stays. See `docs/branding.md` and the sample in `examples/branding/`.
- **Accent Color**: Derive all light and dark shades from one color and keep the brightness of the default shades, so text stays as readable. With a color and no background image, the page shows plain washi paper without the green watercolor.

## [0.7.0] - 2026-12-26

### Added

- **Read-Aloud Tone Instructions**: Set `speech.tts.instructions` in `providers.json`, with optional per-voice overrides, to keep the delivery of models such as Qwen3-TTS and `gpt-4o-mini-tts` consistent across requests. The setting stays on the backend and is sent only when it is not empty.
- **Security Policy**: Add `SECURITY.md` with private vulnerability reporting, the supported version, and the protections left to the deployment.

### Changed

- **Container Memory Limit**: Raise the limit in `compose.yml` and the deployment examples from 512 MB to 2 GB. The largest image and audio uploads at the default concurrency peak at about 1.5 GB. The Nginx examples accept uploads of up to 24 MB.
- **Container Publishing**: Security updates between releases republish only `latest`, which is built from `main` and can contain unreleased changes. `<major>.<minor>` tags now move only with a release.
- **Dependency Updates**: Wait seven days instead of three before taking new npm releases. `.npmrc` applies the same age to indirect dependencies, and lockfile-only updates are disabled.
- **Voice Input**: Capture the microphone with `AudioWorklet` instead of the deprecated `ScriptProcessorNode`. Browsers without it record a clip and transcribe it after recording stops.
- **Q&A Count in History**: Count exchanges instead of messages in the history list, as the Q&A panel does.
- **Dependencies**: Upgrade `hono` to `5.0.6`.

### Fixed

- **Server Resources**: Limit the image and audio uploads held in memory at the same time, and release stream slots and upstream connections when a request fails early.
- **Provider Cooldown**: Respect the cooldown after an upstream `429` when looking up unknown models.
- **Health Check under a Base Path**: Answer health checks without authentication when `BASE_PATH` starts with `/api`, such as `/api-tools`.
- **Document Translation**: Keep valid DOCX, PPTX, XLSX, XLIFF, HTML, SRT, VTT, and PO files intact in cases that damaged the output, and parse long or malformed files without freezing the page.
- **Lost Work**: Ignore files dropped outside the document drop area, which replaced the page, and do not submit on the `Enter` that confirms an IME conversion in Safari.
- **Scrolling**: Follow a Q&A answer only while its end is in view, and keep the page in place when a history record is opened.
- **Touch Screens**: Show the delete button of history records on devices without hover.
- **Personalization Dialog**: Keep the add form closed after it is saved or cancelled when its tab is opened again, and show a renamed default profile by its new name everywhere.

### Security

- **Private Mode Documents**: Keep a document translated in Private Mode out of the history when it is sent to the text workspace after the mode is switched off.
- **Excerpts of Deleted History**: Remove the source excerpts kept by rules and glossary terms when their history is deleted automatically over the 500-record limit, as manual deletion already did.

## [0.6.0] - 2026-12-25

### Added

- **Voice Input (Speech-to-Text)**: Stream microphone PCM16 audio from the source pane over the `/api/audio/realtime` WebSocket with server-side speech/silence segmentation, live partial transcripts while speaking, and ordered finalized utterances appended to the source text. Transcription uses the configured speech-to-text service through OpenAI-compatible `/audio/transcriptions` with the selected source language hint; browsers without Web Audio/WebSocket support fall back to the recorded-clip `POST /api/audio/transcribe` endpoint. Clearing the workspace or opening a history record discards voice input in progress, and sounds under about 0.2 seconds are ignored.
- **Speech Limits**: Voice input and read-aloud have concurrency slots separate from translation streams, sized by `MAX_CONCURRENT_STREAMS` and `MAX_CONCURRENT_STREAMS_PER_IP`. Live transcription sockets accept messages up to 64 KB, close after 30 seconds without audio, and finalize after 30 minutes.
- **Speech Destination Disclosure**: The Voice and Listen tooltips name the service that receives the audio or text.
- **Backend Text-to-Speech**: Read source text, translations, and back-translations aloud through the configured text-to-speech service via `POST /api/audio/speech` (OpenAI-compatible `/audio/speech`), with automatic chunked playback and fallback to on-device Web Speech voices when no backend TTS is configured.
- **Voice Selection**: Choose the reading voice from the administrator's list with a menu beside the Listen buttons. The choice applies to all reading aloud and is remembered in the browser.
- **Streaming Text-to-Speech**: Add the `streaming` setting and streamed raw PCM (`audio/pcm`) responses from `POST /api/audio/speech` with `stream: true`, proxying the LiteLLM `/vllm/audio/speech` SSE endpoint (`speech.audio.delta`, `stream_format: "sse"`). The text is read in parts of up to 300 characters split at sentences, each requested while the one before it plays, and the client plays the PCM16 with Web Audio as it arrives, joining samples split between network reads.
- **Speech Service Configuration**: Set up one speech-to-text and one text-to-speech service in a top-level `speech` object of `providers.json`, independent of the LLM provider a user selects. The file may now be an object with `providers` and `speech`; a plain array of providers still works. Connection details and model IDs remain backend-only, `GET /api/speech` exposes the service names and voices, and CSP/Permissions-Policy allow microphone recording, blob audio playback, and WebSockets to the app's own host.
- **Prompt Caching**: Keep repeated prompt prefixes identical so that provider prompt caches can reuse them: delimiter tags are derived from each block's content with the server secret instead of being random per request, and stable context comes before per-turn content. Providers receive a per-history `prompt_cache_key` and `stream_options.include_usage` by default (set either to `false` on a provider to opt out), and cached prompt tokens are reported in logs and `/api/metrics`.

### Changed

- **Dependency Updates**: Renovate raises the version ranges in `package.json` along with each update.
- **Dependencies**: Upgrade `hono` to `5.0.5`, `@hono/node-server` to `2.2.0`, `lucide-react` to `1.96.0`, `vite` to `8.4.6`, `@vitejs/plugin-react` to `6.4.0`, `typescript` to `7.1.2`, and `@biomejs/biome` to `2.6.12`. Add `ws` for the live transcription WebSocket.

### Fixed

- **Read-Aloud Text Splitting**: When long paragraphs are split for speech, keep the spaces between sentences and punctuation at the start of a paragraph, and no longer cut decimals, large numbers, web addresses, or emoji in half.
- **Read-Aloud of Replaced Text**: Stop reading when a history record is opened, the languages are swapped, or Document mode hides the stop button, instead of continuing with the old text. Starting voice input also stops it, so the microphone does not transcribe it.
- **Image Transcription Cancel**: Clearing the workspace or opening a history record now stops an image transcription instead of letting it overwrite the new content, and the source pane is locked while a large image is being resized so typed text is not lost.
- **Image Preview**: Show the thumbnail of the image being transcribed, which the production Content Security Policy blocked.
- **Back-Translation Reopen**: Closing the panel with the Back-translate button while it is still running no longer shows the cut-off text as a finished result when the panel is reopened.
- **On-Device Voice List**: Retain cached on-device voices when the browser briefly reports an empty `getVoices()` list, which could show "No voice".
- **Read-Aloud Chunking**: Coalesce short paragraphs/lines separated by newlines into larger speech chunks instead of sending one slow TTS request per line, and flatten line breaks before synthesis.
- **TTS Language Hint**: Send the resolved utterance language to `/audio/speech` when configured with `language_format` (`"name"` for Qwen3-TTS, `"code"` for ISO-code endpoints, `"none"` default), preventing numeric text from being read with the wrong language.
- **Live Transcription Deduplication**: Tag realtime partial/final events with utterance IDs so stale partials or duplicate finals cannot be appended twice, and trim silent padding around each utterance before transcription to reduce repetition.
- **Speech Button Availability**: Hide the Voice button when STT is not configured (instead of showing it disabled), and in browser-TTS fallback mode show "No voice" ahead of clicking once the loaded on-device voice list has no matching language voice.

## [0.5.0] - 2026-12-12

### Added

- **More Document Formats**: Translate `.vtt`, `.pptx`, `.xlsx`, `.html` / `.htm`, `.po`, and `.xliff` / `.xlf` files (up to 10 MB) in Document mode while preserving their structure. WebVTT headers, cue identifiers, cue settings, and `NOTE`/`STYLE`/`REGION` blocks; PPTX slide shapes, layouts, and speaker notes; XLSX shared and inline text cells (formulas and numbers untouched); HTML markup, scripts, styles, and code (visible text and `alt`/`title`/`placeholder`/`aria-label` attributes are translated); gettext PO `msgstr` slots; and XLIFF `target` entries with inline placeholders preserved. Outputs download in the same format (`.html` for `.htm`, the input extension for XLIFF).
- **Image & Screenshot Transcription**: Paste an image into the source pane or use the Image button to transcribe its text with a vision-capable model through `POST /api/translate/image/stream`, then edit and translate the extracted text in the normal text workflow. The browser downscales images (JPEG, PNG, WebP, or GIF; up to 10 MB) before sending, and vision-capable models are badged in the model picker.
- **Input & Output Modalities**: Configure model capabilities in `providers.json` with `input` and `output` arrays (`text`, `image`, `audio`; both default to `["text"]` and variants inherit them). Discovery infers input modalities from upstream metadata, `GET /api/providers` exposes them per model, and text routes reject models without text input and output (`model_not_text_capable`).
- **Container Cleanup**: Add a monthly GHCR cleanup workflow that removes package versions older than 30 days that no tag or multi-architecture index references, with a `dry_run` preview.

### Changed

- **Container Publishing**: Republish the floating `latest` and `<major>.<minor>` tags when a base-image digest or npm patch update lands on `main`, while exact release tags stay immutable. Renovate now automerges npm patch and Docker digest updates once the required checks pass.
- **Configuration Examples**: The private provider example demonstrates `reasoning_effort` and `extra_body` variants, and the README provider notes match the example.
- **Dependencies**: Upgrade `lucide-react` to `1.91.0`.

## [0.4.0] - 2026-12-12

### Added

- **Preference Learning & Personalization Rules**: Extract reusable preferences from follow-up Q&A threads via `POST /api/preferences/extract/stream`, review the candidates in an inline panel that scrolls into view when extraction starts, and manage saved rules (add, edit, delete, enable/disable, category and profile filters, origin labels) in the Personalization & Glossaries dialog. Only enabled rules whose language, tone, and target scope match are sent (up to 20 per request), inside nonced prompt sections.
- **Glossaries**: Save glossary entries with target terms, do-not-translate terms, case sensitivity, context notes, and language scope. Text, document, and Q&A requests receive only the terms found in the source text (up to 50 per request, matched through an ASCII word index), and glossary changes count toward the unapplied-settings notice and document checkpoint checks. Glossaries import from CSV/TSV and export to CSV with formula neutralization, and Q&A extraction also proposes glossary candidates while skipping saved terms.
- **Profiles**: Group rules and glossary entries into profiles that can be active at the same time, toggled from chips in the dialog. The default profile cannot be deleted, imported profiles can carry team and read-only badges, and deleting a profile removes its rules and terms.
- **AI Rule Consolidation**: Propose merges of overlapping rules via `POST /api/preferences/consolidate/stream` and apply the reviewed groups in one transaction. Merged scope and targets are derived from the source rules rather than model output, groups with conflicting language or tone scopes are rejected, and groups whose rules changed after analysis are skipped.
- **Opt-in Auto-Suggest**: Show a banner below the Q&A thread when a question states a lasting preference (cues such as "from now on" or 「今後」), offering to extract candidates, dismiss the banner, or turn auto-suggest off. Nothing is sent until extraction starts.
- **Remember from Selection**: Add a "Remember" action to the translation selection toolbar that opens the glossary form prefilled with the selected phrase (as a do-not-translate source term when the phrase also appears in the source text), with an option to save it as a preference rule instead.
- **Personalization Storage & Backup**: Upgrade the browser database in place with profile, preference rule, glossary, and metadata stores, and export or import rules, glossaries, and profiles together as a JSON bundle (up to 2 MB, merge or replace).
- **Confirmations**: Ask before deleting a history record, rule, glossary term, or profile, clearing a translation's Q&A, discarding saved document progress, or starting a document over while progress is saved.
- **Localized Errors & Warnings**: Add a machine-readable `code` next to the English `detail` of API error responses and stream error events, and `warning_code` with `retry_after_seconds` on model lists. The UI shows coded errors and model-list warnings in the active display language.
- **User Manuals**: Add English and Japanese user manuals (`docs/manual.en.md`, `docs/manual.ja.md`) covering the screen layout, text and document translation, history, personalization, and glossaries, with localized screenshots linked from the README.

### Changed

- **Model Picker**: Merge provider and model selection into one header button. Its menu lists providers above models when more than one provider is configured and holds the model-list refresh; on narrow screens the button shows only an icon.
- **Workspace Bar**: Keep the input mode and language selectors on one row when they fit, and split them into two rows on phones.
- **Control Styles**: Share button, field, switch, chip, badge, and dialog styles on a 36/32/28/24px size scale, with emerald selected states throughout.
- **Dialog Focus Handling**: Give every dialog the same scroll lock, IME-aware Escape handling, Tab focus trap, initial focus, and focus return to the opener.
- **Bundle Splitting**: Lazy-load the Markdown preview and on-demand dialogs, preload them once the browser is idle, and split React into a vendor chunk, reducing initial JavaScript from 787 kB to 544 kB. A failed chunk load no longer replaces the whole app.
- **History Performance**: Keep history summaries in memory and update them on each write instead of rereading every record after each save, and choose records to prune from those summaries.
- **Disclaimer Copy**: Describe browser-side storage without naming the storage technology.
- **Configuration Templates**: Reduce `.env.example` to the settings a deployment sets, grouped by when to set them, have `compose.yml` pass `.env` to the container instead of listing settings itself, and give `providers.example.json` an `https` example server with a placeholder API key, disabled until configured.
- **Dependencies**: Upgrade `hono` to `5.0.1` and `@types/node` to `26.6.12`. Add `unified` and `remark-parse` for Markdown image handling, and `@testing-library/react`, `@testing-library/dom`, and `happy-dom` for DOM tests.

### Fixed

- **Cut-off Streams**: Report upstream responses that end without `[DONE]` or a `finish_reason`, and client streams that end without a done or error event, as errors instead of keeping truncated output. Open streams receive an error event when the server shuts down.
- **Mid-Stream Rate Limits**: Send status `429` with the retry wait for rate limits hit during a stream, so document translation waits and retries the chunk instead of failing the whole document.
- **Stalled Clients**: Abort the upstream request and release the stream slot when a client stops reading for 30 seconds.
- **Private Mode Consistency**: Skip history writes and checkpoints when Private Mode is on at the start or end of a response, follow Private Mode changes made in other tabs, and keep concurrent private Q&A and retranslation from overwriting each other.
- **History Selection Races**: Ignore history loads overtaken by a newer selection, New, or a document transfer.
- **Auto-Translate Timer**: Restart the auto-translate wait only when the input changes, not on every streamed frame.
- **IME Escape in Save Dialog**: Keep the Markdown save dialog open when Escape cancels an IME conversion.
- **Result Validation**: Check the shape of extraction and consolidation results on the client, and report unparseable model output with the `unexpected_format` code.
- **Layout**: Remove a 1px overflow that always showed a page scrollbar, keep the header and personalization dialog within a 320px width, and name the profile in the profile edit and delete button labels.

### Security

- **Host Allowlist by Default**: Check `Host` headers against `localhost`, `127.0.0.1`, and `[::1]` on every bind address when `ALLOWED_HOSTS` is unset (previously only loopback binds without `TRUST_PROXY`), and warn when clients may use another name.
- **Trusted Proxies**: Believe `X-Forwarded-*` headers and `TRUSTED_AUTH_USER_HEADER` only from `TRUSTED_PROXY_IPS`, which now defaults to loopback peers instead of all private networks, never treat an unknown socket peer as a trusted proxy, and warn at startup when `TRUSTED_AUTH_REQUIRED=true` has no `TRUSTED_AUTH_USER_HEADER`.
- **Fail-Closed Authentication & Metrics**: Require the identity header on `/api/*` by default once `TRUSTED_AUTH_USER_HEADER` is set (`TRUSTED_AUTH_REQUIRED=false` makes it optional), and keep `/api/metrics` disabled unless `METRICS_AUTH_TOKEN` is set.
- **Early Request Refusal**: Refuse stream requests over the rate limit or during shutdown before the request body is buffered, so oversized bodies count toward the limit.
- **Error Redaction**: Redact internal host names (`localhost`, `.local`, `.internal`, `.corp`, `.svc`, and similar) from upstream error text.
- **On-Device Speech Only**: Read aloud only with on-device voices and show "No voice" when none fits, instead of falling back to online voices that receive the text.
- **Private Data Handling**: Remove the history id, Q&A message ids, and excerpt that rules and glossary entries keep from a deleted history, discard document checkpoints when clearing history, and save the additional instruction only outside Private Mode.
- **Remote Images**: Save remote images not present in the user's own text as links, and escape raw HTML pointing to them, in saved Markdown, Q&A downloads, Markdown document output, and history export. Preview links show their host.
- **Linear-Time Parsing**: Parse `.docx` and `.md` files in linear time so crafted documents cannot freeze the page.
- **Supply Chain**: Pin GitHub Actions to full commit SHAs, stop `actions/checkout` from persisting credentials, pin both `Dockerfile` stages to the `node:26-slim` image digest, and add a Renovate configuration that proposes weekly pin updates.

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
- **History Export**: Export displayed history records (including attached Q&A transcripts) to JSON, CSV (UTF-8 BOM with spreadsheet formula-injection neutralization), and Markdown.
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
- Backend-managed LLM provider registry (`providers.json`, `LLM_PROVIDERS_FILE`, `LLM_PROVIDERS_JSON`) with hot-reloading, model discovery, rate limiting, concurrent stream caps, and CSP security headers.
- Translation and Q&A history saved in the browser with cross-tab synchronization, search, favorite filtering, and cleanup actions.
- English and Japanese UI localization (`src/client/i18n/locales/`) and footer metadata links (version, license, GitHub repository, and issues).
- Production single-server bundling (`dist/client/` and `dist/server/index.mjs`) and multi-stage container setup (`Dockerfile` and `compose.yml`).

### Fixed

- Prevented empty responses with reasoning models by leaving completion token caps unset unless explicitly configured and handling prefilled reasoning blocks cleanly.

[0.9.0]: https://github.com/orrisroot/tsutefumi/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/orrisroot/tsutefumi/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/orrisroot/tsutefumi/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/orrisroot/tsutefumi/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/orrisroot/tsutefumi/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/orrisroot/tsutefumi/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/orrisroot/tsutefumi/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/orrisroot/tsutefumi/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/orrisroot/tsutefumi/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orrisroot/tsutefumi/releases/tag/v0.1.0
