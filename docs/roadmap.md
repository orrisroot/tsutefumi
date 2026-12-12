# TsuteFumi Roadmap

This document outlines candidate enhancements and future capabilities for **TsuteFumi**, organized by functional area.

## 1. Translation Workflow & Quality

- **Side-by-Side Model Comparison**
  Submit the same source text to two configured models concurrently and display their outputs side by side to evaluate phrasing and accuracy.
- **Translation Checks**
  Check a translation without a model call and highlight what needs a look: glossary terms whose target wording is missing, numbers, units, and URLs that differ from the source, and paragraphs or lines left out.
- **Translation Memory**
  Find identical and similar sentences in past translations, reuse their translations, and pass close matches to the model so that sentences repeated across documents are translated consistently.

## 2. Input & Output Formats

- **Image & Screenshot Translation**
  Paste or upload images to extract and translate text using vision-capable local models via multimodal chat completion requests.
- **Backend Local TTS Endpoints**
  Extend browser-based text-to-speech with optional backend-configured local speech synthesis endpoints for higher-fidelity voice playback.
- **Speech-to-Text (Microphone Input & Transcription)**
  Capture microphone audio in the browser and transcribe speech into the source input via backend-configured transcription endpoints or optional browser speech recognition.

## 3. Multi-User & Operational Controls

- **Per-User History & Shared Profiles**
  Keep translation and Q&A history on the server for each user identity that the authenticating reverse proxy supplies, so history follows a user across browsers, and serve team glossary and rule profiles from the server instead of distributing export files.
- **History Retention Period**
  Delete history records older than a chosen number of days automatically, as a middle ground between keeping every record and Private Mode, which keeps none.

## 4. LLM Providers

- **Anthropic Messages API**
  Add a provider type that speaks the Anthropic Messages API, alongside the chat completions protocol the current providers use.

## 5. API Compatibility & Integrations

- **LibreTranslate-Compatible API (Subset)**
  Serve a subset of the LibreTranslate API from the TsuteFumi backend so existing LibreTranslate-compatible clients can point at a self-hosted TsuteFumi instance and translate through its configured LLM providers, starting with `GET /languages` and `POST /translate` (string or array `q`, `source`, `target`, and `glossary`, returning non-streaming `{ translatedText }` JSON through the server-default provider/model). Keep it opt-in and fail-closed without an API token, with its own cross-origin authentication, CORS, and rate/concurrency limits separate from the same-origin `/api` guards, Libre-shaped `{ error }` responses, and language-code normalization (for example `zh-CN` to `zh-Hans`); leave `detectedLanguage` for `auto` sources, `format: "html"`, `alternatives`, `/detect`, `/translate_file`, `/suggest`, and `/frontend/settings` out of the initial subset.
