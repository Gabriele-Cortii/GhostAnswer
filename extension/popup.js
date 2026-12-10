const $ = id => document.getElementById(id);

// La chiave è in config.js (caricato da popup.html, può mancare)
const GA_HAS_KEY = (() => {
  let k = '';
  try { k = self.GHOSTANSWER_API_KEY || ''; } catch { /* */ }
  if (!k) { try { k = API_KEY; } catch { /* */ } } // formato precedente
  k = String(k || '').trim();
  return !!k && !k.startsWith('INCOLLA');
})();

let tabId = null;
let status = null;

const KIND = {
  'compila tutto': 'Compila tutto',
  'doppio clic': 'Doppio clic',
  richiesta: 'Richiesta'
};
const STALE_BUSY_MS = 90 * 1000;   // uno stato "in corso" fermo da più di 90 s è considerato perso
const SHOW_DONE_MS = 10 * 60 * 1000;   // gli esiti restano visibili per 10 minuti

const EFFORT_HINT = {
  MINIMAL: 'Risposte quasi immediate. Usa Flash-Lite: ideale per il doppio clic e le domande semplici.',
  LOW: 'Ragionamento breve: rapido e affidabile per la maggior parte dei moduli.',
  MEDIUM: 'Ragiona di più prima di rispondere: più preciso, qualche secondo in più.',
  HIGH: 'Massima precisione per quiz difficili. È il più lento.'
};
let baseModel = 'gemini-flash-latest';

function renderEffort(v) {
  document.querySelectorAll('#effort button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  $('effortHint').textContent = EFFORT_HINT[v] || '';
  $('model').textContent = v === 'MINIMAL' ? 'gemini-flash-lite-latest' : baseModel;
}

document.querySelectorAll('#effort button').forEach(b =>
  b.addEventListener('click', () => {
    chrome.storage.local.set({ thinking: b.dataset.v });
    renderEffort(b.dataset.v);
  })
);

async function init() {
  const s = await chrome.storage.local.get({ model: 'gemini-flash-latest', dblClick: true, thinking: 'MEDIUM' });
  baseModel = s.model;
  renderEffort(s.thinking);
  $('noKey').hidden = GA_HAS_KEY;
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
      title = 'In coda…';
      detail = `${st.count || ''} domande`;
      break;
    case 'thinking': {
      title = 'Gemini sta ragionando…';
      const parts = [];
      if (st.count) parts.push(`${st.count} ${st.count === 1 ? 'domanda' : 'domande'}`);
      if (st.model) parts.push(st.fallback ? `modello alternativo: ${st.model}` : st.model);
      if (st.attempt > 1) parts.push(`tentativo ${st.attempt}`);
      detail = parts.join(' · ');
      break;
    }
    case 'received':
      title = 'Risposte ricevute';
      detail = `${st.received} risposte in ${st.thinkSeconds} s`;
      mode = 'determinate';
      pct = 100;
      break;
    case 'filling':
      title = 'Inserisco le risposte…';
      detail = st.total ? `${st.done || 0} di ${st.total}` : '';
      mode = 'determinate';
      pct = st.total ? Math.round(((st.done || 0) / st.total) * 100) : 0;
      break;
    case 'done':
      title = `Fatto: ${st.filled}/${st.total} risposte inserite`;
      detail = st.corrected ? `${st.corrected} risposte sbagliate corrette` : '';
      mode = 'determinate';
      pct = 100;
      job.dataset.kind = 'ok';
      break;
    case 'cancelled':
      title = 'Annullato';
      mode = 'determinate';
      pct = 0;
      job.dataset.kind = 'muted';
      break;
    case 'error':
      title = 'Errore';
      detail = st.message || '';
      mode = 'determinate';
      pct = 100;
      job.dataset.kind = 'error';
      break;
    default:
      title = 'In corso…';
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
    $('jobTime').textContent = s < 60 ? 'adesso' : `${Math.round(s / 60)} min fa`;
  } else $('jobTime').textContent = '';
  // se lo stato "in corso" è rimasto fermo troppo a lungo, lo considera perso
  if (st.busy && !isBusy()) render();
}

$('dblClick').addEventListener('change', e => chrome.storage.local.set({ dblClick: e.target.checked }));
$('openOpts').addEventListener('click', e => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

$('cancel').addEventListener('click', () => {
  if (tabId != null) chrome.runtime.sendMessage({ type: 'GFF_CANCEL', tabId });
});

async function ensureInjected(id) {
  try {
    const pong = await chrome.tabs.sendMessage(id, { type: 'GFF_PING' });
    if (pong?.ok) return;
  } catch { /* da iniettare */ }
  await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
}

function showLocal(phase, message) {
  status = { busy: phase === 'busy', phase: phase === 'busy' ? 'thinking' : 'error', kind: 'compila tutto', message, startedAt: Date.now(), endedAt: phase === 'busy' ? undefined : Date.now(), ts: Date.now() };
  render();
}

$('run').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || '')) {
    showLocal('error', 'Apri una pagina web con un modulo.');
    return;
  }
  tabId = tab.id;
  showLocal('busy'); // feedback immediato, poi arrivano gli aggiornamenti veri
  try {
    await ensureInjected(tab.id);
    // non aspetta la fine: l'avanzamento arriva da chrome.storage.session
    chrome.tabs.sendMessage(tab.id, { type: 'GFF_RUN' }).catch(() => {});
  } catch (e) {
    showLocal('error', 'Impossibile accedere a questa pagina.');
  }
});

init();
