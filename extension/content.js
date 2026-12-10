// Content script: legge le domande, chiede le risposte al service worker e compila i campi.
// - Doppio clic su una domanda  -> risponde solo a quella
// - Popup "Compila tutto il modulo" -> risponde a tutte le domande della pagina
// Non aggiunge nulla di visibile alla pagina: si limita a inserire le risposte.
(() => {
  // Se l'estensione è stata aggiornata, lo script vecchio rimasto nella scheda è "scollegato":
  // in quel caso lo script nuovo deve comunque avviarsi.
  const alive = () => {
    try { return !!chrome.runtime?.id; } catch { return false; }
  };
  if (window.__gffAlive && window.__gffAlive()) return;
  window.__gffAlive = alive;

  const IS_GFORM = location.hostname === 'docs.google.com' && location.pathname.includes('/forms/');
  let busyAll = false;
  const busyItems = new Set();

  // ---------- utilità ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const norm = s =>
    (s || '')
      .toString()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[“”"'’`]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/[\s*:.]+$/, '')
      .trim();
  const isVisible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const truncate = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
  const pad2 = n => String(n).padStart(2, '0');

  function isChecked(el) {
    if (el.getAttribute('aria-checked') != null) return el.getAttribute('aria-checked') === 'true';
    return !!el.checked;
  }

  function fireMouse(el) {
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.dispatchEvent(new MouseEvent('click', opts));
  }

  async function toggle(el, want) {
    if (isChecked(el) === want) return true;
    el.click();
    await sleep(20);
    if (isChecked(el) !== want) {
      fireMouse(el);
      await sleep(40);
    }
    return isChecked(el) === want;
  }

  function setValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }

  function matchOption(options, answer) {
    const a = norm(answer);
    if (!a) return -1;
    const n = options.map(norm);
    let i = n.indexOf(a);
    if (i >= 0) return i;
    let best = -1;
    n.forEach((o, k) => {
      if (o && a.includes(o) && (best < 0 || o.length > n[best].length)) best = k;
    });
    if (best >= 0 && n[best].length > 1) return best;
    i = n.findIndex(o => o && o.includes(a));
    if (i >= 0 && a.length > 1) return i;
    if (best >= 0) return best;
    const letter = a.match(/^([a-z])[).]?$/);
    if (letter) {
      const k = letter[1].charCodeAt(0) - 97;
      if (k < options.length) return k;
    }
    return -1;
  }

  function parseDate(s) {
    s = clean(s);
    let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return { y: m[1], m: pad2(m[2]), d: pad2(m[3]) };
    m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (m) return { y: m[3], m: pad2(m[2]), d: pad2(m[1]) };
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})$/) || s.match(/--(\d{1,2})-(\d{1,2})/);
    if (m) return s.startsWith('--') ? { y: '', m: pad2(m[1]), d: pad2(m[2]) } : { y: '', m: pad2(m[2]), d: pad2(m[1]) };
    return null;
  }
  function parseTime(s) {
    const m = clean(s).match(/(\d{1,2})[:.h](\d{1,2})(?:[:.m](\d{1,2}))?/);
    if (!m) return null;
    return { h: Number(m[1]), min: Number(m[2]), s: Number(m[3] || 0) };
  }

  // ======================================================================
  //  GOOGLE MODULI
  // ======================================================================
  const OTHER = '__other_option__';

  function gOptValue(el) {
    return el.getAttribute('data-answer-value') ?? el.getAttribute('data-value');
  }
  function gOptLabel(el) {
    const v = gOptValue(el);
    if (v === OTHER) return 'Altro';
    return clean(v || el.getAttribute('aria-label') || el.innerText);
  }

  // Le celle delle griglie hanno aria-label tipo "Colonna, risposta per Riga" / "Column, response for Row"
  const GRID_RE = /^(.*?),\s*(?:risposta per|response for|respuesta para|réponse pour|antwort für)\s+(.+)$/i;

  function rowLabelOf(group, r) {
    const lb = group.getAttribute('aria-labelledby');
    return (
      clean(group.getAttribute('aria-label')) ||
      (lb ? clean(lb.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ')) : '') ||
      clean(group.innerText).split(' ')[0] ||
      `Riga ${r + 1}`
    );
  }

  function questionImages(item) {
    return [...item.querySelectorAll('img')]
      .filter(img => img.src && /^https:/.test(img.src) && (img.naturalWidth || img.width) >= 40)
      .map(img => img.src)
      .slice(0, 4);
  }

  function isImageOnlyItem(item) {
    return !item.querySelector('input, textarea, [role="radio"], [role="checkbox"], [role="listbox"]') && questionImages(item).length > 0;
  }

  function classifyInput(inp) {
    const l = norm(inp.getAttribute('aria-label') || inp.getAttribute('placeholder') || '');
    if (/^(giorno|day|dia|jour|tag)/.test(l)) return 'day';
    if (/^(mese|month|mes|mois|monat)/.test(l)) return 'month';
    if (/^(anno|year|ano|annee|jahr)/.test(l)) return 'year';
    if (/^(ora|ore|hour|hora|heure|stunde)/.test(l)) return 'hour';
    if (/^(minut|minute)/.test(l)) return 'minute';
    if (/^(second|segund|sekund)/.test(l)) return 'second';
    return '';
  }

  // Estrae le domande da un singolo listitem di Google Moduli
  function extractGItem(item, idx, rawItems = [...document.querySelectorAll('div[role="listitem"]')]) {
    const heading = item.querySelector('[role="heading"]');
    if (!heading) return [];
    const rawTitle = clean(heading.innerText);
    const title = rawTitle.replace(/\s*\*$/, '');
    const required = /\*$/.test(rawTitle) || !!item.querySelector('[aria-required="true"]');
    const context = truncate(clean(item.innerText.replace(heading.innerText, '')), 300);
    // Immagini della domanda + quelle di un eventuale blocco "solo immagine" subito sopra
    const images = questionImages(item);
    let ctx = context;
    const prev = rawItems[rawItems.indexOf(item) - 1]; // anche blocchi immagine senza titolo
    if (prev && isImageOnlyItem(prev)) {
      images.push(...questionImages(prev).filter(src => !images.includes(src)));
      const pt = clean(prev.querySelector('[role="heading"]')?.innerText);
      ctx = truncate(`[Immagine nel blocco precedente${pt ? `: "${pt}"` : ''}] ${context}`, 700);
    }
    const base = { title, context: ctx, required, item, images: images.slice(0, 6) };
    const out = [];

    // --- Griglie (scelta multipla o caselle) ---
    const cells = [...item.querySelectorAll('[role="radio"], [role="checkbox"]')];
    const gridCells = cells.filter(c => GRID_RE.test(c.getAttribute('aria-label') || ''));
    const rGroups = [...item.querySelectorAll('[role="radiogroup"]')];
    const cGroups = [...item.querySelectorAll('[role="group"]')].filter(g => g.querySelector('[role="checkbox"]'));
    const groups = rGroups.length > 1 ? rGroups : cGroups.length > 1 ? cGroups : null;

    if (groups || (gridCells.length && gridCells.length === cells.length && new Set(gridCells.map(c => c.getAttribute('aria-label').match(GRID_RE)[2])).size > 1)) {
      let rows;
      if (groups) {
        rows = groups.map((g, r) => ({ label: rowLabelOf(g, r), els: [...g.querySelectorAll('[role="radio"], [role="checkbox"]')], anchor: g }));
      } else {
        const map = new Map();
        gridCells.forEach(c => {
          const row = c.getAttribute('aria-label').match(GRID_RE)[2];
          if (!map.has(row)) map.set(row, []);
          map.get(row).push(c);
        });
        rows = [...map].map(([label, els]) => ({ label, els, anchor: null }));
      }
      const multi = rows[0].els[0].getAttribute('role') === 'checkbox';
      rows.forEach((row, r) => {
        out.push({
          ...base,
          id: `q${idx}_${r}`,
          title: `${title} — riga: ${row.label}`,
          type: multi ? 'griglia_caselle' : 'griglia_scelta',
          options: row.els.map(c => {
            const m = (c.getAttribute('aria-label') || '').match(GRID_RE);
            return clean(gOptValue(c) || (m ? m[1] : c.getAttribute('aria-label')));
          }),
          els: row.els,
          anchor: row.anchor,
          multi
        });
      });
      return out;
    }

    const otherInput = item.querySelector('input[type="text"]');

    // --- Scelta multipla / scala lineare / valutazione ---
    const radios = [...item.querySelectorAll('[role="radio"]')];
    if (radios.length) {
      const options = radios.map(gOptLabel);
      const numeric = options.every(o => /^\d+$/.test(o));
      out.push({
        ...base,
        id: `q${idx}`,
        type: numeric ? 'scala' : 'scelta_singola',
        options,
        els: radios,
        otherIdx: radios.findIndex(r => gOptValue(r) === OTHER),
        otherInput
      });
      return out;
    }

    // --- Caselle di controllo ---
    const boxes = [...item.querySelectorAll('[role="checkbox"]')];
    if (boxes.length) {
      out.push({
        ...base,
        id: `q${idx}`,
        type: 'scelta_multipla',
        options: boxes.map(gOptLabel),
        els: boxes,
        multi: true,
        otherIdx: boxes.findIndex(b => gOptValue(b) === OTHER),
        otherInput
      });
      return out;
    }

    // --- Data / ora / durata ---
    const dateInput = item.querySelector('input[type="date"]');
    const parts = { date: dateInput };
    item.querySelectorAll('input:not([type="hidden"]):not([type="date"])').forEach(inp => {
      const k = classifyInput(inp);
      if (k && !parts[k]) parts[k] = inp;
    });
    const hasDate = parts.date || parts.day || parts.month;
    const hasTime = parts.hour || parts.minute;
    const listboxes = [...item.querySelectorAll('[role="listbox"]')];
    if (hasDate || hasTime) {
      if (hasTime && listboxes.length) parts.ampm = listboxes[0];
      let type = 'data';
      if (hasDate && hasTime) type = 'data_ora';
      else if (hasTime) type = parts.second ? 'durata' : 'ora';
      const noYear = hasDate && !parts.date && !parts.year;
      out.push({ ...base, id: `q${idx}`, type, parts, noYear });
      return out;
    }

    // --- Menu a tendina ---
    if (listboxes.length) {
      const listbox = listboxes[0];
      const seen = new Set();
      const options = [];
      listbox.querySelectorAll('[role="option"]').forEach(o => {
        const v = o.getAttribute('data-value');
        if (v && !seen.has(v)) { seen.add(v); options.push(v); }
      });
      out.push({ ...base, id: `q${idx}`, type: 'menu_a_tendina', options, listbox });
      return out;
    }

    // --- Paragrafo ---
    const ta = item.querySelector('textarea');
    if (ta) {
      out.push({ ...base, id: `q${idx}`, type: 'testo_lungo', el: ta });
      return out;
    }

    // --- Risposta breve (testo, email, numero, URL…) ---
    const input = item.querySelector('input[type="text"], input[type="email"], input[type="number"], input[type="url"], input[type="tel"]');
    if (input) {
      const t = input.type === 'email' ? 'email' : input.type === 'number' ? 'numero' : input.type === 'url' ? 'url' : 'testo_breve';
      out.push({ ...base, id: `q${idx}`, type: t, el: input });
      return out;
    }

    // --- Caricamento file (non supportato) ---
    if (/aggiungi file|add file|carica file|upload/i.test(item.innerText) && item.querySelector('[role="button"]')) {
      out.push({ ...base, id: `q${idx}`, type: 'file', unsupported: 'Le domande con caricamento di file vanno completate a mano.' });
    }
    return out;
  }

  function gItems() {
    return [...document.querySelectorAll('div[role="listitem"]')].filter(it => it.querySelector('[role="heading"]'));
  }

  function extractGoogleForm() {
    const rawItems = [...document.querySelectorAll('div[role="listitem"]')];
    return gItems().flatMap((item, idx) => extractGItem(item, idx, rawItems));
  }

  // ======================================================================
  //  FORM HTML GENERICI
  // ======================================================================
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'password', 'color', 'range']);

  function labelFor(el) {
    let t = '';
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) t = l.innerText;
    }
    if (!t && el.closest('label')) t = el.closest('label').innerText;
    if (!t && el.getAttribute('aria-labelledby')) {
      t = el.getAttribute('aria-labelledby').split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ');
    }
    if (!t) t = el.getAttribute('aria-label') || el.placeholder || el.title || '';
    if (!t) {
      const prev = el.previousElementSibling;
      if (prev && prev.innerText) t = prev.innerText;
    }
    if (!t) t = el.name || el.id || '';
    return clean(t);
  }

  function groupTitle(els) {
    const first = els[0];
    const fs = first.closest('fieldset');
    if (fs?.querySelector('legend')) return clean(fs.querySelector('legend').innerText);
    const rg = first.closest('[role="radiogroup"], [role="group"]');
    if (rg) {
      const lb = rg.getAttribute('aria-labelledby');
      if (lb) return clean(document.getElementById(lb)?.innerText);
      if (rg.getAttribute('aria-label')) return clean(rg.getAttribute('aria-label'));
    }
    let node = first.parentElement;
    const optText = els.map(labelFor).join(' ');
    for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
      const txt = clean(node.innerText);
      if (txt.length > optText.length + 3) return truncate(clean(txt.replace(optText, '')), 200) || first.name;
    }
    return first.name || 'Domanda';
  }

  function isSensitive(el) {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const nm = `${el.name} ${el.id}`.toLowerCase();
    return ac.startsWith('cc-') || /password|passwd|cvv|cvc|iban|card.?number|otp/.test(nm);
  }

  function extractGenericForm() {
    const out = [];
    const fields = [...document.querySelectorAll('input, textarea, select')].filter(
      el => !SKIP_TYPES.has((el.type || '').toLowerCase()) && !el.disabled && !el.readOnly && isVisible(el) && !isSensitive(el)
    );
    const groups = new Map();
    let n = 0;
    for (const el of fields) {
      const type = (el.type || '').toLowerCase();
      if ((type === 'radio' || type === 'checkbox') && el.name) {
        const key = `${type}:${el.form ? [...document.forms].indexOf(el.form) : -1}:${el.name}`;
        if (!groups.has(key)) {
          groups.set(key, { type, els: [] });
          out.push({ _group: key });
        }
        groups.get(key).els.push(el);
        continue;
      }
      const id = `f${n++}`;
      const required = el.required || el.getAttribute('aria-required') === 'true';
      if (el.tagName === 'SELECT') {
        const options = [...el.options].filter(o => o.value !== '' || o.index > 0).map(o => clean(o.text));
        out.push({ id, title: labelFor(el), type: el.multiple ? 'scelta_multipla' : 'menu_a_tendina', options, el, multi: el.multiple, required });
      } else if (el.tagName === 'TEXTAREA') {
        out.push({ id, title: labelFor(el), type: 'testo_lungo', el, required });
      } else if (type === 'checkbox' || type === 'radio') {
        out.push({ id, title: labelFor(el), type: 'si_no', options: ['Sì', 'No'], el, required });
      } else {
        const map = { email: 'email', number: 'numero', date: 'data', time: 'ora', tel: 'telefono', url: 'url' };
        out.push({ id, title: labelFor(el), type: map[type] || 'testo_breve', el, required });
      }
    }
    return out.map(q => {
      if (!q._group) return q;
      const g = groups.get(q._group);
      const id = `f${n++}`;
      if (g.els.length === 1 && g.type === 'checkbox') {
        return { id, title: labelFor(g.els[0]), type: 'si_no', options: ['Sì', 'No'], el: g.els[0] };
      }
      return {
        id,
        title: groupTitle(g.els),
        type: g.type === 'radio' ? 'scelta_singola' : 'scelta_multipla',
        options: g.els.map(labelFor),
        els: g.els,
        multi: g.type === 'checkbox',
        required: g.els.some(e => e.required)
      };
    });
  }

  function formInfo() {
    if (IS_GFORM) {
      const h = document.querySelector('[role="heading"][aria-level="1"]');
      const title = clean(h?.innerText) || document.title;
      const desc = clean(h?.parentElement?.parentElement?.innerText || '').replace(title, '');
      return { title, description: truncate(desc.trim(), 800), url: location.href };
    }
    return { title: document.title, description: '', url: location.href };
  }

  // ======================================================================
  //  STATO, SERIALIZZAZIONE, COMPILAZIONE
  // ======================================================================
  // Testo della risposta già presente nella domanda ('' se vuota)
  function currentAnswer(q) {
    if (q.unsupported) return '';
    if (q.parts) {
      const p = q.parts;
      const v = el => (el && el.value ? el.value : '');
      let date = v(p.date);
      if (!date && (v(p.day) || v(p.month))) date = `${v(p.year) || '--'}-${pad2(v(p.month))}-${pad2(v(p.day))}`;
      let time = '';
      if (v(p.hour) || v(p.minute)) time = `${v(p.hour)}:${pad2(v(p.minute) || 0)}` + (p.second ? `:${pad2(v(p.second) || 0)}` : '');
      return clean(`${date} ${time}`);
    }
    if (q.els) {
      return q.els
        .map((el, k) => {
          if (!isChecked(el)) return null;
          if (k === q.otherIdx) return 'Altro: ' + (q.otherInput?.value || '');
          return q.options[k];
        })
        .filter(x => x != null)
        .join(', ');
    }
    if (q.listbox) {
      const sel = q.listbox.querySelector('[role="option"][aria-selected="true"]');
      return sel?.getAttribute('data-value') || '';
    }
    if (q.type === 'si_no') return q.el.checked ? 'Sì' : '';
    if (q.el instanceof HTMLSelectElement) {
      return [...q.el.selectedOptions].filter(o => o.value !== '' || o.index > 0).map(o => clean(o.text)).join(', ');
    }
    return q.el ? clean(q.el.value) : '';
  }

  function serialize(q, imageRefs) {
    const o = { id: q.id, domanda: q.title, tipo: q.type };
    if (q.options) o.opzioni = q.options;
    if (q.otherIdx >= 0) o.ha_opzione_altro = true;
    if (q.noYear) o.nota = 'La data non richiede l\'anno.';
    if (q.context) o.contesto = q.context;
    if (q.required) o.obbligatoria = true;
    const cur = currentAnswer(q);
    if (cur) o.risposta_attuale = cur;
    if (q.images?.length) {
      o.immagini = q.images.map(src => {
        if (!imageRefs.has(src)) imageRefs.set(src, `IMG${imageRefs.size + 1}`);
        return imageRefs.get(src);
      });
    }
    return o;
  }

  // Aspetta che una condizione diventi vera, controllando ogni 20 ms (al massimo "ms")
  async function waitFor(cond, ms) {
    const end = Date.now() + ms;
    for (;;) {
      const v = cond();
      if (v || Date.now() > end) return v;
      await sleep(20);
    }
  }

  async function selectGoogleListbox(listbox, value) {
    const isSelected = () =>
      [...listbox.querySelectorAll('[role="option"][aria-selected="true"]')].some(o => o.getAttribute('data-value') === value);
    if (isSelected()) return true;
    const visibleOption = () =>
      [...listbox.querySelectorAll('[role="option"]')].reverse().find(o => o.getAttribute('data-value') === value && isVisible(o));
    fireMouse(listbox);
    const target = (await waitFor(visibleOption, 800)) ||
      [...listbox.querySelectorAll('[role="option"]')].find(o => o.getAttribute('data-value') === value);
    if (!target) return false;
    fireMouse(target);
    await waitFor(isSelected, 600);
    await sleep(30); // lascia chiudere il menu
    return true;
  }

  async function fillParts(q, answer) {
    const p = q.parts;
    let ok = false;
    if (q.type === 'data' || q.type === 'data_ora') {
      const d = parseDate(answer);
      if (d) {
        if (p.date && d.y) { setValue(p.date, `${d.y}-${d.m}-${d.d}`); ok = true; }
        if (p.day) { setValue(p.day, d.d); ok = true; }
        if (p.month) { setValue(p.month, d.m); ok = true; }
        if (p.year && d.y) setValue(p.year, d.y);
      }
    }
    if (q.type !== 'data') {
      const t = parseTime(q.type === 'data_ora' ? answer.replace(/^\S*\d{4}\S*\s*/, '') : answer);
      if (t) {
        let h = t.h;
        if (p.ampm) {
          const pm = h >= 12;
          h = h % 12 || 12;
          const opts = [...p.ampm.querySelectorAll('[role="option"]')].map(o => o.getAttribute('data-value')).filter(Boolean);
          const want = opts.find(v => (pm ? /^p/i : /^a/i).test(v));
          if (want) await selectGoogleListbox(p.ampm, want);
        }
        if (p.hour) setValue(p.hour, q.type === 'durata' ? String(h) : pad2(h));
        if (p.minute) setValue(p.minute, pad2(t.min));
        if (p.second) setValue(p.second, pad2(t.s));
        ok = true;
      }
    }
    return ok;
  }

  async function fill(q, a) {
    if (q.unsupported) return false;
    const answer = clean(a.risposta);
    if (q.parts) return fillParts(q, answer);

    if (q.multi) {
      const choices = Array.isArray(a.scelte) && a.scelte.length ? a.scelte : answer.split(/\s*[,;\n]\s*/);
      const want = new Set();
      const unmatched = [];
      for (const c of choices) {
        const i = matchOption(q.options, c);
        if (i >= 0) want.add(i);
        else if (clean(c)) unmatched.push(clean(c));
      }
      if (unmatched.length && q.otherIdx >= 0) want.add(q.otherIdx);
      if (!want.size) return false;
      if (q.el instanceof HTMLSelectElement) {
        [...q.el.options].filter(o => o.value !== '' || o.index > 0).forEach((o, k) => (o.selected = want.has(k)));
        q.el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      for (let k = 0; k < q.els.length; k++) await toggle(q.els[k], want.has(k));
      if (q.otherIdx >= 0 && q.otherInput) {
        if (unmatched.length) setValue(q.otherInput, unmatched.join(', '));
        else if (q.otherInput.value) setValue(q.otherInput, '');
      }
      return true;
    }

    switch (q.type) {
      case 'scelta_singola':
      case 'scala':
      case 'griglia_scelta': {
        const i = matchOption(q.options, answer || a.scelte?.[0]);
        if (i < 0 && q.otherIdx >= 0 && answer) {
          await toggle(q.els[q.otherIdx], true);
          if (q.otherInput) setValue(q.otherInput, answer);
          return true;
        }
        if (i < 0) return false;
        if (q.otherInput && i !== q.otherIdx && q.otherInput.value) setValue(q.otherInput, '');
        if (q.els[i].tagName === 'INPUT') { q.els[i].click(); return q.els[i].checked; }
        return toggle(q.els[i], true);
      }
      case 'menu_a_tendina': {
        const i = matchOption(q.options, answer);
        if (i < 0) return false;
        if (q.listbox) return selectGoogleListbox(q.listbox, q.options[i]);
        const opt = [...q.el.options].filter(o => o.value !== '' || o.index > 0)[i];
        setValue(q.el, opt.value);
        return true;
      }
      case 'si_no': {
        const yes = /^(si|yes|true|vero|1|accetto|ok)\b/.test(norm(answer));
        if (q.el.type === 'checkbox') return toggle(q.el, yes);
        if (yes) q.el.click();
        else q.el.checked = false;
        return true;
      }
      case 'data': {
        const d = parseDate(answer);
        if (!d || !d.y) return false;
        setValue(q.el, `${d.y}-${d.m}-${d.d}`);
        return true;
      }
      case 'ora': {
        const t = parseTime(answer);
        if (!t) return false;
        setValue(q.el, `${pad2(t.h)}:${pad2(t.min)}`);
        return true;
      }
      case 'numero': {
        const num = (answer.match(/-?\d+(?:[.,]\d+)?/) || [''])[0].replace(',', '.');
        if (!num) return false;
        setValue(q.el, num);
        return true;
      }
      default: {
        if (!answer || !q.el) return false;
        setValue(q.el, answer);
        return true;
      }
    }
  }

  // ======================================================================
  //  ESECUZIONE (nessun elemento viene mostrato sulla pagina)
  // ======================================================================
  const log = (...a) => console.debug('[GhostAnswer]', ...a);

  // Esito dell'ultima esecuzione: lo mostra il popup (mai la pagina)
  function saveLastRun(kind, ok, info) {
    try {
      chrome.storage.local.set({ lastRun: { when: Date.now(), kind, ok, info } });
    } catch { /* estensione aggiornata: ignora */ }
  }

  // Invia le domande a Gemini e inserisce le risposte (sovrascrive quelle sbagliate)
  // ---------- Risposte: cache, richieste in corso, avanzamento ----------
  // Niente pre-caricamento: si chiede a Gemini solo quando l'utente fa doppio clic o "Compila tutto".
  // Le risposte già ottenute restano in memoria per questa pagina.
  // "inflight" ricorda quali domande sono già state chieste e stanno aspettando:
  // un secondo doppio clic (o "Compila tutto") aspetta quella richiesta invece di farne un'altra.
  const answerCache = new Map();
  const inflight = new Map(); // firma domanda -> promessa
  let cancelGen = 0;          // aumenta quando l'utente preme "Annulla"
  const sig = q => [q.title, q.type, (q.options || []).join('§')].join('|');

  const progress = status => {
    try { chrome.runtime.sendMessage({ type: 'GFF_PROGRESS', status }).catch(() => {}); } catch { /* scollegato */ }
  };

  // Chi aspetta la risposta di una domanda specifica (firma -> lista di funzioni)
  const waiters = new Map();
  const partialHandlers = new Map(); // id richiesta -> funzione che riceve le risposte in streaming
  let reqCounter = 0;

  function storeAnswer(q, a) {
    answerCache.set(sig(q), a);
    const list = waiters.get(sig(q));
    if (list) {
      waiters.delete(sig(q));
      list.forEach(fn => fn(a));
    }
  }

  // Avvia (se serve) le richieste per queste domande. Non aspetta: le risposte arrivano una per una.
  function requestAnswers(qs, kind) {
    const toAsk = qs.filter(q => !answerCache.has(sig(q)) && !inflight.has(sig(q)));
    if (!toAsk.length) return;
    const reqId = `${Date.now()}-${++reqCounter}`;
    partialHandlers.set(reqId, answers => {
      for (const a of answers) {
        const q = toAsk.find(x => x.id === a.id);
        if (q && !answerCache.has(sig(q))) storeAnswer(q, a);
      }
    });
    const imageRefs = new Map();
    const payloadQs = toAsk.map(q => serialize(q, imageRefs));
    const ask = chrome.runtime.sendMessage({
      type: 'GFF_ASK',
      kind,
      reqId,
      payload: { form: formInfo(), questions: payloadQs, images: [...imageRefs].map(([url, ref]) => ({ ref, url })) }
    });
    // rete di sicurezza: se l'estensione non risponde affatto, la richiesta non resta appesa
    const guard = new Promise((_, rej) => setTimeout(() => rej(new Error('Nessuna risposta: riprova.')), 120000));
    const p = Promise.race([ask, guard])
      .catch(e => {
        // il servizio dell'estensione si è chiuso o riavviato a metà richiesta
        if (/message port closed|Receiving end does not exist|Could not establish connection|context invalidated/i.test(e?.message || '')) {
          throw new Error('Connessione con l\'estensione interrotta: riprova.');
        }
        throw e;
      })
      .then(resp => {
        if (!resp?.ok) throw Object.assign(new Error(resp?.error || 'Errore sconosciuto.'), { cancelled: resp?.cancelled });
        partialHandlers.get(reqId)?.(resp.answers); // eventuali risposte non ancora arrivate in streaming
      })
      .finally(() => {
        partialHandlers.delete(reqId);
        toAsk.forEach(q => inflight.delete(sig(q)));
      });
    p.catch(() => {});
    toAsk.forEach(q => inflight.set(sig(q), p));
  }

  // Restituisce la risposta di una domanda appena disponibile (null se Gemini non l'ha data)
  function answerFor(q) {
    if (answerCache.has(sig(q))) return Promise.resolve(answerCache.get(sig(q)));
    const req = inflight.get(sig(q));
    if (!req) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      if (!waiters.has(sig(q))) waiters.set(sig(q), []);
      waiters.get(sig(q)).push(resolve);
      req.then(() => resolve(answerCache.get(sig(q)) || null), reject);
    });
  }

  // Sovraccarico: si ferma tutto e si riparte da zero (nessuna risposta o richiesta rimasta in memoria)
  function resetPage() {
    cancelGen++;          // interrompe le compilazioni in corso
    inflight.clear();     // dimentica le richieste in attesa
    answerCache.clear();  // dimentica le risposte già ricevute
    waiters.clear();
    partialHandlers.clear();
    busyItems.clear();
    busyAll = false;
    log('ripartito da zero dopo un sovraccarico');
  }

  // Chiede (se serve) e compila ogni domanda appena arriva la sua risposta, aggiornando il popup
  async function answerQuestions(questions, kind) {
    const askable = questions.filter(q => !q.unsupported);
    if (!askable.length) return { total: 0, filled: 0, corrected: 0 };
    const gen = cancelGen;
    const cancelled = () => Object.assign(new Error('Annullato.'), { cancelled: true });

    const needed = askable.filter(q => !answerCache.has(sig(q))).length;
    if (!needed) progress({ reset: true, busy: true, phase: 'filling', kind, done: 0, total: askable.length, startedAt: Date.now() });
    requestAnswers(askable, kind);

    let filled = 0;
    let corrected = 0;
    let done = 0;
    let firstError = null;
    for (const q of askable) {
      let a = null;
      try {
        a = await answerFor(q); // arriva in streaming: si compila mentre Gemini scrive le altre
      } catch (e) {
        firstError = e; // errore della richiesta (sovraccarico, chiave, ecc.): inutile aspettare le altre
        break;
      }
      if (gen !== cancelGen) throw cancelled();
      if (a) {
        const before = currentAnswer(q);
        let ok = false;
        try { ok = await fill(q, { ...a, id: q.id }); } catch (e) { log('errore compilazione', q.id, e); }
        if (ok) {
          filled++;
          if (before && norm(before) !== norm(currentAnswer(q))) corrected++;
        }
      }
      done++;
      if (askable.length > 1) progress({ busy: true, phase: 'filling', kind, done, total: askable.length });
    }
    if (firstError && (!filled || gen !== cancelGen)) throw firstError;
    if (gen !== cancelGen) throw cancelled();
    progress({ busy: false, phase: 'done', kind, filled, total: askable.length, corrected, endedAt: Date.now() });
    return { total: askable.length, filled, corrected };
  }

  // ---------- Compila tutto il modulo ----------
  async function runAll() {
    if (busyAll) return { ok: false, error: 'Già in esecuzione.' };
    busyAll = true;
    try {
      const all = IS_GFORM ? extractGoogleForm() : extractGenericForm();
      if (!all.some(q => !q.unsupported)) throw new Error('Nessuna domanda trovata in questa pagina.');
      const r = await answerQuestions(all, 'compila tutto');
      saveLastRun('compila tutto', true, `Inserite ${r.filled} risposte su ${r.total}.`);
      return { ok: true, ...r };
    } catch (e) {
      log(e);
      saveLastRun('compila tutto', false, e.message || String(e));
      progress({ busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message || String(e), endedAt: Date.now() });
      return { ok: false, error: e.message || String(e) };
    } finally {
      busyAll = false;
    }
  }

  // ---------- Doppio clic: una sola domanda ----------
  function questionsForTarget(target) {
    if (IS_GFORM) {
      const item = target.closest('div[role="listitem"]');
      if (!item) return { key: null, qs: [] };
      const idx = gItems().indexOf(item);
      return { key: item, qs: idx >= 0 ? extractGItem(item, idx) : [] };
    }
    // form generici: individua il campo a cui si riferisce il clic
    let field = target.closest('input, select, textarea');
    if (!field) {
      const label = target.closest('label');
      if (label) field = label.control || label.querySelector('input, select, textarea');
    }
    if (!field) {
      const fs = target.closest('fieldset, [role="radiogroup"], [role="group"]');
      if (fs) field = fs.querySelector('input, select, textarea');
    }
    if (!field) return { key: null, qs: [] };
    const q = extractGenericForm().find(q => q.el === field || q.els?.includes(field));
    return { key: field, qs: q ? [q] : [] };
  }

  async function runSingle(key, qs) {
    if (busyItems.has(key)) return;
    busyItems.add(key);
    try {
      const r = await answerQuestions(qs, 'doppio clic');
      saveLastRun('doppio clic', r.filled === r.total, r.filled === r.total ? 'Risposta inserita.' : 'Risposta ricevuta ma non inserita in questo tipo di domanda.');
    } catch (e) {
      log(e);
      saveLastRun('doppio clic', false, e.message || String(e));
      progress({ busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message || String(e), endedAt: Date.now() });
    } finally {
      busyItems.delete(key);
    }
  }

  let dblClickEnabled = true;
  chrome.storage.local.get({ dblClick: true }).then(s => (dblClickEnabled = s.dblClick));
  chrome.storage.onChanged.addListener(ch => {
    if (ch.dblClick) dblClickEnabled = ch.dblClick.newValue !== false;
  });

  // Al primo clic su una domanda "scalda" la connessione: il doppio clic che segue parte subito
  let lastWarm = 0;
  document.addEventListener(
    'mousedown',
    e => {
      if (!dblClickEnabled || !alive() || Date.now() - lastWarm < 15000) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      const inQuestion = IS_GFORM ? t.closest('div[role="listitem"]') : t.closest('label, fieldset, input, select, textarea');
      if (!inQuestion) return;
      lastWarm = Date.now();
      try { chrome.runtime.sendMessage({ type: 'GFF_WARM' }).catch(() => {}); } catch { /* scollegato */ }
    },
    true
  );

  document.addEventListener(
    'dblclick',
    e => {
      if (!dblClickEnabled || !alive()) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      // nei campi di testo il doppio clic serve a selezionare le parole
      if (t.closest('textarea, [contenteditable="true"]') || (t.matches('input') && !/^(radio|checkbox)$/i.test(t.type))) return;
      const { key, qs } = questionsForTarget(t);
      if (!key || !qs.length) return;
      // toglie subito l'evidenziazione del testo creata dal doppio clic
      window.getSelection()?.removeAllRanges();
      runSingle(key, qs);
    },
    true
  );

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (!alive()) return;
    if (msg.type === 'GFF_PING') { sendResponse({ ok: true }); return; }
    if (msg.type === 'GFF_RUN') { runAll().then(sendResponse); return true; }
    if (msg.type === 'GFF_CANCEL') { cancelGen++; sendResponse({ ok: true }); return; }
    if (msg.type === 'GFF_RESET') { resetPage(); sendResponse({ ok: true }); return; }
    if (msg.type === 'GFF_PARTIAL') { partialHandlers.get(msg.reqId)?.(msg.answers || []); return; }
  });
})();
