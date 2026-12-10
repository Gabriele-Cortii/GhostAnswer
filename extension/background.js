// Service worker: the only place that talks to the Gemini API (the key never reaches the page).

// The key lives in config.js (excluded from the repository). If it is missing, the extension
// still starts and the popup reports that it is not configured.
try { importScripts('config.js'); } catch { /* config.js missing */ }
function readKey() {
  try { if (self.GHOSTANSWER_API_KEY) return String(self.GHOSTANSWER_API_KEY).trim(); } catch { /* */ }
  try { return String(API_KEY).trim(); } catch { return ''; } // format used by older versions
}
const GA_KEY = readKey();
const GA_HAS_KEY = !!GA_KEY && !/^(PASTE_|INCOLLA)/.test(GA_KEY);

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const DEFAULTS = {
  model: 'gemini-flash-latest',
  temperature: 0.2,
  profile: '',
  instructions: '',
  dblClick: true,
  // Effort: MINIMAL = Instant (Flash-Lite), LOW = Fast, MEDIUM = Balanced, HIGH = Precise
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
    answers: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', description: 'The question id, copied exactly.' },
          answer: { type: 'STRING', description: 'Text answer, or the exact text of the chosen option.' },
          choices: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'For multi_select: the exact texts of the options to select.'
          }
        },
        required: ['id', 'answer']
      }
    }
  },
  required: ['answers']
};

function buildSystemPrompt(s) {
  let txt =
    'You are an assistant that fills in online forms on behalf of the user.\n' +
    'Rules:\n' +
    '- Answer EVERY question you receive, using the same id.\n' +
    '- single_choice, dropdown, scale, grid_choice, yes_no: "answer" = the EXACT text of ONE of the options.\n' +
    '- multi_select, grid_checkbox: put in "choices" the EXACT texts of all the correct options (even if only one).\n' +
    '- If has_other_option is set and no option fits, write in "answer" the free text to put in "Other".\n' +
    '- scale: the options are numbers; the meaning of the endpoints is in the context.\n' +
    '- grid_*: each row is a separate question; the title names the row.\n' +
    '- date: YYYY-MM-DD; date_time: YYYY-MM-DD HH:MM; time: HH:MM (24-hour); duration: HH:MM:SS; number: digits only.\n' +
    '- If a question has "images", look at the attached images with those names (IMG1, IMG2…).\n' +
    '- In quizzes pick the correct answer. Answer directly, without explanations.\n' +
    '- If there is a "current_answer", check it: if it is correct repeat it exactly; if it is wrong or incomplete give the correct one (it will be overwritten).\n' +
    '- For personal data the user has already filled in (name, email, phone…) keep the current_answer, unless it contradicts the profile.\n' +
    '- For open questions write a natural, relevant answer, in the language of the form.\n' +
    '- If the question asks for personal data, use ONLY the information in the user profile; if it is missing, leave "answer" empty.\n' +
    '- Never make up personal data (names, emails, phone numbers, addresses).';
  if (s.profile.trim()) txt += '\n\nUser profile:\n' + s.profile.trim();
  if (s.instructions.trim()) txt += '\n\nAdditional instructions from the user:\n' + s.instructions.trim();
  return txt;
}

function buildUserPrompt(form, questions) {
  return (
    `Form: ${form.title || '(untitled)'}\n` +
    (form.description ? `Description: ${form.description}\n` : '') +
    `Page: ${form.url}\n\n` +
    'Questions (JSON):\n' +
    JSON.stringify(questions)
  );
}

function cleanModel(model) {
  return (model || DEFAULTS.model).trim().replace(/^models\//, '');
}

// Maximum wait for the first data: depends on how much Gemini has to think
const FIRST_BYTE_TIMEOUT_MS = 45000; // default value
const FIRST_BYTE_BY_EFFORT = { MINIMAL: 15000, LOW: 25000, MEDIUM: 40000, HIGH: 60000 };
const IDLE_TIMEOUT_MS = 30000;       // stream stalled for 30 s = Gemini overloaded

function httpError(res, data, model) {
  const msg = data?.error?.message || res.statusText;
  let text = `Gemini error ${res.status}: ${msg}`;
  if (res.status === 400 && /api key/i.test(msg)) text = 'Invalid API key.';
  else if (res.status === 403) text = 'Access denied: check the API key and that the Gemini API is enabled.';
  else if (res.status === 404) text = `Model "${cleanModel(model)}" not found.`;
  else if (res.status === 429) text = 'Request limit reached (429).';
  else if (res.status >= 500) text = `Gemini is overloaded right now (${res.status}).`;
  return Object.assign(new Error(text), { status: res.status });
}

// Pulls each element of "answers" out of the incoming JSON as soon as it is complete,
// so the page can fill it in right away without waiting for the end.
class AnswerStreamParser {
  constructor(onAnswer) {
    this.onAnswer = onAnswer;
    this.answers = []; // every complete answer seen, kept in case the final JSON is truncated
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
        if (c === '{' && this.depth === 3) this.start = this.i; // { "answers": [ {  <- element
      } else if (c === '}' || c === ']') {
        if (c === '}' && this.depth === 3 && this.start >= 0) {
          let a = null;
          try { a = JSON.parse(this.buf.slice(this.start, this.i + 1)); } catch { /* incomplete */ }
          if (a && typeof a === 'object') {
            this.answers.push(a);
            try { this.onAnswer(a); } catch { /* the page is gone: keep reading */ }
          }
          this.start = -1;
        }
        this.depth--;
      }
    }
  }
}

// Returns { text, answers }: the full JSON text and the answers already extracted from the stream
async function callGemini(apiKey, model, body, ctl, onAnswer = () => {}, firstByteMs = FIRST_BYTE_TIMEOUT_MS) {
  if (ctl?.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
  const attempt = new AbortController();
  const onAbort = () => attempt.abort();
  ctl?.signal.addEventListener('abort', onAbort);
  let timer = setTimeout(() => attempt.abort(), firstByteMs);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => attempt.abort(), IDLE_TIMEOUT_MS); };
  const fail = e => {
    if (ctl?.signal.aborted) return Object.assign(new Error('Cancelled.'), { cancelled: true });
    if (e?.name === 'AbortError') return Object.assign(new Error('Gemini did not respond in time.'), { status: 504, timeout: true });
    if (e?.status || e?.blocked || e?.empty) return e; // errors we created ourselves: keep them as they are
    return Object.assign(new Error('Connection to Gemini interrupted.'), { status: 503 });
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

    // read the SSE stream: lines "data: {...}"
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const parser = new AnswerStreamParser(onAnswer);
    let pending = '';
    let text = '';
    let blocked = '';
    let finish = '';
    const handleLine = raw => {
      const line = raw.trim();
      if (!line.startsWith('data:')) return;
      let evt;
      try { evt = JSON.parse(line.slice(5)); } catch { return; }
      if (evt.error) throw Object.assign(new Error(evt.error.message || 'Gemini error'), { status: evt.error.code || 503 });
      if (evt.promptFeedback?.blockReason) blocked = evt.promptFeedback.blockReason;
      const cand = evt.candidates?.[0];
      if (cand?.finishReason) finish = cand.finishReason;
      const piece = (cand?.content?.parts || [])
        .filter(p => !p.thought && typeof p.text === 'string')
        .map(p => p.text)
        .join('');
      if (piece) {
        text += piece;
        parser.push(piece);
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bump();
      pending += dec.decode(value, { stream: true });
      let nl;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        handleLine(line);
      }
    }
    handleLine(pending + dec.decode()); // last line, if the stream didn't end with a newline
    if (!text) {
      // blocked by the safety filters: trying again (or with another model) won't help
      if (blocked || /SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(finish)) {
        throw Object.assign(new Error(`Request blocked by Gemini (${blocked || finish}).`), { blocked: true });
      }
      throw Object.assign(new Error('Gemini returned no answers.'), { empty: true });
    }
    return { text, answers: parser.answers };
  } catch (e) {
    throw fail(e);
  } finally {
    clearTimeout(timer);
    ctl?.signal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------
//  Error and overload handling
//  - 503/500 returned IMMEDIATELY by Google ("high demand"): the overload concerns that model.
//    We switch instantly to an alternative model (no waiting) and the overloaded
//    model is "paused" for 60 s, so the following requests don't hit it again.
//  - 429 (model limit) and 404 (model does not exist): same behaviour, without the long pause.
//  - Timeout / stalled stream, or all models overloaded: FULL STOP, the queue
//    is emptied, the error goes to the popup and the next request starts from scratch.
// ---------------------------------------------------------------------
const MAX_FALLBACK_MODELS = 3;
const STATIC_FALLBACKS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest'];
const COOLDOWN_MS = 60000;
const cooling = new Map(); // model -> avoid it until this time
let fallbackCache = null;
const OVERLOAD_MSG = 'Gemini is overloaded right now: all requests have been stopped. Try again in a few seconds.';

const isCooling = m => (cooling.get(m) || 0) > Date.now();
function coolDown(m, ms = COOLDOWN_MS) {
  cooling.set(m, Date.now() + ms);
}

// Text Flash models available for the key, newest first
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
    return fallbackCache;
  } catch {
    return []; // network error: don't remember it, try again next time
  }
}

// Models that rejected the thinking parameter (we don't send it to them again)
const noThinking = new Set();

function bodyFor(model, body, level) {
  // Flash-Lite models already think at the minimum; the others are set to the chosen level
  if (!level || /lite/.test(model) || noThinking.has(model)) return body;
  return { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: { thinkingLevel: level } } };
}

async function callModel(apiKey, model, body, level, ctl, onAnswer, firstByteMs) {
  try {
    return await callGemini(apiKey, model, bodyFor(model, body, level), ctl, onAnswer, firstByteMs);
  } catch (e) {
    if (e.status === 400 && /think/i.test(e.message) && !noThinking.has(model)) {
      noThinking.add(model); // the model doesn't accept that level: retry without it
      return callGemini(apiKey, model, body, ctl, onAnswer, firstByteMs);
    }
    throw e;
  }
}

async function callWithFallback(apiKey, model, body, level, ctl, onStep = () => {}, onAnswer, firstByteMs) {
  const first = cleanModel(model);
  const tried = [];
  // models "paused" because of overload go to the end of the list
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
    if (ctl?.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    tried.push(m);
    onStep({ model: m, attempt: 1, fallback: m !== first });
    try {
      const result = await callModel(apiKey, m, body, level, ctl, onAnswer, firstByteMs);
      if (m !== first) console.info(`GhostAnswer: answered with the alternative model ${m}`);
      return result;
    } catch (e) {
      if (e.cancelled || e.blocked) throw e;
      lastErr = e;
      if (e.empty) continue; // empty answer: try another model, it's not an overload
      if (e.timeout) {
        // Gemini silent or stream stalled: this is what blocks everything -> full stop
        coolDown(m);
        throw Object.assign(new Error(OVERLOAD_MSG), { overload: true });
      }
      if (e.status >= 500) {
        // overload reported immediately: pause the model and try the next one right away
        coolDown(m);
        overloads++;
        continue;
      }
      if (e.status === 429) { coolDown(m, 20000); continue; }
      if (e.status === 404) { coolDown(m, 10 * 60000); continue; }
      throw e; // invalid key, blocked request, etc.
    }
  }
  // all the models tried are overloaded -> full stop and restart from scratch
  if (overloads) throw Object.assign(new Error(OVERLOAD_MSG), { overload: true });
  if (lastErr?.status === 429) throw new Error('Free request limit reached on all models. Try again in a few minutes.');
  throw lastErr || new Error('Unknown error.');
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    try { if (m) return JSON.parse(m[0]); } catch { /* still unreadable */ }
    return null;
  }
}

// Downloads the question images and converts them to base64 for Gemini
const MAX_IMAGES = 16;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const imageMem = new Map(); // url -> { mimeType, data } (the last 40)

const IMAGE_TIMEOUT_MS = 8000;

async function loadImage(url, signal) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return null;
  if (imageMem.has(url)) return imageMem.get(url);
  // an image that never arrives must not block the request (and "Cancel" must stop it)
  const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  const res = await fetch(url, { credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) return null;
  const mime = (res.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
  if (!mime.startsWith('image/') || mime === 'image/svg+xml') return null; // Gemini doesn't read SVG
  if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) return null; // too big: don't download it
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_IMAGE_BYTES) return null;
  const img = { mimeType: mime, data: toBase64(buf) };
  imageMem.set(url, img);
  if (imageMem.size > 40) imageMem.delete(imageMem.keys().next().value);
  return img;
}

// all images downloaded together, not one at a time
async function imageParts(images = [], signal) {
  const list = (Array.isArray(images) ? images : []).filter(i => i && i.url).slice(0, MAX_IMAGES);
  const loaded = await Promise.all(list.map(({ url }) => loadImage(url, signal).catch(() => null)));
  if (signal?.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
  const parts = [];
  list.forEach(({ ref }, i) => {
    if (loaded[i]) parts.push({ text: `Image ${ref}:` }, { inlineData: loaded[i] });
  });
  return parts;
}

async function askGemini({ form, questions, images }, ctl, onStep, onAnswer) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('API key not configured in config.js.');

  const body = {
    systemInstruction: { parts: [{ text: buildSystemPrompt(s) }] },
    contents: [{ role: 'user', parts: [{ text: buildUserPrompt(form, questions) }, ...(await imageParts(images, ctl?.signal))] }],
    generationConfig: {
      temperature: Number(s.temperature) || 0,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA
    }
  };

  // "Instant": Flash-Lite model, which already thinks at the minimum
  const instant = s.thinking === 'MINIMAL';
  const model = instant ? 'gemini-flash-lite-latest' : s.model;
  const level = instant ? null : s.thinking;
  const firstByteMs = FIRST_BYTE_BY_EFFORT[s.thinking] || FIRST_BYTE_TIMEOUT_MS;
  const { text, answers: streamed } = await callWithFallback(s.apiKey, model, body, level, ctl, onStep, onAnswer, firstByteMs);
  const json = parseJson(text);
  if (Array.isArray(json?.answers)) return json.answers.filter(a => a && typeof a === 'object');
  // truncated or malformed JSON: keep the answers that were already complete in the stream
  if (streamed.length) return streamed;
  throw new Error('Unreadable response from Gemini.');
}

async function listModels(apiKey) {
  const out = [];
  let pageToken = '';
  let pages = 0;
  do {
    const url = `${API_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Error ${res.status}`);
    for (const m of data.models || []) {
      if ((m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name)) {
        out.push({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name });
      }
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken && ++pages < 10);
  return out;
}

// =====================================================================
//  REQUEST QUEUE + STATUS FOR THE POPUP
//  - up to 3 parallel requests per tab (double-clicks don't wait for each other)
//  - up to 4 simultaneous requests across the whole browser
//  - on overload: full stop and restart from scratch (resetAll)
//  - each tab's status is in chrome.storage.session, where the popup reads it
// =====================================================================
const MAX_GLOBAL = 4;
const MAX_PER_TAB = 3;
const tabControllers = new Map(); // tabId -> Set of active AbortControllers
const activeJobs = new Map();     // tabId -> number of requests in progress

// Simple semaphore tied to an "epoch": after a reset the old slots no longer count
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
  // 1. abort every Gemini call still open
  for (const set of tabControllers.values()) for (const ctl of set) ctl.abort(reason);
  tabControllers.clear();
  activeJobs.clear();
  updateKeepAlive();
  // 2. empty the queues and free the slots (whoever was waiting will see the new epoch and fail at once)
  globalGate.reset();
  for (const g of tabGates.values()) g.reset();
  tabGates.clear();
  // 3. show the error in the popup of every affected tab
  for (const [tabId, st] of statusMem) {
    if (st.busy) setStatus(tabId, { busy: false, phase: 'error', message: OVERLOAD_MSG, endedAt: Date.now() });
  }
  // 4. tell the pages that used GhostAnswer to forget requests and answers: start again from scratch
  //    (only those tabs: no need to wake up every tab of the browser)
  for (const tabId of statusMem.keys()) chrome.tabs.sendMessage(tabId, { type: 'GFF_RESET' }).catch(() => {});
}

const statusMem = new Map(); // in-memory copy: no conflicting reads/writes
const closedTabs = new Set(); // a request that ends after its tab closed must not write a status
async function setStatus(tabId, st) {
  if (tabId == null || closedTabs.has(tabId)) return;
  const { reset, ...rest } = st;
  const next = { ...(reset ? {} : statusMem.get(tabId) || {}), ...rest, ts: Date.now() };
  statusMem.set(tabId, next);
  try { await chrome.storage.session.set({ [`st_${tabId}`]: next }); } catch { /* ignore */ }
}

// Chrome shuts the service worker down after ~30 s of inactivity: with long reasoning
// the request would be cut off. While there is work, a harmless call every 20 s keeps it awake.
// The same tick refreshes the status of busy tabs, so the popup doesn't take a long
// (but alive) request for a lost one.
let keepAliveTimer = null;
function keepAliveTick() {
  chrome.runtime.getPlatformInfo().catch(() => {});
  for (const [tabId, n] of activeJobs) if (n > 0 && statusMem.get(tabId)?.busy) setStatus(tabId, {});
}
function updateKeepAlive() {
  const busy = [...activeJobs.values()].some(n => n > 0);
  if (busy && !keepAliveTimer) {
    keepAliveTimer = setInterval(keepAliveTick, 20000);
  } else if (!busy && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

async function runAsk(tabId, frameId, reqId, payload, kind) {
  if (tabId == null) throw new Error('Unknown tab.');
  if (!payload || !Array.isArray(payload.questions) || !payload.questions.length) throw new Error('No questions to answer.');
  const myEpoch = epoch;
  const overloadErr = () => Object.assign(new Error(OVERLOAD_MSG), { overload: true });
  const ctl = new AbortController();
  if (!tabControllers.has(tabId)) tabControllers.set(tabId, new Set());
  tabControllers.get(tabId).add(ctl);
  activeJobs.set(tabId, (activeJobs.get(tabId) || 0) + 1);
  updateKeepAlive();
  const first = activeJobs.get(tabId) === 1;
  const startedAt = Date.now();
  const tGate = tabGate(tabId);
  let tSlot = null;
  let gSlot = null;
  try {
    await setStatus(tabId, first
      ? { reset: true, busy: true, phase: 'waiting', kind, count: payload.questions.length, startedAt }
      : { busy: true, count: (statusMem.get(tabId)?.count || 0) + payload.questions.length });
    tSlot = await tGate.acquire();
    gSlot = await globalGate.acquire();
    if (epoch !== myEpoch) throw overloadErr(); // there was an overload while it was waiting
    if (ctl.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); // cancelled while queued
    if (statusMem.get(tabId)?.phase === 'waiting') await setStatus(tabId, { phase: 'thinking' });
    // every complete answer goes straight to the page, which fills it in without waiting for the others
    const sendPartial = a =>
      chrome.tabs.sendMessage(tabId, { type: 'GFF_PARTIAL', reqId, answers: [a] }, { frameId }).catch(() => {});
    return await askGemini(payload, ctl, step => setStatus(tabId, { phase: 'thinking', ...step }), sendPartial);
  } catch (e) {
    // aborted by resetAll: it's an overload, not a cancellation by the user
    if (e.cancelled && epoch !== myEpoch) e = overloadErr();
    if (epoch === myEpoch) {
      await setStatus(tabId, { busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message, endedAt: Date.now() });
      if (e.overload) resetAll('overload');
    }
    throw e;
  } finally {
    if (gSlot != null) globalGate.release(gSlot);
    if (tSlot != null) tGate.release(tSlot);
    tabControllers.get(tabId)?.delete(ctl);
    if (epoch === myEpoch) activeJobs.set(tabId, Math.max(0, (activeJobs.get(tabId) || 1) - 1));
    updateKeepAlive();
  }
}

// Warm-up: wakes the service worker and opens the connection to Gemini
// before the double-click (light call to the model list, it doesn't use the answer quota)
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
  if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== 'string') return false;
  // A content script can only act on its own tab; only extension pages (popup) may name a tab
  const tabId = sender.tab ? sender.tab.id : msg.tabId;
  (async () => {
    try {
      if (msg.type === 'GFF_HAS_KEY') {
        sendResponse({ ok: true, hasKey: GA_HAS_KEY });
      } else if (msg.type === 'GFF_ASK') {
        const answers = await runAsk(tabId, sender.frameId ?? 0, msg.reqId, msg.payload, msg.kind || 'request');
        sendResponse({ ok: true, answers });
      } else if (msg.type === 'GFF_PROGRESS') {
        // updates from the page (filling, finished). If there are still requests
        // in progress on this tab, a partial "done" must not close the progress bar.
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
        if (!GA_HAS_KEY) throw new Error('API key not configured in config.js.');
        sendResponse({ ok: true, models: await listModels(GA_KEY) });
      } else {
        sendResponse({ ok: false, error: 'Unknown message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message || String(e), cancelled: !!e.cancelled });
    }
  })();
  return true; // asynchronous response
});

// Clear the status (and everything else kept for the tab) when a tab is closed
chrome.tabs.onRemoved.addListener(tabId => {
  closedTabs.add(tabId);
  for (const ctl of tabControllers.get(tabId) || []) ctl.abort();
  tabControllers.delete(tabId);
  statusMem.delete(tabId);
  if (!activeJobs.get(tabId)) tabGates.delete(tabId);
  chrome.storage.session.remove(`st_${tabId}`).catch(() => {});
});

// Keyboard shortcut (Alt+Shift+G)
async function ensureInjected(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'GFF_PING' });
    if (pong?.ok) return;
  } catch { /* not injected yet */ }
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

// After install/update: re-inject the script into Google Forms tabs that are already open
chrome.runtime.onInstalled.addListener(async () => {
  chrome.storage.local.remove('apiKey').catch(() => {}); // keys that users entered in older versions
  try {
    const tabs = await chrome.tabs.query({ url: 'https://docs.google.com/forms/*' });
    for (const t of tabs) {
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] }).catch(() => {});
    }
  } catch { /* no tabs */ }
});
