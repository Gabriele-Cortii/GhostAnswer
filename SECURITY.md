# Sicurezza

## Chiavi API

- La chiave di Gemini va solo in `extension/config.js`, che è escluso da `.gitignore`.
- Se hai pubblicato per errore una chiave (commit, issue, screenshot), **cancellala subito** da https://aistudio.google.com/apikey e creane una nuova. Rimuoverla dalla cronologia di Git non basta: chi l'ha già copiata può continuare a usarla.
- Chi distribuisce l'estensione con una chiave dentro deve sapere che i file di un'estensione sono leggibili da chiunque la installi.

## Segnalare una vulnerabilità

Non aprire una issue pubblica. Usa la funzione **Security → Report a vulnerability** di GitHub (segnalazione privata) indicando:

- versione dell'estensione e di Chrome;
- descrizione del problema e passaggi per riprodurlo;
- impatto possibile.

Riceverai una risposta il prima possibile.
