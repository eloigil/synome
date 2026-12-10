// Adding knowledge with AI (grow.js on the server), shared by the details pane, the confirmation table, My records,
// Explore and the chat: the controls (a button, a web search switch and the privacy line), the running dialog, and the
// result panel listing everything a run added with its reason and sources, each item clickable, with Undo for the run.
import { select, selection } from './selection.js';
import { el, getJson, postJson, ask, flash } from './util.js';
import { recordsChanged } from './time.js';
import { safeUrl, GROW_NOTICE, RANGE_NOTICE, isAiAdded } from './shared.js';
export { isAiAdded };

export const AI_ADDED = 'AI-added';
const NO_KEY = 'Adding knowledge needs an Anthropic API key (ANTHROPIC_API_KEY in a .env file in the project folder, then restart Synome).';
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
const sourcesOf = (list) => sourceLinks(list.map((s) => s.url), list.map((s) => s.title));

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

// Run one growth request with a cancellable "working" dialog. Resolves to the result, or null (failed, cancelled).
export async function runGrowth(body, what) {
  const box = el('dialog', null, 'reading');
  const stop = button('Cancel', () => { stop.disabled = true; postJson('/api/grow/stop', {}).catch(() => {}); }, 'secondary');
  box.addEventListener('cancel', (e) => e.preventDefault());
  box.append(el('h2', 'Adding knowledge…'), el('p', `${what}${body.webSearch === false ? ' (no web search)' : ' (with web search)'}. This can take a minute.`, 'muted'), stop);
  document.body.append(box);
  box.showModal();
  try {
    const r = await postJson('/api/grow', body);
    if (r.nodes.length || r.links.length || r.ranges.length) { knowledgeChanged(); if (r.ranges.length) recordsChanged(); }
    else if (r.topic) knowledgeChanged();
    return r;
  } catch (err) {
    if (err.status === 499) flash('Cancelled: nothing was added.');
    else await ask('Nothing was added', [err.message], 'OK');
    return null;
  } finally { box.close(); box.remove(); }
}

// The result panel of one run: what was added (each clickable, with reason and sources), what already existed,
// disagreements with the graph, what was left out, Undo for the whole run, and the cost of the run.
export function showRun(r) {
  const d = el('dialog', null, 'grow-run');
  d.setAttribute('aria-label', 'What was added');
  const n = r.nodes.length + r.links.length + r.ranges.length;
  const parts = [el('h2', n ? `Added ${n} item${n === 1 ? '' : 's'} to the graph` : 'Nothing new was added')];
  if (r.summary) parts.push(el('p', r.summary));
  parts.push(el('p', `${n ? 'Saved now, each labelled AI-added with its reason; remove any of them from its details or the Explore tab. ' : ''}${!r.webSearch ? 'Web search was off: drafted from the AI\'s own knowledge.' : r.usage?.searches ? `Web search was on: ${r.usage.searches} search${r.usage.searches === 1 ? '' : 'es'}.` : 'Web search was on, but the AI did not search: items are drafted from memory.'} The biology is AI-drafted and unverified; not medical advice.`, 'muted small'));
  const list = (title, items, line) => {
    if (!items.length) return;
    const ul = el('ul');
    for (const x of items) { const li = el('li'); li.append(...line(x)); ul.append(li); }
    parts.push(el('h3', title), ul);
  };
  const link = (name, eid) => button(name, () => { d.close(); go(eid); }, 'link');
  const src = (x) => { const e = el('div', 'Sources: ', 'how'); e.append(sourcesOf(x.sources)); return e; };
  list('Nodes', r.nodes, (x) => [link(x.name, x.eid), ' ', el('span', x.label, 'muted'), ' ', badge(), el('div', x.reason, 'how'), src(x)]);
  list('Links', r.links, (x) => {
    const how = el('div', `${x.how ? x.how + ' ' : ''}${x.reason}`, 'how');
    return [link(x.from.name, x.from.eid), ` ${x.type.toLowerCase().replace('_', ' ')} `, link(x.to.name, x.to.eid), ' ', badge(), how, src(x)];
  });
  list('Normal ranges', r.ranges, (x) => [link(x.marker.name, x.marker.eid), `: ${x.name} `, badge(), el('div', x.reason, 'how'), src(x)]);
  list('Already in the graph (linked to, not added again)', r.existing ?? [], (x) => (x.as && x.as !== x.name ? [`"${x.as}" is already in the graph as `, link(x.name, x.eid)] : [link(x.name, x.eid), ' is already in the graph']));
  list('Disagreements with the graph (not added)', r.disagreements ?? [], (x) => [el('span', `The AI proposed "${x.proposed}"; the graph (${x.graphSource === 'seed' ? 'AI-drafted seed' : 'AI-added'}) says "${x.graph}".`)]);
  if (r.report?.length) { const det = el('details', null, 'small'); det.append(el('summary', `Notes (${r.report.length})`)); const ul = el('ul'); for (const t of r.report) ul.append(el('li', t)); det.append(ul); parts.push(det); }
  if (r.usage) parts.push(el('p', `Model ${r.model}: ${r.usage.input_tokens + r.usage.cache_read_input_tokens + r.usage.cache_creation_input_tokens} tokens in (${r.usage.cache_read_input_tokens} from cache), ${r.usage.output_tokens} out, ${r.usage.searches} web search${r.usage.searches === 1 ? '' : 'es'}.`, 'muted small'));
  const buttons = el('div', null, 'dialog-buttons');
  if (n) buttons.append(button('Undo all of this', async () => {
    if (!(await ask('Remove everything this run added?', [`${n} item${n === 1 ? '' : 's'} will be removed from the graph. Your records are not touched; if one of them uses an added item, nothing is removed.`], 'Remove'))) return;
    try { await postJson('/api/knowledge/remove', { kind: 'run', id: r.run }); knowledgeChanged(); recordsChanged(); flash(`Removed ${n} AI-added item${n === 1 ? '' : 's'}.`); d.close(); }
    catch (err) { buttons.before(el('p', err.message, 'err')); }
  }, 'secondary'));
  buttons.append(button('Close', () => d.close(), ''));
  d.append(...parts, buttons);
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
