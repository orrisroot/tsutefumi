# Changelog

All notable changes to **TsuteFumi** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[0.1.0]: https://github.com/orrisroot/tsutefumi/releases/tag/v0.1.0
