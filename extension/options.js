const $ = id => document.getElementById(id);

const DEFAULTS = {
  model: 'gemini-flash-latest',
  temperature: 0.2,
  profile: '',
  instructions: '',
  dblClick: true,
  thinking: 'MEDIUM'
};
const TEXT = ['model', 'profile', 'instructions', 'thinking'];
const BOOL = ['dblClick'];

function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).dataset.kind = kind;
}

async function load() {
  const s = await chrome.storage.local.get(DEFAULTS);
  TEXT.forEach(k => ($(k).value = s[k]));
  BOOL.forEach(k => ($(k).checked = s[k]));
  $('temperature').value = s.temperature;
  $('tempVal').textContent = s.temperature;
}

$('temperature').addEventListener('input', e => ($('tempVal').textContent = e.target.value));

$('save').addEventListener('click', async () => {
  const data = {};
  TEXT.forEach(k => (data[k] = $(k).value.trim()));
  BOOL.forEach(k => (data[k] = $(k).checked));
  data.model = data.model.replace(/^models\//, '') || DEFAULTS.model;
  data.temperature = Number($('temperature').value);
  await chrome.storage.local.set(data);
  setStatus('saveStatus', 'Salvato ✓', 'ok');
  setTimeout(() => setStatus('saveStatus', ''), 2500);
});

$('loadModels').addEventListener('click', async () => {
  setStatus('testStatus', 'Carico i modelli…');
  const res = await chrome.runtime.sendMessage({ type: 'GFF_LIST_MODELS' });
  if (!res?.ok) return setStatus('testStatus', res?.error || 'Errore', 'error');
  const list = $('modelList');
  list.innerHTML = '';
  for (const m of res.models) {
    const o = document.createElement('option');
    o.value = m.id;
    o.label = m.label;
    list.appendChild(o);
  }
  setStatus('testStatus', `${res.models.length} modelli trovati: clicca nel campo "Modello" per sceglierne uno.`, 'ok');
  $('model').focus();
});

load();
