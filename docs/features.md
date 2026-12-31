# Feature Reference

This document describes what each feature does in detail, including its limits. For step-by-step use, see the [User Manual](./manual.en.md).

## Bidirectional Streaming Translation (Two-Pane UI)

- Automatic source language detection and bidirectional translation across Japanese, English, Simplified Chinese, Traditional Chinese, Korean, French, German, and Spanish (up to 20,000 characters per request).
- Manual triggering (`Ctrl / Cmd + Enter`) and an opt-in debounced **Auto-translate** toggle persisted in `localStorage` and paused during IME composition.
- **Image & Screenshot Transcription**: Paste an image into the source pane (or use the Image button) to transcribe its text with a vision-capable model (`"input": ["text", "image"]` in `providers.json`, or discovery metadata that includes image input); the extracted text lands in the source pane for the normal text workflow. Images are downscaled in the browser before sending. Vision-capable models are badged in the model picker. Text routes require `text` in a model's `input` and `output`.
- Context-aware prompts with nonced XML delimiters (`<source_text_...>`, `<previous_translation_...>`, `<style_instruction_...>`), the same for the same content so that provider prompt caches can reuse them, to preserve tone, politeness, interpersonal distance, and cultural nuance while isolating untrusted input.

## Structured Document Translation

- Client-side parsing and bounded chunk streaming for `.md`, `.txt`, `.docx`, `.pdf`, `.srt`, `.vtt`, `.pptx`, `.xlsx`, `.html`, `.po`, and `.xliff` files (plus the `.markdown`, `.htm`, and `.xlf` aliases; up to 10 MB) in **Document** mode, with live progress, cancellation, session checkpoint resume for interrupted runs, and one-click transfer into the text workspace for follow-up Q&A.
- Preserves YAML frontmatter and fenced code blocks in Markdown, subtitle indices and timecodes in `.srt` (and cue identifiers, settings, and `NOTE`/`STYLE`/`REGION` blocks in `.vtt`), Word XML styles/headings/tables/media in `.docx` and slide shapes/speaker notes in `.pptx` (rebuilt as downloadable `.docx`/`.pptx`), shared and inline text cells in `.xlsx` (formulas and numbers untouched), markup, scripts, styles, and code in `.html` (only visible text and `alt`/`title`/`placeholder`/`aria-label` attributes are translated), inferred headings/paragraphs in `.pdf` (extracted on demand via `pdfjs-dist` and exported as structured `.md`), and source entries with inline placeholders in `.po`/`.xliff` (translations written to `msgstr`/`target`).

## Back-Translation Verification

- Streams an auxiliary back-translation of the translated output inline inside the translation card for quick verification.
- Infers the default target language from source-text script when `auto` detection is active and lets you switch the target language on demand.

## Tone & Style Adaptation

- Combines tone presets (`Standard`, `Casual`, `Polite`, `Business`, `Concise`, `Native`) with optional free-form style instructions (up to 1,000 characters).
- Displays an unapplied-settings notice whenever the model, languages, tone, custom instructions, or applied personalization change on an existing text or document result so you can re-translate on demand (or press `Enter` in the instruction field).

## Markdown Save & AI Formatting

- Formats completed translations via streaming AI templates (`document`, `summary_bullets`, `bilingual`, `notes`) with optional formatting instructions (up to 1,000 characters), or exports directly in `translation`, `bilingual`, or `detailed` layouts.
- Switches between sanitized live Markdown preview and raw Markdown editing, customizes the `.md` filename, copies to clipboard, or downloads as `.md`. Individual Q&A assistant responses also support direct `.md` download.

## Scoped Follow-up Q&A Chat & Inline Selection Actions

- Answers follow-up questions below the translation using the source text, translated output, tone, custom instruction, and up to the latest 12 conversation messages wrapped in a nonced data block.
- Highlighting any phrase in the translated output opens a floating toolbar with quick actions to request alternative phrasings, explain nuance, prefill a scoped Q&A question, or remember the phrase as a glossary term or preference rule.
- Enforces a translation-only scope policy, input bounds (`1,000`-character questions, `8,000`-character past messages, `24,000`-character combined history budget), optional per-provider completion caps (`qa_max_tokens`, defaulting to `max_tokens`), and streaming Markdown rendering.

## Personalization, Glossaries & Profiles

- Saves preference rules (style, tone, terminology, and Q&A style, each scoped by language pair, tone, and target) and glossary entries (target terms, do-not-translate terms, case sensitivity, and context notes) in the browser, grouped into profiles that can be active at the same time.
- Sends only the matching rules (up to 20) and the glossary terms found in the source text (up to 50) with translation, document, and Q&A requests, inside nonced prompt sections.
- Extracts preference and glossary candidates from a Q&A thread for review (`POST /api/preferences/extract/stream`), optionally offers extraction through an opt-in auto-suggest banner, and proposes AI merges of overlapping rules that are applied only after review (`POST /api/preferences/consolidate/stream`).
- Exports and imports settings as JSON and glossaries as CSV/TSV (with spreadsheet formula neutralization on export).

## Speech-to-Text & Text-to-Speech (STT/TTS)

- Live microphone input streams 16 kHz mono PCM16 audio from the browser over `GET /api/audio/realtime` (WebSocket) while speaking. The server detects speech/silence boundaries, requests partial transcripts for the active utterance, finalizes each utterance in order through the configured speech-to-text service (`/audio/transcriptions` with the selected source language), and updates the source pane as text arrives. Browsers without `AudioWorklet` or WebSocket support fall back to the recorded-clip `POST /api/audio/transcribe` endpoint (capped at 120 seconds and 16 MB).
- Reads source text, translated output, and back-translations aloud in a voice each user chooses, through the configured text-to-speech service via `POST /api/audio/speech` (OpenAI-compatible `/audio/speech`), split at sentences into parts of up to 300 characters, each requested while the one before it plays and, with `streaming`, played as it arrives (without it, the first parts are shorter so that reading starts sooner); falling back to the browser Web Speech API (`speechSynthesis`) with BCP 47 language resolution, on-device voices only (online voices would receive the text), and sentence-boundary chunking when no backend TTS is configured.

## Reasoning Model Support

- Separates `reasoning_content` / `reasoning` deltas and `<think>...</think>` / `<thought>...</thought>` blocks (including templates emitting only a closing tag) into a collapsible disclosure panel.
- Supports per-model and per-variant `reasoning_effort` and provider-specific `extra_body` fields in `providers.json`.

## Backend-Managed LLM Providers

- Keeps provider endpoints (`base_url`), API keys, and custom HTTP headers exclusively on the backend via `providers.json` (or `LLM_PROVIDERS_FILE` / `LLM_PROVIDERS_JSON`), with automatic hot-reloading on file changes.
- Maps upstream model IDs to server-generated opaque IDs (`m_...`) derived with HMAC-SHA256 using `MODEL_ID_SECRET` (or a per-process random secret), paired with optional client-facing display names (`name` and nested `variants`).
- Applies bounded per-provider/model cooldowns after upstream HTTP `429` responses (honouring `Retry-After` up to 300 seconds) while keeping other models on the same provider available.

## Usage Telemetry & Structured Logging

- Emits structured NDJSON or `pretty` logs with `X-Request-Id` correlation, request latency, time-to-first-token (TTFT), provider health events, and token counts, with secrets redacted and user text omitted.
- Exposes optional in-memory metrics at `GET /api/metrics` (JSON or Prometheus exposition format via `?format=prometheus`) when `METRICS_ENABLED=true` and a Bearer token is set in `METRICS_AUTH_TOKEN`.
- Reports in the metrics how many browsers were in use during the last five minutes (`tsutefumi_browsers_active`, or `browsers.active` in JSON). While metrics are enabled, each browser creates a random ID in `localStorage` and sends it as `X-TsuteFumi-Browser-Id` with `POST` requests, so an open but idle page is not counted. The server keeps the ID in memory for five minutes and never logs or exposes it. Live voice input does not send the ID, because a WebSocket could carry it only in the URL, which proxies log; the translation that follows is counted. A private window or a second browser counts separately.

## Browser-Persisted History, Private Mode & Export

- Stores translation records, reasoning output, favorites, and Q&A threads locally in the browser (synced across tabs via `BroadcastChannel` and projected as lightweight sidebar summaries), with search, favorite filtering, restoration, and cleanup. Workspace preferences persist in `localStorage` under `tsutefumi_*` keys. The backend is stateless and needs no database.
- **Private Mode** (toggled from the header) keeps new translations, Q&A exchanges, custom instructions, and document runs strictly in memory.
- Asks for confirmation before deleting a history record, preference rule, glossary term, or profile, clearing a translation's Q&A, or discarding saved document progress.
- Exports displayed history records (including Q&A transcripts) as `JSON`, `CSV` (UTF-8 BOM with spreadsheet formula neutralization), or `Markdown`.

## Internationalized UI, Theming & Usage Notices

- Supports English (`en`) and Japanese (`ja`) UI locales (`src/client/i18n/locales/`), auto-detected from browser language, plus light and dark themes with matching washi-and-watercolor backdrops (`src/client/assets/`).
- Lets administrators replace the title, tagline, logo, accent color, and background for all users with an optional `branding.json` ([docs/branding.md](./branding.md), sample in [`examples/branding/`](../examples/branding/)).
- API errors carry an English `detail` (or stream `message`) plus, for errors users can meet, a stable `code`; the UI shows coded errors and model-list warnings in the active display language. Q&A, Markdown formatting, preference extraction, and rule consolidation prompts receive the active UI display language (`ui_lang`).
- Provides a localized usage disclaimer modal accessible from the footer covering AI output accuracy, liability, input data handling, and usage responsibility.
