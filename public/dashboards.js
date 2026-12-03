// Dashboards view: pinned charts, the life timeline, and one automatic timeline per marker with results, grouped by
// panel. Everything comes from /api/dashboard; the as-of date is a line on every chart (later data dimmed, not hidden).
import { select } from './selection.js';
import { asOf, setAsOf } from './time.js';
import { openConfirm } from './confirm.js';
import { el, getJson, postJson, flash } from './util.js';
import { STATUS_WORDS, statusText, valueWithUnit, dayNum } from './shared.js';
import { markerChart, rowChart, responsive, timeDomain, STATUS_SHAPE, OVERLAY_COLORS } from './charts.js';

const ROW_CLASS = { medications: 'med', episodes: 'episode', findings: 'finding', documents: 'doc' };
const abnormal = (s) => s === 'low' || s === 'high';

export function setupDashboards(root, { showView }) {
  let data = null, loaded = false, stale = true;
  const closed = new Set(); // life timeline kinds the user collapsed
  let charts = []; // { box, draw, observer } of everything drawn, redrawn when the as-of date moves
  let refocus = null; // { id, control } to focus again after a move or rename re-renders the cards

  const button = (text, action, cls = 'chip', title = null) => {
    const b = el('button', text, cls);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', action);
    return b;
  };

  // ---------- toolbar ----------
  const filter = el('input');
  Object.assign(filter, { type: 'search', placeholder: 'Filter markers, e.g. iron, ferritin', maxLength: 100 });
  filter.setAttribute('aria-label', 'Filter marker timelines by name or panel');
  const onlyOut = el('input');
  onlyOut.type = 'checkbox';
  const onlyLabel = el('label');
  onlyLabel.append(onlyOut, ' Only out of range (latest result)');
  const picked = el('p', null, 'picked');
  picked.setAttribute('role', 'status');
  const head = el('div', null, 'dash-head');
  head.append(el('h2', 'Dashboards'), filter, onlyLabel, button('New chart', () => openBuilder(), 'chip'), picked);
  const body = el('div', null, 'dash-body');
  root.append(head, body);
  filter.addEventListener('input', () => render());
  onlyOut.addEventListener('change', () => render());

  // A clicked point or bar selects its graph node; the Body view shows it.
  function pick(id, name) {
    if (!id) return;
    select(id, 'dashboards');
    picked.replaceChildren(el('span', `Selected: ${name}. `), button('Show in Body', () => showView('body'), 'link'));
  }

  // ---------- drawing helpers ----------
  const opts = (w, domain) => ({ width: w, domain, asOf: asOf.date, today: data.today, onSetAsOf: (d) => setAsOf(d) });

  function table(heads, rows) {
    const t = el('table', null, 'list');
    const tr = el('tr');
    for (const h of heads) tr.append(el('th', h));
    t.append(tr);
    for (const r of rows) { const row = el('tr'); for (const c of r) row.append(el('td', c ?? '')); t.append(row); }
    return t;
  }
  const details = (summary, content) => { const d = el('details', null, 'alt'); d.append(el('summary', summary), content); return d; };
  const rangeFrom = { report: 'the report', graph: 'the graph', none: '—' };
  // The text alternative: every result drawn (in the window, when there is one).
  const pointsTable = (s, domain = null) => {
    const all = [...s.points, ...s.texts].filter((p) => !domain || (dayNum(p.date) >= domain[0] && dayNum(p.date) <= domain[1]));
    return details(`Table of ${all.length} result${all.length === 1 ? '' : 's'}`,
    table(['Date', 'Value', 'Status', 'Range from', 'Note'], all.sort((a, b) => a.date.localeCompare(b.date))
      .map((p) => [p.date, valueWithUnit(p), statusText(p.status, p.low, p.high, s.unit), rangeFrom[p.rangeSource] ?? '—', p.note ?? ''])));
  };

  function legend() {
    const l = el('p', null, 'chart-legend small');
    // Each swatch stays on one line with its words.
    const item = (cls, words) => { const i = el('span', null, 'item'); const k = el('span', null, `key ${cls}`); k.setAttribute('aria-hidden', 'true'); i.append(k, words); l.append(i); };
    for (const st of ['normal', 'low', 'high', 'unknown']) item(st, `${STATUS_WORDS[st]} (${STATUS_SHAPE[st]})`);
    item('band', 'Range from the graph (after the last result: current range for your age)');
    item('band report', 'Range printed on your report');
    item('band ai', 'Range added by an AI lookup (AI-added, dotted edge)');
    item('asof', 'As-of date (click or drag under a chart to move it)');
    return l;
  }

  // ---------- pinned ----------
  const isAutoPin = (c, id) => c.spec && c.spec.markers.length === 1 && c.spec.markers[0] === id && !c.spec.from && !c.spec.to && !c.spec.overlays?.length;
  async function pin(s) {
    try { await postJson('/api/charts', { title: s.name, kind: 'markers', markers: [s.id] }); flash(`Pinned ${s.name}.`); await load(); }
    catch (err) { flash(err.message); }
  }
  async function unpin(c) {
    try { await getJson(`/api/charts/${encodeURIComponent(c.id)}`, { method: 'DELETE' }); flash(`Unpinned ${c.title}. Pin it again from its timeline or with New chart.`); await load(); }
    catch (err) { flash(err.message); }
  }
  async function patch(c, change, control) {
    refocus = { id: c.id, control };
    try { await postJson(`/api/charts/${encodeURIComponent(c.id)}`, change, 'PATCH'); await load(); }
    catch (err) { flash(err.message); render(); }
  }

  function pinnedCard(c, i, n) {
    const card = el('article', null, 'card pinned');
    const h = el('div', null, 'card-head');
    const title = el('h4', c.title);
    const rename = button('Rename', () => {
      const input = el('input');
      Object.assign(input, { value: c.title, maxLength: 80 });
      input.setAttribute('aria-label', 'Chart title');
      // Enter or leaving the box saves once; Escape cancels. `done` stops the blur of the re-render saving again.
      let done = false;
      const finish = (keep) => {
        if (done) return;
        done = true;
        const t = input.value.trim();
        if (keep && t && t !== c.title) patch(c, { title: t }, 'rename');
        else { refocus = { id: c.id, control: 'rename' }; render(); }
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      title.replaceChildren(input);
      input.focus();
      input.select();
    });
    rename.dataset.control = 'rename';
    const up = button('↑', () => patch(c, { position: i - 1 }, i - 1 === 0 ? 'down' : 'up'), 'chip icon', 'Move up');
    up.dataset.control = 'up';
    up.setAttribute('aria-label', `Move ${c.title} up`);
    up.disabled = i === 0;
    const down = button('↓', () => patch(c, { position: i + 1 }, i + 1 === n - 1 ? 'up' : 'down'), 'chip icon', 'Move down');
    down.dataset.control = 'down';
    card.dataset.chart = c.id;
    down.setAttribute('aria-label', `Move ${c.title} down`);
    down.disabled = i === n - 1;
    const tools = el('span', null, 'tools');
    tools.append(rename, up, down, button('Unpin', () => unpin(c)));
    if (c.source === 'chat') h.append(el('span', 'made by the chat', 'flag'));
    h.prepend(title);
    h.append(tools);
    card.append(h);
    if (!c.series.length) {
      card.append(el('p', 'This chart is no longer available: what it showed is not in the graph any more.', 'muted'));
      return card;
    }
    if (c.missing.length) card.append(el('p', `No longer available: ${c.missing.join(', ')}.`, 'warn small'));
    const win = c.spec.from || c.spec.to ? ` · ${c.spec.from ?? 'start'} to ${c.spec.to ?? 'today'}` : '';
    const sub = `${c.series.map((s) => s.name).join(', ')}${win}`;
    if (sub !== c.title) card.append(el('p', sub, 'muted small'));
    const start = c.spec.from ?? [...c.series.flatMap((s) => [...s.points, ...s.texts].map((p) => p.date)), ...c.overlays.flatMap((r) => r.items.map((x) => x.start))].sort()[0];
    const domain = start ? timeDomain([start, c.spec.to ?? data.today]) : null;
    if (domain && c.spec.from) domain[0] = dayNum(c.spec.from);
    if (domain && c.spec.to) domain[1] = dayNum(c.spec.to);
    // Stacked panels, strips and overlay rows all get the same left margin, so one date sits at one x in all of them.
    const left = c.overlays.length ? 120 : c.series.length > 1 ? 64 : 0;
    const spans = c.overlays.flatMap((r, k) => r.items.map((x) => ({ start: x.start, end: x.end, overlay: k })));
    if (c.overlays.length) {
      const l = el('p', null, 'chart-legend small');
      c.overlays.forEach((r, k) => { const it = el('span', null, 'item'); const key = el('span', null, `key overlay o${k}`); key.setAttribute('aria-hidden', 'true'); it.append(key, r.name); l.append(it); });
      card.append(l);
    }
    // One panel per marker (never two value axes), all on the same time axis.
    for (const s of c.series) {
      card.append(el('h5', `${s.name}${s.kind === 'line' ? ` (${s.unit})` : ''}`));
      const inWin = domain && [...s.points, ...s.texts].some((p) => dayNum(p.date) >= domain[0] && dayNum(p.date) <= domain[1]);
      if (!inWin) { card.append(el('p', `No results for ${s.name} in this window yet.`, 'muted empty')); continue; }
      card.append(panel(s, domain, spans, left), pointsTable(s, domain));
    }
    if (c.overlays.length && domain) {
      const rows = c.overlays.map((r, k) => ({ ...r, color: OVERLAY_COLORS[k] }));
      card.append(el('h5', 'Overlays'));
      card.append(rowsPanel(rows, domain, left));
      for (const r of rows) if (!r.items.length) card.append(el('p', `${r.name}: nothing recorded.`, 'muted small'));
    }
    return card;
  }

  // A chart box drawn at its width, redrawn on resize and when the as-of date moves.
  function panel(s, domain, spans = [], left = 0) {
    const box = el('div', null, 'chart-box');
    const draw = (w) => markerChart(box, s, { ...opts(w, domain), spans, left, onPick: () => pick(s.eid, s.name) });
    charts.push({ box, draw, observer: responsive(box, draw) });
    return box;
  }

  function rowsPanel(rows, domain, left) {
    const box = el('div', null, 'chart-box');
    const draw = (w) => rowChart(box, rows, { ...opts(w, domain), left: left || undefined, onPick: (it) => pick(it.eid, it.label) });
    charts.push({ box, draw, observer: responsive(box, draw) });
    return box;
  }

  // ---------- render ----------
  function render() {
    for (const c of charts) c.observer.disconnect();
    charts = [];
    if (!data) return;
    body.classList.remove('loading');
    const parts = [];
    const hasAny = data.markers.length || data.life.some((g) => g.rows.length);
    if (!hasAny) {
      const empty = el('div', null, 'empty-state');
      empty.append(el('h3', 'No records yet'),
        el('p', 'Add lab results, medicines, symptoms or documents, and each marker gets its own timeline here, with its normal range shaded. Medicines and symptoms appear on the life timeline.'),
        button('Add records', () => openConfirm({ rows: [{ kind: 'result' }], title: 'Add records', intro: 'Type each record (use the buttons to add rows of other kinds). Nothing is saved until you press Save; values outside the range are marked in red.' }), ''));
      parts.push(empty);
    }

    // Pinned charts.
    if (data.charts.length) {
      const s = el('section', null, 'dash-section');
      s.append(el('h3', `Pinned charts (${data.charts.length})`));
      const grid = el('div', null, 'cards');
      data.charts.forEach((c, i) => grid.append(pinnedCard(c, i, data.charts.length)));
      s.append(grid);
      parts.push(s);
    }

    // Life timeline: one chart per kind, each in a collapsible block, all on one time axis.
    const lifeRows = data.life.filter((g) => g.rows.length);
    if (lifeRows.length) {
      const domain = timeDomain([data.first, data.today]);
      const s = el('section', null, 'dash-section');
      s.append(el('h3', 'Life timeline'));
      for (const g of lifeRows) {
        const d = el('details', null, 'life');
        d.open = !closed.has(g.kind); // kept across re-renders (filter, reload)
        d.addEventListener('toggle', () => { if (d.open) closed.delete(g.kind); else closed.add(g.kind); });
        const items = g.rows.reduce((n, r) => n + r.items.length, 0);
        d.append(el('summary', `${g.title} (${g.rows.length > 1 ? `${g.rows.length} rows, ` : ''}${items} item${items === 1 ? '' : 's'})`));
        const rows = g.rows.map((r) => ({ ...r, cls: ROW_CLASS[g.kind] }));
        d.append(rowsPanel(rows, domain), details('Table', table(['What', 'Dates'], rows.flatMap((r) => r.items.map((it) => [r.name, it.tick ? it.start : `${it.start} to ${it.end ?? 'ongoing'}`])))));
        s.append(d);
      }
      parts.push(s);
    }

    // Marker timelines in one flowing grid: panels with an out-of-range latest result first, then by name; within a
    // panel, out of range first. Each card names its panel.
    if (data.markers.length) {
      const s = el('section', null, 'dash-section');
      s.append(el('h3', `Marker timelines (${data.markers.length})`), legend());
      const q = filter.value.trim().toLowerCase();
      const shown = data.markers.filter((m) => (!q || m.name.toLowerCase().includes(q) || m.panel.toLowerCase().includes(q)) && (!onlyOut.checked || abnormal(m.latestStatus)));
      if (!shown.length) s.append(el('p', onlyOut.checked && !q ? 'No marker is out of range on its latest result.' : 'No marker matches the filter.', 'muted'));
      const flagged = new Set(shown.filter((m) => abnormal(m.latestStatus)).map((m) => m.panel));
      const order = [...new Set(shown.map((m) => m.panel))].sort((a, b) => flagged.has(b) - flagged.has(a) || a.localeCompare(b));
      const grid = el('div', null, 'cards');
      for (const p of order) {
        for (const m of shown.filter((x) => x.panel === p).sort((a, b) => abnormal(b.latestStatus) - abnormal(a.latestStatus) || a.name.localeCompare(b.name))) grid.append(markerCard(m));
      }
      s.append(grid);
      parts.push(s);
    }
    body.replaceChildren(...parts);
    if (refocus) {
      const card = [...body.querySelectorAll('.card.pinned')].find((x) => x.dataset.chart === refocus.id);
      const b = card?.querySelector(`[data-control="${refocus.control}"]:not(:disabled)`) ?? card?.querySelector('[data-control]:not(:disabled)');
      refocus = null;
      b?.focus();
    }
  }

  function markerCard(m) {
    const card = el('article', null, 'card');
    card.append(el('p', m.panel, 'panel-name'));
    const h = el('div', null, 'card-head');
    h.append(el('h4', m.name));
    const latest = [...m.points, ...m.texts].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    if (latest) h.append(el('span', `${STATUS_WORDS[latest.status] ?? 'No range'} · ${latest.date}`, `status ${latest.status}`));
    const pinnedChart = data.charts.find((c) => isAutoPin(c, m.id));
    const tools = el('span', null, 'tools');
    const pb = pinnedChart ? button('Pinned ✓', () => unpin(pinnedChart), 'chip on', 'Click to unpin') : button('Pin', () => pin(m), 'chip', 'Pin this chart to the top');
    pb.setAttribute('aria-pressed', String(!!pinnedChart));
    pb.setAttribute('aria-label', `Pin ${m.name}`);
    tools.append(pb);
    h.append(tools);
    card.append(h);
    const domain = timeDomain([...m.points, ...m.texts].map((p) => p.date).concat(data.today));
    card.append(panel(m, domain));
    const notes = [];
    if (!m.bands.length && m.kind === 'line') notes.push('No normal range for these results.');
    if (m.rangeGaps) notes.push('No normal range for some dates (a gap in the band).');
    if (m.kind === 'line' && m.texts.length) notes.push(`${m.texts.length} text result${m.texts.length === 1 ? '' : 's'} not on the line (in the table).`);
    if (m.otherUnits) notes.push(`${m.otherUnits} result${m.otherUnits === 1 ? '' : 's'} in a unit the app cannot convert, not shown.`);
    if (m.otherSex) notes.push('Kept from an earlier profile: no range for your current sex.');
    if (notes.length) card.append(el('p', notes.join(' '), 'muted small'));
    card.append(pointsTable(m));
    return card;
  }

  // ---------- custom chart builder ----------
  const dialog = el('dialog', null, 'builder');
  dialog.setAttribute('aria-label', 'New chart');
  document.body.append(dialog);
  function openBuilder() {
    const form = el('form');
    const chosen = []; // { key, name }
    const titleIn = el('input');
    Object.assign(titleIn, { name: 'title', maxLength: 80, required: true, placeholder: 'e.g. Iron and omeprazole' });
    const titleL = el('label', 'Title'); titleL.append(el('br'), titleIn);
    const search = el('input');
    Object.assign(search, { type: 'search', placeholder: 'Search markers, e.g. ferritin', maxLength: 100, autocomplete: 'off' });
    search.setAttribute('aria-label', 'Search markers to add');
    const hits = el('ul', null, 'hits');
    const chips = el('div', null, 'chosen');
    const showChips = () => {
      chips.replaceChildren(...chosen.map((c, i) => button(`${c.name} ✕`, () => { chosen.splice(i, 1); showChips(); }, 'chip', 'Remove')));
      search.disabled = chosen.length >= 4;
      search.placeholder = chosen.length >= 4 ? 'At most 4 markers' : 'Search markers, e.g. ferritin';
    };
    let timer = 0;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = search.value.trim();
        if (!q) return hits.replaceChildren();
        try {
          const { results } = await getJson(`/api/search?q=${encodeURIComponent(q)}&labels=Marker`);
          hits.replaceChildren(...results.filter((r) => r.key && !chosen.some((c) => c.key === r.key)).slice(0, 8).map((r) => {
            const li = el('li');
            li.append(button(r.name, () => { if (chosen.length < 4) chosen.push({ key: r.key, name: r.name }); search.value = ''; hits.replaceChildren(); showChips(); search.focus(); }, 'link'));
            return li;
          }));
        } catch {}
      }, 150);
    });
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hits.querySelector('button')?.click(); } });
    const markersL = el('div');
    markersL.append(el('b', 'Markers (1 to 4)'), chips, search, hits);
    // Overlays: what the person recorded (medicines, symptoms, conditions).
    const over = el('fieldset');
    over.append(el('legend', 'Show as shaded spans (optional, up to 3)'));
    const recorded = data.life.slice(0, 2).flatMap((g) => g.rows).filter((r) => r.key);
    if (!recorded.length) over.append(el('p', 'No medicines, symptoms or conditions recorded yet.', 'muted small'));
    // At most 3, so each keeps its own colour and texture on the chart.
    const boxes = recorded.map((r) => {
      const l = el('label'); const c = el('input'); c.type = 'checkbox'; c.value = r.key; l.append(c, ` ${r.name}`); over.append(l);
      return c;
    });
    over.addEventListener('change', () => { const n = boxes.filter((b) => b.checked).length; for (const b of boxes) b.disabled = !b.checked && n >= 3; });
    const from = el('input'); from.type = 'date'; from.name = 'from';
    const to = el('input'); to.type = 'date'; to.name = 'to';
    const fromL = el('label', 'From (optional)'); fromL.append(el('br'), from);
    const toL = el('label', 'To (optional)'); toL.append(el('br'), to);
    const dates = el('div', null, 'toolbar'); dates.append(fromL, toL);
    const error = el('p', null, 'err'); error.setAttribute('role', 'alert');
    const buttons = el('div', null, 'dialog-buttons');
    const cancel = button('Cancel', () => dialog.close(), 'secondary');
    const save = el('button', 'Pin chart'); save.type = 'submit';
    buttons.append(cancel, save);
    form.append(el('h2', 'New chart'), titleL, markersL, over, dates, error, buttons);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!chosen.length) { error.textContent = 'Choose at least one marker.'; return; }
      const spec = { title: titleIn.value.trim() || chosen.map((c) => c.name).join(' and '), kind: 'markers', markers: chosen.map((c) => c.key),
        overlays: [...over.querySelectorAll('input:checked')].map((c) => c.value) };
      if (from.value) spec.from = from.value;
      if (to.value) spec.to = to.value;
      try { await postJson('/api/charts', spec); dialog.close(); flash(`Pinned ${spec.title}.`); await load(); }
      catch (err) { error.textContent = err.message; }
    });
    dialog.replaceChildren(form);
    showChips();
    dialog.showModal();
    titleIn.focus();
  }

  // ---------- data ----------
  async function load() {
    // The first time "Loading…"; later the previous charts stay, faded, until the new data arrive.
    if (!data) body.replaceChildren(el('p', 'Loading…', 'muted'));
    else body.classList.add('loading');
    try {
      data = await getJson('/api/dashboard');
      stale = false; loaded = true;
      render();
    } catch (err) { body.replaceChildren(el('p', err.message, 'err')); }
  }
  asOf.addEventListener('change', ({ detail }) => {
    if (detail.records) { stale = true; if (!root.hidden) load(); return; }
    if (root.hidden || !data) return;
    for (const c of charts) if (c.box.clientWidth) c.draw(c.box.clientWidth);
  });
  return {
    // Called when the view is shown: load the first time or after records changed meanwhile, else redraw for the date.
    shown() { if (!loaded || stale) load(); else for (const c of charts) if (c.box.clientWidth) c.draw(c.box.clientWidth); },
  };
}
