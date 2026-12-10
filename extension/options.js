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
  const t = Number($('temperature').value);
  data.temperature = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : DEFAULTS.temperature;
  await chrome.storage.local.set(data);
  setStatus('saveStatus', 'Saved ✓', 'ok');
  setTimeout(() => setStatus('saveStatus', ''), 2500);
});

$('loadModels').addEventListener('click', async () => {
  setStatus('testStatus', 'Loading models…');
  $('loadModels').disabled = true;
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'GFF_LIST_MODELS' });
  } catch (e) {
    res = { ok: false, error: e.message };
  } finally {
    $('loadModels').disabled = false;
  }
  if (!res?.ok) return setStatus('testStatus', res?.error || 'Error', 'error');
  const list = $('modelList');
  list.innerHTML = '';
  for (const m of res.models) {
    const o = document.createElement('option');
    o.value = m.id;
    o.label = m.label;
    list.appendChild(o);
  }
  setStatus('testStatus', `${res.models.length} models found: click the "Model" field to pick one.`, 'ok');
  $('model').focus();
});

load();
