<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg" />
    <img alt="TsuteFumi — Translation with Context &amp; Nuance" src="./docs/assets/logo-light.svg" width="520" />
  </picture>
</div>

**TsuteFumi** is a self-hosted web workspace for translation that keeps context, tone, and nuance. It uses the LLM servers you configure, such as LM Studio, Ollama, or any OpenAI-compatible endpoint, and keeps their addresses and API keys on the backend. One Node.js process serves both the web UI and the API, and no database is needed.

## Screenshots

|                                  Light Mode                                   |                                  Dark Mode                                  |
| :---------------------------------------------------------------------------: | :-------------------------------------------------------------------------: |
| ![TsuteFumi main workspace in light mode](./docs/assets/screenshot-light.png) | ![TsuteFumi main workspace in dark mode](./docs/assets/screenshot-dark.png) |

_Main workspace (shown in Japanese UI) featuring two-pane contextual translation, back-translation verification, tone presets with custom instructions, scoped follow-up Q&A, and translation history saved in the browser._

## Features

- **Text translation**: Streams translations between Japanese, English, Simplified and Traditional Chinese, Korean, French, German, and Spanish, with automatic source detection and back-translation for checking.
- **Document translation**: Translates Markdown, text, Word, PowerPoint, Excel, PDF, HTML, subtitle (`.srt`, `.vtt`), and localization (`.po`, `.xliff`) files and keeps their structure. PDF is exported as Markdown.
- **Tone and personalization**: Combines tone presets and free-form instructions with saved preference rules, glossaries, and profiles.
- **Follow-up Q&A**: Answers questions about the translation, and offers other phrasings for a selected part.
- **Images and speech**: Transcribes text from images, accepts voice input, and reads text aloud.
- **Markdown export**: Saves translations as Markdown, directly or formatted by AI.
- **History and Private Mode**: Keeps history in the browser with search and export, or only in memory in Private Mode.
- **Administration**: Supports several providers, models, and presets, rate limits, structured logs, metrics, and [site branding](./docs/branding.md).
- **Interface**: Available in English and Japanese, with light and dark modes.

See the [Feature Reference](./docs/features.md) for details and limits.

## Quick Start

With Node.js 26 or later and an LLM server:

```bash
git clone https://github.com/orrisroot/tsutefumi.git
cd tsutefumi
npm ci
cp providers.example.json providers.json # edit with your LLM endpoints
npm run build
npm start
```

Open `http://localhost:8000`. The example configuration uses LM Studio (`http://localhost:1234/v1`) and Ollama (`http://localhost:11434/v1`) on the same machine.

Prebuilt container images are available at `ghcr.io/orrisroot/tsutefumi`. See the [Deployment Guide](./docs/deployment.md) for Docker and Podman, `systemd`, and HTTPS reverse proxies.

TsuteFumi is designed for restricted networks and has no login of its own. Leave authentication to a reverse proxy when it is needed.

## Documentation

| Document                                                                    | Contents                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------- |
| User Manual ([English](./docs/manual.en.md), [日本語](./docs/manual.ja.md)) | How to use each screen                               |
| [Feature Reference](./docs/features.md)                                     | Details and limits of each feature                   |
| [Deployment Guide](./docs/deployment.md)                                    | Node.js, containers, reverse proxies, and operations |
| [Provider Configuration Reference](./docs/providers.md)                     | Every field of `providers.json`, with examples       |
| [Environment Variables](./docs/configuration.md)                            | Server settings and their defaults                   |
| [Site Branding](./docs/branding.md)                                         | Title, tagline, logo, accent color, and background   |
| [API Overview](./docs/api.md)                                               | Endpoints of the backend                             |
| [Development](./docs/development.md)                                        | Tech stack, local development, tests, and builds     |
| [Roadmap](./docs/roadmap.md)                                                | Candidate enhancements                               |
| [Security Policy](./SECURITY.md)                                            | Security model and how to report a vulnerability     |
| [Changelog](./CHANGELOG.md)                                                 | Release history                                      |

## License

This project is licensed under the [MIT License](./LICENSE).
