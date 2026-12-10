# Security

## API keys

- The Gemini key goes only in `extension/config.js`, which is excluded by `.gitignore`.
- If you published a key by mistake (commit, issue, screenshot), **delete it immediately** at https://aistudio.google.com/apikey and create a new one. Removing it from the Git history is not enough: anyone who already copied it can keep using it.
- Anyone distributing the extension with a key inside should know that an extension's files can be read by anyone who installs it.

## Reporting a vulnerability

Don't open a public issue. Use GitHub's **Security → Report a vulnerability** feature (private report) and include:

- extension and Chrome version;
- a description of the problem and the steps to reproduce it;
- the possible impact.

You will get a reply as soon as possible.
