<p align="center">
  <img src="extension/icons/icon128.png" width="96" alt="GhostAnswer">
</p>

<h1 align="center">GhostAnswer</h1>

<p align="center">
  <b>L'agente invisibile che risponde per te.</b><br>
  Estensione per Chrome che compila Google Moduli e form web usando l'API di Gemini.
</p>

<p align="center">
  <img alt="Licenza MIT" src="https://img.shields.io/badge/licenza-MIT-blue">
  <img alt="Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4">
  <img alt="Gemini API" src="https://img.shields.io/badge/API-Gemini-8E75B2">
</p>

> **English summary** — GhostAnswer is a Manifest V3 Chrome extension that answers Google Forms (and regular HTML forms) with the Gemini API. Double-click a question to answer just that one, or use "Fill the whole form" from the popup. Answers stream in as Gemini writes them, nothing is drawn on the page, and wrong existing answers are overwritten. You bring your own Gemini API key. The UI is in Italian.

---

## Funzionalità

- **Doppio clic su una domanda** → risponde solo a quella.
- **"Compila tutto il modulo"** dal popup (o <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd>) → risponde a tutta la pagina.
- **Risposte in streaming**: ogni risposta viene inserita appena Gemini la scrive, senza aspettare le altre.
- **Nessun elemento sulla pagina**: niente pulsanti, riquadri o avvisi. Stato e avanzamento si vedono solo nel popup.
- **Sovrascrive le risposte sbagliate**: le domande già compilate vengono ricontrollate e corrette se serve.
- **Effort regolabile dal popup**: ⚡ Istantaneo, Veloce, Bilanciato, Preciso.
- **Immagini nelle domande** inviate a Gemini (anche quelle in un blocco immagine sopra la domanda).
- **Resistente al sovraccarico**: se un modello è saturo passa subito a un altro; se Gemini non risponde ferma tutto e riparte da zero.
- Funziona anche sui **form HTML** di altri siti. Password, carte di pagamento, IBAN e codici OTP vengono sempre ignorati.
- **Non invia mai il modulo**: il pulsante "Invia" lo premi tu.

## Tipi di domanda supportati (Google Moduli)

| Tipo | Supporto |
|---|---|
| Risposta breve (testo, email, numero, URL) | ✅ |
| Paragrafo | ✅ |
| Scelta multipla (anche con "Altro") | ✅ |
| Caselle di controllo (anche con "Altro") | ✅ |
| Menu a tendina | ✅ |
| Scala lineare e Valutazione (stelle, cuori…) | ✅ |
| Griglia a scelta multipla / con caselle | ✅ (una risposta per riga) |
| Data (con o senza anno), Data e ora, Ora, Durata | ✅ |
| Caricamento file | ❌ (va fatto a mano) |

## Installazione

Ti serve una chiave API di Gemini, gratuita: la crei su **https://aistudio.google.com/apikey** con un normale account Google, senza carta di credito.

```bash
git clone https://github.com/Gabriele-Cortii/GhostAnswer.git
cd GhostAnswer/extension
cp config.example.js config.js     # su Windows: copy config.example.js config.js
```

1. Apri `extension/config.js` e incolla la chiave al posto di `INCOLLA_QUI_LA_TUA_CHIAVE`.
2. In Chrome vai su `chrome://extensions` e attiva **Modalità sviluppatore**.
3. Clicca **Carica estensione non pacchettizzata** e scegli la cartella **`extension`**.
4. Fissa l'icona di GhostAnswer nella barra (icona del puzzle → puntina).

> `config.js` è escluso da `.gitignore`: la tua chiave non finirà mai nella repository.

## Uso

| Azione | Cosa succede |
|---|---|
| Doppio clic sul **testo** di una domanda | Risponde solo a quella domanda |
| Popup → **Compila tutto il modulo** | Risponde a tutte le domande della pagina |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Come "Compila tutto" (modificabile da `chrome://extensions/shortcuts`) |
| Popup → **Annulla** | Interrompe la richiesta in corso |

Nei campi di testo il doppio clic resta quello normale (selezione di una parola). Nei moduli su più sezioni ripeti l'operazione su ogni sezione.

### Effort

| Livello | Modello | Quando usarlo |
|---|---|---|
| ⚡ Istantaneo | Flash-Lite, ragionamento minimo | Doppio clic, domande semplici, dati personali |
| Veloce | Flash, ragionamento basso | La maggior parte dei moduli |
| Bilanciato | Flash, ragionamento medio | Quiz con domande più difficili (predefinito) |
| Preciso | Flash, ragionamento alto | Quiz difficili; il più lento |

### Opzioni

Dalla pagina Opzioni puoi impostare il modello (con elenco dei modelli disponibili per la tua chiave), la temperatura, le **informazioni su di te** usate per i campi personali (se mancano, il campo resta vuoto: i dati non vengono inventati), istruzioni aggiuntive e il doppio clic.

## Come funziona

```
pagina del modulo (content.js)                 service worker (background.js)              Gemini API
─────────────────────────────                  ──────────────────────────────              ──────────
legge le domande dal DOM  ──GFF_ASK──────────▶  coda (3 per scheda, 4 in tutto)
                                               streamGenerateContent (SSE)  ─────────────▶
inserisce ogni risposta   ◀──GFF_PARTIAL──────  parser incrementale del JSON  ◀── risposte
avanzamento ──GFF_PROGRESS──▶ chrome.storage.session ──▶ popup (barra di avanzamento)
```

- **content.js** riconosce i tipi di domanda di Google Moduli (ruoli ARIA: `listitem`, `radio`, `checkbox`, `listbox`…) e dei form HTML, e compila i campi simulando input reali.
- **background.js** è l'unico punto che usa la chiave. Usa `responseSchema` per avere JSON strutturato e lo streaming per inoltrare ogni risposta appena è completa.
- **Sovraccarico**: un 503 da Google mette il modello "in pausa" per 60 s e passa subito a un modello alternativo. Se Gemini non risponde entro un tempo che dipende dall'effort (15–60 s), oppure se tutti i modelli sono saturi, tutte le richieste vengono interrotte, la coda si svuota e la richiesta successiva riparte da zero.

## Struttura della repository

```
extension/            ← la cartella da caricare in Chrome
  manifest.json       configurazione (Manifest V3)
  config.example.js   modello per config.js (la chiave API)
  background.js       chiamate a Gemini, coda, streaming, gestione errori
  content.js          lettura delle domande e compilazione dei campi
  popup.html/js       pannello dell'estensione (Compila tutto, Effort, avanzamento)
  options.html/js     impostazioni
  ui.css              stile di popup e opzioni
  icons/              icone
tools/
  crea-modulo-di-prova.gs   script Google Apps Script che crea un modulo di prova con tutti i tipi di domanda
```

## Provare l'estensione

`tools/crea-modulo-di-prova.gs` crea nel tuo Google Drive un quiz con un esempio di ogni tipo di domanda:

1. Vai su https://script.google.com → **Nuovo progetto**, incolla lo script e salva.
2. Esegui la funzione `creaModuloDiProva` e autorizza l'accesso.
3. Nel **Log di esecuzione** trovi il link per compilare il modulo.

## Privacy e sicurezza

- Il testo delle domande, le risposte già presenti, le immagini delle domande e le informazioni del profilo vengono inviati a Google tramite l'API Gemini. Si applicano i [termini dell'API Gemini](https://ai.google.dev/gemini-api/terms).
- La chiave è usata solo dal service worker dell'estensione e non viene mai passata alla pagina.
- **Non pubblicare mai `config.js`.** Se distribuisci l'estensione con una chiave dentro, chiunque abbia i file può leggerla: usa una chiave dedicata, sul piano gratuito, e cancellala da AI Studio se sospetti un abuso.
- Per segnalare un problema di sicurezza leggi [SECURITY.md](SECURITY.md).

## Uso responsabile

GhostAnswer è uno strumento di automazione: controlla sempre le risposte prima di inviare un modulo. Non usarlo dove l'aiuto di un'AI non è consentito (esami, verifiche, concorsi, quiz valutati) o in violazione dei termini del sito che stai usando. La responsabilità dell'uso è di chi lo usa.

## Limitazioni note

- Google cambia periodicamente la struttura di Google Moduli: se un tipo di domanda smette di essere riconosciuto, il punto da aggiornare è `extractGItem()` in `content.js`.
- Le domande con caricamento di file non vengono compilate.
- Sul piano gratuito dell'API ci sono limiti di richieste al minuto e al giorno.

## Contribuire

Le pull request sono benvenute: leggi [CONTRIBUTING.md](CONTRIBUTING.md). Le modifiche sono elencate in [CHANGELOG.md](CHANGELOG.md).

## Licenza

[MIT](LICENSE) © 2026 Gabriele Corti.

Google, Google Moduli (Google Forms), Chrome e Gemini sono marchi di Google LLC. Questo progetto è indipendente e non è affiliato né approvato da Google.
