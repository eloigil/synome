// "My records" tab: the user's own records by kind and their documents, with add, edit and delete. Rows select the
// graph node they are about (so the graph and 3D follow). Later features (timelines, dashboards) extend this tab.
import { select, selection, explore } from './selection.js';
import { asOf, recordsChanged, today } from './time.js';
import { openConfirm } from './confirm.js';
import { el, getJson, postJson, ask, flash } from './util.js';
import { DOC_KINDS, MAX_FILE, MAX_FILE_TEXT, AI_OBS_LABEL, statusText, valueWithUnit } from './shared.js';
import { runGrowth, growDialog } from './grow.js';

const SECTIONS = [
  ['result', 'Lab results', ['Date', 'Marker', 'Value', 'Status', 'Range from']],
  ['taking', 'Medications', ['Start', 'End', 'Medication', 'Dose']],
  ['episode', 'Symptoms and conditions', ['Start', 'End', 'Symptom or condition', 'Severity']],
  ['finding', 'Findings stated in reports', ['Date', 'Body part', 'Finding']],
];
// Typing rows from a document: start with one empty row of the likely kind (a finding gets the document's body part),
// and show the document's text (or its X-ray report's) beside the table.
const FIRST_KIND = { 'lab-report': 'result', 'medication-list': 'taking', 'xray-image': 'finding', 'xray-report': 'finding' };
function fromDocument(d, documents) {
  const kind = FIRST_KIND[d.kind] ?? 'result';
  const part = d.shows?.[0];
  const report = d.text ?? documents.find((x) => x.id === d.describedBy)?.text ?? null;
  return openConfirm({ rows: [kind === 'finding' && part ? { kind, targetId: part.id, name: part.name } : { kind }], documentId: d.id, defaultDate: d.date,
    title: `Records from ${d.name}`, sideText: report, sideDoc: d.path ? d : null, intro: 'Type the values from this document; they are linked to it. Nothing is saved until you press Save.' });
}

// A saved record back in the confirmation table's input shape, as originally entered.
const asInput = (r) => ({
  id: r.id, kind: r.kind, targetId: r.target?.id, name: r.target?.name, documentId: r.documentId,
  value: r.originalValue ?? r.value, valueText: r.valueText, unit: r.originalUnit ?? r.unit, date: r.date, start: r.start, end: r.end,
  rangeLow: r.originalRangeLow ?? r.rangeLow, rangeHigh: r.originalRangeHigh ?? r.rangeHigh, dose: r.dose, severity: r.severity,
  text: r.text, note: r.note, originalText: r.originalText,
});

// The stored file and text to show beside the table (an X-ray report's image too).
const sideOf = (d, documents) => ({ sideDoc: d.path ? d : documents.find((x) => x.id === d.describes) ?? null,
  sideText: d.text ?? documents.find((x) => x.id === d.describedBy)?.text ?? null });

export function setupRecords(pane, { showTab, docDialog }) {
  let data = { records: [], documents: [] };
  let aiOn = null; // whether the server has an API key (null until known)
  getJson('/api/ai').catch(() => ({ available: false })).then((a) => { aiOn = !!a.available; render(); applyAiOff(); });
  const readable = (d) => d.kind !== 'xray-image' && (d.path || d.text);

  // Read a stored document with AI: say what is sent and confirm (first time for this document), send with consent,
  // then open the confirmation table with the rows and the document beside it. Nothing is saved before Save.
  let reading = false;
  async function readWithAi(d, documents = data.documents) {
    if (reading) return flash('Another document is being read. Wait for it, or cancel it.');
    const first = !d.aiReadConsentAt; // consent to read it; showing an image to the chat is asked for separately
    const ok = await ask(first ? 'Send this document to Anthropic?' : 'Read this document again?', [d.name,
      first ? 'To read it, Synome sends this document\'s content (the file and any pasted text) to Anthropic\'s API (Claude), with your sex and age, the document\'s date, and the body part it shows. Anthropic processes it to answer; nothing else from your records is sent.'
        : 'Its content is sent to Anthropic\'s API (Claude) again, as when you first read it.',
      'The AI only transcribes what is written; it does not interpret or diagnose. You check every row against the document before anything is saved.'], first ? 'Send and read' : 'Read again');
    if (!ok) return;
    reading = true;
    const box = el('dialog', null, 'reading');
    const stop = el('button', 'Cancel', 'secondary');
    stop.type = 'button';
    stop.addEventListener('click', () => { stop.disabled = true; postJson('/api/extract/stop', {}).catch(() => {}); });
    box.addEventListener('cancel', (e) => e.preventDefault());
    box.append(el('h2', 'Reading with AI…'), el('p', `${d.name}. This can take a minute.`, 'muted'), stop);
    document.body.append(box);
    box.showModal();
    let r = null;
    try { r = await postJson(`/api/documents/${encodeURIComponent(d.id)}/extract`, { consent: true }); }
    catch (err) {
      if (err.status === 499) flash('Cancelled: nothing was read.');
      else await ask('Could not read the document', [err.message, 'You can still type the values by hand ("Add rows from it").'], 'OK');
    } finally { box.close(); box.remove(); reading = false; }
    if (!r) return;
    recordsChanged(); // "read with AI on …"
    const kept = r.rows.filter((x) => x.notInGraph).length, check = r.rows.filter((x) => x.include === false && !x.notInGraph).length;
    flash(`Read ${d.name} with AI: ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} to check.`);
    if (!r.rows.length) return ask('Nothing to read', ['The AI found no results, medicines, symptoms, conditions or findings written on this document.', 'You can still type rows by hand.'], 'OK');
    const side = sideOf(d, documents);
    await openConfirm({ rows: r.rows, documentId: d.id, defaultDate: d.date, title: `Check what the AI read from ${d.name}`, ...side,
      intro: `The AI (${r.model}) transcribed these rows. Check every value, unit, range and date against the document${side.sideDoc?.path || side.sideText ? ' on the right' : ''}. Nothing is saved until you press Save; only ticked rows are saved.`
        + `${check ? ` ${check} row${check === 1 ? ' starts' : 's start'} unticked: a date or a statement to check (see the note under ${check === 1 ? 'it' : 'each'}).` : ''}`
        + `${kept ? ` ${kept} row${kept === 1 ? ' is' : 's are'} not in the graph yet and cannot be saved for now: kept visible, unticked.` : ''}`
        + `${r.dropped ? ` ${r.dropped} statement${r.dropped === 1 ? '' : 's'} the document gives as absent or denied ${r.dropped === 1 ? 'was' : 'were'} left out.` : ''}` });
  }

  const button = (text, action, cls = 'chip') => {
    const b = el('button', text, cls);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  };
  // A row's actions behind a three-dots button. A native popover: a click outside or Escape closes it, and it sits in
  // the top layer so the pane's scrolling cannot clip it. Placed under the button, or above when there is no room.
  let menus = 0;
  const menu = (name, items) => {
    const pop = el('div', null, 'menu');
    pop.popover = 'auto'; pop.id = `row-menu-${++menus}`;
    pop.setAttribute('role', 'group');
    pop.append(...items);
    pop.addEventListener('click', () => pop.hidePopover());
    const b = el('button', '⋯', 'chip more');
    b.type = 'button';
    b.setAttribute('aria-label', `Actions for ${name}`);
    b.setAttribute('popovertarget', pop.id);
    pop.addEventListener('toggle', (e) => {
      if (e.newState !== 'open') return;
      const r = b.getBoundingClientRect(), h = pop.offsetHeight;
      pop.style.top = `${r.bottom + 6 + h > innerHeight ? r.top - 6 - h : r.bottom + 6}px`;
      pop.style.right = `${document.documentElement.clientWidth - r.right}px`;
      addEventListener('scroll', () => pop.hidePopover(), { capture: true, once: true });
    });
    const box = el('td', null, 'actions');
    box.append(b, pop);
    return box;
  };
  const danger = (b) => { b.classList.add('danger'); return b; };
  // Two ways in, side by side: type records, or add a document (then read it, by hand or with AI).
  const ADD_ICON = {
    records: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 7.5l3 3"/>',
    document: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 17v-6M9 14l3-3 3 3"/>',
  };
  const adder = (icon, title, sub, action) => {
    const b = button('', action, 'adder');
    b.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ADD_ICON[icon]}</svg>`;
    const words = el('span');
    words.append(el('b', title), el('small', sub));
    b.append(words);
    return b;
  };
  const toolbar = el('div', null, 'adders');
  toolbar.append(
    adder('records', 'Add records', 'Results, medicines, symptoms, conditions', () => openConfirm({ rows: [{ kind: 'result' }], title: 'Add records', intro: 'Type each record (use the buttons to add rows of other kinds). Nothing is saved until you press Save; values outside the range are marked in red.' })),
    adder('document', 'Add document', 'A lab report, letter or X-ray: file or text', () => addDocument()),
  );
  const list = el('div', null, 'record-list');
  pane.append(toolbar, list);

  // Clicking what a record is about selects it in the graph (and so in 3D).
  function goTo(id) {
    if (!id) return;
    select(id, 'records');
    showTab('graph');
  }

  async function remove(r) {
    const ok = await ask('Delete this record?', [r.name, 'Only this record (and its links) is deleted; what it points to stays. This cannot be undone.']);
    if (!ok) return;
    try { await getJson(`/api/records/${encodeURIComponent(r.id)}`, { method: 'DELETE' }); flash(`Deleted: ${r.name}.`); recordsChanged(); }
    catch (err) { alertLine(err.message); }
  }

  async function removeDocument(d) {
    const linked = d.records.length ? `${d.records.length} record(s) came from it: ${d.records.slice(0, 5).join('; ')}${d.records.length > 5 ? '…' : ''}. They stay; only their link to this document is removed.` : 'No records came from it.';
    const obs = d.observations?.length ? `Its ${d.observations.length} AI observation${d.observations.length === 1 ? ' is' : 's are'} deleted too.` : null;
    const ok = await ask('Delete this document?', [d.name, linked, obs, d.path ? 'Its file is deleted from disk too, unless another document or one of the last 3 store backups still uses it.' : null, 'This cannot be undone.']);
    if (!ok) return;
    try {
      const r = await getJson(`/api/documents/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
      flash(`Deleted the document ${d.name}.${d.path ? (r.fileRemoved ? ' Its file was removed from disk.' : ' Its file stays on disk (still used by another document or a backup).') : ''}`);
      recordsChanged();
    }
    catch (err) { alertLine(err.message); }
  }

  const note = el('p', null, 'err');
  note.setAttribute('role', 'alert');
  const alertLine = (m) => { note.textContent = m; };

  function cells(r) {
    const t = r.target;
    let link = t ? button(t.name, () => goTo(t.id), 'link') : el('span', '—', 'muted');
    if (t) link.title = 'Show in the graph and body';
    // Kept from an earlier profile: say so visibly.
    if (t?.otherSex || t?.notInBody) {
      const box = el('span');
      box.append(link, ' ', el('span', t.otherSex ? `kept: applies to ${t.sex} bodies only` : 'kept: not in this 3D body', 'flag'));
      box.title = t.otherSex ? 'Recorded under an earlier profile. Kept so nothing is lost; it has no range for your current sex.' : 'This body part is not in the current 3D body; kept so nothing is lost.';
      link = box;
    }
    switch (r.kind) {
      case 'result': {
        const low = r.rangeSource === 'report' ? r.rangeLow : r.appliedLow, high = r.rangeSource === 'report' ? r.rangeHigh : r.appliedHigh;
        const txt = statusText(r.status, low, high, r.unit), cut = txt.indexOf(' (');
        const s = el('span'); // the word is the pill, the normal range stays quiet text
        s.append(el('span', cut < 0 ? txt : txt.slice(0, cut), `status ${r.status}`));
        if (cut >= 0) s.append(el('span', txt.slice(cut), 'muted small'));
        // A graph range added by an AI lookup says so; its sources are in the marker's details.
        const from = r.rangeAi ? button(t?.ai ? 'the graph (range added with this AI-added test)' : 'the graph (range added by AI lookup)', () => goTo(t?.id), 'link') : { report: 'the report', graph: 'the graph' }[r.rangeSource] ?? '—';
        return [r.date, link, valueWithUnit(r), s, from];
      }
      case 'taking': return [r.start, r.end ?? 'ongoing', link, r.dose ?? ''];
      case 'episode': return [r.start, r.end ?? 'ongoing', link, r.severity ?? ''];
      default: return [r.date, link, r.text];
    }
  }

  function render() {
    const parts = [note];
    const later = (r) => (r.date ?? r.start) > asOf.date;
    for (const [kind, title, heads] of SECTIONS) {
      const rows = data.records.filter((r) => r.kind === kind);
      const s = el('section');
      s.append(el('h3', `${title} (${rows.length})`));
      if (!rows.length) { s.append(el('p', 'None yet.', 'muted')); parts.push(s); continue; }
      const table = el('table', null, 'list');
      const tr = el('tr');
      for (const h of [...heads, '']) tr.append(el('th', h));
      table.append(tr);
      for (const r of rows) {
        const row = el('tr');
        if (later(r)) { row.className = 'later'; row.title = `After the as-of date (${asOf.date})`; }
        for (const c of cells(r)) { const td = el('td'); td.append(c ?? ''); row.append(td); }
        const actions = [];
        // A symptom or condition, or a result outside its range: what could cause it?
        const why = r.target && ((r.kind === 'episode') || (r.kind === 'result' && (r.status === 'low' || r.status === 'high')));
        if (why) actions.push(button('Trace back: what could cause this?', () => explore({ mode: 'traceback', id: r.target.id, dir: r.kind === 'result' ? r.status : 'high' })));
        if (r.kind === 'taking' && r.target) actions.push(button('What if: what does it affect?', () => explore({ mode: 'whatif', id: r.target.id, dir: 'high' })));
        // No range printed and none in the graph for this sex and age: offer a web lookup (never automatic).
        if (r.kind === 'result' && r.target && r.status === 'unknown' && r.rangeSource === 'none' && r.value != null && !r.target.otherSex) {
          const b = button('Find the normal range', () => growDialog('Look up the normal range?', [`${r.target.name}: your report printed no range and the graph has none for your sex and age.`,
            'A range found is saved as AI-added knowledge with its sources (you can remove it), and your results are checked against it.'], 'Look it up', async (webSearch) => {
            await runGrowth({ mode: 'range', markerId: r.target.id, date: r.date, webSearch }, `Looking up a normal range for ${r.target.name}`, { background: true });
          }, { range: true }));
          if (!aiOn) { b.disabled = true; b.title = 'Needs an Anthropic API key in .env.'; }
          actions.push(b);
        }
        actions.push(button('Edit', () => openConfirm({ rows: [asInput(r)], single: true, title: 'Edit record', defaultDate: r.date ?? r.start })), danger(button('Delete', () => remove(r))));
        if (r.note) row.title = `Note: ${r.note}`;
        row.append(menu(r.name, actions));
        table.append(row);
      }
      s.append(table);
      parts.push(s);
    }
    const s = el('section');
    s.append(el('h3', `Documents (${data.documents.length})`));
    if (data.documents.length && aiOn === false) s.append(el('p', 'Reading documents with AI is off: it needs an Anthropic API key: add one in Settings (the gear at the top right). Typing rows by hand works as before.', 'muted small'));
    if (!data.documents.length) s.append(el('p', 'None yet. Add a lab report, a medication list, a note or an X-ray with its report.', 'muted'));
    else {
      const table = el('table', null, 'list');
      const tr = el('tr');
      for (const h of ['Date', 'Kind', 'Name', 'Body part', 'Records', '']) tr.append(el('th', h));
      table.append(tr);
      for (const d of data.documents) {
        const row = el('tr');
        if (later(d)) row.className = 'later';
        const name = el('td', d.originalName ?? '');
        if (d.text) { const det = el('details'); det.append(el('summary', d.kind === 'xray-report' ? 'Report text' : 'Text'), el('p', d.text, 'doc-text')); name.append(det); }
        if (d.readByAi) name.append(el('div', `Read with AI on ${String(d.readAt).slice(0, 10)}${d.readModel ? ` (${d.readModel})` : ''}`, 'muted small'));
        // AI observations of this image (saved by the chat): labelled, deletable.
        if (d.observations?.length) {
          const ul = el('ul', null, 'obs-list');
          for (const o of d.observations) {
            const li = el('li');
            li.append(el('span', AI_OBS_LABEL, 'ai-badge'), ' ', button(o.text, () => goTo(o.eid), 'link'), ' ',
              el('span', `(${o.createdAt.slice(0, 10)})`, 'muted'), ' ', button('Delete', async () => {
                if (!(await ask('Delete this AI observation?', [o.text]))) return;
                try { await getJson(`/api/observations/${encodeURIComponent(o.id)}`, { method: 'DELETE' }); recordsChanged(); } catch (err) { alertLine(err.message); }
              }));
            ul.append(li);
          }
          name.append(ul);
        }
        const part = el('td');
        for (const p of d.shows) part.append(button(p.name, () => goTo(p.id), 'link'), ' ');
        const actions = [];
        if (d.path) {
          const open = el('a', 'Open');
          open.href = `/api/documents/${encodeURIComponent(d.id)}/file`;
          open.target = '_blank'; open.rel = 'noopener';
          const down = el('a', 'Download');
          down.href = open.href + '?download=1';
          down.setAttribute('download', '');
          actions.push(open, down);
        }
        if (readable(d)) {
          const b = button(d.readByAi ? 'Read again' : 'Read with AI', () => readWithAi(d));
          if (!aiOn) { b.disabled = true; b.title = 'Needs an Anthropic API key in .env (see the note above the documents).'; }
          actions.push(b);
        }
        actions.push(button('Add rows from it', () => fromDocument(d, data.documents)), danger(button('Delete', () => removeDocument(d))));
        row.append(el('td', d.date), el('td', DOC_KINDS[d.kind] ?? d.kind), name, part, el('td', String(d.records.length)), menu(d.originalName ?? 'this document', actions));
        table.append(row);
      }
      s.append(table);
    }
    parts.push(s);
    list.replaceChildren(...parts);
  }

  async function load() {
    try { data = await getJson('/api/records'); note.textContent = ''; render(); }
    catch (err) { alertLine(err.message); }
  }
  asOf.addEventListener('change', ({ detail }) => (detail.records ? load() : render()));
  load();

  // ---------- add a document ----------
  const form = docDialog.querySelector('form');
  form.kind.replaceChildren(...Object.entries(DOC_KINDS).map(([v, label]) => { const o = el('option', v === 'xray-image' ? 'X-ray image (with its report)' : label); o.value = v; return o; }));
  docDialog.querySelector('.max-file').textContent = MAX_FILE_TEXT;
  const error = docDialog.querySelector('.err');
  const aiRadio = form.querySelector('input[name=next][value=ai]');
  const applyAiOff = () => { aiRadio.disabled = !aiOn; docDialog.querySelector('.ai-off').hidden = !!aiOn; };
  const partInput = form.part, partList = docDialog.querySelector('datalist');
  let parts = new Map(), partTimer = 0;
  partInput.addEventListener('input', () => {
    clearTimeout(partTimer);
    partTimer = setTimeout(async () => {
      const q = partInput.value.trim();
      if (!q) return;
      try {
        const { results } = await getJson(`/api/search?q=${encodeURIComponent(q.slice(0, 200))}&labels=Structure`);
        for (const r of results) parts.set(r.name, r.id);
        partList.replaceChildren(...results.map((r) => { const o = el('option'); o.value = r.name; return o; }));
      } catch {}
    }, 150);
  });

  async function addDocument() {
    form.reset();
    error.textContent = '';
    form.date.max = today();
    form.date.value = today();
    parts = new Map();
    applyAiOff();
    // Offer the body part selected now.
    if (selection.id) {
      try {
        const { node } = await getJson(`/api/node?id=${encodeURIComponent(selection.id)}`);
        if (node.labels.includes('Structure')) { parts.set(node.properties.name, node.id); partInput.value = node.properties.name; }
      } catch {}
    }
    docDialog.showModal();
  }
  for (const c of docDialog.querySelectorAll('.cancel')) c.addEventListener('click', () => docDialog.close());
  // The drop zone: a file dropped on it goes into the file field, and the zone shows its name.
  const drop = docDialog.querySelector('.drop'), dropTitle = drop.querySelector('.drop-title'), dropIdle = dropTitle.innerHTML;
  const showFile = () => { const f = form.file.files[0]; drop.classList.toggle('has-file', !!f); if (f) dropTitle.textContent = f.name; else dropTitle.innerHTML = dropIdle; };
  form.file.addEventListener('change', showFile);
  form.addEventListener('reset', () => setTimeout(showFile));
  for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const t of ['dragleave', 'drop']) drop.addEventListener(t, () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) { form.file.files = e.dataTransfer.files; showFile(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const file = form.file.files[0];
    if (file && file.size > MAX_FILE) { error.textContent = `The file is larger than ${MAX_FILE_TEXT}.`; return; }
    const part = partInput.value.trim();
    if (part && !parts.has(part)) { error.textContent = `"${part}" is not a body part in the graph: pick one from the suggestions, or clear the field.`; return; }
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const base64 = file ? await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('Could not read the file.'));
        reader.readAsDataURL(file);
      }) : null;
      const { documents } = await getJson('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: form.kind.value, date: form.date.value, name: file?.name, mime: file?.type || undefined, file: base64, text: form.text.value, structureId: part ? parts.get(part) : undefined }) });
      docDialog.close();
      recordsChanged();
      showTab('records');
      const doc = documents.find((x) => x.kind !== 'xray-report') ?? documents[0];
      flash(`Saved ${documents.map((x) => x.name).join(' and ')}.`);
      const next = form.next.value;
      // An X-ray image is not read for values: its written report is.
      const readable1 = documents.find((x) => readable(x));
      if (next === 'ai' && readable1) readWithAi(readable1, documents);
      else if (next === 'ai') flash('An X-ray image is not read for values: add its written report (paste the text) to read it with AI, or ask the chat about the image.');
      else if (next === 'hand') fromDocument(doc, documents);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
}
