// Adding knowledge with AI (grow.js on the server), shared by the details pane, the confirmation table, My records,
// Explore and the chat: the controls (a button, a web search switch and the privacy line), the running dialog, and the
// result panel listing everything a run added with its reason and sources, each item clickable, with Undo for the run.
import { select, selection } from './selection.js';
import { el, getJson, postJson, ask, flash } from './util.js';
import { recordsChanged } from './time.js';
import { safeUrl, GROW_NOTICE, RANGE_NOTICE, isAiAdded } from './shared.js';
export { isAiAdded };

export const AI_ADDED = 'AI-added';
const NO_KEY = 'Adding knowledge needs an Anthropic API key: add one in Settings (the gear at the top right).';
const TRIGGER = { document: 'a document or typed entry named it', expand: 'you expanded a node', chat: 'you asked the chat', range: 'a range lookup' };

let ai = null;
export const aiAvailable = () => (ai ??= getJson('/api/ai').then((a) => !!a.available, () => false));
// Something was added or removed: the graph, details and lists reload.
export const knowledgeChanged = () => selection.dispatchEvent(new CustomEvent('knowledge'));
const button = (text, action, cls = 'chip') => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; };
const showGraph = () => document.getElementById('tab-graph')?.click();
const go = (eid) => { select(eid, 'grow'); showGraph(); };

export const badge = () => el('span', AI_ADDED, 'ai-added');
// A small round icon button; its name shows as a tooltip on hover and keyboard focus (graph.css .icon-btn).
const ICON = {
  remove: '<path d="M4 7h16M9 7V4.5h6V7M6 7l1 12.5h10L18 7M10 11v5.5M14 11v5.5"/>',
  undo: '<path d="M9 13 4 8l5-5"/><path d="M4 8h10a6 6 0 0 1 0 12h-3"/>',
  new: '<path d="M12 5v14M5 12h14"/>',
};
export function iconButton(icon, label, action) {
  const b = el('button', null, 'icon-btn');
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.dataset.tip = label;
  b.dataset.icon = icon;
  b.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[icon]}</svg>`;
  b.addEventListener('click', action);
  return b;
}
export const removeButton = (kind, id, words) => iconButton('remove', `Remove ${words}`, () => removeItem(kind, id, words));
// One row of a list: what it is on the left, its icon buttons in a column on the right.
export function row(main, ...actions) {
  const li = el('li', null, 'row-item'), body = el('div'), side = el('div', null, 'row-actions');
  body.append(...main);
  side.append(...actions.filter(Boolean));
  li.append(body, side);
  return li;
}
// Sources as links that open in a new tab (never as HTML), or the plain line for an item drafted without web search.
export function sourceLinks(urls = [], titles = []) {
  if (!urls?.length) return el('span', 'no web sources: drafted by the AI from memory', 'muted');
  const box = el('span');
  urls.forEach((u, i) => {
    const safe = safeUrl(u);
    if (!safe) return;
    const a = el('a', titles?.[i] || new URL(safe).hostname);
    a.href = safe; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = safe;
    box.append(i ? ' · ' : '', a);
  });
  return box;
}

// A button with its web search switch (on by default, per query) and the privacy line. onRun(webSearch) does the work.
// Without a key: disabled, with the reason. `range`: the range lookup's own privacy line (it sends age and sex).
export function growControls(label, onRun, { extra = null, range = false } = {}) {
  const box = el('div', null, 'grow-controls');
  const go1 = button(label, async () => { go1.disabled = true; try { await onRun(web.checked); } finally { go1.disabled = false; } });
  const web = el('input'); web.type = 'checkbox'; web.checked = true;
  const sw = el('label', null, 'small'); sw.append(web, ' web search');
  sw.title = 'Untick to have the AI draft from its own knowledge, without searching the web (the item then has no sources).';
  const note = el('p', range ? RANGE_NOTICE : GROW_NOTICE, 'muted small');
  box.append(...(extra ? [extra] : []), go1, ' ', sw, note);
  aiAvailable().then((on) => { if (!on) { go1.disabled = true; web.disabled = true; extra && (extra.disabled = true); note.textContent = NO_KEY; } });
  return box;
}

// Run one growth request. In the foreground (the confirmation table, which needs the answer to go on) a progress sheet
// covers the page until it is done. In the background (expand, range lookups) the page stays usable: a spinner beside
// the pane tabs (#bg-task) shows it is running and opens the same sheet (hide it, or cancel the run); when it is done
// the spinner turns into "✓ N added", which opens what was added. The server runs one at a time. Resolves to the
// result, or null (failed, cancelled).
const task = { run: null, sheet: null, result: null };
const indicator = () => document.getElementById('bg-task');
function showIndicator(state, text) {
  const b = indicator();
  if (!b) return;
  b.hidden = state === 'idle';
  b.dataset.state = state;
  b.querySelector('.bg-text').textContent = text;
  b.title = state === 'running' ? 'Adding knowledge: show progress' : state === 'done' ? 'Show what was added' : '';
}
let wired = false;
function wireIndicator() {
  const b = indicator();
  if (wired || !b) return;
  wired = true;
  b.addEventListener('click', () => {
    if (b.dataset.state === 'running') task.sheet?.showModal();
    else if (b.dataset.state === 'done' && task.result) { const r = task.result; task.result = null; showIndicator('idle', ''); showRun(r); }
  });
}
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function progressSheet(what, body, background) {
  const d = el('dialog', null, 'reading');
  const time = el('span', '0:00', 'elapsed');
  const started = performance.now();
  const tick = setInterval(() => { time.textContent = clock(performance.now() - started); }, 1000);
  const stop = button('Cancel', () => { stop.disabled = true; stop.textContent = 'Cancelling…'; postJson('/api/grow/stop', {}).catch(() => {}); }, 'secondary');
  const head = el('div', null, 'reading-head');
  head.append(el('span', null, 'spin'), el('h2', 'Adding knowledge'), time);
  const foot = el('div', null, 'dialog-buttons');
  if (background) {
    foot.append(stop, button('Keep working', () => d.close(), ''));
  } else {
    d.addEventListener('cancel', (e) => e.preventDefault()); // the page waits for it
    foot.append(stop);
  }
  d.append(head, el('p', what, 'what'), el('p', `${body.webSearch === false ? 'Drafted from the AI\'s own knowledge, no web search.' : 'With web search.'} Usually under a minute.${background ? ' You can keep using Synome meanwhile.' : ''}`, 'muted small'), foot);
  document.body.append(d);
  return { d, done: () => { clearInterval(tick); d.close(); d.remove(); } };
}
export async function runGrowth(body, what, { background = false } = {}) {
  if (background && task.run) { flash('Knowledge is already being added: wait for it to finish, or cancel it from the spinner beside the tabs.'); return null; }
  const sheet = progressSheet(what, body, background);
  if (background) { wireIndicator(); task.sheet = sheet.d; task.result = null; showIndicator('running', 'Adding knowledge'); }
  else sheet.d.showModal();
  const run = (async () => {
    try {
      const r = await postJson('/api/grow', body);
      if (r.nodes.length || r.links.length || r.ranges.length) { knowledgeChanged(); if (r.ranges.length) recordsChanged(); }
      else if (r.topic) knowledgeChanged();
      return r;
    } catch (err) {
      if (err.status === 499) flash('Cancelled: nothing was added.');
      else await ask('Nothing was added', [err.message], 'OK');
      return null;
    } finally { sheet.done(); }
  })();
  if (!background) return run;
  task.run = run;
  const r = await run;
  task.run = null; task.sheet = null;
  const n = r ? r.nodes.length + r.links.length + r.ranges.length : 0;
  if (!r) showIndicator('idle', '');
  else if (n) { task.result = r; showIndicator('done', `${n} added`); flash(`${what}: ${n} item${n === 1 ? '' : 's'} added. Open them from ✓ beside the tabs.`); }
  else { task.result = r; showIndicator('done', 'Nothing new'); }
  return r;
}

// The result of one run: how many items, the AI's summary, how it was drafted, then each kind of item as a row (its
// name opens it, its reason, its sources as small site chips), what already existed, disagreements, notes; Undo for
// the whole run and the cost in the footer.
export function showRun(r) {
  const d = el('dialog', null, 'grow-run');
  d.setAttribute('aria-label', 'What was added');
  const n = r.nodes.length + r.links.length + r.ranges.length;
  const head = el('header', null, 'run-top'), body = el('div', null, 'run-body'), foot = el('footer', null, 'run-foot');
  const close = button('', () => d.close(), 'run-close');
  close.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  close.setAttribute('aria-label', 'Close');
  const count = el('p', null, 'run-count');
  count.append(el('b', n ? String(n) : '0'), el('span', n ? ` item${n === 1 ? '' : 's'} added to the graph` : ' items: nothing new was added'));
  head.append(close, el('p', r.topic ? `Added knowledge · ${r.topic}` : 'Added knowledge', 'run-eyebrow'), count);
  if (r.summary) body.append(el('p', r.summary, 'run-summary'));
  const facts = el('ul', null, 'run-facts');
  const fact = (t, cls) => facts.append(el('li', t, cls));
  fact(!r.webSearch ? 'No web search: from the AI\'s own knowledge' : r.usage?.searches ? `${r.usage.searches} web search${r.usage.searches === 1 ? '' : 'es'}` : 'Web search on, none made: from memory');
  if (n) fact('Each labelled AI-added, with its reason');
  fact('AI-drafted, unverified · not medical advice', 'warn');
  body.append(facts);
  const sites = (list) => {
    const box = el('span', null, 'run-sources');
    if (!list?.length) { box.append(el('span', 'no web sources', 'none')); return box; }
    for (const s of list) {
      const safe = safeUrl(s.url);
      if (!safe) continue;
      const a = el('a', new URL(safe).hostname.replace(/^www\./, ''));
      a.href = safe; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = s.title ? `${s.title}\n${safe}` : safe;
      box.append(a);
    }
    return box;
  };
  const section = (title, items, line) => {
    if (!items.length) return;
    const h = el('h3');
    h.append(title, el('span', String(items.length), 'n'));
    const ul = el('ul', null, 'run-list');
    for (const x of items) { const li = el('li'); li.append(...line(x)); ul.append(li); }
    body.append(h, ul);
  };
  const link = (name, eid) => button(name, () => { d.close(); go(eid); }, 'link run-name');
  const type = (t) => el('span', t, 'run-type');
  section('Nodes', r.nodes, (x) => { const t = el('div', null, 'run-title'); t.append(link(x.name, x.eid), type(x.label)); return [t, el('p', x.reason, 'run-why'), sites(x.sources)]; });
  section('Links', r.links, (x) => {
    const t = el('div', null, 'run-title');
    t.append(link(x.from.name, x.from.eid), type(x.type.toLowerCase().replace('_', ' ')), link(x.to.name, x.to.eid));
    return [t, el('p', `${x.how ? x.how + ' ' : ''}${x.reason}`, 'run-why'), sites(x.sources)];
  });
  section('Normal ranges', r.ranges, (x) => { const t = el('div', null, 'run-title'); t.append(link(x.marker.name, x.marker.eid), type(x.name)); return [t, el('p', x.reason, 'run-why'), sites(x.sources)]; });
  section('Already in the graph', r.existing ?? [], (x) => [el('div', null, 'run-title')].map((t) => { t.append(...(x.as && x.as !== x.name ? [type(`"${x.as}" is`), link(x.name, x.eid)] : [link(x.name, x.eid)])); return t; }));
  section('Disagreements (not added)', r.disagreements ?? [], (x) => [el('p', `The AI proposed "${x.proposed}"; the graph (${x.graphSource === 'seed' ? 'AI-drafted seed' : 'AI-added'}) says "${x.graph}".`, 'run-why')]);
  if (r.report?.length) { const det = el('details', null, 'run-notes'); det.append(el('summary', `Notes (${r.report.length})`)); const ul = el('ul'); for (const t of r.report) ul.append(el('li', t)); det.append(ul); body.append(det); }
  if (r.usage) foot.append(el('p', `${r.model} · ${r.usage.input_tokens + r.usage.cache_read_input_tokens + r.usage.cache_creation_input_tokens} tokens in, ${r.usage.output_tokens} out`, 'run-cost'));
  const buttons = el('div', null, 'dialog-buttons');
  if (n) buttons.append(button('Undo all', async () => {
    if (!(await ask('Remove everything this run added?', [`${n} item${n === 1 ? '' : 's'} will be removed from the graph. Your records are not touched; if one of them uses an added item, nothing is removed.`], 'Remove'))) return;
    try { await postJson('/api/knowledge/remove', { kind: 'run', id: r.run }); knowledgeChanged(); recordsChanged(); flash(`Removed ${n} AI-added item${n === 1 ? '' : 's'}.`); d.close(); }
    catch (err) { foot.before(el('p', err.message, 'err')); }
  }, 'secondary'));
  buttons.append(button('Done', () => d.close(), ''));
  foot.append(buttons);
  d.append(head, body, foot);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

// Remove one AI-added item ({ kind: 'node' | 'link' | 'range' | 'run', id }) after asking; the server refuses (with
// the list) while records, charts, hypotheses or observations use a node.
export async function removeItem(kind, id, words) {
  if (!(await ask(`Remove this AI-added ${kind === 'run' ? 'run' : kind}?`, [words, kind === 'node' ? 'Its AI-added links and ranges go with it. Seed knowledge and your records are not touched.' : 'Seed knowledge and your records are not touched.'], 'Remove'))) return false;
  try { await postJson('/api/knowledge/remove', { kind, id }); knowledgeChanged(); recordsChanged(); flash(`Removed: ${words}.`); return true; }
  catch (err) { await ask('Not removed', [err.message], 'OK'); return false; }
}

// One AI-added item's provenance rows for a details list: reason, when and why, sources.
export function provenance(p, dl) {
  const row = (k, v) => { const dd = el('dd'); dd.append(v); dl.append(el('dt', k), dd); };
  row('Why it was added', p.reason ?? '');
  row('Added', `${String(p.addedAt ?? '').slice(0, 10)}, because ${TRIGGER[p.addedBy] ?? p.addedBy}${p.model ? ` (${p.model})` : ''}`);
  row('Sources', sourceLinks(p.sources, p.sourceTitles));
}

// A small dialog around growControls, for places with no room for the switch (a table row): run(webSearch).
export function growDialog(title, lines, label, run, opts = {}) {
  const d = el('dialog', null, 'ask');
  const close = button('Cancel', () => d.close(), 'secondary');
  d.append(el('h2', title), ...lines.map((l) => el('p', l)), growControls(label, async (webSearch) => { d.close(); await run(webSearch); }, opts), close);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}
