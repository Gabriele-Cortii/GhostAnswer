const $ = id => document.getElementById(id);

// The popup only asks the service worker whether a key is configured and for which provider.
// (Asking also wakes the service worker up, so "Fill the whole form" starts faster.)
let GA_HAS_KEY = true;
let keySet = true;
let providerId = '';
async function checkKey() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'GFF_HAS_KEY' });
    GA_HAS_KEY = !!r?.hasKey;
    keySet = !!r?.keySet;
    providerId = r?.provider || '';
  } catch {
    GA_HAS_KEY = false;
  }
}
const aiShort = () => GA_PROVIDERS[providerId]?.short || 'The AI';

let tabId = null;
let status = null;

const KIND = {
  'fill all': 'Fill all',
  'double-click': 'Double-click',
  request: 'Request'
};
const STALE_BUSY_MS = 90 * 1000;   // a "busy" status stuck for more than 90 s is considered lost
const SHOW_DONE_MS = 10 * 60 * 1000;   // outcomes stay visible for 10 minutes

let baseModel = '';

// Shows only the effort levels the provider supports, with hints and model for that provider
function renderEffort(v) {
  const p = GA_PROVIDERS[providerId];
  const effort = gaEffortFor(providerId, v);
  const hints = gaEffortHints(providerId);
  document.querySelectorAll('#effort button').forEach(b => {
    b.hidden = !!p && !p.efforts.includes(b.dataset.v);
    b.setAttribute('aria-checked', String(b.dataset.v === effort));
    if (b.dataset.v === 'MINIMAL' && p) b.title = `${p.instantModel}, almost no reasoning`;
  });
  $('effortHint').textContent = hints[effort] || '';
  $('providerName').textContent = p ? p.short : 'No provider';
  $('model').textContent = p ? gaModelFor(providerId, baseModel, effort) : '—';
}

document.querySelectorAll('#effort button').forEach(b =>
  b.addEventListener('click', () => {
    chrome.storage.local.set({ thinking: b.dataset.v });
    renderEffort(b.dataset.v);
  })
);

async function init() {
  const [s] = await Promise.all([
    chrome.storage.local.get({ model: '', dblClick: true, thinking: 'MEDIUM' }),
    checkKey()
  ]);
  baseModel = s.model;
  renderEffort(s.thinking);
  $('noKey').hidden = GA_HAS_KEY;
  $('noKeyText').textContent = keySet
    ? 'API key not recognised: choose the provider in the options.'
    : 'Add the API key of your AI service (Gemini, OpenAI, Claude…) to start.';
  $('addKey').textContent = keySet ? 'Open options' : 'Add API key';
  $('run').disabled = !GA_HAS_KEY;
  $('dblClick').checked = s.dblClick;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  if (tabId != null) {
    const key = `st_${tabId}`;
    status = (await chrome.storage.session.get(key))[key] || null;
    render();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes[key]) {
        status = changes[key].newValue || null;
        render();
      }
    });
  }
  setInterval(renderTime, 250);
}

function secondsSince(t) {
  return Math.max(0, Math.round((Date.now() - t) / 1000));
}

function isBusy() {
  return !!(status?.busy && Date.now() - (status.ts || 0) < STALE_BUSY_MS);
}

function render() {
  const job = $('job');
  const st = status;
  const visible = st && (isBusy() || (st.endedAt && Date.now() - st.endedAt < SHOW_DONE_MS));
  job.hidden = !visible;
  $('run').disabled = !GA_HAS_KEY || isBusy();
  if (!visible) return;

  const kind = KIND[st.kind] || '';
  const bar = $('bar');
  const fill = $('barFill');
  let title = '';
  let detail = '';
  let mode = 'indeterminate';
  let pct = 0;
  job.dataset.kind = 'busy';

  switch (st.phase) {
    case 'waiting':
      title = 'Queued…';
      detail = `${st.count || ''} questions`;
      break;
    case 'thinking': {
      title = `${aiShort()} is thinking…`;
      const parts = [];
      if (st.count) parts.push(`${st.count} ${st.count === 1 ? 'question' : 'questions'}`);
      if (st.model) parts.push(st.fallback ? `alternative model: ${st.model}` : st.model);
      if (st.attempt > 1) parts.push(`attempt ${st.attempt}`);
      detail = parts.join(' · ');
      break;
    }
    case 'received':
      title = 'Answers received';
      detail = `${st.received} answers in ${st.thinkSeconds} s`;
      mode = 'determinate';
      pct = 100;
      break;
    case 'filling':
      title = 'Filling in the answers…';
      detail = st.total ? `${st.done || 0} of ${st.total}` : '';
      mode = 'determinate';
      pct = st.total ? Math.round(((st.done || 0) / st.total) * 100) : 0;
      break;
    case 'done':
      title = `Done: ${st.filled}/${st.total} answers filled in`;
      detail = [st.corrected ? `${st.corrected} wrong answers corrected` : '', st.message || ''].filter(Boolean).join(' · ');
      mode = 'determinate';
      pct = 100;
      job.dataset.kind = 'ok';
      break;
    case 'cancelled':
      title = 'Cancelled';
      mode = 'determinate';
      pct = 0;
      job.dataset.kind = 'muted';
      break;
    case 'error':
      title = 'Error';
      detail = st.message || '';
      mode = 'determinate';
      pct = 100;
      job.dataset.kind = 'error';
      break;
    default:
      title = 'In progress…';
  }

  $('jobTitle').textContent = title;
  $('jobDetail').textContent = [kind, detail].filter(Boolean).join(' · ');
  bar.classList.toggle('indeterminate', mode === 'indeterminate');
  fill.style.width = mode === 'indeterminate' ? '' : `${pct}%`;
  $('cancel').hidden = !isBusy();
  renderTime();
}

function renderTime() {
  const st = status;
  if (!st || $('job').hidden) return;
  if (isBusy() && st.startedAt) $('jobTime').textContent = `${secondsSince(st.startedAt)} s`;
  else if (st.endedAt) {
    const s = secondsSince(st.endedAt);
    $('jobTime').textContent = s < 60 ? 'just now' : `${Math.round(s / 60)} min ago`;
  } else $('jobTime').textContent = '';
  // if the "busy" status has been stuck for too long, treat it as lost
  if (st.busy && !isBusy()) render();
}

$('dblClick').addEventListener('change', e => chrome.storage.local.set({ dblClick: e.target.checked }));
$('addKey').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('openOpts').addEventListener('click', e => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

$('cancel').addEventListener('click', () => {
  if (tabId != null) chrome.runtime.sendMessage({ type: 'GFF_CANCEL', tabId }).catch(() => {});
});

async function ensureInjected(id) {
  try {
    const pong = await chrome.tabs.sendMessage(id, { type: 'GFF_PING' });
    if (pong?.ok) return;
  } catch { /* needs injecting */ }
  await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
}

function showLocal(phase, message) {
  status = { busy: phase === 'busy', phase: phase === 'busy' ? 'thinking' : 'error', kind: 'fill all', message, startedAt: Date.now(), endedAt: phase === 'busy' ? undefined : Date.now(), ts: Date.now() };
  render();
}

$('run').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || '')) {
    showLocal('error', 'Open a web page with a form.');
    return;
  }
  tabId = tab.id;
  showLocal('busy'); // immediate feedback, then the real updates arrive
  try {
    await ensureInjected(tab.id);
    // doesn't wait for the end: progress comes from chrome.storage.session
    chrome.tabs.sendMessage(tab.id, { type: 'GFF_RUN' }).catch(() => {});
  } catch (e) {
    showLocal('error', 'Cannot access this page.');
  }
});

init();
