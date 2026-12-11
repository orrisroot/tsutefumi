# TsuteFumi Roadmap

This document outlines candidate enhancements and future capabilities for **TsuteFumi**, organized by functional area.

## 1. Translation Workflow & Quality

- **Side-by-Side Model Comparison**
  Submit the same source text to two configured models concurrently and display their outputs side by side to evaluate phrasing and accuracy.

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

## 4. LLM Providers

- **Anthropic Messages API**
  Add a provider type that speaks the Anthropic Messages API, alongside the chat completions protocol the current providers use.
