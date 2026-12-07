# TsuteFumi Roadmap

This document outlines candidate enhancements and future capabilities for **TsuteFumi**, organized by functional area.

## 1. Translation Workflow & Quality

- **Custom Glossaries**
  Define domain-specific terminology, preferred translations, and do-not-translate terms that are automatically injected into translation prompts to keep wording consistent.
- **Side-by-Side Model Comparison**
  Submit the same source text to two configured models concurrently and display their outputs side by side to evaluate phrasing and accuracy.

## 2. Input & Output Formats

- **Document Translation**
  Upload structured documents (`.md`, `.txt`, `.docx`, `.pdf`, `.srt`) and translate them while preserving formatting, headings, and code blocks, with downloadable translated output.
- **Image & Screenshot Translation**
  Paste or upload images to extract and translate text using vision-capable local models via multimodal chat completion requests.
- **Backend Local TTS Endpoints**
  Extend browser-based text-to-speech with optional backend-configured local speech synthesis endpoints for higher-fidelity voice playback.
- **Speech-to-Text (Microphone Input & Transcription)**
  Capture microphone audio in the browser and transcribe speech into the source input via backend-configured OpenAI-compatible transcription endpoints (`/v1/audio/transcriptions`) or optional browser speech recognition.

## 3. Multi-User & Operational Controls

- **Authentication & Per-User History**
  Introduce user accounts and single sign-on (SSO) integration so each user has isolated translation and Q&A history, with optional team-shared glossaries.

## 4. Packaging & Deployment

- **Automated Container Releases**
  Publish versioned multi-architecture container images via CI/CD on tagged releases.
