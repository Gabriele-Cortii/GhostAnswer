const $ = id => document.getElementById(id);

const DEFAULTS = {
  apiKey: '',
  provider: '',
  model: '',
  temperature: 0.2,
  profile: '',
  instructions: '',
  dblClick: true,
  thinking: 'MEDIUM'
};
const TEXT = ['model', 'profile', 'instructions', 'thinking', 'provider'];
const BOOL = ['dblClick'];
const EFFORT_LABEL = { MINIMAL: '⚡ Instant', LOW: 'Fast', MEDIUM: 'Balanced', HIGH: 'Precise (slower)' };

let shownProvider = null; // provider the model field currently refers to

function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).dataset.kind = kind;
}

// Provider chosen in the menu, otherwise the one recognised from the key
function currentProvider() {
  return $('provider').value || gaDetectProvider($('apiKey').value);
}

function renderEffortHint() {
  const id = currentProvider();
  $('effortHint').textContent = gaEffortHints(id)[$('thinking').value] || '';
}

// Adapts the page to the provider: recommended model, available effort levels, temperature
function refreshProvider() {
  const key = $('apiKey').value.trim();
  const chosen = $('provider').value;
  const detected = gaDetectProvider(key);
  const id = currentProvider();
  const p = GA_PROVIDERS[id];

  if (!key) setStatus('detected', 'No key yet: paste one above.', 'error');
  else if (chosen && detected && detected !== chosen) setStatus('detected', `The key looks like a ${GA_PROVIDERS[detected].name} key, but ${GA_PROVIDERS[chosen].name} is selected.`, 'error');
  else if (p) setStatus('detected', `${chosen ? 'Provider' : 'Recognised'}: ${p.name}`, 'ok');
  else setStatus('detected', 'Key not recognised: choose the provider below.', 'error');

  $('keyHelp').innerHTML = '';
  if (p) {
    const a = document.createElement('a');
    a.href = p.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = p.keyUrl.replace(/^https:\/\//, '');
    $('keyHelp').append(`${p.name} key (${p.keyHint}): `, a);
  }

  // the model of another provider makes no sense: go back to the recommended one
  if (shownProvider !== null && shownProvider !== id) {
    $('model').value = '';
    $('modelList').innerHTML = '';
    setStatus('testStatus', '');
  }
  shownProvider = id;
  $('model').placeholder = p ? p.defaultModel : 'model name';
  $('modelHelp').textContent = p
    ? `Leave it empty to use the recommended model (${p.defaultModel}). Instant always uses ${p.instantModel}${p.highModel ? `; Precise uses ${p.highModel}` : ''}.`
    : 'Leave it empty to use the provider\'s recommended model.';

  for (const o of $('thinking').options) {
    const ok = !p || p.efforts.includes(o.value);
    o.hidden = !ok;
    o.disabled = !ok;
    o.textContent = o.value === 'MINIMAL' && p ? `${EFFORT_LABEL.MINIMAL} (${p.instantModel})` : EFFORT_LABEL[o.value];
  }
  if (p) $('thinking').value = gaEffortFor(id, $('thinking').value);
  renderEffortHint();
  $('tempField').hidden = !!p && !p.temperature;
}

function fillProviderLists() {
  for (const [id, p] of Object.entries(GA_PROVIDERS)) {
    $('provider').append(new Option(p.name, id));
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = p.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = p.name;
    li.append(a, ` — ${p.keyHint}`);
    $('providerList').append(li);
  }
}

async function load() {
  fillProviderLists();
  const s = await chrome.storage.local.get(DEFAULTS);
  $('apiKey').value = s.apiKey;
  TEXT.forEach(k => ($(k).value = s[k]));
  BOOL.forEach(k => ($(k).checked = s[k]));
  $('temperature').value = s.temperature;
  $('tempVal').textContent = s.temperature;
  shownProvider = gaProviderId(s);
  refreshProvider();
  if (!s.apiKey) $('apiKey').focus();
}

$('temperature').addEventListener('input', e => ($('tempVal').textContent = e.target.value));
$('apiKey').addEventListener('input', refreshProvider);
$('provider').addEventListener('change', refreshProvider);
$('thinking').addEventListener('change', renderEffortHint);
$('toggleKey').addEventListener('click', () => {
  const show = $('apiKey').type === 'password';
  $('apiKey').type = show ? 'text' : 'password';
  $('toggleKey').textContent = show ? 'Hide' : 'Show';
});

function fillModels(models) {
  const list = $('modelList');
  list.innerHTML = '';
  for (const m of models) {
    const o = document.createElement('option');
    o.value = m.id;
    o.label = m.label;
    list.appendChild(o);
  }
}

// Asks the provider for the list of models: it also proves that the key works
async function fetchModels() {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'GFF_LIST_MODELS', apiKey: $('apiKey').value.trim(), provider: currentProvider() });
  } catch (e) {
    res = { ok: false, error: e.message };
  }
  if (res?.ok) fillModels(res.models);
  return res || { ok: false, error: 'Error' };
}

$('save').addEventListener('click', async () => {
  const data = {};
  TEXT.forEach(k => (data[k] = $(k).value.trim()));
  BOOL.forEach(k => (data[k] = $(k).checked));
  data.apiKey = $('apiKey').value.trim();
  data.model = data.model.replace(/^models\//, '');
  data.thinking = gaEffortFor(currentProvider(), data.thinking) || DEFAULTS.thinking;
  const t = Number($('temperature').value);
  data.temperature = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : DEFAULTS.temperature;
  await chrome.storage.local.set(data);
  setStatus('saveStatus', 'Saved ✓', 'ok');
  setTimeout(() => setStatus('saveStatus', ''), 2500);

  if (!data.apiKey) return setStatus('testStatus', 'Saved without a key: GhostAnswer won\'t work until you add one.', 'error');
  const p = GA_PROVIDERS[currentProvider()];
  if (!p) return setStatus('testStatus', 'Saved, but the provider is unknown: choose it in the "Provider" menu.', 'error');
  setStatus('testStatus', `Checking the key with ${p.name}…`);
  const res = await fetchModels();
  if (res.ok) setStatus('testStatus', `${p.name} key working ✓ — ${res.models.length} models available.`, 'ok');
  else setStatus('testStatus', `The key was saved, but ${p.name} answered: ${res.error}`, 'error');
});

$('loadModels').addEventListener('click', async () => {
  if (!$('apiKey').value.trim()) return setStatus('testStatus', 'Paste the API key first.', 'error');
  if (!GA_PROVIDERS[currentProvider()]) return setStatus('testStatus', 'Choose the provider first.', 'error');
  setStatus('testStatus', 'Loading models…');
  $('loadModels').disabled = true;
  const res = await fetchModels();
  $('loadModels').disabled = false;
  if (!res.ok) return setStatus('testStatus', res.error || 'Error', 'error');
  setStatus('testStatus', `${res.models.length} models found: click the "Model" field to pick one.`, 'ok');
  $('model').focus();
});

load();
