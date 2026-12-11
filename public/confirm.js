// Confirmation table: the single gate to saving personal records. Every candidate row is shown, editable, checked by
// the server (/api/records/preview) after each edit, and saved only when the user ticks it and presses Save.
//
// Input shape (rows typed by hand, or read from a document with AI), all fields optional except kind:
//   { kind: 'result' | 'taking' | 'episode' | 'finding', name (as typed), targetId, value, valueText, unit, date,
//     start, end, rangeLow, rangeHigh (as printed on the report), dose, severity, text, note, originalText,
//     id (when editing a saved record), include (false = start unticked), hints (lines shown under the row, e.g. from
//     the AI reading; never saved) }
// openConfirm({ rows, documentId, title, defaultDate, intro, sideText, sideDoc, single }) resolves to the saved record ids, or null.
// single: one saved record being edited. The same row is laid out as a form (confirm.single in panels.css): no tick box,
// no adding or removing rows.
import { el, getJson, postJson, flash, apiFetch } from './util.js';
import { SEVERITIES, looksNumeric, statusText, valueWithUnit } from './shared.js';
import { recordsChanged, today } from './time.js';
import { growControls, runGrowth, showRun, badge } from './grow.js';

const KINDS = {
  result: { title: 'Lab results', what: 'Marker (lab test)', labels: 'Marker', add: '+ Result' },
  taking: { title: 'Medications', what: 'Medication', labels: 'Medication', add: '+ Medication' },
  episode: { title: 'Symptoms and conditions', what: 'Symptom or condition', labels: 'Symptom,Condition', add: '+ Symptom or condition' },
  finding: { title: 'Findings stated in a report', what: 'Body part (optional)', labels: 'Structure', add: '+ Finding' },
};
// [field, header, input type, size]
const FIELDS = {
  result: [['value', 'Value', 'text', 7], ['unit', 'Unit', 'text', 8], ['date', 'Date', 'date'], ['rangeLow', 'Printed range: low', 'text', 5], ['rangeHigh', 'high', 'text', 5]],
  taking: [['dose', 'Dose', 'text', 12], ['start', 'Start', 'date'], ['end', 'End (if stopped)', 'date']],
  episode: [['start', 'Start', 'date'], ['end', 'End (if over)', 'date'], ['severity', 'Severity', 'select']],
  finding: [['date', 'Date', 'date'], ['text', 'Finding, as written in the report', 'textarea']],
};
// Number-like text goes to the server as a value (which refuses ambiguous ones such as "6,500"); anything else ("<5",
// "negative") is a text result.
const numeric = looksNumeric; // includes "1 200" and "1'200", which the server refuses until retyped

let seq = 0;
const plainRow = ({ hints, aiRead, notInGraph, choices, added, suggest, ...row }) => row; // page-only fields stay on the page
// sideText: the document's own text (e.g. a pasted report), shown beside the table while typing rows from it.
// sideDoc: { id, mime, path } of the stored file, shown beside the table (image, PDF or text) so each value can be checked.
// Rows may carry `choices` (other matching items, e.g. body parts), offered in the row's picker.
export function openConfirm({ rows = [], documentId = null, title = 'Check before saving', defaultDate = today(), intro = null, sideText = null, sideDoc = null, single = false } = {}) {
  const dialog = el('dialog', null, single ? 'confirm single' : 'confirm');
  dialog.setAttribute('aria-label', title);
  const status = el('span', null, 'muted');
  status.setAttribute('role', 'status');
  const save = el('button', 'Save');
  const cancel = el('button', 'Cancel', 'secondary');
  const body = el('div', null, 'confirm-body');
  const head = el('div', null, 'confirm-head');
  head.append(el('h2', title), el('p', intro ?? (single ? 'Nothing changes until you press Save.' : null) ?? 'Check every row. Nothing is saved until you press Save; only ticked rows are saved. Values outside the range are marked in red.', 'muted'));
  const adders = el('div', null, 'row-adders'); // not "adders": that is the pair of tiles on My records
  for (const [kind, k] of Object.entries(KINDS)) {
    const b = el('button', k.add, 'chip');
    b.type = 'button';
    b.addEventListener('click', () => { addRow({ kind }).what.focus(); schedule(); });
    adders.append(b);
  }
  const foot = el('div', null, 'confirm-foot');
  foot.append(status, cancel, save);
  let middle = body;
  const file = sideDoc?.path && (sideDoc.mime?.startsWith('image/') || sideDoc.mime === 'application/pdf' || sideDoc.mime === 'text/plain');
  if (sideText || file) {
    middle = el('div', null, `confirm-split${file ? ' wide' : ''}`);
    const side = el('aside', null, 'confirm-side');
    if (file) {
      const src = `/api/documents/${encodeURIComponent(sideDoc.id)}/file`;
      side.append(el('h3', 'The document'));
      // A browser without a PDF viewer shows the fallback line instead of an empty box.
      if (sideDoc.mime === 'text/plain') {
        // A stored text file: fetched and shown as plain text (never as HTML).
        const pre = el('pre', 'Loading…', 'doc-text');
        side.append(pre);
        apiFetch(src).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status))))).then((t) => { pre.textContent = t; }, () => { pre.textContent = 'Could not load the file.'; });
      } else if (sideDoc.mime === 'application/pdf') { const f = el('object'); f.data = src; f.type = 'application/pdf'; f.append(el('p', 'This browser cannot show the PDF here: use "Open in a new tab".', 'muted small')); side.append(f); }
      else { const img = el('img'); img.src = src; img.alt = 'The document'; side.append(img); }
      const open = el('a', 'Open in a new tab', 'small');
      open.href = src; open.target = '_blank'; open.rel = 'noopener';
      side.append(open);
    }
    if (sideText) side.append(el('h3', 'Text of the document'), el('p', sideText, 'doc-text'));
    middle.append(body, side);
  }
  dialog.append(head, adders, middle, foot);
  document.body.append(dialog);

  const sections = {};
  const items = []; // { data, tr, msg, out, inputs, result, dupSeen }
  let timer = 0, request = 0, pending = false, saving = false, previewError = null;

  function section(kind) {
    if (sections[kind]) return sections[kind];
    const s = el('section');
    const table = el('table', null, 'rows');
    const tr = el('tr');
    for (const h of ['Save', KINDS[kind].what, ...FIELDS[kind].map((f) => f[1]), ...(kind === 'result' ? ['Status'] : []), 'More', '']) tr.append(el('th', h));
    table.append(tr);
    table.dataset.heads = JSON.stringify([...tr.children].map((th) => th.textContent));
    s.append(el('h3', KINDS[kind].title), table);
    // Keep sections in a fixed order.
    const order = Object.keys(KINDS);
    const next = order.slice(order.indexOf(kind) + 1).map((k) => sections[k]?.closest('section')).find(Boolean);
    body.insertBefore(s, next ?? null);
    return (sections[kind] = table);
  }

  function input(type, value, label, size) {
    let i;
    if (type === 'textarea') { i = el('textarea'); i.rows = 2; i.maxLength = 5000; }
    else if (type === 'select') {
      i = el('select');
      for (const v of ['', ...SEVERITIES]) { const o = el('option', v || '(not given)'); o.value = v; i.append(o); }
    } else { i = el('input'); i.type = type; if (size) i.size = size; if (type === 'text') i.maxLength = 200; }
    if (type === 'date') i.max = today();
    if (type === 'text' && size && size <= 8) i.inputMode = 'decimal';
    i.value = value ?? '';
    i.setAttribute('aria-label', label);
    return i;
  }

  function addRow(data) {
    const item = { data: { ...data }, inputs: {}, result: null, dupSeen: false };
    const d = item.data;
    // A row read by AI arrives with every date it has (an empty one is deliberate: nothing was written).
    if (!d.aiRead) { if (d.kind === 'result' || d.kind === 'finding') d.date ??= defaultDate; else d.start ??= defaultDate; }
    const table = section(d.kind);
    const tr = el('tr');
    const n = ++seq;
    // Save?
    const include = el('input');
    include.type = 'checkbox';
    include.checked = d.include !== false;
    include.setAttribute('aria-label', 'Save this row');
    include.addEventListener('change', () => { d.include = include.checked; update(); });
    tr.append(cellOf(include));
    // What: a name with suggestions from the graph (restricted to the right kind), and a chooser when it is ambiguous.
    const what = input('text', d.name ?? '', KINDS[d.kind].what);
    what.size = 22;
    const list = el('datalist');
    list.id = `confirm-list-${n}`;
    what.setAttribute('list', list.id);
    const choose = el('select');
    choose.hidden = true;
    choose.setAttribute('aria-label', 'Choose the matching item');
    let sugTimer = 0;
    what.addEventListener('input', () => {
      d.name = what.value; delete d.targetId;
      clearTimeout(sugTimer);
      sugTimer = setTimeout(async () => {
        const q = what.value.trim();
        if (!q) return list.replaceChildren();
        try {
          const { results } = await getJson(`/api/search?q=${encodeURIComponent(q.slice(0, 200))}&labels=${KINDS[d.kind].labels}`);
          list.replaceChildren(...results.map((r) => { const o = el('option'); o.value = r.name; o.label = r.labels.join(', '); return o; }));
        } catch {}
      }, 150);
      schedule();
    });
    choose.addEventListener('change', () => {
      const o = choose.selectedOptions[0];
      if (!o?.value) return;
      d.targetId = o.value; d.name = o.dataset.name; what.value = o.dataset.name;
      schedule();
    });
    const whatCell = el('td');
    whatCell.append(what, list, choose);
    tr.append(whatCell);
    // Kind-specific fields.
    for (const [key, label, type, size] of FIELDS[d.kind]) {
      const value = key === 'value' ? d.value ?? d.valueText : d[key];
      const i = input(type, value, label, size);
      // Typing checks the row (input). Leaving the field (change) checks again only if the value is new to it, as a
      // date picker or autofill may change it without an input event: a needless check on blur would disable Save
      // between the press and the release of a click on it, and the click would be lost.
      let applied = i.value;
      const apply = () => {
        applied = i.value;
        if (key === 'value') {
          const v = i.value.trim();
          delete d.value; delete d.valueText;
          if (numeric(v)) d.value = v; else if (v) d.valueText = v;
        } else d[key] = i.value;
        schedule();
      };
      i.addEventListener('input', apply);
      i.addEventListener('change', () => { if (i.value !== applied) apply(); });
      item.inputs[key] = i;
      if (key === 'unit') {
        // Choices from the matched marker (filled after each check); free text stays possible.
        item.units = el('datalist');
        item.units.id = `confirm-units-${n}`;
        i.setAttribute('list', item.units.id);
        const td = cellOf(i);
        td.append(item.units);
        tr.append(td);
        continue;
      }
      tr.append(cellOf(i));
    }
    if (d.kind === 'result') { item.out = el('td', '…', 'out'); tr.append(item.out); }
    // More: a note and the original wording.
    const more = el('details');
    more.append(el('summary', 'Note'));
    for (const [key, label] of [['note', 'Note'], ['originalText', 'Original wording (any language)']]) {
      const t = input('textarea', d[key], label);
      t.placeholder = label;
      t.addEventListener('input', () => { d[key] = t.value; schedule(); });
      if (single && key === 'originalText') more.append(el('span', label, 'field-label')); // the form shows it once filled too
      more.append(t);
    }
    // An edited record linked to a document can be unlinked (the document itself stays).
    if (d.id && d.documentId) {
      const keep = el('input');
      keep.type = 'checkbox'; keep.checked = true;
      keep.addEventListener('change', () => { d.documentId = keep.checked ? data.documentId : null; schedule(); });
      const label = el('label', null, 'small');
      label.append(keep, ' Linked to its document (untick to unlink)');
      more.append(label);
      more.open = true;
    }
    if (d.note || d.originalText || single) more.open = true;
    tr.append(cellOf(more));
    const remove = el('button', '×', 'icon');
    remove.type = 'button';
    remove.title = 'Remove this row';
    remove.setAttribute('aria-label', 'Remove this row');
    remove.addEventListener('click', () => { tr.remove(); item.msg.remove(); items.splice(items.indexOf(item), 1); schedule(); });
    tr.append(cellOf(remove));
    // Each cell knows its column's name: the form layout shows it as the field's label.
    const heads = JSON.parse(table.dataset.heads);
    [...tr.children].forEach((td, k) => { td.dataset.label = { high: 'Printed range: high', More: 'Notes' }[heads[k]] ?? heads[k]; });
    const msg = el('tr', null, 'msg');
    const msgCell = el('td');
    msgCell.colSpan = tr.children.length;
    msg.append(msgCell);
    table.append(tr, msg);
    Object.assign(item, { tr, msg: msg, msgCell, include, what, choose });
    items.push(item);
    return item;
  }

  function cellOf(x) { const td = el('td'); td.append(x); return td; }

  function schedule() {
    pending = true;
    update();
    clearTimeout(timer);
    timer = setTimeout(preview, 300);
  }

  async function preview() {
    const mine = ++request;
    const snapshot = items.slice();
    try {
      const { rows: out } = await postJson('/api/records/preview', { rows: snapshot.map((i) => ({ ...plainRow(i.data), include: i.data.include !== false })), documentId });
      if (mine !== request) return;
      previewError = null;
      snapshot.forEach((item, k) => show(item, out[k]));
    } catch (err) {
      if (mine !== request) return;
      // Not stuck: Save stays possible (the server checks everything again) and any edit retries the check.
      previewError = `Could not check the rows (${err.message}). Edit a row to retry; Save still checks everything.`;
    }
    pending = false;
    update();
  }

  // One row's server verdict: matched item, status, range, conversions, warnings, errors.
  function show(item, r) {
    item.result = r;
    const d = item.data;
    // Ambiguous or unknown names: offer the candidates.
    const cands = r.candidates?.length ? r.candidates : d.choices ?? [];
    item.choose.hidden = !cands.length;
    if (cands.length) {
      const first = el('option', r.notInGraph ? 'Similar items in the graph…' : r.candidates?.length ? 'Choose the matching item…' : 'Other matching items…');
      first.value = '';
      item.choose.replaceChildren(first, ...cands.map((c) => { const o = el('option', `${c.name} (${c.labels.join(', ')})`); o.value = c.id; o.dataset.name = c.name; return o; }));
    }
    // A possible duplicate starts unticked (once; the user may tick it again).
    if (r.duplicate && !item.dupSeen && !single) { item.dupSeen = true; d.include = false; item.include.checked = false; }
    const abnormal = !r.errors?.length && (r.status === 'low' || r.status === 'high');
    item.tr.classList.toggle('abnormal', abnormal);
    item.tr.classList.toggle('has-error', !!r.errors?.length);
    item.what.setAttribute('aria-invalid', String(!r.target && d.kind !== 'finding'));
    if (item.out) {
      item.out.replaceChildren();
      item.out.className = `out ${abnormal ? 'bad' : r.status === 'normal' ? 'ok' : ''}`;
      // The value with its unit (both units when converted), then the status in words with the range used.
      // A row with an error shows no status: the value is not usable yet.
      if (r.errors?.length) item.out.append(el('span', '—', 'muted'));
      else if (r.value != null) item.out.append(el('div', `${valueWithUnit(r)}${r.unit ? '' : ' (no unit)'}`));
      if (!r.errors?.length) item.out.append(el('b', statusText(r.status, r.range?.low, r.range?.high, r.unit)));
      if (r.range && !r.errors?.length) item.out.append(el('div', r.range.source === 'report' ? 'range printed on the report' : `graph range: ${r.range.text.split(':')[0]}`, 'muted small'));
    }
    // The unit field offers the marker's units (its own first).
    if (item.units) {
      const units = [r.target?.unit, r.target?.altUnit].filter(Boolean);
      item.units.replaceChildren(...units.map((u) => { const o = el('option'); o.value = u; return o; }));
    }
    const lines = [];
    if (r.target && (d.kind === 'episode' || r.target.name.toLowerCase() !== (d.name ?? '').trim().toLowerCase())) lines.push(el('span', `Matched: ${r.target.name} (${r.target.labels.join(', ')})`, 'muted'));
    for (const e of r.errors ?? []) lines.push(el('span', e, 'err'));
    if (r.duplicate) lines.push(el('span', `Possibly saved already: the same item on the same date is in your records. ${single ? 'Saving keeps both.' : 'Left unticked; tick it to save anyway.'}`, 'warn'));
    for (const w of r.warnings ?? []) lines.push(el('span', w, 'warn'));
    for (const h of d.hints ?? []) lines.push(el('span', h, d.notInGraph ? 'muted' : 'warn'));
    if (d.aiRead && d.originalText) lines.push(el('span', `On the document: "${d.originalText}"`, 'muted'));
    // No unit typed: offer the marker's units as one-click choices; the status stays unknown until one is chosen.
    if (d.kind === 'result' && !d.unit && r.target?.unit && item.inputs.unit) {
      const box = el('span');
      box.append(el('span', 'Unit on the report: ', 'muted'));
      for (const u of [r.target.unit, r.target.altUnit].filter(Boolean)) {
        const use = el('button', u, 'chip');
        use.type = 'button';
        use.addEventListener('click', () => { d.unit = u; item.inputs.unit.value = u; schedule(); });
        box.append(use, ' ');
      }
      lines.push(box);
    }
    // Not in the graph yet: the AI can add it (knowledge only, saved now and labelled; this row is still saved only by Save).
    const typed = (d.name ?? '').trim();
    if (r.notInGraph && d.kind !== 'finding' && typed && !r.errors?.some((e) => /bodies only/.test(e))) {
      lines.push(growControls(`Add "${typed.length > 40 ? typed.slice(0, 39) + '…' : typed}" to the graph`, async (webSearch) => {
        const g = await runGrowth({ mode: 'add', name: typed, kind: d.kind, unit: d.unit || undefined, webSearch }, `Adding ${typed} to the graph`);
        if (!g?.topic) { if (g) showRun(g); return; }
        // Already in the graph under another name: offered as the match, one click away.
        if (g.topic.existing) { d.suggest = g.topic; schedule(); return; }
        d.targetId = g.topic.eid; d.name = g.topic.name; item.what.value = g.topic.name; d.added = g;
        // It was unticked only because it could not be saved: now it can.
        if (d.notInGraph) { delete d.notInGraph; d.hints = (d.hints ?? []).filter((h) => !/^Not in the graph yet/.test(h)); d.include = true; item.include.checked = true; }
        schedule();
      }));
    }
    if (d.suggest && !r.target) {
      const b = el('span', `Already in the graph as ${d.suggest.name}. `, 'muted');
      const use = el('button', `Use ${d.suggest.name}`, 'chip'); use.type = 'button';
      use.addEventListener('click', () => { d.targetId = d.suggest.eid; d.name = d.suggest.name; item.what.value = d.suggest.name; delete d.suggest; schedule(); });
      b.append(use); lines.push(b);
    }
    if (d.added) { const b = el('span', 'Added to the graph: ', 'muted'); const more = el('button', 'what was added', 'link'); more.type = 'button'; more.addEventListener('click', () => showRun(d.added)); b.append(badge(), ' ', more); lines.push(b); }
    // No printed range and no graph range for this sex and age: offer a web lookup of the range (never automatic).
    if (r.noRange && r.target && !r.errors?.length) {
      lines.push(growControls('Look up the normal range', async (webSearch) => {
        const g = await runGrowth({ mode: 'range', markerId: r.target.id, date: r.date, webSearch }, `Looking up a normal range for ${r.target.name}`);
        if (g) { showRun(g); schedule(); }
      }, { range: true }));
    }
    if (r.range?.ai && !r.errors?.length) lines.push(el('span', r.range.withNewTest ? 'The range was added with this AI-added test (see its details for the sources).' : 'The range was added by an AI lookup (see the marker\'s details for its sources).', 'muted'));
    item.msgCell.replaceChildren(...lines);
    item.msg.hidden = !lines.length;
  }

  function update() {
    const included = items.filter((i) => i.data.include !== false);
    const bad = included.filter((i) => i.result?.errors?.length);
    save.disabled = saving || pending || !included.length || bad.length > 0;
    save.textContent = single ? 'Save changes' : `Save ${included.length} row${included.length === 1 ? '' : 's'}`;
    const twins = included.filter((i) => i.result?.batchDuplicate).length;
    status.textContent = previewError && !pending ? previewError : !items.length ? 'Add a row with the buttons above.' : pending ? 'Checking…'
      : bad.length && single ? 'Fix the problem marked in red to save.' : bad.length ? `${bad.length} ticked row${bad.length === 1 ? ' has' : 's have'} a problem (in red): fix or untick ${bad.length === 1 ? 'it' : 'them'}.`
        : !included.length ? 'No rows ticked.'
          : twins ? `${twins} rows are the same test and date. Untick one, or save both.` : 'Ready to save.';
  }

  return new Promise((resolve) => {
    let saved = null;
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(saved); });
    save.addEventListener('click', async () => {
      saving = true; update();
      try {
        const included = items.filter((i) => i.data.include !== false);
        const r = await postJson('/api/records', { rows: included.map((i) => ({ ...plainRow(i.data), include: true })), documentId });
        saved = r.saved;
        const skipped = items.filter((i) => i.data.include === false).map((i) => `${i.data.name || '(unnamed)'}${i.result?.errors?.length ? ` (${i.result.errors[0]})` : i.result?.duplicate ? ' (possible duplicate)' : ' (unticked)'}`);
        const verb = included.every((i) => i.data.id) ? 'Updated' : 'Saved';
        const twins = included.filter((i) => i.result?.batchDuplicate).length;
        flash(`${verb} ${saved.length} record${saved.length === 1 ? '' : 's'}${twins ? `, including ${twins} with the same test and date` : ''}.${skipped.length ? ` Not saved: ${skipped.join('; ')}.` : ''}`);
        recordsChanged();
        dialog.close();
      } catch (err) {
        status.textContent = err.message;
        saving = false;
        schedule();
      }
    });
    for (const r of rows) addRow(r);
    dialog.showModal();
    items[0]?.what.focus();
    if (items.length) schedule(); else update();
  });
}
