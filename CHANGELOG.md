# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versioning follows [SemVer](https://semver.org/).

## [Unreleased]

## [1.16.0] — 2026-12-10
### Added
- **Any AI provider**: Google Gemini, OpenAI, Anthropic Claude, OpenRouter, Groq, Mistral AI, xAI Grok and DeepSeek.
- The API key is entered on the **Options page**, which opens by itself after installation. The provider is recognised from the shape of the key (or chosen by hand) and the key is checked on save.
- Models, effort levels and options adapt to the provider: recommended and ⚡ Instant model per provider, effort translated into each API's own setting, levels that make no difference hidden, temperature hidden for Claude.
- If a model rejects an optional setting (temperature, reasoning effort, JSON schema, images), the request is repeated without it and the model is remembered.
### Changed
- The key is no longer read from `config.js`: `config.example.js` was removed. Users updating from an older version are taken to the Options page to paste their key once.
- Question images are sent only in PNG, JPEG, WebP or GIF, the formats every provider accepts.

## [1.15.1] — 2026-12-10
### Fixed
- A request blocked by Gemini's safety filters was reported as "overloaded" and stopped the requests of every tab; it is now reported as blocked.
- If Gemini's JSON was cut off, every answer was lost: the answers already received are now kept and filled in.
- The last streamed line was lost when the stream didn't end with a newline.
- When a request failed halfway, the questions already answered after the first unanswered one were not filled in.
- A question image that never loaded blocked the whole request, and "Cancel" didn't stop it. Images now time out after 8 s, and images larger than 6 MB or in SVG format are not downloaded.
- A page could cancel the requests of another tab.
- Long requests (Precise effort) could be shown as "lost" in the popup after 90 s, and the page gave up after 120 s even while answers were still arriving.
- Paragraph answers lost their line breaks.
- A non-text answer from Gemini (e.g. a number) could stop the filling.
- "Load available models" stayed on "Loading…" if the request failed.
### Changed
- The popup and the options no longer load `config.js`: the key stays in the service worker only.
- On overload, only the tabs that used GhostAnswer are reset (not every open tab).
- More sensitive fields are always skipped (one-time codes, security codes, social security numbers, password fields detected by label).
- Requires Chrome 116 or later.

## [1.15.0] — 2026-12-10
### Changed
- Interface, messages, documentation and code comments are now in English.
- The prompt and the JSON exchanged with Gemini use English field names and question types. Open answers are still written in the language of the form.
- The test form script is now `tools/create-test-form.gs` (function `createTestForm`), with questions in English.
- The `config.js` placeholder is now `PASTE_YOUR_KEY_HERE` (the old Italian placeholder is still recognised as "no key").

## [1.14.0] — 2026-12-10
### Added
- First open source release: README, MIT license, contributing guide, issue templates.
- `config.example.js`: the API key lives in `config.js`, excluded by `.gitignore`.
- On a 503 error the overloaded model is paused for 60 s and an alternative model is used immediately.
- The service worker stays alive while a request is in progress (previously Chrome could shut it down after 30 s).
- Maximum wait time proportional to the effort (15–60 s).
### Changed
- The extension starts even without `config.js` and the popup reports that the key is missing.

## [1.13.0]
### Added
- **Effort** selector in the popup: ⚡ Instant (Flash-Lite), Fast, Balanced, Precise.
- Connection "warm-up" on the first click on a question, for a faster double-click.

## [1.12.0]
### Added
- **Streaming** answers: each answer is filled in as soon as Gemini writes it.
- Parallel double-clicks (up to 3 per tab, 4 in total).
- Images downloaded in parallel and kept in memory.
### Changed
- Dropdowns filled in without fixed pauses; more compact prompts.

## [1.11.0]
### Removed
- Pre-loading of answers when the form is opened.
### Changed
- On overload: full stop, queue emptied and a fresh start on the page too.

## [1.10.0]
### Changed
- On overload the extension stops immediately instead of insisting with new attempts.

## [1.9.0]
### Added
- Progress bar in the popup, with a **Cancel** button.
- Request queue: no more duplicate requests or unbounded queuing.
### Changed
- Default reasoning: medium.

## [1.8.0]
### Added
- Pre-loading of answers (later removed in 1.11.0).
### Changed
- Configurable reasoning level; answers without explanations to reduce response times.

## [1.7.0]
### Added
- Retries and fallback models on 503 errors.
- Outcome of the last double-click shown in the popup.
### Fixed
- The script didn't restart in already open tabs after an extension update.

## [1.6.0] and earlier
- Final name **GhostAnswer** (originally "Gemini Form Filler").
- API key in the code instead of the settings.
- No visible elements on the page.
- Answers already given are checked again and overwritten if wrong.
- Double-click on a question; support for every Google Forms question type; images in questions.

## [1.0.0]
- First version: filling in Google Forms and HTML forms with the Gemini API.

[Unreleased]: https://github.com/Gabriele-Cortii/GhostAnswer/compare/v1.16.0...HEAD
[1.16.0]: https://github.com/Gabriele-Cortii/GhostAnswer/compare/v1.15.1...v1.16.0
[1.15.1]: https://github.com/Gabriele-Cortii/GhostAnswer/compare/v1.15.0...v1.15.1
[1.15.0]: https://github.com/Gabriele-Cortii/GhostAnswer/compare/v1.14.0...v1.15.0
[1.14.0]: https://github.com/Gabriele-Cortii/GhostAnswer/releases/tag/v1.14.0
