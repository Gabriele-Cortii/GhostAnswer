# Contribuire a GhostAnswer

Grazie per l'interesse! Segnalazioni, idee e pull request sono benvenute.

## Prima di iniziare

- **Non includere mai una chiave API** in commit, issue, screenshot o log. `extension/config.js` è già escluso da `.gitignore`: controlla con `git status` prima di ogni commit.
- Per bug e proposte apri prima una issue, così possiamo discutere l'approccio.

## Ambiente di sviluppo

Non serve nessun passaggio di build: l'estensione è JavaScript puro.

1. `cp extension/config.example.js extension/config.js` e inserisci la tua chiave.
2. Carica la cartella `extension/` da `chrome://extensions` (Modalità sviluppatore → Carica estensione non pacchettizzata).
3. Dopo ogni modifica premi ↻ sulla scheda dell'estensione e ricarica la pagina del modulo.

Dove guardare i log:
- **Pagina del modulo**: F12 → Console (messaggi `[GhostAnswer]`).
- **Service worker**: `chrome://extensions` → GhostAnswer → "service worker".

## Linee guida

- **Niente sulla pagina**: l'estensione non deve aggiungere elementi, stili o testi visibili al modulo. Stato ed errori vanno nel popup o nella console.
- **Testi dell'interfaccia in italiano**, brevi e chiari.
- **Niente dipendenze esterne** se non strettamente necessarie.
- Codice leggibile, con commenti dove la logica non è ovvia (in particolare per il DOM di Google Moduli).
- Se cambi il comportamento, aggiorna il `README.md` e aggiungi una voce in `CHANGELOG.md`.

## Prima di aprire una pull request

Prova almeno questi casi sul modulo creato da `tools/crea-modulo-di-prova.gs`:

- [ ] Doppio clic su una domanda di ogni tipo
- [ ] "Compila tutto il modulo" su ogni sezione
- [ ] Risposte sbagliate già presenti vengono sovrascritte
- [ ] Il doppio clic dentro un campo di testo seleziona la parola (non risponde)
- [ ] Il popup mostra avanzamento, esito ed eventuali errori
- [ ] Nessun elemento aggiunto alla pagina

## Segnalare un bug

Usa il modello "Segnalazione bug" e indica: versione dell'estensione, versione di Chrome, effort selezionato, tipo di domanda e il messaggio esatto mostrato nel popup.
