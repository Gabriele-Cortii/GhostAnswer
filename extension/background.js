// Service worker: unico punto che parla con l'API di Gemini (la chiave non passa mai alla pagina).

// La chiave sta in config.js (escluso dalla repository). Se manca, l'estensione parte comunque
// e il popup segnala che non è configurata.
try { importScripts('config.js'); } catch { /* config.js assente */ }
function readKey() {
  try { if (self.GHOSTANSWER_API_KEY) return String(self.GHOSTANSWER_API_KEY).trim(); } catch { /* */ }
  try { return String(API_KEY).trim(); } catch { return ''; } // formato delle versioni precedenti
}
const GA_KEY = readKey();
const GA_HAS_KEY = !!GA_KEY && !GA_KEY.startsWith('INCOLLA');

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const DEFAULTS = {
  model: 'gemini-flash-latest',
  temperature: 0.2,
  profile: '',
  instructions: '',
  dblClick: true,
  // Effort: MINIMAL = Istantaneo (Flash-Lite), LOW = Veloce, MEDIUM = Bilanciato, HIGH = Preciso
  thinking: 'MEDIUM'
};

async function getSettings() {
  const s = await chrome.storage.local.get(DEFAULTS);
  s.apiKey = GA_HAS_KEY ? GA_KEY : '';
  return s;
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    risposte: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', description: "L'id della domanda, copiato esattamente." },
          risposta: { type: 'STRING', description: 'Risposta testuale, oppure il testo esatto dell\'opzione scelta.' },
          scelte: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Per scelta_multipla: i testi esatti delle opzioni da selezionare.'
          }
        },
        required: ['id', 'risposta']
      }
    }
  },
  required: ['risposte']
};

function buildSystemPrompt(s) {
  let txt =
    'Sei un assistente che compila moduli online per conto dell\'utente.\n' +
    'Regole:\n' +
    '- Rispondi a OGNI domanda ricevuta, usando lo stesso id.\n' +
    '- scelta_singola, menu_a_tendina, scala, griglia_scelta, si_no: "risposta" = testo ESATTO di UNA delle opzioni.\n' +
    '- scelta_multipla, griglia_caselle: metti in "scelte" i testi ESATTI di tutte le opzioni corrette (anche una sola).\n' +
    '- Se c\'è ha_opzione_altro e nessuna opzione è adatta, scrivi in "risposta" il testo libero da mettere in "Altro".\n' +
    '- scala: le opzioni sono numeri; il significato degli estremi è nel contesto.\n' +
    '- griglia_*: ogni riga è una domanda separata; il titolo indica la riga.\n' +
    '- data: AAAA-MM-GG; data_ora: AAAA-MM-GG HH:MM; ora: HH:MM (24 ore); durata: HH:MM:SS; numero: solo cifre.\n' +
    '- Se una domanda ha "immagini", guarda le immagini allegate con quei nomi (IMG1, IMG2…).\n' +
    '- Nei quiz scegli la risposta corretta. Rispondi in modo diretto, senza spiegazioni.\n' +
    '- Se c\'è "risposta_attuale", verificala: se è corretta ripetila identica; se è sbagliata o incompleta dai quella corretta (verrà sovrascritta).\n' +
    '- Per i dati personali già compilati dall\'utente (nome, email, telefono…) mantieni la risposta_attuale, salvo che contraddica il profilo.\n' +
    '- Per le domande aperte scrivi una risposta naturale e pertinente, nella lingua del modulo.\n' +
    '- Se la domanda chiede dati personali, usa SOLO le informazioni del profilo utente; se mancano, lascia "risposta" vuota.\n' +
    '- Non inventare dati personali (nomi, email, telefoni, indirizzi).';
  if (s.profile.trim()) txt += '\n\nProfilo dell\'utente:\n' + s.profile.trim();
  if (s.instructions.trim()) txt += '\n\nIstruzioni aggiuntive dell\'utente:\n' + s.instructions.trim();
  return txt;
}

function buildUserPrompt(form, questions) {
  return (
    `Modulo: ${form.title || '(senza titolo)'}\n` +
    (form.description ? `Descrizione: ${form.description}\n` : '') +
    `Pagina: ${form.url}\n\n` +
    'Domande (JSON):\n' +
    JSON.stringify(questions)
  );
}

function cleanModel(model) {
  return (model || DEFAULTS.model).trim().replace(/^models\//, '');
}

// Tempo massimo per ricevere i primi dati: dipende da quanto Gemini deve ragionare
const FIRST_BYTE_TIMEOUT_MS = 45000; // valore predefinito
const FIRST_BYTE_BY_EFFORT = { MINIMAL: 15000, LOW: 25000, MEDIUM: 40000, HIGH: 60000 };
const IDLE_TIMEOUT_MS = 30000;       // flusso fermo per 30 s = Gemini sovraccarico

function httpError(res, data, model) {
  const msg = data?.error?.message || res.statusText;
  let text = `Errore Gemini ${res.status}: ${msg}`;
  if (res.status === 400 && /api key/i.test(msg)) text = 'Chiave API non valida.';
  else if (res.status === 403) text = 'Accesso negato: controlla la chiave API e che l\'API Gemini sia abilitata.';
  else if (res.status === 404) text = `Modello "${cleanModel(model)}" non trovato.`;
  else if (res.status === 429) text = 'Limite di richieste raggiunto (429).';
  else if (res.status >= 500) text = `Gemini è sovraccarico in questo momento (${res.status}).`;
  return Object.assign(new Error(text), { status: res.status });
}

// Estrae dal JSON in arrivo ogni elemento di "risposte" appena è completo,
// così la pagina può inserirlo subito senza aspettare la fine.
class AnswerStreamParser {
  constructor(onAnswer) {
    this.onAnswer = onAnswer;
    this.buf = '';
    this.i = 0;
    this.depth = 0;
    this.inStr = false;
    this.esc = false;
    this.start = -1;
  }
  push(chunk) {
    this.buf += chunk;
    for (; this.i < this.buf.length; this.i++) {
      const c = this.buf[this.i];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === '\\') this.esc = true;
        else if (c === '"') this.inStr = false;
        continue;
      }
      if (c === '"') this.inStr = true;
      else if (c === '{' || c === '[') {
        this.depth++;
        if (c === '{' && this.depth === 3) this.start = this.i; // { "risposte": [ {  <- elemento
      } else if (c === '}' || c === ']') {
        if (c === '}' && this.depth === 3 && this.start >= 0) {
          try { this.onAnswer(JSON.parse(this.buf.slice(this.start, this.i + 1))); } catch { /* incompleto */ }
          this.start = -1;
        }
        this.depth--;
      }
    }
  }
}

async function callGemini(apiKey, model, body, ctl, onAnswer = () => {}, firstByteMs = FIRST_BYTE_TIMEOUT_MS) {
  const attempt = new AbortController();
  const onAbort = () => attempt.abort();
  ctl?.signal.addEventListener('abort', onAbort);
  let timer = setTimeout(() => attempt.abort(), firstByteMs);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => attempt.abort(), IDLE_TIMEOUT_MS); };
  const fail = e => {
    if (ctl?.signal.aborted) return Object.assign(new Error('Annullato.'), { cancelled: true });
    if (e?.name === 'AbortError') return Object.assign(new Error('Gemini non ha risposto in tempo.'), { status: 504, timeout: true });
    if (e?.status) return e;
    return Object.assign(new Error('Connessione a Gemini interrotta.'), { status: 503 });
  };

  try {
    const res = await fetch(`${API_BASE}/models/${encodeURIComponent(cleanModel(model))}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: attempt.signal
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw httpError(res, data, model);
    }

    // lettura del flusso SSE: righe "data: {...}"
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const parser = new AnswerStreamParser(onAnswer);
    let pending = '';
    let text = '';
    let blocked = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bump();
      pending += dec.decode(value, { stream: true });
      let nl;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        let evt;
        try { evt = JSON.parse(line.slice(5)); } catch { continue; }
        if (evt.error) throw Object.assign(new Error(evt.error.message || 'Errore Gemini'), { status: evt.error.code || 503 });
        if (evt.promptFeedback?.blockReason) blocked = evt.promptFeedback.blockReason;
        const piece = (evt.candidates?.[0]?.content?.parts || [])
          .filter(p => !p.thought && typeof p.text === 'string')
          .map(p => p.text)
          .join('');
        if (piece) {
          text += piece;
          parser.push(piece);
        }
      }
    }
    if (!text) throw new Error(blocked ? `Richiesta bloccata da Gemini (${blocked}).` : 'Gemini non ha restituito risposte.');
    return text;
  } catch (e) {
    throw fail(e);
  } finally {
    clearTimeout(timer);
    ctl?.signal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------
//  Gestione errori e sovraccarico
//  - 503/500 restituito SUBITO da Google ("high demand"): il sovraccarico riguarda quel modello.
//    Si passa all'istante a un modello alternativo (nessuna attesa) e il modello
//    sovraccarico va "in pausa" per 60 s, così le richieste successive non ci ricadono.
//  - 429 (limite del modello) e 404 (modello inesistente): stesso comportamento, senza pausa lunga.
//  - Timeout / flusso fermo, oppure tutti i modelli sovraccarichi: STOP TOTALE, la coda
//    si svuota, l'errore va nel popup e la richiesta successiva riparte da zero.
// ---------------------------------------------------------------------
const MAX_FALLBACK_MODELS = 3;
const STATIC_FALLBACKS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest'];
const COOLDOWN_MS = 60000;
const cooling = new Map(); // modello -> fino a quando evitarlo
let fallbackCache = null;
const OVERLOAD_MSG = 'Gemini è sovraccarico in questo momento: ho fermato tutte le richieste. Riprova tra qualche secondo.';

const isCooling = m => (cooling.get(m) || 0) > Date.now();
function coolDown(m, ms = COOLDOWN_MS) {
  cooling.set(m, Date.now() + ms);
}

// Modelli Flash "di testo" disponibili per la chiave, dal più recente
async function discoverFallbacks(apiKey) {
  if (fallbackCache) return fallbackCache;
  try {
    const models = await listModels(apiKey);
    const ver = id => {
      const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
      return m ? parseFloat(m[1]) : 0;
    };
    fallbackCache = models
      .map(m => m.id)
      .filter(id => /flash|pro/.test(id) && !/image|tts|audio|live|embedding|vision|robotics|computer|exp|native|learnlm/i.test(id))
      .sort((a, b) => ver(b) - ver(a) || (/lite/.test(a) ? 1 : 0) - (/lite/.test(b) ? 1 : 0) || (/pro/.test(a) ? 1 : 0) - (/pro/.test(b) ? 1 : 0));
  } catch {
    fallbackCache = [];
  }
  return fallbackCache;
}

// Modelli che hanno rifiutato il parametro di ragionamento (non lo rimandiamo)
const noThinking = new Set();

function bodyFor(model, body, level) {
  // I modelli Flash-Lite ragionano già al minimo; gli altri li portiamo al livello scelto
  if (!level || /lite/.test(model) || noThinking.has(model)) return body;
  return { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: { thinkingLevel: level } } };
}

async function callModel(apiKey, model, body, level, ctl, onAnswer, firstByteMs) {
  try {
    return await callGemini(apiKey, model, bodyFor(model, body, level), ctl, onAnswer, firstByteMs);
  } catch (e) {
    if (e.status === 400 && /think/i.test(e.message) && !noThinking.has(model)) {
      noThinking.add(model); // il modello non accetta quel livello: riprova senza
      return callGemini(apiKey, model, body, ctl, onAnswer, firstByteMs);
    }
    throw e;
  }
}

async function callWithFallback(apiKey, model, body, level, ctl, onStep = () => {}, onAnswer, firstByteMs) {
  const first = cleanModel(model);
  const tried = [];
  // i modelli "in pausa" per sovraccarico vanno in fondo alla lista
  const order = list => {
    const uniq = list.filter((m, i, a) => m && a.indexOf(m) === i);
    return [...uniq.filter(m => !isCooling(m)), ...uniq.filter(isCooling)];
  };
  let candidates = order([first, ...STATIC_FALLBACKS]);
  let discovered = false;
  let lastErr;
  let overloads = 0;

  while (tried.length < 1 + MAX_FALLBACK_MODELS) {
    let m = candidates.find(c => !tried.includes(c));
    if (!m && !discovered) {
      discovered = true;
      candidates = order([...candidates, ...(await discoverFallbacks(apiKey))]);
      m = candidates.find(c => !tried.includes(c));
    }
    if (!m) break;
    if (ctl?.signal.aborted) throw Object.assign(new Error('Annullato.'), { cancelled: true });
    tried.push(m);
    onStep({ model: m, attempt: 1, fallback: m !== first });
    try {
      const text = await callModel(apiKey, m, body, level, ctl, onAnswer, firstByteMs);
      if (m !== first) console.info(`GhostAnswer: risposto con il modello alternativo ${m}`);
      return text;
    } catch (e) {
      if (e.cancelled) throw e;
      lastErr = e;
      if (e.timeout) {
        // Gemini muto o flusso fermo: è la situazione che blocca tutto -> stop totale
        coolDown(m);
        throw Object.assign(new Error(OVERLOAD_MSG), { overload: true });
      }
      if (e.status >= 500) {
        // sovraccarico segnalato subito: modello in pausa e si prova il successivo all'istante
        coolDown(m);
        overloads++;
        continue;
      }
      if (e.status === 429) { coolDown(m, 20000); continue; }
      if (e.status === 404) { coolDown(m, 10 * 60000); continue; }
      throw e; // chiave non valida, richiesta bloccata, ecc.
    }
  }
  // tutti i modelli provati sono sovraccarichi -> stop totale e ripartenza da zero
  if (overloads) throw Object.assign(new Error(OVERLOAD_MSG), { overload: true });
  if (lastErr?.status === 429) throw new Error('Limite di richieste gratuite raggiunto su tutti i modelli. Riprova tra qualche minuto.');
  throw lastErr || new Error('Errore sconosciuto.');
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Risposta di Gemini non leggibile.');
  }
}

// Scarica le immagini delle domande e le converte in base64 per Gemini
const MAX_IMAGES = 16;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const imageMem = new Map(); // url -> { mimeType, data } (le ultime 40)

async function loadImage(url) {
  if (imageMem.has(url)) return imageMem.get(url);
  if (!/^https:\/\//.test(url)) return null;
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) return null;
  const mime = (res.headers.get('content-type') || 'image/png').split(';')[0];
  if (!mime.startsWith('image/')) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_IMAGE_BYTES) return null;
  const img = { mimeType: mime, data: toBase64(buf) };
  imageMem.set(url, img);
  if (imageMem.size > 40) imageMem.delete(imageMem.keys().next().value);
  return img;
}

// tutte le immagini scaricate insieme, non una alla volta
async function imageParts(images = []) {
  const list = images.slice(0, MAX_IMAGES);
  const loaded = await Promise.all(list.map(({ url }) => loadImage(url).catch(() => null)));
  const parts = [];
  list.forEach(({ ref }, i) => {
    if (loaded[i]) parts.push({ text: `Immagine ${ref}:` }, { inlineData: loaded[i] });
  });
  return parts;
}

async function askGemini({ form, questions, images }, ctl, onStep, onAnswer) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('Chiave API non configurata in config.js.');

  const body = {
    systemInstruction: { parts: [{ text: buildSystemPrompt(s) }] },
    contents: [{ role: 'user', parts: [{ text: buildUserPrompt(form, questions) }, ...(await imageParts(images))] }],
    generationConfig: {
      temperature: Number(s.temperature) || 0,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA
    }
  };

  // "Istantaneo": modello Flash-Lite, che ragiona già al minimo
  const instant = s.thinking === 'MINIMAL';
  const model = instant ? 'gemini-flash-lite-latest' : s.model;
  const level = instant ? null : s.thinking;
  const firstByteMs = FIRST_BYTE_BY_EFFORT[s.thinking] || FIRST_BYTE_TIMEOUT_MS;
  const text = await callWithFallback(s.apiKey, model, body, level, ctl, onStep, onAnswer, firstByteMs);
  const json = parseJson(text);
  return Array.isArray(json.risposte) ? json.risposte : [];
}

async function listModels(apiKey) {
  const out = [];
  let pageToken = '';
  do {
    const url = `${API_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const res = await fetch(url, { headers: { 'x-goog-api-key': apiKey } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Errore ${res.status}`);
    for (const m of data.models || []) {
      if ((m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name)) {
        out.push({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name });
      }
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

// pulizia: elimina chiavi inserite dagli utenti in versioni precedenti
chrome.storage.local.remove('apiKey');

// =====================================================================
//  CODA DELLE RICHIESTE + STATO PER IL POPUP
//  - fino a 3 richieste in parallelo per scheda (i doppi clic non si aspettano a vicenda)
//  - fino a 4 richieste contemporanee in tutto il browser
//  - in caso di sovraccarico: stop totale e ripartenza da zero (resetAll)
//  - lo stato di ogni scheda è in chrome.storage.session, il popup lo legge
// =====================================================================
const MAX_GLOBAL = 4;
const MAX_PER_TAB = 3;
const tabControllers = new Map(); // tabId -> Set di AbortController attivi
const activeJobs = new Map();     // tabId -> numero di richieste in corso

// Semaforo semplice, legato all'"epoca": dopo un reset i posti vecchi non contano più
let epoch = 0;
class Gate {
  constructor(max) { this.max = max; this.running = 0; this.waiters = []; }
  async acquire() {
    while (this.running >= this.max) await new Promise(r => this.waiters.push(r));
    this.running++;
    return epoch;
  }
  release(slotEpoch) {
    if (slotEpoch !== epoch) return;
    this.running = Math.max(0, this.running - 1);
    this.waiters.shift()?.();
  }
  reset() {
    this.running = 0;
    while (this.waiters.length) this.waiters.shift()();
  }
}
const globalGate = new Gate(MAX_GLOBAL);
const tabGates = new Map();
const tabGate = tabId => tabGates.get(tabId) || tabGates.set(tabId, new Gate(MAX_PER_TAB)).get(tabId);

function resetAll(reason) {
  epoch++;
  // 1. interrompe tutte le chiamate a Gemini ancora aperte
  for (const set of tabControllers.values()) for (const ctl of set) ctl.abort(reason);
  tabControllers.clear();
  activeJobs.clear();
  updateKeepAlive();
  // 2. svuota le code e azzera i posti occupati (chi aspettava vedrà l'epoca cambiata e fallirà subito)
  globalGate.reset();
  for (const g of tabGates.values()) g.reset();
  tabGates.clear();
  // 3. segna l'errore nel popup di ogni scheda coinvolta
  for (const [tabId, st] of statusMem) {
    if (st.busy) setStatus(tabId, { busy: false, phase: 'error', message: OVERLOAD_MSG, endedAt: Date.now() });
  }
  // 4. dice a ogni pagina di dimenticare richieste e risposte: si riparte da zero
  chrome.tabs.query({}).then(tabs => {
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'GFF_RESET' }).catch(() => {});
  }).catch(() => {});
}

const statusMem = new Map(); // copia in memoria: niente letture/scritture in conflitto
async function setStatus(tabId, st) {
  if (tabId == null) return;
  const { reset, ...rest } = st;
  const next = { ...(reset ? {} : statusMem.get(tabId) || {}), ...rest, ts: Date.now() };
  statusMem.set(tabId, next);
  try { await chrome.storage.session.set({ [`st_${tabId}`]: next }); } catch { /* ignora */ }
}

// Chrome spegne il service worker dopo ~30 s senza attività: con ragionamenti lunghi
// la richiesta verrebbe troncata. Finché c'è lavoro, una chiamata innocua ogni 20 s lo tiene sveglio.
let keepAliveTimer = null;
function updateKeepAlive() {
  const busy = [...activeJobs.values()].some(n => n > 0);
  if (busy && !keepAliveTimer) {
    keepAliveTimer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
  } else if (!busy && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

async function runAsk(tabId, frameId, reqId, payload, kind) {
  const myEpoch = epoch;
  const overloadErr = () => Object.assign(new Error(OVERLOAD_MSG), { overload: true });
  const ctl = new AbortController();
  if (!tabControllers.has(tabId)) tabControllers.set(tabId, new Set());
  tabControllers.get(tabId).add(ctl);
  activeJobs.set(tabId, (activeJobs.get(tabId) || 0) + 1);
  updateKeepAlive();
  const first = activeJobs.get(tabId) === 1;
  const startedAt = Date.now();
  await setStatus(tabId, first
    ? { reset: true, busy: true, phase: 'waiting', kind, count: payload.questions.length, startedAt }
    : { busy: true, count: (statusMem.get(tabId)?.count || 0) + payload.questions.length });

  const tGate = tabGate(tabId);
  const tSlot = await tGate.acquire();
  const gSlot = await globalGate.acquire();
  try {
    if (epoch !== myEpoch) throw overloadErr(); // c'è stato un sovraccarico mentre aspettava
    if (statusMem.get(tabId)?.phase === 'waiting') await setStatus(tabId, { phase: 'thinking' });
    // ogni risposta completa va subito alla pagina, che la inserisce senza aspettare le altre
    const sendPartial = a =>
      chrome.tabs.sendMessage(tabId, { type: 'GFF_PARTIAL', reqId, answers: [a] }, { frameId }).catch(() => {});
    return await askGemini(payload, ctl, step => setStatus(tabId, { phase: 'thinking', ...step }), sendPartial);
  } catch (e) {
    // interrotto da resetAll: è un sovraccarico, non un annullamento dell'utente
    if (e.cancelled && epoch !== myEpoch) e = overloadErr();
    if (epoch === myEpoch) {
      await setStatus(tabId, { busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message, endedAt: Date.now() });
      if (e.overload) resetAll('overload');
    }
    throw e;
  } finally {
    globalGate.release(gSlot);
    tGate.release(tSlot);
    tabControllers.get(tabId)?.delete(ctl);
    if (epoch === myEpoch) activeJobs.set(tabId, Math.max(0, (activeJobs.get(tabId) || 1) - 1));
    updateKeepAlive();
  }
}

// Riscaldamento: sveglia il service worker e apre la connessione con Gemini
// prima del doppio clic (chiamata leggera all'elenco modelli, non consuma la quota delle risposte)
let lastWarm = 0;
function warmUp() {
  if (!GA_HAS_KEY || Date.now() - lastWarm < 20000) return;
  lastWarm = Date.now();
  fetch(`${API_BASE}/models?pageSize=1`, { headers: { 'x-goog-api-key': GA_KEY } }).catch(() => {});
}

function cancelTab(tabId) {
  for (const ctl of tabControllers.get(tabId) || []) ctl.abort();
  setStatus(tabId, { busy: false, phase: 'cancelled', endedAt: Date.now() });
  chrome.tabs.sendMessage(tabId, { type: 'GFF_CANCEL' }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = msg.tabId ?? sender.tab?.id;
  (async () => {
    try {
      if (msg.type === 'GFF_ASK') {
        const answers = await runAsk(tabId, sender.frameId ?? 0, msg.reqId, msg.payload, msg.kind || 'richiesta');
        sendResponse({ ok: true, answers });
      } else if (msg.type === 'GFF_PROGRESS') {
        // aggiornamenti dalla pagina (compilazione, fine). Se ci sono ancora richieste
        // in corso su questa scheda, un "fatto" parziale non deve chiudere la barra.
        const st = { ...msg.status };
        if (st.busy === false && (activeJobs.get(tabId) || 0) > 0) {
          delete st.busy; delete st.phase; delete st.endedAt;
        }
        await setStatus(tabId, st);
        sendResponse({ ok: true });
      } else if (msg.type === 'GFF_WARM') {
        warmUp();
        sendResponse({ ok: true });
      } else if (msg.type === 'GFF_CANCEL') {
        cancelTab(tabId);
        sendResponse({ ok: true });
      } else if (msg.type === 'GFF_LIST_MODELS') {
        if (!GA_HAS_KEY) throw new Error('Chiave API non configurata in config.js.');
        sendResponse({ ok: true, models: await listModels(GA_KEY) });
      } else {
        sendResponse({ ok: false, error: 'Messaggio sconosciuto' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message || String(e), cancelled: !!e.cancelled });
    }
  })();
  return true; // risposta asincrona
});

// Pulizia dello stato quando una scheda viene chiusa o ricaricata
chrome.tabs.onRemoved.addListener(tabId => {
  statusMem.delete(tabId);
  chrome.storage.session.remove(`st_${tabId}`).catch(() => {});
});

// Scorciatoia da tastiera (Alt+Shift+G)
async function ensureInjected(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'GFF_PING' });
    if (pong?.ok) return;
  } catch { /* non ancora iniettato */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'fill-form' || !tab?.id) return;
  try {
    await ensureInjected(tab.id);
    await chrome.tabs.sendMessage(tab.id, { type: 'GFF_RUN' });
  } catch (e) {
    console.warn('GhostAnswer:', e);
  }
});

// Dopo installazione/aggiornamento: reinserisce lo script nelle schede di Google Moduli già aperte
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://docs.google.com/forms/*' });
    for (const t of tabs) {
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] }).catch(() => {});
    }
  } catch { /* nessuna scheda */ }
});
