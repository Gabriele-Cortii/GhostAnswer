# Contributing to GhostAnswer

Thanks for your interest! Bug reports, ideas and pull requests are welcome.

## Before you start

- **Never include an API key** in commits, issues, screenshots or logs. `extension/config.js` is already excluded by `.gitignore`: check with `git status` before every commit.
- For bugs and proposals, open an issue first so we can discuss the approach.

## Development setup

No build step is needed: the extension is plain JavaScript.

1. `cp extension/config.example.js extension/config.js` and add your key.
2. Load the `extension/` folder from `chrome://extensions` (Developer mode → Load unpacked).
3. After every change press ↻ on the extension card and reload the form page.

Where to find the logs:
- **Form page**: F12 → Console (`[GhostAnswer]` messages).
- **Service worker**: `chrome://extensions` → GhostAnswer → "service worker".

## Guidelines

- **Nothing on the page**: the extension must not add visible elements, styles or text to the form. Status and errors go to the popup or the console.
- **Interface text in English**, short and clear.
- **Keep Google Forms detection multilingual**: the patterns in `content.js` that match page text (grid cells, date/time fields, file upload) must keep working with forms in any interface language.
- **No external dependencies** unless strictly necessary.
- Readable code, with comments where the logic isn't obvious (especially for the Google Forms DOM).
- If you change the behaviour, update `README.md` and add an entry to `CHANGELOG.md`.

## Before opening a pull request

Test at least these cases on the form created by `tools/create-test-form.gs`:

- [ ] Double-click on a question of each type
- [ ] "Fill the whole form" on each section
- [ ] Wrong answers already present are overwritten
- [ ] Double-click inside a text field selects the word (doesn't answer)
- [ ] The popup shows progress, outcome and any errors
- [ ] No elements added to the page

## Reporting a bug

Use the "Bug report" template and include: extension version, Chrome version, selected effort, question type and the exact message shown in the popup.
