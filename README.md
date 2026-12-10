<p align="center">
  <img src="extension/icons/icon128.png" width="96" alt="GhostAnswer">
</p>

<h1 align="center">GhostAnswer</h1>

<p align="center">
  <b>The invisible agent that answers for you.</b><br>
  A Chrome extension that fills in Google Forms and web forms with the AI of your choice:<br>Gemini, OpenAI, Claude, OpenRouter, Groq, Mistral, Grok or DeepSeek.
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4">
  <img alt="Multi-provider AI" src="https://img.shields.io/badge/AI-multi--provider-8E75B2">
</p>

---

## Features

- **Works with your own API key from 8 providers**: paste the key in the options and GhostAnswer recognises the provider, then adapts models and effort to it.
- **Double-click a question** → answers only that one.
- **"Fill the whole form"** from the popup (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>) → answers the whole page.
- **Streaming answers**: each answer is filled in as soon as the AI writes it, without waiting for the others.
- **Nothing on the page**: no buttons, boxes or notices. Status and progress are shown only in the popup.
- **Overwrites wrong answers**: questions that are already filled in are checked again and corrected if needed.
- **Adjustable effort from the popup**: ⚡ Instant, Fast, Balanced, Precise.
- **Images in questions** are sent to the AI (including those in an image block above the question). Models that can't read images get the text only.
- **Resilient to overload**: if a model is saturated it switches to another one at once; if the AI doesn't respond it stops everything and starts again from scratch.
- Also works on **HTML forms** on other sites. Passwords, payment cards, IBANs and OTP codes are always skipped.
- **Never submits the form**: you press the "Submit" button yourself.

## Supported question types (Google Forms)

| Type | Support |
|---|---|
| Short answer (text, email, number, URL) | ✅ |
| Paragraph | ✅ |
| Multiple choice (including "Other") | ✅ |
| Checkboxes (including "Other") | ✅ |
| Dropdown | ✅ |
| Linear scale and Rating (stars, hearts…) | ✅ |
| Multiple choice grid / Checkbox grid | ✅ (one answer per row) |
| Date (with or without year), Date and time, Time, Duration | ✅ |
| File upload | ❌ (must be done by hand) |

Forms can be in any language: open answers are written in the language of the form.

## Installation

You need Chrome 116 or later and an API key from one of the supported providers.

```bash
git clone https://github.com/Gabriele-Cortii/GhostAnswer.git
```

1. In Chrome go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the **`extension`** folder (not the repository root).
3. The Options page opens by itself: paste your API key and press **Save**. GhostAnswer recognises the provider and checks that the key works.
4. Pin the GhostAnswer icon to the toolbar (puzzle icon → pin).

### Supported providers

| Provider | Where to get the key | Key looks like | Recommended model | ⚡ Instant |
|---|---|---|---|---|
| Google Gemini (free tier) | https://aistudio.google.com/apikey | `AIza…` | `gemini-flash-latest` | `gemini-flash-lite-latest` |
| OpenAI | https://platform.openai.com/api-keys | `sk-proj-…` | `gpt-5-mini` | `gpt-5-nano` |
| Anthropic Claude | https://console.anthropic.com/settings/keys | `sk-ant-…` | `claude-opus-5-5` | `claude-haiku-5-5` |
| OpenRouter | https://openrouter.ai/keys | `sk-or-…` | `openrouter/auto` | `openrouter/auto` |
| Groq | https://console.groq.com/keys | `gsk_…` | `openai/gpt-oss-120b` | `openai/gpt-oss-20b` |
| Mistral AI | https://console.mistral.ai/api-keys | 32 letters and digits | `mistral-medium-latest` | `mistral-small-latest` |
| xAI Grok | https://console.x.ai | `xai-…` | `grok-4` | `grok-3-mini` |
| DeepSeek | https://platform.deepseek.com/api_keys | `sk-` + 32 characters | `deepseek-chat` | — |

If a key isn't recognised (or is recognised wrongly), pick the provider by hand in the **Provider** menu. Any model of the provider can be chosen in the options ("Load available models").

## Usage

| Action | What happens |
|---|---|
| Double-click the **text** of a question | Answers only that question |
| Popup → **Fill the whole form** | Answers every question on the page |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Same as "Fill the whole form" (can be changed at `chrome://extensions/shortcuts`) |
| Popup → **Cancel** | Stops the request in progress |

In text fields double-click keeps its normal behaviour (selecting a word). In forms with several sections, repeat the operation on each section.

### Effort

| Level | Model | When to use it |
|---|---|---|
| ⚡ Instant | the provider's fast model, minimal reasoning | Double-click, simple questions, personal details |
| Fast | your model, low reasoning | Most forms |
| Balanced | your model, medium reasoning | Quizzes with harder questions (default) |
| Precise | your model, high reasoning | Hard quizzes; the slowest |

Effort is translated into each provider's own setting (Gemini `thinkingLevel`, OpenAI/Groq/Grok `reasoning_effort`, OpenRouter `reasoning.effort`, Claude `output_config.effort`). Mistral and DeepSeek have no such setting: there **Precise** switches to their reasoning model (`magistral-medium-latest`, `deepseek-reasoner`), and the popup shows only the levels that make a difference.

### Options

On the Options page you can set the API key and provider, the model (with a list of the models available for your key), the temperature (not for Claude, whose API doesn't accept it), **information about you** used for personal fields (if something is missing, the field stays empty: data is never made up), additional instructions and double-click.

## How it works

```
form page (content.js)                         service worker (background.js)              AI provider
──────────────────────                         ──────────────────────────────              ───────────
reads questions from the DOM  ──GFF_ASK──────▶ queue (3 per tab, 4 in total)
                                               provider adapter, streaming (SSE) ────────▶
fills in each answer          ◀──GFF_PARTIAL── incremental JSON parser      ◀── answers
progress ──GFF_PROGRESS──▶ chrome.storage.session ──▶ popup (progress bar)
```

- **content.js** recognises Google Forms question types (ARIA roles: `listitem`, `radio`, `checkbox`, `listbox`…) and HTML forms, and fills in the fields by simulating real input. It recognises Google Forms pages in several interface languages.
- **providers.js** describes each provider: how to recognise its keys, recommended and fast models, which effort levels it supports.
- **background.js** is the only place that calls the AI. It has three adapters (Gemini, the OpenAI-compatible API used by OpenAI/OpenRouter/Groq/Mistral/Grok/DeepSeek, and Claude), asks for structured JSON where the provider supports it, and streams so each answer is forwarded as soon as it is complete. If a model rejects an optional setting (temperature, reasoning effort, JSON schema, images), the request is repeated without it and the model is remembered.
- **Overload**: a 5xx from the provider "pauses" the model for 60 s and switches immediately to an alternative model. If the AI doesn't respond within a time that depends on the effort (15–60 s), or if all models are saturated, every request is stopped, the queue is emptied and the next request starts from scratch.

## Repository layout

```
extension/            ← the folder to load in Chrome
  manifest.json       configuration (Manifest V3)
  providers.js        supported providers, key recognition, models and effort per provider
  background.js       AI calls (one adapter per API), queue, streaming, error handling
  content.js          reading the questions and filling in the fields
  popup.html/js       extension panel (Fill the whole form, Effort, progress)
  options.html/js     settings
  ui.css              popup and options styles
  icons/              icons
tools/
  create-test-form.gs   Google Apps Script that creates a test form with every question type
```

## Trying the extension

`tools/create-test-form.gs` creates a quiz in your Google Drive with one example of each question type:

1. Go to https://script.google.com → **New project**, paste the script and save.
2. Run the `createTestForm` function and authorize access.
3. The **Execution log** contains the link to fill in the form.

## Privacy and security

- The text of the questions, the answers already present, the question images and your profile information are sent to the provider you chose, under its API terms.
- The key is saved in the extension's local storage (`chrome.storage.local`) on your computer: it is not synced, not included in the extension files and never passed to the page. Anyone with access to your Chrome profile can read it from the Options page.
- Use a dedicated key with a spending limit, and revoke it from the provider's dashboard if you suspect abuse.
- To report a security issue, read [SECURITY.md](SECURITY.md).

## Responsible use

GhostAnswer is an automation tool: always check the answers before submitting a form. Don't use it where AI help is not allowed (exams, tests, competitions, graded quizzes) or in violation of the terms of the site you are using. Users are responsible for how they use it.

## Known limitations

- Google periodically changes the structure of Google Forms: if a question type is no longer recognised, the place to update is `extractGItem()` in `content.js`.
- File upload questions are not filled in.
- Free tiers (e.g. Gemini's) have per-minute and per-day request limits; paid providers bill every request to your account.

## Contributing

Pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Gabriele Corti.

Google, Google Forms, Chrome and Gemini are trademarks of Google LLC; the other provider names are trademarks of their respective owners. This project is independent and is not affiliated with or endorsed by any of them.
