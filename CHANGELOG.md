# Changelog

Tutte le modifiche rilevanti del progetto. Il formato segue [Keep a Changelog](https://keepachangelog.com/it-IT/1.1.0/) e il versionamento [SemVer](https://semver.org/lang/it/).

## [1.14.0] — 2026-12-10
### Aggiunto
- Prima versione open source: README, licenza MIT, guida per contribuire, modelli per le segnalazioni.
- `config.example.js`: la chiave API sta in `config.js`, escluso da `.gitignore`.
- In caso di errore 503 il modello sovraccarico va in pausa per 60 s e si passa subito a un modello alternativo.
- Il service worker resta attivo finché c'è una richiesta in corso (prima Chrome poteva chiuderlo dopo 30 s).
- Tempo massimo di attesa proporzionato all'effort (15–60 s).
### Modificato
- L'estensione si avvia anche senza `config.js` e il popup segnala che manca la chiave.

## [1.13.0]
### Aggiunto
- Selettore **Effort** nel popup: ⚡ Istantaneo (Flash-Lite), Veloce, Bilanciato, Preciso.
- "Riscaldamento" della connessione al primo clic su una domanda, per un doppio clic più rapido.

## [1.12.0]
### Aggiunto
- Risposte in **streaming**: ogni risposta viene inserita appena Gemini la scrive.
- Doppi clic in parallelo (fino a 3 per scheda, 4 in tutto).
- Immagini scaricate in parallelo e tenute in memoria.
### Modificato
- Menu a tendina compilati senza pause fisse; prompt più compatti.

## [1.11.0]
### Rimosso
- Pre-caricamento delle risposte all'apertura del modulo.
### Modificato
- In caso di sovraccarico: stop totale, coda svuotata e ripartenza da zero anche nella pagina.

## [1.10.0]
### Modificato
- In caso di sovraccarico l'estensione si ferma subito invece di insistere con nuovi tentativi.

## [1.9.0]
### Aggiunto
- Barra di avanzamento nel popup, con pulsante **Annulla**.
- Coda delle richieste: niente più richieste duplicate o accodate senza limite.
### Modificato
- Ragionamento predefinito: medio.

## [1.8.0]
### Aggiunto
- Pre-caricamento delle risposte (poi rimosso in 1.11.0).
### Modificato
- Livello di ragionamento configurabile; risposte senza motivazioni per ridurre i tempi.

## [1.7.0]
### Aggiunto
- Nuovi tentativi e modelli di riserva in caso di errore 503.
- Esito dell'ultimo doppio clic visibile nel popup.
### Corretto
- Lo script non ripartiva nelle schede già aperte dopo un aggiornamento dell'estensione.

## [1.6.0] e precedenti
- Nome definitivo **GhostAnswer** (in origine "Gemini Form Filler").
- Chiave API nel codice invece che nelle impostazioni.
- Nessun elemento visibile sulla pagina.
- Le risposte già date vengono ricontrollate e sovrascritte se sbagliate.
- Doppio clic su una domanda; supporto a tutti i tipi di domanda di Google Moduli; immagini nelle domande.

## [1.0.0]
- Prima versione: compilazione di Google Moduli e form HTML con l'API di Gemini.

[1.14.0]: https://github.com/Gabriele-Cortii/GhostAnswer/releases/tag/v1.14.0
