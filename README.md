<p align="center">
  <img src="extension/icons/icon128.png" width="96" alt="GhostAnswer">
</p>

<h1 align="center">GhostAnswer</h1>

<p align="center">
  <b>The invisible agent that answers for you.</b><br>
  A Chrome extension that fills in Google Forms and web forms using the Gemini API.
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4">
  <img alt="Gemini API" src="https://img.shields.io/badge/API-Gemini-8E75B2">
</p>

---

## Features

- **Double-click a question** → answers only that one.
- **"Fill the whole form"** from the popup (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>) → answers the whole page.
- **Streaming answers**: each answer is filled in as soon as Gemini writes it, without waiting for the others.
- **Nothing on the page**: no buttons, boxes or notices. Status and progress are shown only in the popup.
- **Overwrites wrong answers**: questions that are already filled in are checked again and corrected if needed.
- **Adjustable effort from the popup**: ⚡ Instant, Fast, Balanced, Precise.
- **Images in questions** are sent to Gemini (including those in an image block above the question).
- **Resilient to overload**: if a model is saturated it switches to another one at once; if Gemini doesn't respond it stops everything and starts again from scratch.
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

You need Chrome 116 or later and a Gemini API key, which is free: create it at **https://aistudio.google.com/apikey** with a regular Google account, no credit card required.

```bash
git clone https://github.com/Gabriele-Cortii/GhostAnswer.git
cd GhostAnswer/extension
cp config.example.js config.js     # on Windows: copy config.example.js config.js
```

1. Open `extension/config.js` and paste your key in place of `PASTE_YOUR_KEY_HERE`.
2. In Chrome go to `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the **`extension`** folder.
4. Pin the GhostAnswer icon to the toolbar (puzzle icon → pin).

> `config.js` is excluded by `.gitignore`: your key will never end up in the repository.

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
| ⚡ Instant | Flash-Lite, minimal reasoning | Double-click, simple questions, personal details |
| Fast | Flash, low reasoning | Most forms |
| Balanced | Flash, medium reasoning | Quizzes with harder questions (default) |
| Precise | Flash, high reasoning | Hard quizzes; the slowest |

### Options

On the Options page you can set the model (with a list of the models available for your key), the temperature, **information about you** used for personal fields (if something is missing, the field stays empty: data is never made up), additional instructions and double-click.

## How it works

```
form page (content.js)                         service worker (background.js)              Gemini API
──────────────────────                         ──────────────────────────────              ──────────
reads questions from the DOM  ──GFF_ASK──────▶ queue (3 per tab, 4 in total)
                                               streamGenerateContent (SSE)  ─────────────▶
fills in each answer          ◀──GFF_PARTIAL── incremental JSON parser      ◀── answers
progress ──GFF_PROGRESS──▶ chrome.storage.session ──▶ popup (progress bar)
```

- **content.js** recognises Google Forms question types (ARIA roles: `listitem`, `radio`, `checkbox`, `listbox`…) and HTML forms, and fills in the fields by simulating real input. It recognises Google Forms pages in several interface languages.
- **background.js** is the only place that uses the key. It uses `responseSchema` to get structured JSON and streaming to forward each answer as soon as it is complete.
- **Overload**: a 503 from Google "pauses" the model for 60 s and switches immediately to an alternative model. If Gemini doesn't respond within a time that depends on the effort (15–60 s), or if all models are saturated, every request is stopped, the queue is emptied and the next request starts from scratch.

## Repository layout

```
extension/            ← the folder to load in Chrome
  manifest.json       configuration (Manifest V3)
  config.example.js   template for config.js (the API key)
  background.js       Gemini calls, queue, streaming, error handling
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

- The text of the questions, the answers already present, the question images and your profile information are sent to Google through the Gemini API. The [Gemini API terms](https://ai.google.dev/gemini-api/terms) apply.
- The key is used only by the extension's service worker and is never passed to the page.
- **Never publish `config.js`.** If you distribute the extension with a key inside, anyone who has the files can read it: use a dedicated key on the free tier, and delete it from AI Studio if you suspect abuse.
- To report a security issue, read [SECURITY.md](SECURITY.md).

## Responsible use

GhostAnswer is an automation tool: always check the answers before submitting a form. Don't use it where AI help is not allowed (exams, tests, competitions, graded quizzes) or in violation of the terms of the site you are using. Users are responsible for how they use it.

## Known limitations

- Google periodically changes the structure of Google Forms: if a question type is no longer recognised, the place to update is `extractGItem()` in `content.js`.
- File upload questions are not filled in.
- The free tier of the API has per-minute and per-day request limits.

## Contributing

Pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Gabriele Corti.

Google, Google Forms, Chrome and Gemini are trademarks of Google LLC. This project is independent and is not affiliated with or endorsed by Google.
