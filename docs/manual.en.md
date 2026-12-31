<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg" />
    <img alt="TsuteFumi — Translation with Context &amp; Nuance" src="assets/logo-light.svg" width="420" />
  </picture>
</div>

# TsuteFumi User Manual

TsuteFumi is a translation workspace that emphasizes context and nuance. This manual explains the screen layout and basic operations — from text translation to document translation, history management, personalization, and glossaries.

> **Japanese version:** [manual.ja.md](./manual.ja.md)
>
> **About the names shown in screenshots**
> Provider and model names in the screenshots (for example, `LM Studio (Local)` / `Standard (Fast)`) and the translation examples are illustrative. The names actually displayed depend on the providers and models configured by your administrator on the backend, and translation results vary with the model used.
> The site name, logo, colors, and background may also differ from the screenshots when your administrator has customized them.

## Table of Contents

- [1. Understanding the Screen](#1-understanding-the-screen)
- [2. Basic Translation (Text Mode)](#2-basic-translation-text-mode)
- [3. Tone and Additional Instructions](#3-tone-and-additional-instructions)
- [4. Reviewing the Translation](#4-reviewing-the-translation)
- [5. Follow-up Q&A](#5-follow-up-qa)
- [6. Saving the Translation (Markdown)](#6-saving-the-translation-markdown)
- [7. Translating Documents](#7-translating-documents)
- [8. Translation History](#8-translation-history)
- [9. Personalization and Glossaries](#9-personalization-and-glossaries)
- [10. Display Settings](#10-display-settings)
- [11. Private Mode](#11-private-mode)
- [12. Troubleshooting](#12-troubleshooting)
- [13. Notices and Disclaimer](#13-notices-and-disclaimer)
- [Appendix: Limits and Supported Formats](#appendix-limits-and-supported-formats)

---

## 1. Understanding the Screen

On startup, the screen is laid out as follows.

![Initial screen (English UI)](assets/manual-en/01-overview-empty.png)

_Figure 1: The initial screen. The source text is on the left and the translation on the right. On screens 1024px wide or wider, the history sidebar is open on the first visit; on narrower screens it starts closed._

| Area                                 | Description                                                                                                                                                                                                                 |
| :----------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clock icon at the left of the header | Opens and closes the translation history sidebar ([8. Translation History](#8-translation-history)).                                                                                                                        |
| Model button in the header           | Opens the menu for choosing the model (and the provider, when there are several) ([1.1 Choosing a Provider and Model](#11-choosing-a-provider-and-model)). A "Vision" badge appears when the selected model accepts images. |
| Sliders icon                         | Opens the personalization and glossary settings. A badge shows the number of enabled rules and terms when there are any ([9. Personalization and Glossaries](#9-personalization-and-glossaries)).                           |
| Eye-off icon                         | Toggles Private Mode. When enabled, a "Private" badge is shown ([11. Private Mode](#11-private-mode)).                                                                                                                      |
| Globe icon ("English")               | Switches the display language (English / 日本語). On first load it is auto-detected from your browser language ([10. Display Settings](#10-display-settings)).                                                              |
| Moon / sun icon                      | Switches between dark mode and light mode ([10. Display Settings](#10-display-settings)).                                                                                                                                   |
| Mode switcher (Text / Document)      | Switches between typing text directly and loading a file ([7. Translating Documents](#7-translating-documents)).                                                                                                            |
| Source pane (left)                   | Enter or paste the text to translate (up to 20,000 characters), or transcribe an image ([2.3 Transcribing Text from an Image](#23-transcribing-text-from-an-image)).                                                        |
| Translation pane (right)             | The translation streams in here. Once complete, actions such as Copy, Save, and Back-translate become available.                                                                                                            |
| Tone bar                             | Sets the tone (politeness, interpersonal distance, etc.) and optional additional instructions ([3. Tone and Additional Instructions](#3-tone-and-additional-instructions)).                                                 |
| Follow-up Q&A panel                  | Ask questions about the current source text and translation ([5. Follow-up Q&A](#5-follow-up-qa)).                                                                                                                          |
| "Disclaimer" in the footer           | Shows the disclaimer and usage notices ([13. Notices and Disclaimer](#13-notices-and-disclaimer)).                                                                                                                          |

Settings such as languages, tone, display language, theme, mode, auto-translate, and whether the history sidebar is open are stored in your browser and carried over to your next visit. If the administrator has enabled usage metrics, your browser also stores a randomly generated ID and sends it when you translate or use another feature, so that the number of browsers in use can be counted. It contains no information about you or your device.

### 1.1 Choosing a Provider and Model

Click the model button on the right side of the header (`Standard (Fast)` in Figure 1) to open the model menu.

- When several providers are configured, a "Provider" section appears at the top of the menu. Choosing a provider keeps the menu open, so pick a model from the "Model" section below next.
- Provider and model names are display names configured by the administrator (in `providers.json`, etc.). Users cannot add or change them.
- If a single model has multiple variants (for example, `Fast` / `Deep` presets controlling speed and reasoning effort), each variant appears as a separate model.
- For providers with automatic model discovery enabled, the refresh icon next to the "Model" heading reloads the model list.
- If fetching the model list fails, a warning banner may appear. Check that the provider is running, then retry with the banner's "Retry" button (shown for discovery-enabled providers) or the refresh icon in the menu (see [12. Troubleshooting](#12-troubleshooting)).
- On narrow screens such as smartphones, the button shows only an icon (see [10.3 Mobile View](#103-mobile-view)).

---

## 2. Basic Translation (Text Mode)

![Completed translation](assets/manual-en/02-text-translation.png)

_Figure 2: A business email translated from Japanese to English, with the Business tone and an additional instruction set._

### 2.1 Steps

1. **Choose the source and target languages**
   - Pick languages in the bar at the top of the screen. The source side defaults to "Auto Detect", which guesses the language from the text you enter. Specify a language explicitly if the automatic detection might be wrong.
   - The common choices "Auto Detect", "Japanese", and "English" appear as chips; the rest (Chinese (Simplified / Traditional), Korean, French, German, and Spanish) are in the "More" drop-down.
   - The ⇄ button in the center swaps the languages. If a translation exists, it moves into the source pane; the translation and Q&A are cleared and the link to the saved history is reset (the history record itself remains in the sidebar).
2. **Enter the source text**
   - Type or paste into the left pane. When the source is empty, the "Paste" button inserts the contents of your clipboard (your browser permission is required).
   - To transcribe text from an image (such as a screenshot), see [2.3 Transcribing Text from an Image](#23-transcribing-text-from-an-image).
   - To dictate the source text with your microphone, use the "Voice" button (see [2.4 Voice Input (Speech-to-Text)](#24-voice-input-speech-to-text)).
   - The × button at the top right clears the source text. It also resets the tone and additional instruction to their defaults ("Standard", no instruction).
   - The character count is shown at the bottom left as "n / 20,000 chars".
3. **Set the tone and additional instructions** (optional; see [3. Tone and Additional Instructions](#3-tone-and-additional-instructions)).
4. **Click "Translate"**
   - The translation streams into the right pane. While generating, the button turns into "Stop", which cancels at any time.
   - Pressing `Ctrl` (or `⌘` on Mac) + `Enter` in the source pane also translates.
   - Turning on the **Auto-translate** switch translates automatically about 0.7 seconds after you stop typing. Auto-translation does not start while an IME composition is in progress.
5. **Review and use the result** (favorite, copy, back-translation, Q&A, save, etc.; see [4. Reviewing the Translation](#4-reviewing-the-translation)).

Once translation completes, the source and translation are automatically saved to your browser history (except in Private Mode; see [8. Translation History](#8-translation-history)).

### 2.2 Main Buttons in the Translation Pane

| Button         | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☆ (favorite)   | Adds this translation to favorites or removes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Back-translate | Translates the output back into the source language so you can verify the nuance (see [4.1](#41-check-nuance-with-back-translation)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Q&A            | Scrolls to the Q&A panel below and focuses its input ([5. Follow-up Q&A](#5-follow-up-qa)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Save           | Opens the dialog for saving as Markdown ([6. Saving the Translation (Markdown)](#6-saving-the-translation-markdown)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Copy           | Copies the translation to the clipboard.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Listen         | Reads the source text, translation, or back-translation aloud. When the administrator has set up a text-to-speech service, **the text is sent to that service whichever provider you selected**; the button's tooltip names it. If it offers several voices, choose one with the arrow beside the button; the choice applies to all reading aloud and is remembered in this browser. Without such a service, the browser's on-device text-to-speech is used, with no choice of voice; online voices are never selected (if none is installed, the button shows "No voice"). Click again to stop. Reading also stops when the text is replaced, when you switch to Document mode, or when voice input starts. |

The small label at the bottom of the pane shows the provider and model that generated the translation.

### 2.3 Transcribing Text from an Image

![Image transcription in the source pane](assets/manual-en/21-image-transcription.png)

_Figure 3: A screenshot transcribed into the source pane. Review and edit the text before translating it._

- Paste a screenshot or image into the source pane, or click "Image" and choose a file.
- This requires a vision-capable model. The "Image" button is enabled when the selected model lists `image` in its `input` modalities in `providers.json` or its discovery metadata includes image input, and such models show a "Vision" badge in the model picker. With any other model, the button is disabled, and pasting an image shows a message explaining the requirement.
- Supported images are JPEG, PNG, WebP, and GIF, up to 10 MB. The browser downscales the image (longest edge 1,568 px) and converts it to JPEG before sending it to the configured provider.
- The extracted text streams into the source pane. Edit it as needed, then translate it with any text-capable model.
- Clearing the source text or opening a history record stops a transcription in progress.

### 2.4 Voice Input (Speech-to-Text)

- Click the **Voice** button below the source pane and speak into your microphone. While you speak, audio streams to the backend over a WebSocket, and the current utterance's tentative transcript appears live in the source pane. When you pause, the utterance is finalized and committed to the source text; click **Stop recording** to finish the last utterance and end the session.
- The live transcript is appended to the source text on a new line, ready for review, editing, and translation. If the source pane is empty, it becomes the source text. In browsers without `AudioWorklet` or WebSocket support, the button falls back to recording a clip (up to 120 seconds / 16 MB) and transcribing it after you stop.
- The button is hidden when the administrator has not set up a speech-to-text service. When one is set up but the browser lacks the needed microphone/Web Audio/WebSocket support (normally requiring HTTPS or localhost), the button is disabled. Allow microphone access when the browser asks.
- Press the button again while it shows "Starting..." to cancel. Clearing the source text or opening a history record while recording stops the microphone and discards what has not been written yet. Switching modes, swapping languages, and adding images are unavailable until voice input ends.
- A session ends by itself after 30 minutes; everything said until then is transcribed. Sounds shorter than about 0.2 seconds, such as key clicks, are ignored.
- Spoken audio is sent to the speech-to-text service the administrator set up, whichever provider you selected; the button's tooltip names it. Partial transcripts are approximate and are replaced by the finalized utterance result.

---

## 3. Tone and Additional Instructions

Use the tone bar below the translation panes (bottom of Figure 2) to adjust the feel of the output. Tone is specified by combining a preset with free-form additional instructions.

| Tone     | Feel                                                                                   |
| :------- | :------------------------------------------------------------------------------------- |
| Standard | Preserves the original nuance, politeness level, and interpersonal distance naturally. |
| Casual   | Friendly, relaxed phrasing suitable for chat messages and everyday conversation.       |
| Polite   | Warm, considerate, and respectful while remaining natural.                             |
| Business | Polished, courteous business phrasing appropriate for clients and formal emails.       |
| Concise  | Trimmed, crisp wording that highlights key points without redundancy.                  |
| Native   | Idiomatic phrasing that reads like a native speaker rather than a literal translation. |

Selecting a tone shows its description below the bar.

**Additional instructions** can be written freely in the field on the right (up to 1,000 characters). Specifying the audience and situation — such as "softer when writing to a senior client", "more formal honorifics for a superior", or "keep technical terms in English" — brings the output closer to what you intend. Pressing `Enter` in the additional-instruction field runs the translation with the current settings (in Document mode, it runs the document translation).

> **When settings have changed but the translation has not**
> If you change the model, languages, tone, additional instructions, personalization (rules and glossary), etc. while a translation is displayed, a notice — "Unapplied setting changes (…)" — appears at the top of the translation pane, together with a "Retranslate" button. The displayed translation was generated with the previous settings, so re-translate if needed. The notice lists exactly which settings changed.

---

## 4. Reviewing the Translation

### 4.1 Check Nuance with Back-Translation

![Back-translation panel open](assets/manual-en/04-back-translation.png)

_Figure 4: The English output back-translated into Japanese ("EN → Japanese"). Compare it with the original to spot meaning drift._

- Clicking "Back-translate" in the translation pane opens a back-translation panel below the panes, which re-translates the output into the source language.
- With Auto Detect enabled, the back-translation target is inferred from the source language, but you can change it with the language drop-down in the panel.
- The panel offers regenerate (⟳), copy, listen, and close (×) buttons. Re-translating the main text resets the back-translation.

### 4.2 Ask About a Selected Phrase

![Translation text selected](assets/manual-en/03-selection-toolbar.png)

_Figure 5: Drag-select part of the translation to reveal a floating toolbar above the selection._

Highlighting part of the translation shows a floating toolbar with four actions:

| Button         | Action                                                                                                                                                                                                                                                                                                                         |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alternatives   | Asks for alternative phrasings of the selected expression with different nuances or formality (answered in the Q&A panel).                                                                                                                                                                                                     |
| Explain nuance | Asks why that expression was chosen, what nuance it carries, and how it maps to the source text.                                                                                                                                                                                                                               |
| Ask Q&A        | Prefills the Q&A input with `Regarding "…" in the translation: ` so you can finish the question yourself.                                                                                                                                                                                                                      |
| Remember       | Opens the form for adding the selection to the glossary ([9.3 Glossary](#93-glossary)). If the selection also appears in the source text, it is entered as a source term marked "Do not translate"; otherwise it is entered as the target term. "Save as style rule instead" in the form switches to adding a preference rule. |

Press `Esc` to dismiss the toolbar and clear the selection.

### 4.3 Reasoning Process Display

![Reasoning process shown](assets/manual-en/15-thinking.png)

_Figure 6: With a reasoning-capable model, its thinking is shown separately from the translation body in a collapsible "Reasoning process" panel._

With a model that returns reasoning output, that reasoning is displayed separately from the translation itself. Click the "Reasoning process (n chars)" heading to show or hide it. Reasoning text never mixes into the translation body. Models that return no reasoning (such as Fast variants) do not show this panel.

---

## 5. Follow-up Q&A

![Q&A panel with an answer](assets/manual-en/05-qa.png)

_Figure 7: Asking for alternative phrasings. Answers are rendered as Markdown._

Once a translation is complete, the Follow-up Q&A panel below lets you ask about the current source text and translation. Answers take the source, translation, tone, and additional instructions into account, so you can directly ask things like "When is this expression used?", "Is there a more polite way to say this?", or "Give me three alternatives".

- **Asking a question**: Type in the input and click "Ask" (or press `Enter`). Use `Shift` + `Enter` for a newline (up to 1,000 characters).
- **Quick questions**: Suggested question chips appear above the input. Clicking one sends it immediately.
- **Stopping generation**: Click "Stop" while an answer is streaming.
- **Per-answer actions**: "Save .md" under each answer downloads that answer as a Markdown file; "Copy" copies it.
- **Links in answers**: The destination (host name) is shown in parentheses after a link unless the link text already shows it. Hover over the link to see the full address.
- **Extract preferences**: The button at the top right of the panel; see [9.6 Extracting Preferences and Terms from a Conversation](#96-extracting-preferences-and-terms-from-a-conversation).
- **Clear Q&A**: Clears the Q&A history for this translation. A confirmation appears first; click "Delete" to clear it.

> **Scope of questions**
> Q&A only accepts questions directly related to the current source text and translation. Unrelated general knowledge, programming, homework, and similar requests are declined. To ask about a different passage, translate that passage first, then ask.

---

## 6. Saving the Translation (Markdown)

The "Save" button in the translation pane opens the save dialog, which offers two ways to save.

![Save / Format as Markdown dialog](assets/manual-en/06-save-modal.png)

_Figure 8: The "AI Format MD" tab with the Document template applied. Check the preview before saving._

### 6.1 AI Format MD

Have the AI structure the translation before saving. Pick a template and click "Format Markdown" (it becomes "Reformat" after the first generation) to produce Markdown with headings, bullet lists, and so on.

| Template      | Content                                                             |
| :------------ | :------------------------------------------------------------------ |
| Document      | Clean headings, paragraphs, and emphasis.                           |
| Key Bullets   | A brief overview with grouped key points.                           |
| Bilingual     | A parallel source-and-translation reference (source text required). |
| Study / Notes | A structured note suited to Obsidian or Notion.                     |

- The optional instruction field (up to 1,000 characters) accepts formatting requests such as "add a 3-line summary at the top" or "organize as a table".
- Review and edit the result with the "Preview" and "Raw MD (Edit)" tabs. The file name can be changed too.
- "Copy MD" copies it to the clipboard; "Save .md" downloads it as a file.

### 6.2 Save As-Is

Build Markdown directly from the current source and translation, without AI formatting.

| Variant              | Content                                               |
| :------------------- | :---------------------------------------------------- |
| Translation only     | Saves only the translation.                           |
| Source + Translation | Includes both the source text and the translation.    |
| With metadata        | Also includes language, tone, model, saved time, etc. |

In both tabs, images on other servers that do not appear in the source text (or in the formatting instruction) are saved as ordinary links. Viewers such as GitHub load images as soon as a file is opened, which would contact those servers. Raw HTML that points to such addresses is kept as plain text. The same applies to "Save .md" on Q&A answers, Markdown output from document translation, and Markdown history export.

---

## 7. Translating Documents

For long passages and whole files, use Document mode. Choose "Document" in the mode switcher.

![Document mode, initial state](assets/manual-en/10-document-empty.png)

_Figure 9: The Document mode drop zone, showing supported formats and the maximum file size._

### 7.1 Choosing a File

- Supported formats are `.md` / `.markdown`, `.txt`, `.docx`, `.pdf`, `.srt`, `.vtt`, `.pptx`, `.xlsx`, `.html` / `.htm`, `.po`, and `.xliff` / `.xlf` (up to 10 MB).
- Text-based files (`.md`, `.txt`, `.srt`, `.vtt`, `.html`, `.po`, `.xliff`) are read as UTF-8. Files saved in other encodings (such as Shift_JIS) may be garbled.
- Drag and drop a file onto the central area, or click "Choose file".
- The file is parsed in your browser; file statistics (characters, chunks, pages, preserved blocks) and a source preview are shown. Markdown YAML front matter and code blocks, subtitle indices and timecodes in `.srt`, and similar markup are preserved as-is rather than translated.

![Document loaded](assets/manual-en/11-document-loaded.png)

_Figure 10: A sample Markdown file loaded. Review the source preview and statistics before translating._

- "Change file" swaps in a different file; the × button clears the current one.
- Languages and tone are shared with Text mode (set languages in the top bar, and tone and additional instructions in the tone bar below it).

### 7.2 Translating and Downloading

1. Click "Translate Document". Translation proceeds chunk by chunk with a progress bar ("Translating chunk n of m..."). You can "Stop" at any time.
2. On completion, "Translation complete" appears and the source and translated previews are shown side by side. Use the download button at the top right.

![Document translation complete](assets/manual-en/12-document-done.png)

_Figure 11: A Markdown document translated with its heading structure preserved._

| Input format        | Download format   | Notes                                                                                                                                             |
| :------------------ | :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.md` / `.markdown` | `.md`             | Preserves headings, code blocks, front matter, and other structure.                                                                               |
| `.txt`              | `.txt`            | Output as plain text.                                                                                                                             |
| `.docx`             | `.docx`           | Word file preserving styles, headings, tables, and embedded media.                                                                                |
| `.pdf`              | `.md`             | Headings and paragraphs are inferred and output as structured Markdown.                                                                           |
| `.srt`              | `.srt`            | Subtitle indices and timecodes are preserved.                                                                                                     |
| `.vtt`              | `.vtt`            | The `WEBVTT` header, cue identifiers, timestamps and cue settings, and `NOTE`/`STYLE`/`REGION` blocks are preserved.                              |
| `.pptx`             | `.pptx`           | Slide text and speaker notes are translated; layouts, shapes, and formatting are preserved.                                                       |
| `.xlsx`             | `.xlsx`           | Shared and inline text cells are translated; formulas, numbers, and cell formatting are preserved.                                                |
| `.html` / `.htm`    | `.html`           | Markup, scripts, styles, and code are preserved; only visible text and `alt`/`title`/`placeholder`/`aria-label` attributes are translated.        |
| `.po`               | `.po`             | Translations are written to `msgstr` (plural slots are filled from `msgid` and `msgid_plural`); comments, contexts, and the header are preserved. |
| `.xliff` / `.xlf`   | `.xliff` / `.xlf` | Translations are written to `target` with inline placeholders preserved; `<seg-source>` and `<alt-trans>` copies are left untouched.              |

- **Retranslate**: Regenerate the same file, for example after changing settings.
- **Resume**: If a long translation stops midway and unfinished progress has been saved, a banner ("Interrupted translation found …") offers "Resume" to continue from the remaining chunks. "Discard" asks for confirmation first; click "Discard progress" to delete the saved progress. Saved progress is not kept in history, so it cannot be restored once discarded. Checkpoints are not saved in Private Mode.
- **Starting over**: With saved progress, clicking "Translate Document" or pressing `Enter` in the additional-instruction field asks whether to discard the progress and translate from the beginning. Click "Start over" to translate, or "Cancel" to keep the progress.
- **Copy text**: Copies the translated preview text.
- **Open in Text & Q&A**: Moves the result into the text workspace so you can continue with follow-up Q&A. This button is hidden when the source or translation is too long for the text workspace.
- If settings changed after a result was produced, an "Unapplied setting changes" notice appears, just as in Text mode.

---

## 8. Translation History

Click the clock icon at the left of the header to open the history sidebar.

<img src="assets/manual-en/09-history-sidebar.png" alt="Translation history sidebar" width="300">

_Figure 12: The history sidebar, with search, a favorites filter, and export._

- When a translation completes, its source, translation, tone, model, and Q&A history are automatically saved **in your browser**. The count is shown as "Saved in browser (n)". History is never stored on the server.
- Each entry shows the language direction, tone, Q&A exchange count, model name, and relative time. Clicking an entry restores that translation, including its Q&A.
- **Search**: Search by source text, translation, or model name.
- **Filter**: Switch between "All" and "Favorites". The ☆ icon toggles favorite status.
- **Delete**: The trash icon shows a confirmation under the record; click "Delete" to remove it. "Clear history" at the bottom of the sidebar deletes all non-favorite records after a confirmation. When more than 500 non-favorite records are saved, the oldest ones are deleted automatically. Rules and glossary terms created from deleted records stay, but the excerpt they kept as their source is removed. Clearing history also discards the saved progress of unfinished document translations.
- **New**: Starts a fresh translation. This resets the source, translation, and Q&A, and also resets the tone and additional instruction.
- **Export**: Downloads the currently displayed records (after search/filtering) as JSON, CSV, or Markdown, including Q&A transcripts.

> In environments where the browser cannot store history (for example, because of browser settings), history is kept only for the current tab, and the sidebar shows a notice to that effect. Closing the tab discards it.
>
> On shared devices, delete your history after use or use Private Mode (see [11. Private Mode](#11-private-mode)).

---

## 9. Personalization and Glossaries

Personalization stores your preferred phrasing and politeness (rules), your glossary, and profiles that group them, and applies them to future translations and Q&A answers. Open "Personalization & Glossaries" from the sliders icon in the header.

![Personalization & Glossaries dialog](assets/manual-en/07-personalization.png)

_Figure 13: The "Style & Rules" tab, listing the rules of the active profiles (here, "Default" and "Client email")._

The controls at the top of the dialog are:

- **On/off**: The "Apply personalization & glossaries" switch controls whether saved rules and glossary terms are applied to translations and Q&A. The count is shown as "n rules · m glossary terms active", and the header icon carries a badge with the active count.
- **Auto-suggest**: The "Suggest extracting preferences from Q&A (opt-in)" switch (see [9.7 Auto-Suggest](#97-auto-suggest)).
- **Active profiles**: Click a profile name to turn that profile on or off (see [9.4 Profiles](#94-profiles)).
- **Export JSON / Import JSON**: Back up and restore your settings (see [9.5 Exporting and Importing JSON](#95-exporting-and-importing-json)).
- **Tabs**: Switch between "Style & Rules", "Glossary", and "Profiles". The drop-down on the right limits the list to "Active profiles", "All profiles", or a single profile.

Rules, glossary terms, and profiles are stored in your browser and never on the server. When generating a translation or answer, only the rules whose language and tone conditions match (up to 20) and the terms that appear in the source text (up to 50) are included in the request.

### 9.1 Style & Rules

Click "+ Add rule" to create a new preference rule.

- **Rule text**: State a lasting preference in one sentence (up to 200 characters), for example "Avoid excessive loanwords when translating into Japanese and prefer natural phrasing".
- **Profile**: The profile the rule is saved in.
- **Category**: Style, Tone, Terminology, or Q&A style.
- **Scope**: Optionally restrict the rule by source language, target language, and tone. Unspecified scope means the rule applies everywhere.
- **Applies to**: Choose whether the rule is used for "Translation", "Q&A", or both.

Filter the list by category ("All", "Style", "Tone", "Terminology", "Q&A style"). Each rule shows its profile, category, scope, targets, and where it came from (Manual, From Q&A, Auto-suggested, From selection, Merged, or Imported).

Each rule can be edited, deleted, or toggled on/off. The trash icon shows a confirmation under the rule; click "Delete" to remove it. "Clear all" asks for confirmation and then deletes the saved rules of every profile, whatever the list filters show. Rules in read-only profiles are kept.

### 9.2 Merging Duplicate Rules with AI

![AI Rule Consolidation panel](assets/manual-en/19-rule-merge.png)

_Figure 14: A proposed merge, showing the rules to merge and the merged rule._

When rules start to overlap, "Deduplicate with AI" asks the AI to propose merges.

1. Click "Deduplicate with AI". The AI looks for duplicate or similar rules among the enabled rules of one profile: the profile chosen in the drop-down if you selected a single profile, and "Default" otherwise. The button appears when that profile has two or more rules.
2. Each proposal shows the rules to merge (struck through) and the merged rule, whose wording you can edit.
3. Check the proposals to apply and click "Merge selected (n)". The original rules are deleted and the merged rule is added with the "Merged" label.

Rules with different language or tone scopes are never merged. A proposal is skipped if its rules changed after the analysis; run the analysis again in that case.

### 9.3 Glossary

![Glossary tab](assets/manual-en/16-glossary.png)

_Figure 15: The Glossary tab, listing source and target terms, do-not-translate terms, notes, and language pairs._

Use the glossary for words that must always be translated the same way, and for words that must stay as written (such as product names). Click "+ Add term" and fill in:

- **Source term** / **Target term**: The word in the source text and the word to use in the translation (up to 120 characters each).
- **Do not translate (keep verbatim)**: Keeps the source term as written instead of translating it.
- **Case sensitive**: Applies the term only when the letter case matches.
- **Context note (optional)**: When the term applies (up to 200 characters).
- **Profile**, **Source language**, **Target language**: The profile to save in and the language pair the term applies to.

Only the terms that appear in the source text are passed to the AI for a translation or answer. Search the list by source term, target term, or note.

- **Export CSV / Import CSV/TSV**: Export the glossary as CSV, or import it from a CSV or TSV file. The columns are `source_term`, `target_term`, `do_not_translate`, `case_sensitive`, `note`, `source_lang`, and `target_lang` (Japanese headers such as `原文語` / `訳語` are also accepted; a table without headers is read as two to five columns in the order source term, target term, note, do-not-translate, case-sensitive). Use language codes such as `ja`, `en`, and `zh-Hans`; rows with unsupported codes are skipped.
- **Delete**: The trash icon asks `Delete the term "…"?`; click "Delete" to remove it. "Clear terms" asks for confirmation and then deletes the terms currently listed, as narrowed by both the profile drop-down and the search box. Terms in read-only profiles are kept.

Terms can also be added with "Remember" on a selected phrase (see [4.2](#42-ask-about-a-selected-phrase)) and by extraction from Q&A (see [9.6](#96-extracting-preferences-and-terms-from-a-conversation)).

### 9.4 Profiles

![Profiles tab](assets/manual-en/17-profiles.png)

_Figure 16: The Profiles tab, with "Default" and "Client email" active._

A profile groups rules and glossary terms by purpose or project. Several profiles can be active at once, and their rules and terms are applied together.

- **Create**: Click "+ New profile" and enter a name (up to 80 characters) and an optional description.
- **On/off**: Use each profile's switch. Rules and terms in inactive profiles are not applied.
- **Edit / delete**: The pencil icon edits the name and description. The trash icon asks for confirmation; "Delete profile" deletes the profile together with all its rules and glossary terms.
- The "Default" profile, marked "Default", cannot be deleted.
- Profiles loaded from JSON may carry "Team" or "Read-only" badges. A read-only profile's name, description, rules, and terms cannot be edited, but the whole profile can be deleted.

### 9.5 Exporting and Importing JSON

- "Export JSON" saves the current settings (rules, glossary, and profiles) to a file.
- "Import JSON" loads a file (up to 2 MB). Choose "Merge" to add to the existing settings, or "Replace" to substitute them entirely; replacing asks for confirmation first.
- This is useful as a backup when migrating devices or browsers.

### 9.6 Extracting Preferences and Terms from a Conversation

![Extracted preference and glossary candidates](assets/manual-en/18-extract-candidates.png)

_Figure 17: Candidates extracted from a Q&A thread: preference rules and a glossary term._

The "Extract preferences" button in the Q&A panel asks the AI to find lasting, reusable preferences and terms in the Q&A thread about the current translation.

- Candidates are either a "Preference rule" or a "Glossary term". Check the ones to keep and adjust their wording, category, languages, tone, and targets if needed.
- Choose "Save to profile", then click "Save selected (n)". Saved rules are labeled "From Q&A".
- Existing rules and terms are sent to the AI, so they are normally not proposed again (duplicates are not saved either). One-off edits for a single passage and purely informational explanations are not extracted, so a thread may yield zero candidates. Add a rule manually in that case.

### 9.7 Auto-Suggest

![Auto-suggest banner](assets/manual-en/20-auto-suggest.png)

_Figure 18: The auto-suggest banner. "Extract candidates" starts the same extraction as in 9.6._

With "Suggest extracting preferences from Q&A (opt-in)" turned on, a banner appears at the bottom of the Q&A panel when a question contains wording that expresses a lasting wish, such as "from now on", "always use", or "don't translate".

- **Extract candidates**: Starts the extraction right away (see [9.6](#96-extracting-preferences-and-terms-from-a-conversation)).
- **Not now**: Closes the banner; it does not appear again for the same exchange.
- **Turn off auto-suggest**: Turns auto-suggest off.

Auto-suggest is off by default. Even when it is on, nothing is sent to the AI until you start an extraction.

In Private Mode, applying rules and glossary terms is paused, and adding, editing, or importing them is disabled (viewing remains possible).

---

## 10. Display Settings

### 10.1 Display Language

Use the globe icon in the header to switch the display language between "English" and "日本語". On first load it is detected from your browser language (Japanese environments open with the Japanese UI). The display language is independent of the translation and Q&A answer languages.

### 10.2 Dark Mode

Click the moon icon in the header to switch to dark mode (the sun icon returns to light mode). The setting is remembered.

![Dark mode](assets/manual-en/13-dark-mode.png)

_Figure 19: Dark mode._

### 10.3 Mobile View

<img src="assets/manual-en/14-mobile.png" alt="Mobile view" width="340">

_Figure 20: A phone-width screen. The model and display-language buttons in the header show only icons, and the source and translation panes stack vertically._

---

## 11. Private Mode

Enabling Private Mode with the eye-off icon in the header keeps subsequent translations, Q&A exchanges, and additional instructions only in memory — they are not saved to your browser. A "Private" badge appears next to the button, and the history sidebar shows that Private Mode is active.

While Private Mode is on:

- New translations and Q&A are not saved to history (and are not retroactively saved when you turn it off).
- Additional instructions are not saved to the browser.
- Document translation checkpoints are not saved, so an interrupted run cannot be resumed.
- Personalization (rules and glossary) is paused, and adding, editing, or importing it is disabled. "Remember" in the selection toolbar is unavailable too.

Use Private Mode on shared devices or whenever you do not want a local history. It does not affect history that was already saved — delete those records individually if needed.

---

## 12. Troubleshooting

| Symptom / message                                                     | What to check                                                                                                                                                                                                                                                                                                                                                                                     |
| :-------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Backend Connection Error" is displayed                               | The backend API server may not be running. Ask your administrator to check the server status.                                                                                                                                                                                                                                                                                                     |
| "No LLM providers configured" is displayed                            | The provider configuration (`providers.json` or the `LLM_PROVIDERS_JSON` environment variable) is missing. Contact your administrator.                                                                                                                                                                                                                                                            |
| "Failed to fetch available models." / "No models loaded"              | Click the refresh icon next to the model selector (shown for discovery-enabled providers), or the "Retry" button in the warning banner. If the provider itself is down, ask your administrator.                                                                                                                                                                                                   |
| The "Translate" button cannot be clicked                              | The button is disabled while the source text is empty. Enter some text (up to 20,000 characters).                                                                                                                                                                                                                                                                                                 |
| The translation looks like it used old settings                       | Look for the "Unapplied setting changes" notice at the top of the translation pane, then click "Retranslate".                                                                                                                                                                                                                                                                                     |
| Questions go unanswered in Q&A                                        | Q&A only accepts questions about the current source text and translation. Translate first, then ask a question related to that translation.                                                                                                                                                                                                                                                       |
| History is not being saved                                            | Check that Private Mode is off (look for the "Private" badge). Also note that where the browser cannot store history, closing the tab discards it.                                                                                                                                                                                                                                                |
| "Listen" or "Paste" does not work                                     | Your browser must support the Web Speech API / Clipboard API and grant the required permissions. Try a supported browser. If "Listen" shows "No voice", install an on-device voice for the language in your OS (online voices such as "Google US English" are never used). If it shows "Failed", ask your administrator to check the text-to-speech service and `speech.tts` in `providers.json`. |
| "Voice" input is disabled or cannot access the microphone             | Voice input requires `speech.stt` in `providers.json`, a browser supporting `getUserMedia`, `AudioContext`, and WebSocket, and microphone permission (HTTPS or localhost is normally required). Behind a reverse proxy, confirm that WebSocket upgrades are forwarded. If transcription fails, check the speech-to-text service and the browser console.                                          |
| Glossary terms or rules are not reflected in the translation          | Check that "Apply personalization & glossaries" is on, that the profile holding the term or rule is active, and that its source language, target language, and tone scope match the translation settings. A term is used only when it appears in the source text (with matching case when "Case sensitive" is on).                                                                                |
| A document fails to load                                              | Check the supported formats (`.md` / `.markdown` / `.txt` / `.docx` / `.pdf` / `.srt` / `.vtt` / `.pptx` / `.xlsx` / `.html` / `.htm` / `.po` / `.xliff` / `.xlf`) and the maximum size (10 MB).                                                                                                                                                                                                  |
| The model name under the result did not change after switching models | The label shows the model that generated the displayed result; a change made mid-generation does not apply. Translate again to use the new model.                                                                                                                                                                                                                                                 |
| The "Image" button is disabled, or pasting an image does nothing      | Select a vision-capable model (one with a "Vision" badge). The selected model must list `image` in its `input` modalities or report image support in discovery metadata.                                                                                                                                                                                                                          |
| An image cannot be transcribed                                        | Use a JPEG, PNG, WebP, or GIF image up to 10 MB. An image without readable text produces no transcription; try a clearer image or enter the text manually.                                                                                                                                                                                                                                        |

---

## 13. Notices and Disclaimer

The full text is available from "Disclaimer" in the footer. The key points are:

![Disclaimer dialog](assets/manual-en/08-disclaimer.png)

_Figure 21: Disclaimer and Usage Notice._

- Translations, Q&A responses, document outputs, formatted Markdown, and all other results are generated by AI and come with no warranty of accuracy, completeness, or fitness for any purpose. Mistranslations and factually incorrect statements (hallucinations) may be included. For legal, contractual, medical, financial, safety-critical, or other consequential decisions, review and verify the content yourself.
- Text, files, and questions you submit are sent to the LLM provider configured on the server for processing. Before submitting personal, confidential, proprietary, or otherwise restricted information, check your organization's policies and the configured provider's data-handling practices, and exercise your own judgment.
- By default, translation and Q&A history is stored in your browser. On shared devices, consider clearing your history after use or enabling Private Mode.
- Features, specifications, and available models may change without prior notice.

---

## Appendix: Limits and Supported Formats

| Item                            | Limit / specification                                                                                                                                                                                                                                |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text translation source         | Up to 20,000 characters per request                                                                                                                                                                                                                  |
| Source languages                | Auto Detect, Japanese, English, Chinese (Simplified / Traditional), Korean, French, German, Spanish                                                                                                                                                  |
| Target languages                | The above languages except Auto Detect                                                                                                                                                                                                               |
| Tones                           | Standard, Casual, Polite, Business, Concise, Native, plus a free-form additional instruction (up to 1,000 characters)                                                                                                                                |
| Auto-translate                  | Runs about 0.7 seconds after typing pauses (not while an IME composition is in progress)                                                                                                                                                             |
| Q&A questions                   | Up to 1,000 characters; recent conversation context is referenced                                                                                                                                                                                    |
| Markdown formatting instruction | Up to 1,000 characters                                                                                                                                                                                                                               |
| Documents                       | `.md` / `.markdown` / `.txt` / `.docx` / `.pdf` / `.srt` / `.vtt` / `.pptx` / `.xlsx` / `.html` / `.htm` / `.po` / `.xliff` / `.xlf`, up to 10 MB                                                                                                    |
| Image input (transcription)     | JPEG / PNG / WebP / GIF, up to 10 MB; downscaled to a 1568px longest edge before sending; requires a vision-capable model                                                                                                                            |
| Voice input (speech-to-text)    | Browser streams 16 kHz PCM16 over WebSocket with utterance detection and partial results, up to 30 minutes per session; fallback records up to 120 seconds / 16 MB (WebM/Opus, Ogg, MP3, MP4, WAV, or FLAC); requires `speech.stt`                   |
| Read-aloud (text-to-speech)     | Uses `speech.tts` with the chosen voice when configured (split at sentences into parts of up to 300 characters, the next requested while one plays; with `streaming`, PCM plays as it arrives through Web Audio); otherwise on-device browser voices |
| Personalization rules           | Rule text up to 200 characters; up to 200 rules stored; up to 20 used per translation or answer                                                                                                                                                      |
| Glossary                        | Source and target terms up to 120 characters each, notes up to 200 characters; up to 2,000 terms stored; up to 50 used per translation or answer                                                                                                     |
| Profiles                        | Up to 50; names up to 80 characters                                                                                                                                                                                                                  |
| Settings JSON import            | Up to 2 MB                                                                                                                                                                                                                                           |
| Storage                         | History, settings, rules, glossary terms, and profiles are stored in your browser; nothing is saved in Private Mode                                                                                                                                  |

That concludes the basic operations. For server deployment and detailed provider configuration, see the [deployment guide](deployment.md) and the [provider configuration reference](providers.md).
