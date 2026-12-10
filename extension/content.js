// Content script: reads the questions, asks the service worker for the answers and fills in the fields.
// - Double-click on a question    -> answers only that one
// - Popup "Fill the whole form"   -> answers every question on the page
// It adds nothing visible to the page: it only fills in the answers.
(() => {
  // If the extension was updated, the old script left in the tab is "disconnected":
  // in that case the new script must start anyway.
  const alive = () => {
    try { return !!chrome.runtime?.id; } catch { return false; }
  };
  if (window.__gffAlive && window.__gffAlive()) return;
  window.__gffAlive = alive;

  const IS_GFORM = location.hostname === 'docs.google.com' && location.pathname.includes('/forms/');
  let busyAll = false;
  const busyItems = new Set();

  // ---------- utilities ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const norm = s =>
    String(s ?? '')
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
  //  GOOGLE FORMS
  //  The patterns below match the page text in several languages (Italian, English,
  //  Spanish, French, German): keep them multilingual.
  // ======================================================================
  const OTHER = '__other_option__';

  function gOptValue(el) {
    return el.getAttribute('data-answer-value') ?? el.getAttribute('data-value');
  }
  function gOptLabel(el) {
    const v = gOptValue(el);
    if (v === OTHER) return 'Other';
    return clean(v || el.getAttribute('aria-label') || el.innerText);
  }

  // Grid cells have an aria-label like "Column, response for Row" / "Colonna, risposta per Riga"
  const GRID_RE = /^(.*?),\s*(?:risposta per|response for|respuesta para|réponse pour|antwort für)\s+(.+)$/i;

  function rowLabelOf(group, r) {
    const lb = group.getAttribute('aria-labelledby');
    return (
      clean(group.getAttribute('aria-label')) ||
      (lb ? clean(lb.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ')) : '') ||
      clean(group.innerText).split(' ')[0] ||
      `Row ${r + 1}`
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

  // Extracts the questions from a single Google Forms listitem
  function extractGItem(item, idx, rawItems = [...document.querySelectorAll('div[role="listitem"]')]) {
    const heading = item.querySelector('[role="heading"]');
    if (!heading) return [];
    const rawTitle = clean(heading.innerText);
    const title = rawTitle.replace(/\s*\*$/, '');
    const required = /\*$/.test(rawTitle) || !!item.querySelector('[aria-required="true"]');
    const context = truncate(clean(item.innerText.replace(heading.innerText, '')), 300);
    // Images of the question + those of an "image only" block right above it
    const images = questionImages(item);
    let ctx = context;
    const prev = rawItems[rawItems.indexOf(item) - 1]; // includes image blocks without a title
    if (prev && isImageOnlyItem(prev)) {
      images.push(...questionImages(prev).filter(src => !images.includes(src)));
      const pt = clean(prev.querySelector('[role="heading"]')?.innerText);
      ctx = truncate(`[Image in the previous block${pt ? `: "${pt}"` : ''}] ${context}`, 700);
    }
    const base = { title, context: ctx, required, item, images: images.slice(0, 6) };
    const out = [];

    // --- Grids (multiple choice or checkboxes) ---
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
      rows = rows.filter(row => row.els.length);
      if (!rows.length) return out;
      const multi = rows[0].els[0].getAttribute('role') === 'checkbox';
      rows.forEach((row, r) => {
        out.push({
          ...base,
          id: `q${idx}_${r}`,
          title: `${title} — row: ${row.label}`,
          type: multi ? 'grid_checkbox' : 'grid_choice',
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

    // --- Multiple choice / linear scale / rating ---
    const radios = [...item.querySelectorAll('[role="radio"]')];
    if (radios.length) {
      const options = radios.map(gOptLabel);
      const numeric = options.every(o => /^\d+$/.test(o));
      out.push({
        ...base,
        id: `q${idx}`,
        type: numeric ? 'scale' : 'single_choice',
        options,
        els: radios,
        otherIdx: radios.findIndex(r => gOptValue(r) === OTHER),
        otherInput
      });
      return out;
    }

    // --- Checkboxes ---
    const boxes = [...item.querySelectorAll('[role="checkbox"]')];
    if (boxes.length) {
      out.push({
        ...base,
        id: `q${idx}`,
        type: 'multi_select',
        options: boxes.map(gOptLabel),
        els: boxes,
        multi: true,
        otherIdx: boxes.findIndex(b => gOptValue(b) === OTHER),
        otherInput
      });
      return out;
    }

    // --- Date / time / duration ---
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
      let type = 'date';
      if (hasDate && hasTime) type = 'date_time';
      else if (hasTime) type = parts.second ? 'duration' : 'time';
      const noYear = hasDate && !parts.date && !parts.year;
      out.push({ ...base, id: `q${idx}`, type, parts, noYear });
      return out;
    }

    // --- Dropdown ---
    if (listboxes.length) {
      const listbox = listboxes[0];
      const seen = new Set();
      const options = [];
      listbox.querySelectorAll('[role="option"]').forEach(o => {
        const v = o.getAttribute('data-value');
        if (v && !seen.has(v)) { seen.add(v); options.push(v); }
      });
      out.push({ ...base, id: `q${idx}`, type: 'dropdown', options, listbox });
      return out;
    }

    // --- Paragraph ---
    const ta = item.querySelector('textarea');
    if (ta) {
      out.push({ ...base, id: `q${idx}`, type: 'paragraph', el: ta });
      return out;
    }

    // --- Short answer (text, email, number, URL…) ---
    const input = item.querySelector('input[type="text"], input[type="email"], input[type="number"], input[type="url"], input[type="tel"]');
    if (input) {
      const t = input.type === 'email' ? 'email' : input.type === 'number' ? 'number' : input.type === 'url' ? 'url' : 'short_text';
      out.push({ ...base, id: `q${idx}`, type: t, el: input });
      return out;
    }

    // --- File upload (not supported) ---
    if (/aggiungi file|add file|carica file|upload/i.test(item.innerText) && item.querySelector('[role="button"]')) {
      out.push({ ...base, id: `q${idx}`, type: 'file', unsupported: 'File upload questions must be completed by hand.' });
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
  //  GENERIC HTML FORMS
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
    return first.name || 'Question';
  }

  // Passwords, payment cards, IBANs, OTP codes, tax/social security numbers: never filled in
  const SENSITIVE_RE = /pass(word|wd|code)|\bpwd\b|cvv|cvc|\bcsc\b|iban|card.?(number|num|no)|cc.?(number|num)|\botp\b|one.?time|security.?code|\bssn\b/;
  function isSensitive(el) {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.startsWith('cc-') || /password|one-time-code/.test(ac)) return true;
    const nm = [el.name, el.id, el.getAttribute('aria-label'), el.placeholder]
      .filter(Boolean).join(' ').toLowerCase().replace(/[_-]+/g, ' ');
    return SENSITIVE_RE.test(nm);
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
        out.push({ id, title: labelFor(el), type: el.multiple ? 'multi_select' : 'dropdown', options, el, multi: el.multiple, required });
      } else if (el.tagName === 'TEXTAREA') {
        out.push({ id, title: labelFor(el), type: 'paragraph', el, required });
      } else if (type === 'checkbox' || type === 'radio') {
        out.push({ id, title: labelFor(el), type: 'yes_no', options: ['Yes', 'No'], el, required });
      } else {
        const map = { email: 'email', number: 'number', date: 'date', time: 'time', tel: 'phone', url: 'url' };
        out.push({ id, title: labelFor(el), type: map[type] || 'short_text', el, required });
      }
    }
    return out.map(q => {
      if (!q._group) return q;
      const g = groups.get(q._group);
      const id = `f${n++}`;
      if (g.els.length === 1 && g.type === 'checkbox') {
        return { id, title: labelFor(g.els[0]), type: 'yes_no', options: ['Yes', 'No'], el: g.els[0] };
      }
      return {
        id,
        title: groupTitle(g.els),
        type: g.type === 'radio' ? 'single_choice' : 'multi_select',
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
  //  STATE, SERIALIZATION, FILLING
  // ======================================================================
  // Text of the answer already in the question ('' if empty)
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
          if (k === q.otherIdx) return 'Other: ' + (q.otherInput?.value || '');
          return q.options[k];
        })
        .filter(x => x != null)
        .join(', ');
    }
    if (q.listbox) {
      const sel = q.listbox.querySelector('[role="option"][aria-selected="true"]');
      return sel?.getAttribute('data-value') || '';
    }
    if (q.type === 'yes_no') return q.el.checked ? 'Yes' : '';
    if (q.el instanceof HTMLSelectElement) {
      return [...q.el.selectedOptions].filter(o => o.value !== '' || o.index > 0).map(o => clean(o.text)).join(', ');
    }
    return q.el ? clean(q.el.value) : '';
  }

  function serialize(q, imageRefs) {
    const o = { id: q.id, question: q.title, type: q.type };
    if (q.options) o.options = q.options;
    if (q.otherIdx >= 0) o.has_other_option = true;
    if (q.noYear) o.note = 'The date does not include the year.';
    if (q.context) o.context = q.context;
    if (q.required) o.required = true;
    const cur = currentAnswer(q);
    if (cur) o.current_answer = cur;
    if (q.images?.length) {
      o.images = q.images.map(src => {
        if (!imageRefs.has(src)) imageRefs.set(src, `IMG${imageRefs.size + 1}`);
        return imageRefs.get(src);
      });
    }
    return o;
  }

  // Waits for a condition to become true, checking every 20 ms (at most "ms")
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
    await sleep(30); // let the menu close
    return true;
  }

  async function fillParts(q, answer) {
    const p = q.parts;
    let ok = false;
    if (q.type === 'date' || q.type === 'date_time') {
      const d = parseDate(answer);
      if (d) {
        if (p.date && d.y) { setValue(p.date, `${d.y}-${d.m}-${d.d}`); ok = true; }
        if (p.day) { setValue(p.day, d.d); ok = true; }
        if (p.month) { setValue(p.month, d.m); ok = true; }
        if (p.year && d.y) setValue(p.year, d.y);
      }
    }
    if (q.type !== 'date') {
      const t = parseTime(q.type === 'date_time' ? answer.replace(/^\S*\d{4}\S*\s*/, '') : answer);
      if (t) {
        let h = t.h;
        if (p.ampm) {
          const pm = h >= 12;
          h = h % 12 || 12;
          const opts = [...p.ampm.querySelectorAll('[role="option"]')].map(o => o.getAttribute('data-value')).filter(Boolean);
          const want = opts.find(v => (pm ? /^p/i : /^a/i).test(v));
          if (want) await selectGoogleListbox(p.ampm, want);
        }
        if (p.hour) setValue(p.hour, q.type === 'duration' ? String(h) : pad2(h));
        if (p.minute) setValue(p.minute, pad2(t.min));
        if (p.second) setValue(p.second, pad2(t.s));
        ok = true;
      }
    }
    return ok;
  }

  async function fill(q, a) {
    if (q.unsupported) return false;
    const answer = clean(a.answer);
    if (q.parts) return fillParts(q, answer);
    if (q.type === 'paragraph') {
      const text = String(a.answer ?? '').trim(); // keep the line breaks of long answers
      if (!text || !q.el) return false;
      setValue(q.el, text);
      return true;
    }

    if (q.multi) {
      const choices = Array.isArray(a.choices) && a.choices.length ? a.choices : answer.split(/\s*[,;\n]\s*/);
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
      case 'single_choice':
      case 'scale':
      case 'grid_choice': {
        const i = matchOption(q.options, answer || a.choices?.[0]);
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
      case 'dropdown': {
        const i = matchOption(q.options, answer);
        if (i < 0) return false;
        if (q.listbox) return selectGoogleListbox(q.listbox, q.options[i]);
        const opt = [...q.el.options].filter(o => o.value !== '' || o.index > 0)[i];
        setValue(q.el, opt.value);
        return true;
      }
      case 'yes_no': {
        // also accepts the Italian words, in case the AI answers in the language of the form
        const yes = /^(yes|true|si|vero|1|accetto|accept|agree|ok)\b/.test(norm(answer));
        if (q.el.type === 'checkbox') return toggle(q.el, yes);
        if (yes) q.el.click();
        else if (q.el.checked) {
          q.el.checked = false;
          q.el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return true;
      }
      case 'date': {
        const d = parseDate(answer);
        if (!d || !d.y) return false;
        setValue(q.el, `${d.y}-${d.m}-${d.d}`);
        return true;
      }
      case 'time': {
        const t = parseTime(answer);
        if (!t) return false;
        setValue(q.el, `${pad2(t.h)}:${pad2(t.min)}`);
        return true;
      }
      case 'number': {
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
  //  EXECUTION (nothing is ever shown on the page)
  // ======================================================================
  const log = (...a) => console.debug('[GhostAnswer]', ...a);

  // ---------- Answers: cache, requests in progress, progress ----------
  // No pre-loading: the AI is asked only when the user double-clicks or uses "Fill the whole form".
  // Answers already received stay in memory for this page.
  // "inflight" remembers which questions have already been asked and are waiting:
  // a second double-click (or "Fill the whole form") waits for that request instead of making another one.
  const answerCache = new Map();
  const inflight = new Map(); // question signature -> promise
  let cancelGen = 0;          // increases when the user presses "Cancel"
  const sig = q => [q.title, q.type, (q.options || []).join('§')].join('|');

  const progress = status => {
    try { chrome.runtime.sendMessage({ type: 'GFF_PROGRESS', status }).catch(() => {}); } catch { /* disconnected */ }
  };

  // Who is waiting for the answer to a specific question (signature -> list of functions)
  const waiters = new Map();
  const partialHandlers = new Map(); // request id -> function receiving the streamed answers
  let reqCounter = 0;
  const GUARD_MS = 300000; // longer than the worst case of the service worker (queue + up to 120 s of reasoning + retries)

  function storeAnswer(q, a) {
    answerCache.set(sig(q), a);
    const list = waiters.get(sig(q));
    if (list) {
      waiters.delete(sig(q));
      list.forEach(fn => fn(a));
    }
  }

  // Starts (if needed) the requests for these questions. Doesn't wait: answers arrive one by one.
  function requestAnswers(qs, kind) {
    const toAsk = qs.filter(q => !answerCache.has(sig(q)) && !inflight.has(sig(q)));
    if (!toAsk.length) return;
    const reqId = `${Date.now()}-${++reqCounter}`;
    const byId = new Map(toAsk.map(q => [q.id, q]));
    // safety net: if the extension gives no sign of life for too long, the request doesn't hang forever.
    // Every streamed answer restarts the count, so a long but working request is never cut off.
    let guardTimer = null;
    let guardReject = null;
    const armGuard = () => {
      clearTimeout(guardTimer);
      guardTimer = setTimeout(() => guardReject?.(new Error('No response: try again.')), GUARD_MS);
    };
    const guard = new Promise((_, rej) => { guardReject = rej; });
    partialHandlers.set(reqId, answers => {
      armGuard();
      for (const a of Array.isArray(answers) ? answers : []) {
        const q = a && byId.get(a.id);
        if (q && !answerCache.has(sig(q))) storeAnswer(q, a);
      }
    });
    const imageRefs = new Map();
    const payloadQs = toAsk.map(q => serialize(q, imageRefs));
    let ask;
    try {
      ask = chrome.runtime.sendMessage({
        type: 'GFF_ASK',
        kind,
        reqId,
        payload: { form: formInfo(), questions: payloadQs, images: [...imageRefs].map(([url, ref]) => ({ ref, url })) }
      });
    } catch (e) {
      ask = Promise.reject(e); // extension updated or reloaded: the old script is disconnected
    }
    armGuard();
    const p = Promise.race([ask, guard])
      .catch(e => {
        // the extension's service closed or restarted in the middle of the request
        if (/message port closed|Receiving end does not exist|Could not establish connection|context invalidated/i.test(e?.message || '')) {
          throw new Error('Connection with the extension interrupted: try again.');
        }
        throw e;
      })
      .then(resp => {
        if (!resp?.ok) throw Object.assign(new Error(resp?.error || 'Unknown error.'), { cancelled: resp?.cancelled });
        partialHandlers.get(reqId)?.(resp.answers); // any answers that didn't arrive through the stream
      })
      .finally(() => {
        clearTimeout(guardTimer);
        partialHandlers.delete(reqId);
        toAsk.forEach(q => {
          inflight.delete(sig(q));
          if (!answerCache.has(sig(q))) waiters.delete(sig(q)); // nobody will answer them any more
        });
      });
    p.catch(() => {});
    toAsk.forEach(q => inflight.set(sig(q), p));
  }

  // Returns the answer to a question as soon as it is available (null if the AI didn't give one)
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

  // Overload: stop everything and start again from scratch (no answer or request kept in memory)
  function resetPage() {
    cancelGen++;          // interrupts the filling in progress
    inflight.clear();     // forgets the pending requests
    answerCache.clear();  // forgets the answers already received
    waiters.clear();
    partialHandlers.clear();
    busyItems.clear();
    busyAll = false;
    log('restarted from scratch after an overload');
  }

  // Asks (if needed) and fills in each question as soon as its answer arrives, updating the popup
  async function answerQuestions(questions, kind) {
    const askable = questions.filter(q => !q.unsupported);
    if (!askable.length) return { total: 0, filled: 0, corrected: 0 };
    const gen = cancelGen;
    const cancelled = () => Object.assign(new Error('Cancelled.'), { cancelled: true });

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
        a = await answerFor(q); // streamed: we fill in while the AI writes the others
      } catch (e) {
        // request error (overload, key, etc.): this question has no answer, but the ones
        // already received before the error are still filled in (it costs no waiting)
        firstError = firstError || e;
      }
      if (gen !== cancelGen) throw firstError || cancelled(); // cancelled, or reset after an overload
      if (a) {
        const before = currentAnswer(q);
        let ok = false;
        try { ok = await fill(q, { ...a, id: q.id }); } catch (e) { log('fill error', q.id, e); }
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
    // some answers were filled in even though the request failed: say why the others are missing
    progress({ busy: false, phase: 'done', kind, filled, total: askable.length, corrected, message: firstError?.message || '', endedAt: Date.now() });
    return { total: askable.length, filled, corrected };
  }

  // ---------- Fill the whole form ----------
  async function runAll() {
    if (busyAll) return { ok: false, error: 'Already running.' };
    busyAll = true;
    try {
      const all = IS_GFORM ? extractGoogleForm() : extractGenericForm();
      if (!all.some(q => !q.unsupported)) throw new Error('No questions found on this page.');
      const r = await answerQuestions(all, 'fill all');
      return { ok: true, ...r };
    } catch (e) {
      log(e);
      progress({ busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message || String(e), endedAt: Date.now() });
      return { ok: false, error: e.message || String(e) };
    } finally {
      busyAll = false;
    }
  }

  // ---------- Double-click: a single question ----------
  function questionsForTarget(target) {
    if (IS_GFORM) {
      const item = target.closest('div[role="listitem"]');
      if (!item) return { key: null, qs: [] };
      const idx = gItems().indexOf(item);
      return { key: item, qs: idx >= 0 ? extractGItem(item, idx) : [] };
    }
    // generic forms: find the field the click refers to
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
      await answerQuestions(qs, 'double-click');
    } catch (e) {
      log(e);
      progress({ busy: false, phase: e.cancelled ? 'cancelled' : 'error', message: e.message || String(e), endedAt: Date.now() });
    } finally {
      busyItems.delete(key);
    }
  }

  let dblClickEnabled = true;
  chrome.storage.local.get({ dblClick: true }).then(s => (dblClickEnabled = s.dblClick !== false), () => {});
  chrome.storage.onChanged.addListener(ch => {
    if (ch.dblClick) dblClickEnabled = ch.dblClick.newValue !== false;
  });

  // On the first click on a question, "warm up" the connection: the double-click that follows starts at once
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
      try { chrome.runtime.sendMessage({ type: 'GFF_WARM' }).catch(() => {}); } catch { /* disconnected */ }
    },
    true
  );

  document.addEventListener(
    'dblclick',
    e => {
      if (!dblClickEnabled || !alive()) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      // in text fields double-click is used to select words
      if (t.closest('textarea, [contenteditable="true"]') || (t.matches('input') && !/^(radio|checkbox)$/i.test(t.type))) return;
      const { key, qs } = questionsForTarget(t);
      if (!key || !qs.length) return;
      // immediately remove the text highlight created by the double-click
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
