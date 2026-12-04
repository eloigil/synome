// Graph pane: the selected node in the centre, its neighbours around it grouped by relationship type
// and direction, and the node's details below. Labels and types come from the server, so node types
// added later need no change here.
import { selection, select, explore } from './selection.js';
import { asOf, today } from './time.js';
import { el, getJson } from './util.js';
import { statusText, valueWithUnit, stateWord, CAUSAL_TYPES, AI_OBS_LABEL, shown, DOC_KINDS } from './shared.js';
import { badge, growControls, runGrowth, showRun, removeItem, provenance, sourceLinks, isAiAdded } from './grow.js';

const SVG = 'http://www.w3.org/2000/svg';
const PER_GROUP = 8; // drawn per group; the rest sit behind a "+k more" node

// Distinct colours, given to the store's labels in sorted order (from /api/schema), so a label keeps its
// colour; a label beyond the palette or not yet in the schema falls back to a hashed hue.
const PALETTE = ['#5b9cf0', '#f2b84b', '#5fd08a', '#e8706a', '#b48cf2', '#4fd1d9', '#f28ac0', '#a3c95a', '#f5935a', '#9aa7b8'];
let labelOrder = [];
export function labelColor(label) {
  const i = labelOrder.indexOf(label);
  if (i >= 0 && i < PALETTE.length) return PALETTE[i];
  let h = 0;
  for (const ch of label) h = (h * 31 + ch.codePointAt(0)) % 360;
  return `hsl(${h} 45% 70%)`;
}

// Every link is drawn and named outward from the centre ("stomach — Belongs to → digestive tract"),
// whichever way it is stored. Known types get plain words; others show the type, marked when stored inwards.
const NAMES = {
  WITHIN: ['Belongs to', 'Contains'], DEPICTS: ['Depicts', 'Shown by 3D part'],
  RAISES: ['Raises ↑', 'Raised by ↑'], LOWERS: ['Lowers ↓', 'Lowered by ↓'],
  MEASURES: ['Measures', 'Measured by'], PRODUCED_BY: ['Made in', 'Makes'], OCCURS_IN: ['Happens in', 'Place of'],
  LOCATED_IN: ['Located in', 'Affected by'], INCLUDES: ['Includes', 'Part of system'], TARGETS: ['Acts on', 'Targeted by'],
  TREATS: ['Treats', 'Treated by'], HAS_RANGE: ['Normal range', 'Range of'], ENCODES: ['Encodes', 'Encoded by gene'],
  OF: ['About', 'Your records'], FROM: ['From document', 'Records from it'], DESCRIBES: ['Describes', 'Described by'], OF_IMAGE: ['Image', 'AI observations of this image'], SHOWS: ['Shows', 'In your documents and charts'],
};
// Plain labels for the properties of personal records and documents.
const FRIENDLY = {
  createdAt: 'Added', updatedAt: 'Last edited', date: 'Date', start: 'Start', end: 'End', value: 'Value', valueText: 'Result (text)',
  originalValue: 'Value as entered', originalUnit: 'Unit as entered', rangeLow: 'Printed range: low', rangeHigh: 'Printed range: high',
  originalRangeLow: 'Printed low as entered', originalRangeHigh: 'Printed high as entered', status: 'Status', rangeSource: 'Range used',
  dose: 'Dose', severity: 'Severity', text: 'Text', note: 'Note', originalText: 'Original wording', kind: 'Kind', originalName: 'File name',
  mime: 'File type', size: 'File size (bytes)', aiReadConsentAt: 'Consent to read with AI', aiChatConsentAt: 'Consent to show in chat', asOf: 'As of', runTopic: 'Added while researching',
};
// Internal properties with nothing to read: a chart's order and spec (the chart itself is the display).
const HIDDEN_PROPS = new Set(['position', 'spec']);
// A stored timestamp in words: "2026-12-03 23:43" (UTC as stored).
const when = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? `${v.slice(0, 10)} ${v.slice(11, 16)}` : v);
// One property of a record or document as a details row: [label, text], or null when hidden. Converted values and
// ranges are stored exact and shown rounded (shared.js shown()); timestamps shortened; a document's kind in words.
export const propRow = (k, v) => (HIDDEN_PROPS.has(k) ? null : [Object.hasOwn(FRIENDLY, k) ? FRIENDLY[k] : k === 'id' ? 'Id' : k,
  String(k === 'kind' && Object.hasOwn(DOC_KINDS, v) ? DOC_KINDS[v] : typeof v === 'object' && v !== null ? JSON.stringify(v) : typeof v === 'number' ? shown(v) : when(v))]);
// A range band's limits in words: "145–569 pmol/L".
export const rangeValue = (r) => `${r.low != null && r.high != null ? `${shown(r.low)}–${shown(r.high)}` : r.low != null ? `at least ${shown(r.low)}` : `up to ${shown(r.high)}`} ${r.unit}`;
export const groupName = (g) => NAMES[g.type]?.[g.out ? 0 : 1] ?? (g.out ? g.type : `${g.type} (incoming)`);
// Signed causal links get their own colour (and dash for "lowers"), so they read apart without the label.
const SIGN = { RAISES: 'raises', LOWERS: 'lowers' };

function idLabel(fma) {
  if (fma.startsWith('FMA')) return 'FMA id';
  if (fma.startsWith('UBERON')) return 'UBERON id';
  if (fma.startsWith('HRA:')) return 'HuBMAP part id';
  return 'Id';
}

const nameOf = (n) => n.name ?? n.properties?.name ?? n.labels[0] ?? '(unnamed)';
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function svg(tag, attrs, parent) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.append(e);
  return e;
}

// A causal path as a left-to-right chain: nodes with their direction (↑ / ↓) and signed, labelled arrows between
// them. `nodes`: [{ id, name, type, note }] (note: "taken", "↓", …), `links`: ['raises' | 'lowers', …] (one fewer).
// Clicking a node calls onPick(id). Labels alternate above and below, so long names have room.
// `aiLinks`: per link, whether it was added by AI (drawn dotted); a node with `ai` gets the AI-added ring.
export function drawChain(box, nodes, links, onPick, aiLinks = []) {
  const W = Math.max(box.clientWidth || box.parentElement?.clientWidth || 0, 320), H = 150, R = 9; // drawn while still hidden: the parent's width
  const gap = (W - 80) / Math.max(nodes.length - 1, 1);
  const chars = Math.max(10, Math.floor((nodes.length > 2 ? gap * 1.9 : W / 2) / 7.2));
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Path: ${nodes.map((n) => n.name).join(', then ')}` });
  const defs = svg('defs', {}, root);
  for (const kind of ['raises', 'lowers']) {
    const arrow = svg('marker', { id: `chain-${kind}`, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, defs);
    svg('path', { d: 'M0,0 L10,5 L0,10 z', class: `edge-head ${kind}` }, arrow);
  }
  const x = (i) => (nodes.length === 1 ? W / 2 : 40 + i * gap), y = H / 2;
  links.forEach((sign, i) => {
    svg('line', { x1: x(i) + R + 2, y1: y, x2: x(i + 1) - R - 3, y2: y, class: `edge ${sign}${aiLinks[i] ? ' ai-link' : ''}`, 'marker-end': `url(#chain-${sign})` }, root);
    svg('text', { x: (x(i) + x(i + 1)) / 2, y: y + (i % 2 ? -8 : 16), class: `edge-label ${sign}`, 'text-anchor': 'middle' }, root).textContent = sign;
  });
  nodes.forEach((n, i) => {
    const g = svg('g', { class: 'nb', transform: `translate(${x(i)},${y})` }, root);
    svg('circle', { r: R, fill: labelColor(n.type ?? 'Node'), ...(n.ai && { class: 'ai-node' }) }, g);
    const up = i % 2 === 0;
    const anchor = nodes.length > 1 && i === 0 ? 'start' : nodes.length > 1 && i === nodes.length - 1 ? 'end' : 'middle';
    const dx = anchor === 'start' ? -R : anchor === 'end' ? R : 0;
    svg('text', { x: dx, y: up ? -30 : 42, 'text-anchor': anchor }, g).textContent = short(n.name, chars);
    if (n.note) svg('text', { x: dx, y: up ? -14 : 58, 'text-anchor': anchor, class: 'edge-label' }, g).textContent = n.note;
    svg('title', {}, g).textContent = `${n.name} (${n.type}${n.ai ? ', AI-added' : ''})${n.note ? ': ' + n.note : ''}`;
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `Show ${n.name} in the graph`);
    g.addEventListener('click', () => onPick(n.id));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(n.id); } });
  });
  box.replaceChildren(root);
}

export function showGraph(svgBox, legend, details) {
  let request = 0, current = null;
  const schemaLabels = getJson('/api/schema').then((s) => { labelOrder = s.labels.map((l) => l.label).sort(); }, () => {});

  // Clicking a node, keyboard included.
  function clickable(target, action, label) {
    target.setAttribute('tabindex', '0');
    target.setAttribute('role', 'button');
    target.setAttribute('aria-label', label);
    target.addEventListener('click', action);
    target.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); action(); } });
  }

  // Drawn at the pane's pixel size (text stays readable), and again when the pane resizes.
  let last = null;
  new ResizeObserver(() => last && draw(last)).observe(svgBox);

  function draw(data) {
    last = data;
    const { node, groups } = data;
    const W = Math.max(svgBox.clientWidth, 320), H = Math.max(svgBox.clientHeight, 240);
    // Leave room for labels beside the ring; names are cut to the room there is (about 7 px a letter).
    const CX = W / 2, CY = H / 2, RX = Math.max(W / 2 - 170, W * 0.25), RY = Math.max(H / 2 - 36, 60);
    const chars = Math.max(10, Math.min(24, Math.floor((W / 2 - RX - 24) / 7)));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Neighbourhood of ${nameOf(node)}` });
    const defs = svg('defs', {}, root);
    for (const kind of ['', 'raises', 'lowers']) {
      const arrow = svg('marker', { id: `arrow${kind && '-' + kind}`, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
      svg('path', { d: 'M0,0 L10,5 L0,10 z', class: `edge-head ${kind}` }, arrow);
    }
    const edges = svg('g', {}, root), nodes = svg('g', {}, root);

    // One slot per drawn neighbour and per "+k more"; groups take neighbouring slots around an ellipse.
    // A hub draws fewer neighbours per group: the ring holds about one label per 9 px of its height, so labels do not
    // collide; with more than 6 groups the group names are left to the tooltips and the details list.
    const budget = Math.max(10, Math.min(28, Math.floor(RY / 9)));
    const per = Math.max(1, Math.min(PER_GROUP, Math.floor(budget / Math.max(groups.length, 1))));
    const nameGroups = groups.length <= 6;
    const slots = [];
    for (const g of groups) {
      g.nodes.slice(0, per).forEach((n) => slots.push({ g, n }));
      if (g.total > Math.min(per, g.nodes.length)) slots.push({ g, more: g.total - Math.min(per, g.nodes.length) });
    }
    const seen = new Set([node.labels[0]]);
    const isAi = isAiAdded;
    let anyAi = isAi(node.properties);
    const R = 9;
    slots.forEach((s, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * (i + 0.5)) / slots.length;
      const x = CX + RX * Math.cos(a), y = CY + RY * Math.sin(a);
      // Edges run from the centre to the neighbour's circle.
      const ux = Math.cos(a), uy = Math.sin(a) * RY / RX, len = Math.hypot(ux, uy);
      const [sx, sy, ex, ey] = [CX + (ux / len) * 30, CY + (uy / len) * 30, x - (ux / len) * (R + 3), y - (uy / len) * (R + 3)];
      const line = svg('line', { x1: sx, y1: sy, x2: ex, y2: ey }, edges);
      const sign = SIGN[s.g.type];
      line.setAttribute('class', sign ? `edge ${sign}` : 'edge');
      // Causal links point the true way (an incoming "Raised by" points at the centre); others point outward.
      if (!s.more) line.setAttribute(sign && !s.g.out ? 'marker-start' : 'marker-end', `url(#arrow${sign ? '-' + sign : ''})`);
      const g = svg('g', { class: 'nb', transform: `translate(${x},${y})` }, nodes);
      const right = Math.cos(a) >= -0.01;
      const text = svg('text', { x: right ? R + 6 : -R - 6, y: 4, 'text-anchor': right ? 'start' : 'end' }, g);
      if (s.more) {
        svg('circle', { r: R, class: 'more' }, g);
        text.textContent = short(`+${s.more} more (${groupName(s.g)})`, chars + 8);
        clickable(g, () => showGroup(s.g), `Show all ${s.g.total}: ${groupName(s.g)}`);
      } else {
        const label = s.n.labels[0] ?? 'Node';
        seen.add(label);
        svg('circle', { r: R, fill: labelColor(label), ...(s.n.ai && { class: 'ai-node' }) }, g);
        if (s.n.ai || s.n.aiLink) anyAi = true;
        if (s.n.aiLink) line.classList.add('ai-link');
        text.textContent = short(nameOf(s.n), chars);
        svg('title', {}, g).textContent = `${nameOf(s.n)} (${s.n.labels.join(', ')}${s.n.ai ? ', AI-added' : ''}): ${groupName(s.g)}${s.n.aiLink ? ' (AI-added link)' : ''}${s.n.how ? `\n${s.n.how}` : ''}`;
        clickable(g, () => select(s.n.id, 'graph'), `${groupName(s.g)}: ${nameOf(s.n)}`);
      }
      // Name each group once, on its first edge; alternate groups sit nearer and further out, so labels do not collide.
      if (nameGroups && slots.findIndex((t) => t.g === s.g) === i) {
        const f = groups.indexOf(s.g) % 2 ? 0.42 : 0.68;
        const lx = CX + RX * f * Math.cos(a), ly = CY + RY * f * Math.sin(a);
        svg('text', { x: lx, y: ly - 4, class: `edge-label ${SIGN[s.g.type] ?? ''}`, 'text-anchor': 'middle' }, edges).textContent = groupName(s.g);
      }
    });

    const c = svg('g', { class: 'centre', transform: `translate(${CX},${CY})` }, nodes);
    svg('circle', { r: 26, fill: labelColor(node.labels[0] ?? 'Node'), ...(isAi(node.properties) && { class: 'ai-node' }) }, c);
    svg('text', { y: 46, 'text-anchor': 'middle' }, c).textContent = short(nameOf(node), Math.floor(W / 9));
    if (!slots.length) svg('text', { x: CX, y: CY - 50, 'text-anchor': 'middle', class: 'edge-label' }, root).textContent = 'No relationships';
    svgBox.replaceChildren(root);

    legend.replaceChildren(...[...seen].sort().map((l) => {
      const item = el('span', l);
      const dot = el('i', null, 'dot');
      dot.style.background = labelColor(l);
      item.prepend(dot);
      return item;
    }), ...(groups.some((g) => SIGN[g.type]) ? [el('span', 'Raises ↑', 'raises'), el('span', 'Lowers ↓ (dashed)', 'lowers')] : []),
    ...(anyAi ? [el('span', 'AI-added: dotted ring or dotted link', 'ai-legend')] : []),
    el('span', `Read links outward from the centre: ${short(nameOf(node), 30)} → link → neighbour.`, 'muted'));
  }

  // A marker's normal ranges in plain words: the band for this profile, then every band.
  const who = (r) => `${r.sex === 'any' ? 'everyone' : r.sex}, ${r.ageMax == null ? `age ${r.ageMin}+` : `age ${r.ageMin} to under ${r.ageMax}`}`;
  const value = rangeValue;
  const same = (a, b) => a && b && a.sex === b.sex && a.ageMin === b.ageMin;
  // A band added by an AI lookup says so, with its sources and a remove button. No band for this person: offer the lookup.
  const removeButton = (kind, id, words, label = 'Remove') => { const b = el('button', label, 'chip'); b.type = 'button'; b.title = `Remove ${words} (AI-added)`; b.addEventListener('click', () => removeItem(kind, id, words)); return b; };
  const aiBand = (r) => {
    const box = el('div', null, 'how');
    box.append(badge(), ` ${r.withNewTest ? 'Added with this AI-added test. ' : ''}${r.reason ?? ''} Sources: `, sourceLinks(r.sources, r.sourceTitles), ' ', removeButton('range', r.id, `the range ${r.name}`, 'Remove this range'));
    return box;
  };
  function rangeRows({ applicable, all, age }, dl, node) {
    const now = el('dd');
    if (applicable) { now.append(el('span', `${value(applicable)} (${who(applicable)}; you are ${age})`, 'range')); if (isAiAdded(applicable)) now.append(el('div', applicable.withNewTest ? 'range added with this AI-added test' : 'range added by AI lookup', 'muted small')); }
    else {
      now.append(el('span', `No range in the graph for your sex and age (${age}).`, 'muted'));
      now.append(growControls('Look up the range', async (webSearch) => {
        const r = await runGrowth({ mode: 'range', markerId: node.id, date: asOf.date, webSearch }, `Looking up a normal range for ${nameOf(node)}`);
        if (r) showRun(r);
      }, { range: true }));
    }
    dl.append(el('dt', 'Normal for you'), now);
    const ul = el('ul', null, 'bands');
    for (const r of all) { const li = el('li', `${who(r)}: ${value(r)}`, same(r, applicable) ? 'range' : null); if (isAiAdded(r)) li.append(aiBand(r)); ul.append(li); }
    const dd = el('dd');
    dd.append(ul, el('span', 'Labs differ: the range printed on a lab report comes first.', 'muted'));
    dl.append(el('dt', 'All ranges'), dd);
  }

  function nodeList(items, more) {
    const ul = el('ul');
    for (const n of items) {
      const li = el('li');
      const b = el('button', nameOf(n), 'link');
      b.addEventListener('click', () => select(n.id, 'graph'));
      li.append(b, ' ', el('span', n.labels.join(', '), 'muted'));
      if (n.ai) li.append(' ', badge());
      // An AI-added range is removed as a range (its link is part of it), never as a bare link.
      if (n.ai && n.labels.includes('Range')) li.append(' ', removeButton('range', n.id, `the range ${nameOf(n)}`, 'Remove this range'));
      if (n.aiLink) { const x = el('div', null, 'how'); x.append(el('span', 'AI-added link', 'ai-added'), ' ', removeButton('link', n.aiLink, `the link to ${nameOf(n)}`)); li.append(x); }
      if (n.labels.includes('Observation')) li.append(' ', el('span', AI_OBS_LABEL, 'ai-badge'));
      if (n.how) li.append(el('div', n.how, 'how'));
      if (n.loop) li.append(el('div', `Part of a feedback loop (${n.loop}): a high value can be the body compensating.`, 'how loop'));
      ul.append(li);
    }
    if (more) ul.append(more);
    return ul;
  }

  function showDetails({ node, groups, meshes, ranges, latest }) {
    const p = node.properties;
    const dl = el('dl');
    const row = (k, v, cls) => dl.append(el('dt', k), el('dd', String(v), cls));
    const seed = p.source === 'seed', mine = p.source === 'user', added = isAiAdded(p);
    // A marker: the user's latest result on or before the as-of date.
    if (node.labels.includes('Marker')) {
      const when = asOf.date === today() ? 'today' : asOf.date;
      if (latest) {
        const dd = el('dd');
        const b = el('button', valueWithUnit(latest), 'link');
        b.addEventListener('click', () => select(latest.eid, 'graph'));
        const report = latest.rangeSource === 'report';
        dd.append(b, ` on ${latest.date} · `, el('span', statusText(latest.status, report ? latest.rangeLow : latest.appliedLow, report ? latest.rangeHigh : latest.appliedHigh, latest.unit), `status ${latest.status}`),
          latest.rangeSource === 'report' ? el('span', ' (range printed on the report)', 'muted') : '');
        dl.append(el('dt', `Your latest (as of ${when})`), dd);
      } else row(`Your latest (as of ${when})`, 'No result recorded', 'muted');
    }
    if (mine && node.labels.includes('Document') && p.path) {
      const a = el('a', 'Open the file');
      a.href = `/api/documents/${encodeURIComponent(p.id)}/file`;
      a.target = '_blank'; a.rel = 'noopener';
      const dd = el('dd'); dd.append(a);
      dl.append(el('dt', 'File'), dd);
    }
    if (typeof p.fma === 'string') row(idLabel(p.fma), p.fma);
    row('Type', node.labels.join(', '));
    if (p.aliases?.length) row('Also called', p.aliases.join(', '));
    if (p.unit) row('Unit', p.altUnit ? `${p.unit} (× ${p.altFactor} = ${p.altUnit})` : p.unit);
    if (p.panel) row('Test group', p.panel);
    if (p.class) row('Class', p.class);
    if (p.sex) row('Applies to', `${p.sex} bodies only`);
    if (p.otherSex) row('Note', 'Kept for your earlier records: does not apply to your current sex.', 'shared');
    if (p.notInBody) row('Note', 'Kept for your records: this part is not in the current 3D body.', 'shared');
    const skip = new Set(['name', 'fma', 'shared', 'source', 'description', 'aliases', 'unit', 'altUnit', 'altFactor', 'panel', 'class', 'sex', 'otherSex', 'notInBody', 'path', 'sha256',
      'reason', 'addedBy', 'addedAt', 'model', 'sources', 'sourceTitles', 'run']);
    if (added) provenance(p, dl);
    // A result: its value with the unit (both units when converted) and its status in words with the range used.
    if (mine && node.labels.includes('Result')) {
      const report = p.rangeSource === 'report';
      row('Result', valueWithUnit(p));
      row('Status', statusText(p.status, report ? p.rangeLow : p.appliedLow, report ? p.rangeHigh : p.appliedHigh, p.unit));
      for (const k of ['value', 'valueText', 'originalValue', 'originalUnit', 'status', 'appliedLow', 'appliedHigh']) skip.add(k);
    }
    // A document read with AI: one line instead of the internal marks.
    if (p.readByAi && p.readAt) row('Read with AI', `on ${when(p.readAt)}${p.readModel ? ` (${p.readModel})` : ''}`);
    for (const k of ['readByAi', 'readAt', 'readModel']) skip.add(k);
    for (const [k, v] of Object.entries(p)) { const r = skip.has(k) ? null : propRow(k, v); if (r) row(...r); }
    if (ranges) rangeRows(ranges, dl, node);
    if (meshes.count) {
      const on = meshes.shownOn?.length ? `, shown on: ${meshes.shownOn.slice(0, 4).join(', ')}${meshes.shownOn.length > 4 ? ` and ${meshes.shownOn.length - 4} more` : ''}` : '';
      row('In 3D', `${meshes.count} part${meshes.count === 1 ? '' : 's'}${on}`);
    }
    if (meshes.shared) row('Model', meshes.shared === meshes.count ? 'Shared model (male-derived, fitted to this body)' : `${meshes.shared} of ${meshes.count} parts are the shared (male-derived) model`, 'shared');
    const title = el('h2', nameOf(node));
    if (seed) title.append(' ', el('span', 'AI-drafted, unverified', 'badge'));
    if (added) title.append(' ', badge());
    if (mine) title.append(' ', el('span', 'Your data', 'badge user'));
    if (node.labels.includes('Observation')) title.append(' ', el('span', AI_OBS_LABEL, 'ai-badge'));
    const parts = [title];
    if (p.description) parts.push(el('p', p.description, 'description'));
    const actions = exploreActions(node, groups, latest);
    if (actions) parts.push(actions);
    parts.push(dl);
    if (added) { const r = el('p'); r.append(removeButton('node', p.id ?? node.id, `${nameOf(node)} and its AI-added links`)); parts.push(r); }
    const grow = expandControls(node);
    if (grow) parts.push(grow);
    for (const g of groups) {
      const section = el('section');
      section.dataset.group = `${g.type}:${g.out}`;
      section.append(el('h3', `${groupName(g)} (${g.total})`));
      let more = null;
      if (g.total > g.nodes.length) {
        more = el('li');
        const b = el('button', `Show all ${g.total}`, 'link');
        b.addEventListener('click', () => showGroup(g));
        more.append(b);
      }
      section.append(nodeList(g.nodes, more));
      parts.push(section);
    }
    details.replaceChildren(...parts);
  }

  // What if / trace back, for knowledge nodes in the causal network (a marker through what it measures), seed or added later.
  function exploreActions(node, groups, latest) {
    const type = node.labels.find((l) => CAUSAL_TYPES.includes(l));
    const causal = groups.some((g) => SIGN[g.type]) || (type === 'Marker' && groups.some((g) => g.type === 'MEASURES' && g.out));
    if (!type || !causal) return null;
    const [hi, lo] = [stateWord(type, 1), stateWord(type, -1)];
    const box = el('div', null, 'toolbar explore-actions');
    const add = (text, detail) => { const b = el('button', text, 'chip'); b.type = 'button'; b.addEventListener('click', () => explore({ id: node.id, ...detail })); box.append(b); };
    add(`What if ${hi === 'high' ? 'this were high' : hi}`, { mode: 'whatif', dir: 'high' });
    add(`What if ${lo}`, { mode: 'whatif', dir: 'low' });
    if (type === 'Symptom' || type === 'Condition') add('Trace back: what could cause this?', { mode: 'traceback', dir: 'high' });
    if (type === 'Marker' && (latest?.status === 'low' || latest?.status === 'high')) add(`Trace back: why could this be ${latest.status}?`, { mode: 'traceback', dir: latest.status });
    return box;
  }

  // Expand: add more of what connects to this node (knowledge nodes and body parts), optionally focused on an interest.
  const EXPANDABLE = ['Marker', 'Molecule', 'Process', 'Condition', 'Symptom', 'Medication', 'Gene', 'Structure'];
  function expandControls(node) {
    if (!node.labels.some((l) => EXPANDABLE.includes(l))) return null;
    const box = el('details', null, 'expand');
    box.append(el('summary', 'Expand: add more of what connects to this'));
    const interest = el('input');
    Object.assign(interest, { type: 'text', maxLength: 200, placeholder: 'Optional: what interests you, e.g. genes, drug interactions' });
    interest.setAttribute('aria-label', 'What you are interested in (optional)');
    box.append(growControls('Expand with AI', async (webSearch) => {
      const r = await runGrowth({ mode: 'expand', id: node.id, interest: interest.value.trim() || undefined, webSearch }, `Expanding ${nameOf(node)}`);
      if (r) showRun(r);
    }, { extra: interest }));
    return box;
  }

  // Expand one group in the details list (a hub can have hundreds of neighbours; the graph keeps its cap).
  async function showGroup(g) {
    const section = details.querySelector(`section[data-group="${g.type}:${g.out}"]`);
    const forId = current;
    if (!section || !forId) return;
    try {
      const full = await getJson(`/api/node?id=${encodeURIComponent(forId)}&type=${encodeURIComponent(g.type)}&dir=${g.out ? 'out' : 'in'}&asOf=${asOf.date}`);
      if (forId !== current || !section.isConnected) return; // the selection moved on meanwhile
      const all = full.groups[0];
      const note = all && all.total > all.nodes.length ? el('li', `Showing the first ${all.nodes.length}.`, 'muted') : null;
      section.querySelector('ul').replaceWith(nodeList(all?.nodes ?? [], note));
      section.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      if (forId === current && section.isConnected) section.append(el('p', err.message));
    }
  }

  // The as-of date (or the records) changed: redraw the same node with its records as of that date.
  asOf.addEventListener('change', () => { if (current) load(current); });
  selection.addEventListener('knowledge', () => { if (current) load(current); }); // knowledge added or removed
  selection.addEventListener('change', ({ detail: { id } }) => load(id));
  async function load(id) {
    const mine = ++request;
    current = id;
    if (!id) {
      last = null;
      svgBox.replaceChildren(el('p', 'Select a body part, search, or click a node to explore the graph.', 'muted hint'));
      legend.replaceChildren();
      details.replaceChildren();
      return;
    }
    try {
      const [data] = await Promise.all([getJson(`/api/node?id=${encodeURIComponent(id)}&asOf=${asOf.date}`), schemaLabels]);
      if (mine !== request) return;
      draw(data);
      showDetails(data);
    } catch (err) {
      if (mine !== request) return;
      if (err.status === 404) return select(null); // e.g. the selected record was just deleted
      last = null; svgBox.replaceChildren(el('p', err.message, 'hint'));
    }
  }
}
