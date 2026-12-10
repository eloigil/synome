// Graph pane: the selected node in the centre, its neighbours around it grouped by relationship type
// and direction, and the node's details below. Labels and types come from the server, so node types
// added later need no change here.
import { selection, select, explore } from './selection.js';
import { asOf, today } from './time.js';
import { el, getJson } from './util.js';
import { statusText, valueWithUnit, stateWord, CAUSAL_TYPES, STATUS_WORDS, AI_OBS_LABEL, shown, DOC_KINDS } from './shared.js';
import { badge, growControls, runGrowth, removeItem, removeButton, row as listRow, provenance, sourceLinks, isAiAdded } from './grow.js';

const SVG = 'http://www.w3.org/2000/svg';
const PER_GROUP = 8; // drawn per group; the rest sit behind a "+k more" node

// Distinct colours, given to the store's labels in sorted order (from /api/schema), so a label keeps its
// colour; a label beyond the palette or not yet in the schema falls back to a hashed hue.
const PALETTE = ['#6f93c4', '#c9a05c', '#6fa987', '#c47b74', '#9a86bd', '#6aa8ae', '#c283a5', '#9aae6a', '#c58d68', '#8f98a4'];
let labelOrder = [];
export function labelColor(label) {
  const i = labelOrder.indexOf(label);
  if (i >= 0 && i < PALETTE.length) return PALETTE[i];
  let h = 0;
  for (const ch of label) h = (h * 31 + ch.codePointAt(0)) % 360;
  return `hsl(${h} 30% 58%)`;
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

// Pill nodes: a soft raised capsule (drop shadow from an SVG filter), a type dot and an uppercase tracked name.
// One line icon per node type (24 px grid, drawn in the type's colour); types without one keep a dot.
const ICONS = {
  Condition: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
  Medication: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
  Molecule: '<circle cx="12" cy="6" r="2.5"/><circle cx="5.5" cy="17" r="2.5"/><circle cx="18.5" cy="17" r="2.5"/><path d="M10.8 8.2 6.8 14.8M13.2 8.2l4 6.6M8 17h8"/>',
  Process: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>',
  Structure: '<circle cx="12" cy="5" r="2.5"/><path d="M7 21v-8a5 5 0 0 1 10 0v8"/>',
  System: '<circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="4" r="1.5"/><circle cx="19" cy="16.5" r="1.5"/><circle cx="5" cy="16.5" r="1.5"/><path d="M12 5.5v4M14.2 13.3l3.5 2.3M9.8 13.3l-3.5 2.3"/>',
  Marker: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9"/>',
  Symptom: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16v.5"/>',
  Chart: '<path d="M4 4v16h16M8 16v-4M12 16V8M16 16v-6"/>',
  Document: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6"/>',
  Episode: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
  Finding: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  Gene: '<path d="M7 3c0 6 10 6 10 12s-10 3-10 6M17 3c0 6-10 6-10 12s10 3 10 6M8.5 7h7M8.5 17h7"/>',
  Hypothesis: '<path d="M9 18h6M10 21h4M8.5 14.5a6 6 0 1 1 7 0c-.7.6-1 1.2-1 2h-5c0-.8-.3-1.4-1-2Z"/>',
  Mesh: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5"/>',
  Profile: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/>',
  Range: '<path d="M3 12h18M6 8v8M18 8v8"/>',
  Record: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>',
  Result: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM9 14l2 2 4-4"/>',
  Taking: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};
const ICON_ATTRS = { fill: 'none', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
// A node type's line icon in its colour, for lists outside the graph (the search); null for a type without one.
export function typeIcon(label, size = 16) {
  if (!Object.hasOwn(ICONS, label)) return null;
  const ico = svg('svg', { ...ICON_ATTRS, viewBox: '0 0 24 24', width: size, height: size, stroke: labelColor(label), class: 'ico' });
  ico.innerHTML = ICONS[label];
  return ico;
}
const CW = 8.4; // px per letter of the 11px tracked uppercase text
const pw = (s, k = 1) => s.length * CW * k + 40;
function pillDefs(defs, id) {
  const f = svg('filter', { id, x: '-20%', y: '-40%', width: '140%', height: '200%' }, defs);
  svg('feDropShadow', { dx: 3, dy: 3, stdDeviation: 3, style: 'flood-color: var(--pill-lo)', in: 'SourceGraphic', result: 'a' }, f); // colours follow the theme
  svg('feDropShadow', { dx: -3, dy: -3, stdDeviation: 3, style: 'flood-color: var(--pill-hi)', in: 'SourceGraphic', result: 'b' }, f);
  const m = svg('feMerge', {}, f);
  svg('feMergeNode', { in: 'b' }, m); svg('feMergeNode', { in: 'a' }, m);
}
function pill(g, label, w, { type, h = 26, cls = '', k = 1, shadow }) {
  const color = type && labelColor(type);
  const rect = svg('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: h / 2, class: `pill ${cls}`.trim(), filter: `url(#${shadow})` }, g);
  if (type && Object.hasOwn(ICONS, type)) svg('g', { ...ICON_ATTRS, stroke: color, transform: `translate(${-w / 2 + 9},-7) scale(${14 / 24})` }, g).innerHTML = ICONS[type];
  else if (color) svg('circle', { cx: -w / 2 + 16, r: 4.5, fill: color }, g);
  svg('text', { x: -w / 2 + (color ? 28 : 16), y: 4, class: 'pt', ...(k > 1 && { 'font-size': 12 }) }, g).textContent = label;
  return rect;
}
// Where the line from a rect's centre toward (tx, ty) leaves the rect (half sizes hw, hh).
const edgePt = (cx, cy, hw, hh, tx, ty) => { const dx = tx - cx, dy = ty - cy, k = Math.min(hw / (Math.abs(dx) || 1e-9), hh / (Math.abs(dy) || 1e-9)); return [cx + dx * k, cy + dy * k]; };
const SIGNS = { raises: '+', lowers: '−' };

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
  const W = Math.max(box.clientWidth || box.parentElement?.clientWidth || 0, 320), H = 112; // drawn while still hidden: the parent's width
  const n = nodes.length, w = n === 1 ? 200 : Math.max(70, Math.min(200, (W - 16) / n - 56)), chars = Math.floor((w - 40) / CW);
  const gap = n > 1 ? (W - 16 - w) / (n - 1) : 0;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Path: ${nodes.map((x, i) => x.name + (links[i] ? ` ${links[i]}` : '')).join(' ')}` });
  const defs = svg('defs', {}, root);
  pillDefs(defs, 'chain-shadow');
  for (const kind of ['raises', 'lowers']) {
    const arrow = svg('marker', { id: `chain-${kind}`, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, defs);
    svg('path', { d: 'M0,0 L10,5 L0,10 z', class: `edge-head ${kind}` }, arrow);
  }
  const x = (i) => (n === 1 ? W / 2 : 8 + w / 2 + i * gap), y = 44;
  links.forEach((sign, i) => {
    const line = svg('line', { x1: x(i) + w / 2 + 3, y1: y, x2: x(i + 1) - w / 2 - 5, y2: y, class: `edge ${sign}${aiLinks[i] ? ' ai-link' : ''}`, 'marker-end': `url(#chain-${sign})` }, root);
    svg('title', {}, line).textContent = sign;
    svg('text', { x: (x(i) + x(i + 1)) / 2, y: y - 7, class: `edge-sign ${sign}`, 'text-anchor': 'middle' }, root).textContent = SIGNS[sign] ?? sign;
  });
  nodes.forEach((nd, i) => {
    const g = svg('g', { class: 'nb', transform: `translate(${x(i)},${y})` }, root);
    const name = short(nd.name, chars);
    pill(g, name, Math.min(w, pw(name)), { type: nd.type ?? 'Node', cls: nd.ai ? 'ai-node' : '', shadow: 'chain-shadow' });
    if (nd.note) svg('text', { y: 36, 'text-anchor': 'middle', class: 'edge-label' }, g).textContent = nd.note;
    svg('title', {}, g).textContent = `${nd.name} (${nd.type}${nd.ai ? ', AI-added' : ''})${nd.note ? ': ' + nd.note : ''}`;
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `Show ${nd.name} in the graph`);
    g.addEventListener('click', () => onPick(nd.id));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(nd.id); } });
  });
  box.replaceChildren(root);
}

// The line between the graph and the details: drag it, or focus it and use the arrow keys, to share the pane between
// them. The details' height is remembered on this browser.
function splitter(details) {
  const pane = details.parentElement, split = el('div', null, 'split');
  split.tabIndex = 0;
  split.title = 'Drag to resize the graph and details';
  split.setAttribute('role', 'separator');
  split.setAttribute('aria-orientation', 'horizontal');
  split.setAttribute('aria-label', 'Resize the graph and details');
  details.before(split);
  const set = (px) => {
    const room = pane.getBoundingClientRect().height;
    const h = Math.round(Math.max(Math.min(px, room ? room - 200 : px), 120));
    pane.style.setProperty('--details-h', `${h}px`);
    split.setAttribute('aria-valuenow', String(h));
  };
  const save = () => { try { localStorage.setItem('details-h', String(Math.round(details.getBoundingClientRect().height))); } catch {} };
  try { const h = Number(localStorage.getItem('details-h')); if (h) set(h); } catch {}
  split.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    split.classList.add('dragging');
    const off = details.getBoundingClientRect().top - e.clientY;
    const move = (ev) => set(pane.getBoundingClientRect().bottom - ev.clientY - off);
    const up = () => { split.removeEventListener('pointermove', move); split.classList.remove('dragging'); save(); };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up, { once: true });
    split.addEventListener('pointercancel', up, { once: true });
  });
  split.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 32, ArrowDown: -32 }[e.key];
    if (!d) return;
    e.preventDefault();
    set(details.getBoundingClientRect().height + d);
    save();
  });
}

export function showGraph(svgBox, legend, details) {
  let request = 0, current = null;
  const sub = el('p', null, 'muted'), head = el('header', null, 'pane-head');
  // The legend opens from a "?" at the right of the title row, over the graph; open or closed is remembered.
  const titles = el('div'), key = el('div', null, 'legend-key'), help = el('button', '?', 'legend-toggle');
  titles.append(el('h2', 'Connected biology'), sub);
  help.type = 'button';
  help.title = 'Legend';
  help.setAttribute('aria-label', 'Legend');
  help.setAttribute('aria-controls', 'legend');
  const showLegend = (open) => {
    legend.hidden = !open;
    help.setAttribute('aria-expanded', String(open));
    try { localStorage.setItem('legend-open', open ? '1' : '0'); } catch {}
  };
  let legendOpen = false;
  try { legendOpen = localStorage.getItem('legend-open') === '1'; } catch {}
  showLegend(legendOpen);
  help.addEventListener('click', () => showLegend(legend.hidden));
  key.append(help, legend);
  head.append(titles, key);
  svgBox.before(head);
  splitter(details);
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
  // One tooltip for the edges: hovering a link says how its two nodes relate. It follows the pointer.
  const tip = el('div', null, 'chart-tip edge-tip');
  tip.hidden = true;
  document.body.append(tip);
  // tips(target, lines): show these lines (nodes or strings; falsy ones are skipped) while the pointer is on target.
  const tips = (target, lines, line = null) => {
    target.addEventListener('pointerenter', (e) => {
      tip.replaceChildren(...lines().filter(Boolean).map((l) => (typeof l === 'string' ? el('div', l, 'muted') : l)));
      tip.hidden = false;
      line?.classList.add('hover');
      tipAt(e);
    });
    target.addEventListener('pointermove', tipAt);
    target.addEventListener('pointerleave', () => { tip.hidden = true; line?.classList.remove('hover'); });
  };
  const tipAt = (e) => { tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`; tip.style.top = `${e.clientY + 16}px`; };
  let last = null, drawnId = null, placed = new Map(); // placed: node id -> [x, y] in the last drawing
  let freshAt = 0, freshFrom = null; // when the centre last changed, and where the new centre was just before
  // 1 hop: the node's neighbours. 2 hops: fewer neighbours, each with a few of its own neighbours in an outer column
  // (their neighbourhoods are fetched in load). The count beside the heading switches between the two.
  let hops = 1;
  // Zoom and pan: the web is drawn in its own coordinates under one transform. The wheel (or a pinch) zooms about the
  // pointer, dragging the background pans, a double click on the background fits it again.
  const zoom = { k: 1, x: 0, y: 0 };
  let userZoom = false;
  const applyZoom = (g = svgBox.querySelector('g.zoom')) => g?.setAttribute('transform', `translate(${zoom.x},${zoom.y}) scale(${zoom.k})`);
  const onNode = (e) => e.target.closest?.('.nb, .centre');
  svgBox.addEventListener('wheel', (e) => {
    if (!last) return;
    e.preventDefault();
    const r = svgBox.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    const k = Math.max(0.3, Math.min(2.5, zoom.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
    zoom.x = px - ((px - zoom.x) * k) / zoom.k; zoom.y = py - ((py - zoom.y) * k) / zoom.k; zoom.k = k;
    userZoom = true;
    applyZoom();
  }, { passive: false });
  let drag = null;
  svgBox.addEventListener('pointerdown', (e) => {
    if (!last || e.button || onNode(e)) return;
    drag = { x: e.clientX - zoom.x, y: e.clientY - zoom.y };
    svgBox.setPointerCapture(e.pointerId);
    svgBox.classList.add('panning');
  });
  svgBox.addEventListener('pointermove', (e) => { if (drag) { zoom.x = e.clientX - drag.x; zoom.y = e.clientY - drag.y; userZoom = true; applyZoom(); } });
  for (const t of ['pointerup', 'pointercancel']) svgBox.addEventListener(t, () => { drag = null; svgBox.classList.remove('panning'); });
  svgBox.addEventListener('dblclick', (e) => { if (last && !onNode(e)) { userZoom = false; draw(last); } });
  const RING1 = 16; // first-ring slots, the same at 1, 2 and 3 hops: more hops only add rings outside it
  const hopBtn = el('button', '', 'link hops');
  hopBtn.type = 'button';
  hopBtn.addEventListener('click', () => { hops = hops % 3 + 1; drawnId = null; load(current); }); // 1 → 2 → 3 → 1; drawnId: the new drawing fades in
  // The next ring out: for each parent, up to `each` of its own neighbours not drawn yet (used), grouped by parent.
  const ringOf = (parents, around, used, each) => parents.map((p) => {
    const mine = [];
    for (const g of around.get(p.n.id)?.groups ?? []) for (const n of g.nodes) {
      if (mine.length >= each || used.has(n.id)) continue;
      used.add(n.id); mine.push({ p, g, n });
    }
    return mine;
  });
  const each2 = (parents) => Math.max(2, Math.min(6, Math.floor(40 / Math.max(parents, 1))));
  const each3 = (parents) => Math.max(1, Math.min(3, Math.floor(32 / Math.max(parents, 1))));
  // One slot per drawn neighbour and per "+k more"; groups take neighbouring slots.
  const slotsOf = (groups, budget) => {
    const per = Math.max(1, Math.min(PER_GROUP, Math.floor(budget / Math.max(groups.length, 1))));
    const slots = [];
    for (const g of groups) {
      // A group one over its share shows that last node itself: "+1 more" would take the same slot and say less.
      const shown = g.total === per + 1 && g.nodes.length > per ? per + 1 : Math.min(per, g.nodes.length);
      g.nodes.slice(0, shown).forEach((n) => slots.push({ g, n }));
      if (g.total > shown) slots.push({ g, more: g.total - shown });
    }
    return slots;
  };
  new ResizeObserver(() => last && draw(last)).observe(svgBox);

  function draw(data) {
    last = data;
    const { node, groups } = data;
    const W = Math.max(svgBox.clientWidth, 320), H = Math.max(svgBox.clientHeight, 240);
    const two = hops >= 2 && data.second, three = two && hops === 3 && data.third;
    hopBtn.textContent = three ? '3 hops' : two ? '2 hops' : '1 hop';
    hopBtn.title = three ? 'Back to 1 hop' : two ? 'Show 3 hops: one ring further out' : 'Show 2 hops: the neighbours of these neighbours';
    sub.replaceChildren(`${nameOf(node)} · `, hopBtn);
    // The graph is a web round the centre, laid out in its own coordinates (the centre at 0,0) at a readable size, not
    // squeezed into the pane: the view zooms and pans over it (zoom, below).
    const maxPill = three ? 136 : two ? 150 : 176, chars = Math.floor((maxPill - 40) / CW);
    const CX = 0, CY = 0;
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Neighbourhood of ${nameOf(node)}` });
    const defs = svg('defs', {}, root);
    pillDefs(defs, 'pill-shadow');
    // A new centre that was on screen (a clicked neighbour): the view pans to it. The new drawing starts shifted so
    // that the node sits where it was clicked and slides into place, while a copy of the old drawing slides the same
    // way and fades out. Nothing else changes place. The pane often resizes right after (the legend rewraps), which
    // redraws: that drawing picks the motion up where it was (elapsed) instead of cutting it.
    const changed = node.id !== drawnId;
    if (changed) { freshAt = performance.now(); freshFrom = placed.has(node.id) ? { at: placed.get(node.id), old: { ...zoom } } : null; }
    const elapsed = performance.now() - freshAt, entering = elapsed < 900;
    const was = entering && !matchMedia('(prefers-reduced-motion: reduce)').matches ? freshFrom : null;
    const now = new Map();
    const PAN = { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)' };
    if (entering) { root.classList.add('fresh'); root.style.setProperty('--t0', `${-elapsed}ms`); }
    drawnId = node.id;
    for (const kind of ['', 'raises', 'lowers']) {
      const arrow = svg('marker', { id: `arrow${kind && '-' + kind}`, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
      svg('path', { d: 'M0,0 L10,5 L0,10 z', class: `edge-head ${kind}` }, arrow);
    }
    const zoomG = svg('g', { class: 'zoom' }, root), view = svg('g', { class: 'view' }, zoomG), edges = svg('g', {}, view), nodes = svg('g', {}, view);

    // A hub draws fewer neighbours per group. With more than 6 groups the group names are left to the tooltips and
    // the details list.
    // A neighbour linked in more than one way (say "Raised by" and "Targeted by") is one node with one link per
    // relationship: its later slots fold into the first (also).
    const firstOf = new Map();
    const slots = slotsOf(groups, RING1).filter((s) => {
      if (!s.n) return true;
      const first = firstOf.get(s.n.id);
      if (first) { first.also.push(s); return false; }
      s.also = []; firstOf.set(s.n.id, s);
      return true;
    });
    const nameGroups = groups.length <= 6 && !two;
    const seen = new Set([node.labels[0]]);
    const isAi = isAiAdded;
    const cname = short(nameOf(node), 22), cw = pw(cname, 1.1), ch = 32;
    // Layout. First ring: evenly round the centre, on two alternating radii when crowded. Second ring (2 hops): each
    // node's own neighbours, not yet drawn, fanned out beyond it. The web is wider than tall because pills are. Then
    // whatever still overlaps is pushed outward until nothing does.
    const N = slots.length, R1 = Math.max(118, N * 13);
    slots.forEach((s, i) => {
      s.a = -Math.PI / 2 + (2 * Math.PI * (i + 0.5)) / N;
      s.r = R1 * (N > 8 && i % 2 ? 1.34 : 1);
      s.label = s.more ? short(`+${s.more} more (${groupName(s.g)})`, chars) : short(nameOf(s.n), chars);
      s.w = Math.min(maxPill, pw(s.label)); s.h = 26;
    });
    const kids = [];
    if (two) {
      const used = new Set([node.id, ...slots.filter((s) => s.n).map((s) => s.n.id)]);
      const parents = slots.filter((s) => s.n);
      // Each node's own neighbours fan out in a narrow wedge beyond it, so every branch reads as one cluster.
      const span = Math.min(((2 * Math.PI) / N) * 0.6, 0.7);
      for (const mine of ringOf(parents, data.second, used, each2(parents.length))) {
        mine.forEach((k, j) => {
          k.a = k.p.a + (mine.length > 1 ? (j / (mine.length - 1) - 0.5) * span : 0);
          k.r = k.p.r + 120 + (j % 2) * 36;
          k.label = short(nameOf(k.n), chars);
          k.w = Math.min(maxPill, pw(k.label)); k.h = 22;
        });
        kids.push(...mine);
      }
      // Third ring (3 hops): one or two of each second-ring node's own neighbours, just beyond it, smaller again.
      if (three) {
        const span3 = Math.min(span / 3, 0.2);
        for (const mine of ringOf(kids.slice(), data.third, used, each3(kids.length))) {
          mine.forEach((k, j) => {
            k.a = k.p.a + (mine.length > 1 ? (j / (mine.length - 1) - 0.5) * span3 : 0);
            k.r = k.p.r + 110;
            k.label = short(nameOf(k.n), chars);
            k.w = Math.min(maxPill, pw(k.label)); k.h = 20; k.third = true;
          });
          kids.push(...mine);
        }
      }
    }
    const all = [...slots, ...kids];
    const put = (o) => { o.x = Math.cos(o.a) * o.r * 1.45; o.y = Math.sin(o.a) * o.r * 0.72; };
    all.forEach(put);
    const touch = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 12 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 8;
    const mid = { x: 0, y: 0, w: cw, h: ch, r: -1 };
    for (let pass = 0, moved = true; moved && pass < 60; pass++) {
      moved = false;
      for (let i = 0; i < all.length; i++) for (const b of [mid, ...all.slice(0, i)]) if (touch(all[i], b)) {
        const o = all[i].r >= b.r ? all[i] : b; // the outer one gives way
        o.r += 14; put(o); moved = true;
      }
    }
    const named = new Set(); // unsigned groups already named on an edge
    slots.forEach((s, i) => {
      const { x, y, w, label } = s;
      // Read outward from the centre: "Fatigue · Raised by · Anaemia".
      const relation = (r) => {
        const rel = el('div');
        rel.append(el('b', nameOf(node)), ` · ${groupName(r.g)} · `, el('b', r.more ? `${r.more} more` : nameOf(r.n)));
        return rel;
      };
      // One straight link per relationship, from the centre pill's edge to the neighbour pill's edge; several to the
      // same node run side by side.
      const rels = [s, ...(s.also ?? [])];
      const [ax, ay] = edgePt(CX, CY, cw / 2 + 3, ch / 2 + 3, x, y), [bx, by] = edgePt(x, y, w / 2 + 4, 17, CX, CY);
      const len = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / len, ny = (bx - ax) / len;
      rels.forEach((r, j) => {
        const off = (j - (rels.length - 1) / 2) * 10;
        const [x0, y0, x1, y1] = [ax + nx * off, ay + ny * off, bx + nx * off, by + ny * off];
        const line = svg('path', { d: `M${x0},${y0} L${x1},${y1}`, fill: 'none' }, edges);
        const sign = SIGN[r.g.type];
        line.setAttribute('class', sign ? `edge ${sign}` : 'edge');
        line.style.setProperty('--i', i);
        // Causal links point the true way (an incoming "Raised by" points at the centre); others point outward.
        if (!r.more) line.setAttribute(sign && !r.g.out ? 'marker-start' : 'marker-end', `url(#arrow${sign ? '-' + sign : ''})`);
        if (r.n?.aiLink) line.classList.add('ai-link');
        // A wide, invisible copy of the edge catches the pointer (the line itself is 1 px); narrower between twins.
        const hit = svg('path', { d: line.getAttribute('d'), class: 'edge-hit' }, edges);
        if (rels.length > 1) hit.style.strokeWidth = '9';
        tips(hit, () => [relation(r), r.n?.how, r.n?.aiLink && 'AI-added link'], line);
        // Signs and names sit beside their own link: on the outer side of the outermost links.
        const side = j < rels.length / 2 ? -1 : 1, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        // "+" / "−" beside a causal edge (the tooltip carries the words; the colour differs too).
        if (sign && !r.more) svg('text', { x: mx + nx * 11 * side, y: my + ny * 11 * side + 5, class: `edge-sign ${sign}`, 'text-anchor': 'middle' }, edges).textContent = SIGNS[sign];
        // Name each unsigned group once, on its first edge (signed ones carry + / − instead).
        if (nameGroups && !sign && !named.has(r.g)) { named.add(r.g); svg('text', { x: mx + nx * 10 * side, y: my + ny * 10 * side + 3, class: 'edge-label', 'text-anchor': 'middle' }, edges).textContent = groupName(r.g); }
      });
      const g = svg('g', { class: 'nb', transform: `translate(${x},${y})`, style: `--i:${i}` }, nodes);
      if (s.more) {
        pill(g, label, w, { cls: 'more', shadow: 'pill-shadow' });
        clickable(g, () => showGroup(s.g), `Show all ${s.g.total}: ${groupName(s.g)}`);
        tips(g, () => [el('b', `${s.more} more`), `${groupName(s.g)}: click to list all ${s.g.total}`]);
      } else {
        const lab = s.n.labels[0] ?? 'Node';
        seen.add(lab);
        pill(g, label, w, { type: lab, cls: s.n.ai ? 'ai-node' : '', shadow: 'pill-shadow' });
        // The node's full name and type, then each way it relates to the centre.
        tips(g, () => [el('b', nameOf(s.n)), `${s.n.labels.join(', ')}${s.n.ai ? ' · AI-added' : ''}`, ...rels.flatMap((r) => [relation(r), r.n.how, r.n.aiLink && 'AI-added link'])]);
        clickable(g, () => select(s.n.id, 'graph'), `${rels.map((r) => groupName(r.g)).join(', ')}: ${nameOf(s.n)}`);
        now.set(s.n.id, [x, y]);
      }
    });

    // The second ring, drawn lighter: a straight link from each first-ring node to each of its own neighbours.
    kids.forEach(({ p, g, n, x, y, w, h, label, third }, j) => {
      const [x0, y0] = edgePt(p.x, p.y, p.w / 2 + 3, 16, x, y), [x1, y1] = edgePt(x, y, w / 2 + 4, 14, p.x, p.y);
      const sign = SIGN[g.type];
      const line = svg('path', { d: `M${x0},${y0} L${x1},${y1}`, fill: 'none', class: `edge second${third ? ' third' : ''}${sign ? ' ' + sign : ''}` }, edges);
      line.style.setProperty('--i', slots.length + j);
      line.setAttribute(sign && !g.out ? 'marker-start' : 'marker-end', `url(#arrow${sign ? '-' + sign : ''})`);
      const relation = () => { const rel = el('div'); rel.append(el('b', nameOf(p.n)), ` · ${groupName(g)} · `, el('b', nameOf(n))); return rel; };
      tips(svg('path', { d: line.getAttribute('d'), class: 'edge-hit' }, edges), () => [relation(), n.how, n.aiLink && 'AI-added link'], line);
      const kg = svg('g', { class: `nb second${third ? ' third' : ''}`, transform: `translate(${x},${y})`, style: `--i:${slots.length + j}` }, nodes);
      const lab = n.labels[0] ?? 'Node';
      seen.add(lab);
      pill(kg, label, w, { type: lab, h, cls: n.ai ? 'ai-node' : '', shadow: 'pill-shadow' });
      if (n.aiLink) line.classList.add('ai-link');
      tips(kg, () => [el('b', nameOf(n)), `${n.labels.join(', ')}${n.ai ? ' · AI-added' : ''}`, relation(), n.how, n.aiLink && 'AI-added link']);
      clickable(kg, () => select(n.id, 'graph'), `${nameOf(p.n)}, ${groupName(g)}: ${nameOf(n)}`);
      now.set(n.id, [x, y]);
    });

    const c = svg('g', { class: 'centre', transform: `translate(${CX},${CY})` }, nodes);
    pill(c, cname, cw, { type: node.labels[0] ?? 'Node', h: ch, k: 1.1, cls: isAi(node.properties) ? 'ai-node' : '', shadow: 'pill-shadow' });
    tips(c, () => [el('b', nameOf(node)), `${node.labels.join(', ')}${isAi(node.properties) ? ' · AI-added' : ''}`]);
    now.set(node.id, [CX, CY]);
    placed = now;
    // The view. Until the person zooms or pans, each drawing is fitted to the pane: never enlarged, and never below
    // 72% (text must stay readable; a big web then runs past the pane, to be panned). After that their zoom is kept
    // and a new centre is brought to the middle.
    if (!userZoom) {
      const xs = [-cw / 2, cw / 2, ...all.flatMap((o) => [o.x - o.w / 2, o.x + o.w / 2])], ys = [-20, 20, ...all.flatMap((o) => [o.y - 16, o.y + 16])];
      const [xa, xb, ya, yb] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const fit = Math.min(1, (W - 20) / (xb - xa), (H - 20) / (yb - ya));
      zoom.k = Math.max(0.72, fit);
      // What fits is centred as a whole; what does not is centred on its centre node.
      zoom.x = W / 2 - (fit >= 0.72 ? (zoom.k * (xa + xb)) / 2 : 0); zoom.y = H / 2 - (fit >= 0.72 ? (zoom.k * (ya + yb)) / 2 : 0);
    } else if (entering) { zoom.x = W / 2; zoom.y = H / 2; } // also the redraw when the pane resizes just after
    applyZoom(zoomG);
    if (was) {
      // was: { at: where the new centre sat in the old drawing, old: the old drawing's zoom }. The new drawing starts
      // shifted (d) so the node is exactly where it was on screen; the copy of the old drawing starts exactly where
      // the old drawing was (o, scaled by r) and ends with that node on the new centre.
      const { at, old } = was, k = zoom.k, r = old.k / k;
      const o = [(old.x - zoom.x) / k, (old.y - zoom.y) / k], d = [o[0] + r * at[0], o[1] + r * at[1]];
      const prev = svgBox.querySelector('g.view');
      root.classList.add('pan');
      c.classList.add('moved');
      view.animate([{ transform: `translate(${d[0]}px,${d[1]}px)` }, { transform: 'none' }], PAN).currentTime = elapsed;
      const fade = (ghost) => {
        const a = ghost.animate([{ transform: `translate(${o[0]}px,${o[1]}px) scale(${r})`, opacity: 1 }, { transform: `translate(${-r * at[0]}px,${-r * at[1]}px) scale(${r})`, opacity: 0 }], { ...PAN, duration: 360 });
        a.currentTime = elapsed;
        a.finished.then(() => ghost.remove(), () => {}); // rejected when a redraw moved it: that redraw fades it again
      };
      // A redraw mid-pan keeps the copy that is still fading. Moving it cancels its animation, so it is started again
      // at the same point.
      const fading = !changed && svgBox.querySelector('.ghost');
      if (fading) { zoomG.insertBefore(fading, view); fade(fading); }
      if (changed && prev) {
        const ghost = prev.cloneNode(true);
        ghost.setAttribute('class', 'ghost');
        ghost.setAttribute('aria-hidden', 'true');
        for (const n of ghost.querySelectorAll('[tabindex]')) n.removeAttribute('tabindex');
        zoomG.insertBefore(ghost, view);
        fade(ghost);
      }
    }
    if (!slots.length) svg('text', { x: 0, y: -50, 'text-anchor': 'middle', class: 'edge-label' }, view).textContent = 'No relationships';
    tip.hidden = true; // the edge under the pointer is gone
    svgBox.replaceChildren(root);

    legend.replaceChildren(...[...seen].sort().map((l) => {
      const item = el('span', l);
      if (Object.hasOwn(ICONS, l)) {
        const ico = svg('svg', { ...ICON_ATTRS, viewBox: '0 0 24 24', width: 14, height: 14, stroke: labelColor(l), class: 'ico' });
        ico.innerHTML = ICONS[l];
        item.prepend(ico);
      } else {
        const dot = el('i', null, 'dot');
        dot.style.background = labelColor(l);
        item.prepend(dot);
      }
      return item;
    }), ...(groups.some((g) => SIGN[g.type]) ? [el('span', '+ raises', 'raises'), el('span', '− lowers', 'lowers')] : []));
  }

  // A marker's normal ranges in plain words: the band for this profile, then every band.
  const who = (r) => `${r.sex === 'any' ? 'everyone' : r.sex}, ${r.ageMax == null ? `age ${r.ageMin}+` : `age ${r.ageMin} to under ${r.ageMax}`}`;
  const value = rangeValue;
  const same = (a, b) => a && b && a.sex === b.sex && a.ageMin === b.ageMin;
  // A band added by an AI lookup says so, with its sources and a remove button. No band for this person: offer the lookup.
  const aiBand = (r) => {
    const box = el('div', null, 'how');
    box.append(badge(), ` ${r.withNewTest ? 'Added with this AI-added test. ' : ''}${r.reason ?? ''} Sources: `, sourceLinks(r.sources, r.sourceTitles), ' ', removeButton('range', r.id, `the range ${r.name}`));
    return box;
  };
  function rangeRows({ applicable, all, age }, dl, node) {
    const now = el('dd');
    if (applicable) { now.append(el('span', `${value(applicable)} (${who(applicable)}; you are ${age})`, 'range')); if (isAiAdded(applicable)) now.append(el('div', applicable.withNewTest ? 'range added with this AI-added test' : 'range added by AI lookup', 'muted small')); }
    else {
      now.append(el('span', `No range in the graph for your sex and age (${age}).`, 'muted'));
      now.append(growControls('Look up the range', async (webSearch) => {
        await runGrowth({ mode: 'range', markerId: node.id, date: asOf.date, webSearch }, `Looking up a normal range for ${nameOf(node)}`, { background: true });
      }, { range: true }));
    }
    dl.append(el('dt', 'Normal for you'), now);
    const ul = el('ul', null, 'bands');
    for (const r of all) { const li = el('li', `${who(r)}: ${value(r)}`, same(r, applicable) ? 'range' : null); if (isAiAdded(r)) li.append(aiBand(r)); ul.append(li); }
    const dd = el('dd');
    dd.append(ul, el('span', 'Labs differ: the range printed on a lab report comes first.', 'muted'));
    dl.append(el('dt', 'All ranges'), dd);
  }

  // A neighbour per row: its name and type, its labels, how it is linked; remove (AI-added only) on the right.
  function nodeList(items, more) {
    const ul = el('ul', null, 'item-rows');
    for (const n of items) {
      const b = el('button', nameOf(n), 'link name');
      b.addEventListener('click', () => select(n.id, 'graph'));
      const title = el('div', null, 'row-title'), main = [title];
      title.append(b, el('span', n.labels.join(', '), 'type'));
      const tags = [n.ai && badge(), n.aiLink && el('span', 'AI-added link', 'ai-added'), n.labels.includes('Observation') && el('span', AI_OBS_LABEL, 'ai-badge')].filter(Boolean);
      if (tags.length) { const t = el('div', null, 'tags'); t.append(...tags); main.push(t); }
      if (n.how) main.push(el('p', n.how, 'how'));
      if (n.loop) main.push(el('p', `Part of a feedback loop (${n.loop}): a high value can be the body compensating.`, 'how loop'));
      // An AI-added range is removed as a range (its link is part of it), never as a bare link.
      const range = n.ai && n.labels.includes('Range');
      ul.append(listRow(main, range ? removeButton('range', n.id, `the range ${nameOf(n)}`) : n.aiLink && removeButton('link', n.aiLink, `the link to ${nameOf(n)}`)));
    }
    if (more) ul.append(more);
    return ul;
  }

  function showDetails({ node, groups, meshes, ranges, latest }) {
    const p = node.properties;
    const dl = el('dl');
    const row = (k, v, cls) => dl.append(el('dt', k), el('dd', String(v), cls));
    const seed = p.source === 'seed', mine = p.source === 'user', added = isAiAdded(p);
    // A value shown large and light, with its status as a pill and the words below.
    const valueBlock = (text, status, sub, onClick) => {
      const b = el('div', null, 'value-block'), v = el(onClick ? 'button' : 'span', text, onClick ? 'link big' : 'big');
      if (onClick) v.addEventListener('click', onClick);
      b.append(v);
      if (status && status !== 'unknown') b.append(el('span', STATUS_WORDS[status] ?? status, `st-pill st-${status}`));
      b.append(el('p', sub, 'muted small'));
      return b;
    };
    let hero = null;
    // A marker: the user's latest result on or before the as-of date.
    if (node.labels.includes('Marker')) {
      const when = asOf.date === today() ? 'today' : asOf.date;
      if (latest) {
        const report = latest.rangeSource === 'report';
        hero = valueBlock(valueWithUnit(latest), latest.status, `${statusText(latest.status, report ? latest.rangeLow : latest.appliedLow, report ? latest.rangeHigh : latest.appliedHigh, latest.unit)}${report ? ' (range printed on the report)' : ''} · ${latest.date} (as of ${when})`, () => select(latest.eid, 'graph'));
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
      hero = valueBlock(valueWithUnit(p), p.status, statusText(p.status, report ? p.rangeLow : p.appliedLow, report ? p.rangeHigh : p.appliedHigh, p.unit));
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
    // The head: what kind of thing it is and where it comes from, small, over its name, large.
    const eyebrow = el('p', null, 'eyebrow');
    eyebrow.append(el('span', node.labels.join(' · '), 'label'));
    if (seed) eyebrow.append(el('span', 'AI-drafted, unverified', 'badge'));
    if (added) eyebrow.append(badge());
    if (mine) eyebrow.append(el('span', 'Your data', 'badge user'));
    if (node.labels.includes('Observation')) eyebrow.append(el('span', AI_OBS_LABEL, 'ai-badge'));
    const actions = nodeActions(node, groups, latest);
    const name = el('div'), head = el('div', null, 'node-head');
    name.append(eyebrow, el('h2', nameOf(node)));
    head.append(name);
    if (actions) head.append(actions.bar);
    const parts = [head];
    if (hero) parts.push(hero);
    if (p.description) parts.push(el('p', p.description, 'description'));
    if (actions) parts.push(actions.panel);
    parts.push(dl);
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

  // The actions of the selected node, as a row of icons beside its name: What if and Trace back (knowledge nodes in the causal
  // network; a marker through what it measures; seed or added later) and Expand (knowledge nodes and body parts).
  // Each shows only where it applies; a node with none has no row. What if and Expand open their choices under the
  // row; Trace back goes straight to Explore.
  const EXPANDABLE = ['Marker', 'Molecule', 'Process', 'Condition', 'Symptom', 'Medication', 'Gene', 'Structure'];
  const ACTION_ICONS = {
    whatif: ICONS.Marker,
    trace: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5"/>',
    expand: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>',
    remove: '<path d="M4 7h16M9 7V4.5h6V7M6 7l1 12.5h10L18 7M10 11v5.5M14 11v5.5"/>',
  };
  function nodeActions(node, groups, latest) {
    const bar = el('div', null, 'node-actions'), panel = el('div', null, 'node-actions-panel'), inner = el('div');
    panel.append(inner);
    inner.inert = true;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', `Actions for ${nameOf(node)}`);
    const item = (icon, label, title, act) => {
      const b = el('button');
      b.type = 'button';
      b.title = title;
      const ico = svg('svg', { ...ICON_ATTRS, viewBox: '0 0 24 24', width: 20, height: 20, stroke: 'currentColor' });
      ico.innerHTML = ACTION_ICONS[icon];
      const well = el('i');
      well.append(ico);
      b.append(well, el('span', label));
      b.addEventListener('click', () => act(b));
      bar.append(b);
    };
    // An item that opens its choices under the row; clicking it again, another item, or Escape closes them. The
    // panel grows and shrinks (graph.css), so a closed one keeps its content, inert, until the next one replaces it.
    const close = () => {
      for (const x of bar.children) if (x.hasAttribute('aria-expanded')) x.setAttribute('aria-expanded', 'false');
      panel.dataset.open = 'false';
      inner.inert = true;
    };
    const opens = (content) => (b) => {
      const open = b.getAttribute('aria-expanded') === 'true';
      close();
      if (open) return;
      b.setAttribute('aria-expanded', 'true');
      inner.replaceChildren(content);
      inner.inert = false;
      panel.dataset.open = 'true';
      content.querySelector('button, input')?.focus({ preventScroll: true });
    };
    for (const x of [bar, panel]) x.addEventListener('keydown', (e) => {
      const b = e.key === 'Escape' && bar.querySelector('[aria-expanded=true]');
      if (b) { e.stopPropagation(); close(); b.focus(); }
    });
    const go = (detail) => () => explore({ id: node.id, ...detail });
    const type = node.labels.find((l) => CAUSAL_TYPES.includes(l));
    const causal = type && (groups.some((g) => SIGN[g.type]) || (type === 'Marker' && groups.some((g) => g.type === 'MEASURES' && g.out)));
    if (causal) {
      const [hi, lo] = [stateWord(type, 1), stateWord(type, -1)];
      // "What if this were" [high] [low]: the two directions as one pair of choices.
      const choice = el('div', null, 'whatif-choice');
      choice.append(el('span', 'What if this were', 'muted'));
      const pair = el('span', null, 'pair');
      for (const [word, dir] of [[hi, 'high'], [lo, 'low']]) {
        const b = el('button', word, 'chip');
        b.type = 'button';
        b.addEventListener('click', go({ mode: 'whatif', dir }));
        pair.append(b);
      }
      choice.append(pair);
      item('whatif', 'What if', 'What would this change?', opens(choice));
      bar.lastChild.setAttribute('aria-expanded', 'false');
      if (type === 'Symptom' || type === 'Condition') item('trace', 'Trace back', 'What could cause this?', go({ mode: 'traceback', dir: 'high' }));
      if (type === 'Marker' && (latest?.status === 'low' || latest?.status === 'high')) item('trace', 'Trace back', `Why could this be ${latest.status}?`, go({ mode: 'traceback', dir: latest.status }));
    }
    if (node.labels.some((l) => EXPANDABLE.includes(l))) {
      const interest = el('input');
      Object.assign(interest, { type: 'text', maxLength: 200, placeholder: 'Optional: what interests you, e.g. genes, drug interactions' });
      interest.setAttribute('aria-label', 'What you are interested in (optional)');
      const grow = growControls('Expand with AI', async (webSearch) => {
        close(); // the run goes on in the background (the spinner beside the tabs): the form folds away
        await runGrowth({ mode: 'expand', id: node.id, interest: interest.value.trim() || undefined, webSearch }, `Expanding ${nameOf(node)}`, { background: true });
      }, { extra: interest });
      item('expand', 'Expand', 'Add more of what connects to this, with AI', opens(grow));
      bar.lastChild.setAttribute('aria-expanded', 'false');
    }
    if (isAiAdded(node.properties)) item('remove', 'Remove', `Remove ${nameOf(node)} and its AI-added links`, () => removeItem('node', node.properties.id ?? node.id, `${nameOf(node)} and its AI-added links`));
    if (!bar.children.length) return null;
    return { bar, panel };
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
      sub.textContent = '';
      svgBox.replaceChildren(el('p', 'Select a body part, search, or click a node to explore the graph.', 'muted hint'));
      legend.replaceChildren();
      details.replaceChildren();
      return;
    }
    try {
      const node1 = (nid) => getJson(`/api/node?id=${encodeURIComponent(nid)}&asOf=${asOf.date}`);
      const [data] = await Promise.all([node1(id), schemaLabels]);
      if (mine !== request) return;
      // The neighbourhoods of the ring that will be drawn, one ring at a time; one that fails just has no ring beyond it.
      const fetchRing = async (ids) => { const got = await Promise.all(ids.map((nid) => node1(nid).catch(() => null))); return new Map(ids.map((nid, i) => [nid, got[i]])); };
      if (hops >= 2) {
        // One per node, as draw() does (a neighbour linked in several ways is one node).
        const parents = [...new Map(slotsOf(data.groups, RING1).filter((s) => s.n).map((s) => [s.n.id, s])).values()];
        data.second = await fetchRing(parents.map((s) => s.n.id));
        if (mine !== request) return;
        if (hops === 3) {
          // The same second ring draw() picks (ringOf, in the same order), then its nodes' neighbourhoods.
          const used = new Set([data.node.id, ...parents.map((s) => s.n.id)]);
          const kids = ringOf(parents, data.second, used, each2(parents.length)).flat();
          data.third = await fetchRing(kids.map((k) => k.n.id));
          if (mine !== request) return;
        }
      }
      draw(data);
      showDetails(data);
    } catch (err) {
      if (mine !== request) return;
      if (err.status === 404) return select(null); // e.g. the selected record was just deleted
      last = null; svgBox.replaceChildren(el('p', err.message, 'hint'));
    }
  }
}
