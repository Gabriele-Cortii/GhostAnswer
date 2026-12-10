# Security

## API keys

- The API key is entered on the extension's Options page and saved only in Chrome's local storage: it is never part of the extension files or of the repository.
- If you published a key by mistake (commit, issue, screenshot), **revoke it immediately** in your provider's dashboard and create a new one. Removing it from the Git history is not enough: anyone who already copied it can keep using it.
- Never hard-code a key in the extension files: an extension's files can be read by anyone who installs it.

## Reporting a vulnerability

Don't open a public issue. Use GitHub's **Security → Report a vulnerability** feature (private report) and include:

- extension and Chrome version;
- a description of the problem and the steps to reproduce it;
- the possible impact.

You will get a reply as soon as possible.
