// "My records" tab: the user's own records by kind and their documents, with add, edit and delete. Rows select the
// graph node they are about (so the graph and 3D follow). Later features (timelines, dashboards) extend this tab.
import { select, selection, explore } from './selection.js';
import { asOf, recordsChanged, today } from './time.js';
import { openConfirm } from './confirm.js';
import { el, getJson, ask, flash } from './util.js';
import { DOC_KINDS, MAX_FILE, MAX_FILE_TEXT, statusText, valueWithUnit } from './shared.js';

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
    title: `Records from ${d.name}`, sideText: report, intro: 'Type the values from this document; they are linked to it. Nothing is saved until you press Save.' });
}

// A saved record back in the confirmation table's input shape, as originally entered.
const asInput = (r) => ({
  id: r.id, kind: r.kind, targetId: r.target?.id, name: r.target?.name, documentId: r.documentId,
  value: r.originalValue ?? r.value, valueText: r.valueText, unit: r.originalUnit ?? r.unit, date: r.date, start: r.start, end: r.end,
  rangeLow: r.originalRangeLow ?? r.rangeLow, rangeHigh: r.originalRangeHigh ?? r.rangeHigh, dose: r.dose, severity: r.severity,
  text: r.text, note: r.note, originalText: r.originalText,
});

export function setupRecords(pane, { showTab, docDialog }) {
  let data = { records: [], documents: [] };

  const button = (text, action, cls = 'chip') => {
    const b = el('button', text, cls);
    b.type = 'button';
    b.addEventListener('click', action);
    return b;
  };
  const toolbar = el('div', null, 'toolbar');
  toolbar.append(
    button('Add records', () => openConfirm({ rows: [{ kind: 'result' }], title: 'Add records', intro: 'Type each record (use the buttons to add rows of other kinds). Nothing is saved until you press Save; values outside the range are marked in red.' })),
    button('Add document', () => addDocument()),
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
    const ok = await ask('Delete this document?', [d.name, linked, d.path ? 'Its file is deleted from disk too, unless another document or one of the last 3 store backups still uses it.' : null, 'This cannot be undone.']);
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
        const s = el('span', statusText(r.status, low, high, r.unit), `status ${r.status}`);
        return [r.date, link, valueWithUnit(r), s, { report: 'the report', graph: 'the graph' }[r.rangeSource] ?? '—'];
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
        const actions = el('td', null, 'actions');
        // A symptom or condition, or a result outside its range: what could cause it?
        const why = r.target && ((r.kind === 'episode') || (r.kind === 'result' && (r.status === 'low' || r.status === 'high')));
        if (why) actions.append(button('Trace back', () => explore({ mode: 'traceback', id: r.target.id, dir: r.kind === 'result' ? r.status : 'high' })), ' ');
        if (r.kind === 'taking' && r.target) actions.append(button('What if', () => explore({ mode: 'whatif', id: r.target.id, dir: 'high' })), ' ');
        actions.append(button('Edit', () => openConfirm({ rows: [asInput(r)], title: 'Edit record', defaultDate: r.date ?? r.start })), ' ', button('Delete', () => remove(r)));
        if (r.note) row.title = `Note: ${r.note}`;
        row.append(actions);
        table.append(row);
      }
      s.append(table);
      parts.push(s);
    }
    const s = el('section');
    s.append(el('h3', `Documents (${data.documents.length})`));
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
        const part = el('td');
        for (const p of d.shows) part.append(button(p.name, () => goTo(p.id), 'link'), ' ');
        const actions = el('td', null, 'actions');
        if (d.path) {
          const open = el('a', 'Open');
          open.href = `/api/documents/${encodeURIComponent(d.id)}/file`;
          open.target = '_blank'; open.rel = 'noopener';
          const down = el('a', 'Download');
          down.href = open.href + '?download=1';
          down.setAttribute('download', '');
          actions.append(open, ' ', down, ' ');
        }
        actions.append(button('Add rows from it', () => fromDocument(d, data.documents)), ' ', button('Delete', () => removeDocument(d)));
        row.append(el('td', d.date), el('td', DOC_KINDS[d.kind] ?? d.kind), name, part, el('td', String(d.records.length)), actions);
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
    // Offer the body part selected now.
    if (selection.id) {
      try {
        const { node } = await getJson(`/api/node?id=${encodeURIComponent(selection.id)}`);
        if (node.labels.includes('Structure')) { parts.set(node.properties.name, node.id); partInput.value = node.properties.name; }
      } catch {}
    }
    docDialog.showModal();
  }
  docDialog.querySelector('.cancel').addEventListener('click', () => docDialog.close());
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
      if (form.addRows.checked) fromDocument(doc, documents);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
}
