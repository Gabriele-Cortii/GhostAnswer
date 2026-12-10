// Service worker: the only place that talks to the AI provider (the key never reaches the page).
//
// The user enters the API key on the Options page (it is opened automatically after installation).
// The provider is recognised from the key (Gemini, OpenAI, Claude, OpenRouter, Groq, Mistral, Grok,
// DeepSeek): models, effort and the format of the requests adapt to it. See providers.js.
importScripts('providers.js');

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const ANTHROPIC_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2026-10-21';
const ANTHROPIC_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const DEFAULTS = {
  apiKey: '',
  provider: '', // '' = recognised from the key
  model: '',    // '' = the provider's default model
  temperature: 0.2,
  profile: '',
  instructions: '',
  dblClick: true,
  // Effort: MINIMAL = Instant (fast model), LOW = Fast, MEDIUM = Balanced, HIGH = Precise
  thinking: 'MEDIUM'
};

async function getSettings() {
  const s = await chrome.storage.local.get(DEFAULTS);
  s.apiKey = String(s.apiKey || '').trim();
  s.providerId = gaProviderId(s);
  s.p = GA_PROVIDERS[s.providerId] || null;
  return s;
}

const aiName = p => p?.short || 'The AI';
const aiError = (text, extra) => Object.assign(new Error(text), extra);
const cancelledError = () => aiError('Cancelled.', { cancelled: true });

// Gemini wants its own schema dialect (upper-case types); the others use JSON Schema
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

const JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: 'The question id, copied exactly.' },
          answer: { type: 'string', description: 'Text answer, or the exact text of the chosen option.' },
          choices: {
            type: 'array',
            items: { type: 'string' },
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
  // Gemini is held to the schema by the API; the others are also told the format in the prompt
  if (s.p?.api !== 'gemini') {
    txt +=
      '\n\nReply with ONLY a JSON object, without any other text or code fences, in this form:\n' +
      '{"answers":[{"id":"<question id>","answer":"<text>","choices":["<option>"]}]}\n' +
      '"choices" is only needed for multi_select and grid_checkbox.';
  }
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

function cleanModel(model, p) {
  return (model || p?.defaultModel || '').trim().replace(/^models\//, '');
}

// Maximum wait for the first data: depends on how much the model has to think.
// Gemini streams its reasoning quickly; the other providers can stay silent while they reason.
const FIRST_BYTE_TIMEOUT_MS = 45000; // default value
const FIRST_BYTE_BY_EFFORT = { MINIMAL: 15000, LOW: 25000, MEDIUM: 40000, HIGH: 60000 };
const SLOW_FIRST_BYTE_BY_EFFORT = { MINIMAL: 20000, LOW: 40000, MEDIUM: 60000, HIGH: 120000 };
const IDLE_TIMEOUT_MS = 30000;       // Gemini stream stalled for 30 s = overloaded

function httpError(name, res, data, model) {
  const msg = data?.error?.message || data?.message || (typeof data?.detail === 'string' ? data.detail : '') || res.statusText || '';
  let text = `${name} error ${res.status}: ${msg}`;
  if (res.status === 401 || (res.status === 400 && /api[ _-]?key/i.test(msg))) text = 'Invalid API key.';
  else if (res.status === 402) text = `${name}: not enough credit on the account (402).`;
  else if (res.status === 403) text = `Access denied by ${name}: check the API key and its permissions. ${msg}`.trim();
  else if (res.status === 404) text = `Model "${model}" not found.`;
  else if (res.status === 429) text = 'Request limit reached (429).';
  else if (res.status >= 500) text = `${name} is overloaded right now (${res.status}).`;
  return aiError(text, { status: res.status, detail: msg });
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

// Sends one streaming request and reads its SSE lines ("data: {...}").
// parse(evt, st) returns the piece of answer text contained in the event (it can set st.blocked).
// Returns { text, answers }: the full JSON text and the answers already extracted from the stream.
async function streamRequest({ name, url, headers, body, parse, ctl, onAnswer = () => {}, firstByteMs, idleMs }) {
  if (ctl?.signal.aborted) throw cancelledError();
  const attempt = new AbortController();
  const onAbort = () => attempt.abort();
  ctl?.signal.addEventListener('abort', onAbort);
  let timer = setTimeout(() => attempt.abort(), firstByteMs);
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => attempt.abort(), idleMs); };
  const fail = e => {
    if (ctl?.signal.aborted) return cancelledError();
    if (e?.name === 'AbortError') return aiError(`${name} did not respond in time.`, { status: 504, timeout: true });
    if (e?.status || e?.blocked || e?.empty) return e; // errors we created ourselves: keep them as they are
    return aiError(`Connection to ${name} interrupted.`, { status: 503 });
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      credentials: 'omit',
      signal: attempt.signal
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw httpError(name, res, data, body.model || '');
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const parser = new AnswerStreamParser(onAnswer);
    const st = { blocked: '' };
    let pending = '';
    let text = '';
    const handleLine = raw => {
      const line = raw.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let evt;
      try { evt = JSON.parse(payload); } catch { return; }
      const piece = parse(evt, st);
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
      if (st.blocked) throw aiError(`Request blocked by ${name} (${st.blocked}).`, { blocked: true });
      throw aiError(`${name} returned no answers.`, { empty: true });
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
//  One adapter per API family. Each one translates the same request
//  { system, userText, images, temperature, effort } into the provider's format.
//  "drop" holds the features the model has already rejected (they are not sent again).
// ---------------------------------------------------------------------
const imageLabel = img => ({ text: `Image ${img.ref}:` });

const ADAPTERS = {
  gemini(s, model, req, drop, ctl, onAnswer, timing) {
    const parts = [{ text: req.userText }];
    if (!drop.has('images')) for (const img of req.images) parts.push(imageLabel(img), { inlineData: { mimeType: img.mimeType, data: img.data } });
    const generationConfig = { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA };
    if (!drop.has('temperature')) generationConfig.temperature = req.temperature;
    // Flash-Lite models already think at the minimum; the others are set to the chosen level
    if (req.effort !== 'MINIMAL' && !/lite/.test(model) && !drop.has('effort')) generationConfig.thinkingConfig = { thinkingLevel: req.effort };
    return streamRequest({
      name: aiName(s.p),
      url: `${GEMINI_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      headers: { 'x-goog-api-key': s.apiKey },
      body: { systemInstruction: { parts: [{ text: req.system }] }, contents: [{ role: 'user', parts }], generationConfig },
      parse(evt, st) {
        if (evt.error) throw aiError(evt.error.message || 'Gemini error', { status: evt.error.code || 503 });
        if (evt.promptFeedback?.blockReason) st.blocked = evt.promptFeedback.blockReason;
        const cand = evt.candidates?.[0];
        if (/SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(cand?.finishReason || '')) st.blocked = cand.finishReason;
        return (cand?.content?.parts || []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
      },
      ctl, onAnswer, ...timing
    });
  },

  // OpenAI and the providers with the same API (OpenRouter, Groq, Mistral, xAI, DeepSeek)
  openai(s, model, req, drop, ctl, onAnswer, timing) {
    const p = s.p;
    const withImages = req.images.length && !drop.has('images');
    const content = withImages
      ? [{ type: 'text', text: req.userText }, ...req.images.flatMap(img => [
        { type: 'text', text: `Image ${img.ref}:` },
        { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } }
      ])]
      : req.userText;
    const body = {
      model,
      stream: true,
      messages: [{ role: 'system', content: req.system }, { role: 'user', content }]
    };
    if (p.temperature && !drop.has('temperature')) body.temperature = req.temperature;
    // some providers cut the answer short by default (DeepSeek: 4096 tokens): long forms need more
    if (p.maxTokens && !drop.has('maxTokens')) body.max_tokens = p.maxTokens;
    if (!drop.has('json')) {
      body.response_format = drop.has('schema')
        ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name: 'form_answers', schema: JSON_SCHEMA } };
    }
    if (p.effortParam && !drop.has('effort')) {
      const level = req.effort === 'MINIMAL' ? (p.minimalEffort || 'low') : req.effort.toLowerCase();
      if (p.effortParam === 'reasoning') body.reasoning = { effort: level };
      else body.reasoning_effort = level;
    }
    const headers = { Authorization: `Bearer ${s.apiKey}` };
    if (s.providerId === 'openrouter') headers['X-Title'] = 'GhostAnswer';
    return streamRequest({
      name: aiName(p),
      url: `${p.base}/chat/completions`,
      headers,
      body,
      parse(evt, st) {
        if (evt.error) throw aiError(evt.error.message || `${aiName(p)} error`, { status: Number(evt.error.code) || 503 });
        const c = evt.choices?.[0];
        if (c?.finish_reason === 'content_filter') st.blocked = 'content_filter';
        const d = c?.delta?.content;
        if (typeof d === 'string') return d;
        // Mistral's reasoning models send a list of pieces: only the "text" ones are the answer
        if (Array.isArray(d)) return d.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => x.text).join('');
        return '';
      },
      ctl, onAnswer, ...timing
    });
  },

  anthropic(s, model, req, drop, ctl, onAnswer, timing) {
    const content = [{ type: 'text', text: req.userText }];
    if (!drop.has('images')) {
      for (const img of req.images) {
        content.push({ type: 'text', text: `Image ${img.ref}:` }, { type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
      }
    }
    const body = {
      model,
      max_tokens: drop.has('maxTokens') ? 8192 : 64000,
      stream: true,
      system: req.system,
      messages: [{ role: 'user', content }]
    };
    const outputConfig = {};
    if (!drop.has('effort')) outputConfig.effort = req.effort === 'MINIMAL' ? 'low' : req.effort.toLowerCase();
    if (!drop.has('schema')) outputConfig.format = { type: 'json_schema', schema: JSON_SCHEMA };
    if (Object.keys(outputConfig).length) body.output_config = outputConfig;
    const headers = {
      'x-api-key': s.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    // on a safety refusal the API retries by itself on a suitable model
    if (/^claude-(opus-5|sonnet-5-5|fable-5-[12])\b/.test(model) && !drop.has('fallbacks')) {
      headers['anthropic-beta'] = ANTHROPIC_FALLBACK_BETA;
      body.fallbacks = 'default';
    }
    return streamRequest({
      name: aiName(s.p),
      url: `${ANTHROPIC_BASE}/messages`,
      headers,
      body,
      parse(evt, st) {
        if (evt.type === 'error') {
          const t = evt.error?.type;
          const status = t === 'overloaded_error' ? 529 : t === 'rate_limit_error' ? 429 : t === 'invalid_request_error' ? 400 : 503;
          throw aiError(`Claude error: ${evt.error?.message || t}`, { status, detail: evt.error?.message || '' });
        }
        if (evt.type === 'message_delta' && evt.delta?.stop_reason === 'refusal') st.blocked = 'refusal';
        if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta') return evt.delta.text || '';
        return '';
      },
      ctl, onAnswer, ...timing
    });
  }
};

// Optional features that not every model accepts. When a model rejects one (error 400),
// the request is repeated without it and the model is remembered, so it isn't sent again.
const FEATURES = [
  ['temperature', /temperature/i],
  ['effort', /reasoning|effort|think/i],
  ['schema', /response_format|json_schema|json schema|output_config|structured/i],
  ['images', /image|vision|multimodal|content must be a string/i],
  ['fallbacks', /fallback/i],
  ['maxTokens', /max_tokens|max tokens/i]
];
const dropped = new Map(); // "provider:model" -> Set of rejected features

function featureToDrop(msg, drop, req) {
  for (const [f, re] of FEATURES) {
    if (!re.test(msg)) continue;
    if (f === 'images' && !req.images.length) continue;
    if (f === 'schema' && drop.has('schema')) {
      if (!drop.has('json')) return 'json'; // second step: no format constraint at all
      continue;
    }
    if (!drop.has(f)) return f;
  }
  return null;
}

async function callModel(s, model, req, ctl, onAnswer, timing) {
  const key = `${s.providerId}:${model}`;
  // shared by parallel requests to the same model: one rejection is enough for all of them
  let drop = dropped.get(key);
  if (!drop) dropped.set(key, (drop = new Set()));
  for (let i = 0; ; i++) {
    const sent = new Set(drop); // what this attempt left out (another request may learn more meanwhile)
    try {
      return await ADAPTERS[s.p.api](s, model, req, sent, ctl, onAnswer, timing);
    } catch (e) {
      if ((e.status !== 400 && e.status !== 422) || i >= 5) throw e;
      const f = featureToDrop(e.detail || e.message, sent, req);
      if (!f) throw e;
      // a parallel request may already have learned it: then just retry
      if (!drop.has(f)) {
        console.info(`GhostAnswer: ${model} doesn't accept "${f}", retrying without it`);
        drop.add(f);
      }
    }
  }
}

// ---------------------------------------------------------------------
//  Error and overload handling
//  - 503/500/529 returned IMMEDIATELY by the provider: the overload concerns that model.
//    We switch instantly to an alternative model (no waiting) and the overloaded
//    model is "paused" for 60 s, so the following requests don't hit it again.
//  - 429 (model limit) and 404 (model does not exist): same behaviour, without the long pause.
//  - Timeout / stalled stream, or all models overloaded: FULL STOP, the queue
//    is emptied, the error goes to the popup and the next request starts from scratch.
// ---------------------------------------------------------------------
const MAX_FALLBACK_MODELS = 3;
const COOLDOWN_MS = 60000;
const cooling = new Map(); // "provider:model" -> avoid it until this time
const fallbackCache = new Map(); // provider -> models discovered for the key
const overloadMsg = p => `${aiName(p)} is overloaded right now: all requests have been stopped. Try again in a few seconds.`;
let lastOverloadMsg = overloadMsg(null);

// Text Flash models available for a Gemini key, newest first
async function discoverFallbacks(s) {
  if (s.p.api !== 'gemini') return [];
  if (fallbackCache.has(s.apiKey)) return fallbackCache.get(s.apiKey);
  try {
    const models = await listModels(s.providerId, s.apiKey);
    const ver = id => {
      const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
      return m ? parseFloat(m[1]) : 0;
    };
    const list = models
      .map(m => m.id)
      .filter(id => /flash|pro/.test(id) && !/image|tts|audio|live|embedding|vision|robotics|computer|exp|native|learnlm/i.test(id))
      .sort((a, b) => ver(b) - ver(a) || (/lite/.test(a) ? 1 : 0) - (/lite/.test(b) ? 1 : 0) || (/pro/.test(a) ? 1 : 0) - (/pro/.test(b) ? 1 : 0));
    fallbackCache.set(s.apiKey, list);
    return list;
  } catch {
    return []; // network error: don't remember it, try again next time
  }
}

async function callWithFallback(s, model, req, ctl, onStep = () => {}, onAnswer, timing) {
  const first = cleanModel(model, s.p);
  const ck = m => `${s.providerId}:${m}`;
  const isCooling = m => (cooling.get(ck(m)) || 0) > Date.now();
  const coolDown = (m, ms = COOLDOWN_MS) => cooling.set(ck(m), Date.now() + ms);
  const tried = [];
  // models "paused" because of overload go to the end of the list
  const order = list => {
    const uniq = list.filter((m, i, a) => m && a.indexOf(m) === i);
    return [...uniq.filter(m => !isCooling(m)), ...uniq.filter(isCooling)];
  };
  let candidates = order([first, ...(s.p.fallbacks || [])]);
  let discovered = false;
  let lastErr;
  let overloads = 0;
  const overload = () => aiError(overloadMsg(s.p), { overload: true });

  while (tried.length < 1 + MAX_FALLBACK_MODELS) {
    let m = candidates.find(c => !tried.includes(c));
    if (!m && !discovered) {
      discovered = true;
      candidates = order([...candidates, ...(await discoverFallbacks(s))]);
      m = candidates.find(c => !tried.includes(c));
    }
    if (!m) break;
    if (ctl?.signal.aborted) throw cancelledError();
    tried.push(m);
    onStep({ model: m, attempt: 1, fallback: m !== first });
    try {
      const result = await callModel(s, m, req, ctl, onAnswer, timing);
      if (m !== first) console.info(`GhostAnswer: answered with the alternative model ${m}`);
      return result;
    } catch (e) {
      if (e.cancelled || e.blocked) throw e;
      lastErr = e;
      if (e.empty) continue; // empty answer: try another model, it's not an overload
      if (e.timeout) {
        // provider silent or stream stalled: this is what blocks everything -> full stop
        coolDown(m);
        throw overload();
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
  if (overloads) throw overload();
  if (lastErr?.status === 429) throw new Error('Request limit reached on all models. Try again in a few minutes.');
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

// Downloads the question images and converts them to base64
const MAX_IMAGES = 16;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(png|jpeg|webp|gif)$/; // accepted by every provider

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
  const mime = (res.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase().replace('image/jpg', 'image/jpeg');
  if (!IMAGE_TYPES.test(mime)) return null; // SVG and rarer formats are not read by the models
  if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) return null; // too big: don't download it
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_IMAGE_BYTES) return null;
  const img = { mimeType: mime, data: toBase64(buf) };
  imageMem.set(url, img);
  if (imageMem.size > 40) imageMem.delete(imageMem.keys().next().value);
  return img;
}

// all images downloaded together, not one at a time
async function loadImages(images = [], signal) {
  const list = (Array.isArray(images) ? images : []).filter(i => i && i.url).slice(0, MAX_IMAGES);
  const loaded = await Promise.all(list.map(({ url }) => loadImage(url, signal).catch(() => null)));
  if (signal?.aborted) throw cancelledError();
  return list.map(({ ref }, i) => (loaded[i] ? { ref, ...loaded[i] } : null)).filter(Boolean);
}

const NO_KEY_MSG = 'API key missing: add it in the GhostAnswer options.';
const UNKNOWN_PROVIDER_MSG = 'API key not recognised: choose the provider in the GhostAnswer options.';

async function askAI({ form, questions, images }, ctl, onStep, onAnswer) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error(NO_KEY_MSG);
  if (!s.p) throw new Error(UNKNOWN_PROVIDER_MSG);
  lastOverloadMsg = overloadMsg(s.p);

  const effort = gaEffortFor(s.providerId, s.thinking);
  const req = {
    system: buildSystemPrompt(s),
    userText: buildUserPrompt(form, questions),
    images: await loadImages(images, ctl?.signal),
    temperature: Number(s.temperature) || 0,
    effort
  };
  const model = gaModelFor(s.providerId, s.model, effort);
  const slow = s.p.api !== 'gemini';
  const firstByteMs = (slow ? SLOW_FIRST_BYTE_BY_EFFORT : FIRST_BYTE_BY_EFFORT)[effort] || FIRST_BYTE_TIMEOUT_MS;
  const timing = { firstByteMs, idleMs: slow ? firstByteMs : IDLE_TIMEOUT_MS };
  const { text, answers: streamed } = await callWithFallback(s, model, req, ctl, onStep, onAnswer, timing);
  const json = parseJson(text);
  if (Array.isArray(json?.answers)) return json.answers.filter(a => a && typeof a === 'object');
  // truncated or malformed JSON: keep the answers that were already complete in the stream
  if (streamed.length) return streamed;
  throw new Error(`Unreadable response from ${aiName(s.p)}.`);
}

// Models available for a key: used by the options page and to verify the key
const NOT_TEXT_MODEL = /embed|tts|whisper|dall-e|image|audio|realtime|moderation|transcri|search|speech|rerank|ocr|guard|computer|robotics|live/i;

async function getJson(url, headers) {
  const res = await fetch(url, { headers, credentials: 'omit', signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError('The provider', res, data, '');
  return data;
}

async function listModels(providerId, apiKey) {
  const p = GA_PROVIDERS[providerId];
  if (!p) throw new Error(UNKNOWN_PROVIDER_MSG);
  if (!apiKey) throw new Error(NO_KEY_MSG);
  const out = [];
  if (p.api === 'gemini') {
    let pageToken = '';
    let pages = 0;
    do {
      const data = await getJson(`${GEMINI_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { 'x-goog-api-key': apiKey });
      for (const m of data.models || []) {
        if ((m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name)) {
          out.push({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name });
        }
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken && ++pages < 10);
    return out;
  }
  if (p.api === 'anthropic') {
    const data = await getJson(`${ANTHROPIC_BASE}/models?limit=1000`, {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true'
    });
    for (const m of data.data || []) out.push({ id: m.id, label: m.display_name || m.id });
    return out;
  }
  const auth = { Authorization: `Bearer ${apiKey}` };
  // OpenRouter's model list is public: check the key on its own endpoint first
  if (providerId === 'openrouter') await getJson(`${p.base}/key`, auth);
  const data = await getJson(`${p.base}/models`, auth);
  for (const m of data.data || []) {
    if (m?.id && !NOT_TEXT_MODEL.test(m.id)) out.push({ id: m.id, label: m.name || m.id });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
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
  // 1. abort every AI call still open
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
    if (st.busy) setStatus(tabId, { busy: false, phase: 'error', message: lastOverloadMsg, endedAt: Date.now() });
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
  const overloadErr = () => Object.assign(new Error(lastOverloadMsg), { overload: true });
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
    return await askAI(payload, ctl, step => setStatus(tabId, { phase: 'thinking', ...step }), sendPartial);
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

// Warm-up: wakes the service worker and opens the connection to the provider
// before the double-click (light call to the model list, it doesn't use the answer quota)
let lastWarm = 0;
async function warmUp() {
  if (Date.now() - lastWarm < 20000) return;
  lastWarm = Date.now();
  const s = await getSettings();
  if (!s.apiKey || !s.p) return;
  let url;
  let headers;
  if (s.p.api === 'gemini') {
    url = `${GEMINI_BASE}/models?pageSize=1`;
    headers = { 'x-goog-api-key': s.apiKey };
  } else if (s.p.api === 'anthropic') {
    url = `${ANTHROPIC_BASE}/models?limit=1`;
    headers = { 'x-api-key': s.apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' };
  } else {
    url = s.providerId === 'openrouter' ? `${s.p.base}/key` : `${s.p.base}/models`;
    headers = { Authorization: `Bearer ${s.apiKey}` };
  }
  fetch(url, { headers, credentials: 'omit' }).catch(() => {});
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
        const s = await getSettings();
        sendResponse({ ok: true, hasKey: !!(s.apiKey && s.p), keySet: !!s.apiKey, provider: s.providerId });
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
        // the options page can test a key before saving it; a page can only use the saved one
        const s = await getSettings();
        const apiKey = !sender.tab && typeof msg.apiKey === 'string' ? msg.apiKey.trim() : s.apiKey;
        const provider = !sender.tab && typeof msg.provider === 'string' ? msg.provider : s.providerId;
        sendResponse({ ok: true, provider, models: await listModels(provider, apiKey) });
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

// After install: open the options so the user can enter the API key.
// After install/update: re-inject the script into Google Forms tabs that are already open.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage().catch(() => {});
  else if (reason === 'update') {
    const s = await getSettings();
    if (!s.apiKey) chrome.runtime.openOptionsPage().catch(() => {}); // the key used to live in config.js
  }
  try {
    const tabs = await chrome.tabs.query({ url: 'https://docs.google.com/forms/*' });
    for (const t of tabs) {
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] }).catch(() => {});
    }
  } catch { /* no tabs */ }
});
