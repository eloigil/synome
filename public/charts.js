// Small dependency-free SVG charts: a marker timeline (value over time on its normal-range band), a strip for
// yes/no and text results, and a row chart for the life timeline and overlays. Used by the Dashboards view (and the
// chat later). The functions above the DOM line are pure, so the tests run them in Node.
// Every piece of text (names, notes, titles) goes in through textContent: it is untrusted, inside SVG too.
import { statusText, valueWithUnit, STATUS_WORDS, DAY, dayNum, isoDay } from './shared.js';

export { dayNum, isoDay };

// ---------- pure helpers ----------

export const linear = (d0, d1, r0, r1) => (v) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

// Round tick values covering [min, max]: { lo, hi, ticks }.
export function niceTicks(min, max, count = 5) {
  if (!(max > min)) { const d = Math.abs(min) * 0.1 || 1; min -= d; max += d; }
  const raw = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return { lo, hi, ticks };
}

const finite = (v) => v != null && Number.isFinite(v);
// The value axis is about the data: the values with a little air, widened to a normal-range edge only when that edge
// lies within one data span of the values (so the edge the values are compared with shows whenever they are near
// it). Edges further away are clipped at the plot edge and named in words (bandNotes). Never below zero for values
// that cannot be negative; it starts at zero when the data come close to it. No broken axes.
export function yDomain(values, bands = []) {
  const edges = bands.flatMap((b) => [b.low, b.high]).filter(finite);
  let vals = values.filter(finite);
  if (!vals.length) vals = edges;
  if (!vals.length) return niceTicks(0, 1);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const reach = hi - lo || Math.abs(hi) * 0.5 || 1; // a single value: half its size either way
  const dmin = lo, dmax = hi;
  for (const e of edges) if (e >= dmin - reach && e <= dmax + reach) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.1 || 1;
  lo = lo >= 0 ? Math.max(0, lo - pad) : lo - pad;
  hi += pad;
  if (lo > 0 && lo < (hi - lo) * 0.25) lo = 0; // close to zero anyway: start there
  return niceTicks(lo, hi, 5);
}

// Where the normal range goes beyond the value axis, in words: [{ at: 'top' | 'bottom', text }].
export function bandNotes(bands, lo, hi, unit) {
  const highs = bands.map((b) => b.high).filter(finite), lows = bands.map((b) => b.low).filter(finite);
  if (!bands.length) return [];
  const u = unit ? ` ${unit}` : '';
  // Entirely off the axis: both edges when there are two ("normal range is 3.9–5.5 mmol/L, below this axis").
  const whole = (lead) => (highs.length && lows.length && bands.every((b) => finite(b.low) && finite(b.high))
    ? `normal range is ${tickText(Math.min(...lows))}–${tickText(Math.max(...highs))}${u}` : lead);
  if (bands.every((b) => finite(b.low) && b.low > hi)) return [{ at: 'top', text: `↑ ${whole(`normal range starts at ${tickText(Math.min(...lows))}${u}`)}, above this axis` }];
  if (bands.every((b) => finite(b.high) && b.high < lo)) return [{ at: 'bottom', text: `↓ ${whole(`normal range is up to ${tickText(Math.max(...highs))}${u}`)}, below this axis` }];
  const out = [];
  if (highs.length && Math.max(...highs) > hi) out.push({ at: 'top', text: `↑ normal range continues up to ${tickText(Math.max(...highs))}${u}` });
  if (lows.length && Math.min(...lows) < lo) out.push({ at: 'bottom', text: `↓ normal range continues down to ${tickText(Math.min(...lows))}${u}` });
  return out;
}

// One time scale for every chart: the same window, width and left margin put a date at the same x, so stacked
// panels and overlay rows line up.
export const RIGHT = 14, PX_PER_TICK = 50;

// Where a band note goes so it does not sit on data: the right corner of its edge (top or bottom) when no point is
// near, else the left corner, else null (the chart then puts it above the plot). plot: { l, r, t, b }; pts: [[x, y]].
export const noteWidth = (text) => text.length * 6.2 + 10;
export function placeNote(at, text, plot, pts) {
  const w = noteWidth(text), y0 = at === 'top' ? plot.t : plot.b - 20, y1 = y0 + 20;
  const free = (x0, x1) => !pts.some(([x, y]) => x >= x0 - 8 && x <= x1 + 8 && y >= y0 - 8 && y <= y1 + 8);
  if (free(plot.r - w, plot.r)) return { x: plot.r - 4, anchor: 'end', y: y0 + 14 };
  if (free(plot.l, plot.l + w)) return { x: plot.l + 4, anchor: 'start', y: y0 + 14 };
  return null;
}
export const xScale = (domain, width, left) => linear(domain[0], domain[1], left, width - RIGHT);
export const tickCount = (width, left) => Math.max(2, Math.floor((width - left - RIGHT) / PX_PER_TICK));
// Overlay identity: a colour and a texture each (plain wash, 45° and 135° hatching), in this fixed order.
export const OVERLAY_COLORS = ['#3987e5', '#c98500', '#d55181'];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Date ticks between day numbers d0 and d1, at most `max` of them: days, weeks, months or years, labelled plainly.
export function timeTicks(d0, d1, max = 6) {
  const span = Math.max(1, d1 - d0);
  const out = [];
  if (span / 30.44 <= max * 0.75) {
    const step = [1, 2, 7, 14].find((s) => span / s <= max) ?? 14;
    for (let d = Math.ceil(d0 / step) * step; d <= d1; d += step) { const iso = isoDay(d); out.push({ day: d, label: `${+iso.slice(8)} ${MONTHS[+iso.slice(5, 7) - 1]}` }); }
    return out;
  }
  const months = [1, 2, 3, 6, 12, 24, 36, 60, 120, 240].find((m) => span / (m * 30.44) <= max) ?? 240;
  const s = isoDay(d0);
  let y = +s.slice(0, 4), m = +s.slice(5, 7) - 1;
  if (+s.slice(8) > 1) m++;
  for (;; m++) {
    if (m > 11) { y += Math.floor(m / 12); m %= 12; }
    const idx = y * 12 + m;
    if (idx % months) continue;
    const d = Date.UTC(y, m, 1) / DAY;
    if (d > d1) break;
    out.push({ day: d, label: months >= 12 || m === 0 ? String(y) : MONTHS[m] });
  }
  return out;
}

// Format a tick value plainly (no float noise; compact past 10,000).
export const tickText = (v) => (Math.abs(v) >= 10_000 ? `${Number((v / 1000).toPrecision(3))}K` : String(Number(v.toPrecision(6))));

// The time window of a chart: first to last date with a little air on both sides (a lone date gets a month each side).
export function timeDomain(dates, end) {
  const days = dates.filter(Boolean).map(dayNum);
  if (end) days.push(dayNum(end));
  if (!days.length) return null;
  const a = Math.min(...days), b = Math.max(...days);
  const pad = Math.max(15, (b - a) * 0.03);
  return [a - pad, b + pad];
}

// ---------- drawing ----------

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, parent = null, text = null) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent?.append(e);
  return e;
}

// Redraw a chart at its container's width, now and whenever that changes. Returns the observer (disconnect it when
// the chart is thrown away).
export function responsive(box, draw) {
  let width = 0;
  const run = () => {
    const w = box.clientWidth;
    if (!w || w === width) return;
    width = w;
    draw(w);
  };
  const ro = new ResizeObserver(run);
  ro.observe(box);
  run();
  return ro;
}

// One tooltip per chart box (the box is position: relative). Lines are plain text; the first is bold.
function tooltip(box) {
  let tip = box.querySelector(':scope > .chart-tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; tip.setAttribute('role', 'status'); tip.hidden = true; box.append(tip); }
  return {
    show(lines, x, y) {
      if (!tip.isConnected) return;
      tip.replaceChildren(...lines.map((l, i) => { const p = document.createElement(i ? 'div' : 'b'); p.textContent = l; return p; }));
      tip.hidden = false;
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(0, Math.min(box.clientWidth - w, x + 12))}px`;
      tip.style.top = `${y - h - 10 < 0 ? y + 14 : y - h - 10}px`;
    },
    hide() { tip.hidden = true; },
  };
}

// The point shapes: status reads from shape and words, colour only adds to it.
export const STATUS_SHAPE = { normal: 'circle', high: 'triangle up', low: 'triangle down', unknown: 'open circle' };
function mark(g, status, x, y) {
  const cls = `pt ${status}`;
  if (status === 'high') return svg('path', { d: `M${x} ${y - 6}L${x + 6} ${y + 4.5}L${x - 6} ${y + 4.5}Z`, class: cls }, g);
  if (status === 'low') return svg('path', { d: `M${x} ${y + 6}L${x + 6} ${y - 4.5}L${x - 6} ${y - 4.5}Z`, class: cls }, g);
  return svg('circle', { cx: x, cy: y, r: status === 'normal' ? 4.5 : 4, class: cls }, g);
}

const SOURCE_WORDS = { report: 'printed on the report', graph: "the graph's range for your sex and age then", none: 'no range' };
// The readout of one result, in words.
export function pointLines(series, p) {
  const value = valueWithUnit(p);
  const lines = [`${value}`, `${series.name}, ${p.date}`, statusText(p.status, p.low, p.high, series.unit)];
  lines.push(p.rangeSource === 'none' ? 'No range was applied' : `Range used: ${SOURCE_WORDS[p.rangeSource] ?? p.rangeSource}`);
  if (p.note) lines.push(`Note: ${p.note}`);
  return lines;
}

// Interaction shared by every chart: hover/focus readout, Enter/click picks, and a time strip under the plot where a
// click or drag sets the as-of date.
function asOfStrip(root, { x0, x1, y, h, toDay, onSetAsOf }) {
  if (!onSetAsOf) return;
  const strip = svg('rect', { x: x0, y, width: Math.max(0, x1 - x0), height: h, class: 'time-strip' }, root);
  svg('title', {}, strip, 'Click or drag here to set the as-of date');
  // A drag is followed on the window: the chart is redrawn (and this strip replaced) as the date moves.
  strip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const left = root.getBoundingClientRect().left;
    const at = (ev) => onSetAsOf(isoDay(toDay(ev.clientX - left)));
    const up = () => { window.removeEventListener('pointermove', at); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', at);
    window.addEventListener('pointerup', up);
    at(e);
  });
}

function pointTarget(g, { lines, label, onPick, tip, x, y }) {
  g.setAttribute('tabindex', '0');
  g.setAttribute('role', 'button');
  g.setAttribute('aria-label', label);
  const show = () => tip.show(lines, x, y);
  g.addEventListener('pointerenter', show);
  g.addEventListener('focus', show);
  g.addEventListener('pointerleave', () => tip.hide());
  g.addEventListener('blur', () => tip.hide());
  if (onPick) {
    g.addEventListener('click', onPick);
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } });
  }
}

// A marker's values over time. series: { name, unit, kind, points, texts, bands }. opts: { width, domain: [day0, day1],
// asOf, onPick(point), onSetAsOf(iso), spans: [{ start, end }] (overlay washes), height }.
export function markerChart(box, series, opts) {
  const tip = tooltip(box);
  tip.hide(); // a redraw moves the marks
  const { width: W, domain, asOf } = opts;
  if (series.kind !== 'line') return stripChart(box, series, opts, tip);
  const inWindow = (d) => { const n = dayNum(d); return n >= domain[0] && n <= domain[1]; };
  const points = series.points.filter((p) => inWindow(p.date));
  const bands = series.bands.filter((b) => dayNum(b.to) >= domain[0] && dayNum(b.from) <= domain[1]);
  const y = yDomain(points.map((p) => p.value), bands);
  const labelW = Math.max(...y.ticks.map((t) => tickText(t).length)) * 7 + 12;
  const H = opts.height ?? 190, M = { l: Math.max(labelW, opts.left ?? 0), r: RIGHT, t: 22, b: 26 }; // `left`: line up with other charts
  // Notes that fit nowhere inside the plot go in rows above it, so the plot starts lower (decided before drawing).
  const notes = bandNotes(bands, y.lo, y.hi, series.unit);
  const X = xScale(domain, W, M.l);
  let Y = linear(y.lo, y.hi, H - M.b, M.t);
  const placed = () => notes.map((n) => ({ ...n, pos: placeNote(n.at, n.text, { l: M.l, r: W - M.r, t: M.t, b: H - M.b }, points.map((p) => [X(dayNum(p.date)), Y(p.value)])) }));
  let laid = placed();
  const outside = laid.filter((n) => !n.pos).length;
  if (outside > 1) { M.t += 14 * (outside - 1); Y = linear(y.lo, y.hi, H - M.b, M.t); laid = placed().map((n, i) => (laid[i].pos ? n : { ...n, pos: null })); }
  const asOfX = asOf ? X(dayNum(asOf)) : Infinity;
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img',
    'aria-label': `${series.name} over time in ${series.unit}; ${points.length} result${points.length === 1 ? '' : 's'} shown. The table below lists them.` });
  for (const t of y.ticks) {
    svg('line', { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t), class: 'grid' }, root);
    svg('text', { x: M.l - 6, y: Y(t) + 4, 'text-anchor': 'end', class: 'tick' }, root, tickText(t));
  }
  svg('text', { x: Math.max(4, M.l - labelW), y: 13, class: 'unit' }, root, series.unit);
  const ticks = timeTicks(domain[0], domain[1], tickCount(W, M.l));
  for (const t of ticks) svg('text', { x: X(t.day), y: H - 8, 'text-anchor': 'middle', class: 'tick' }, root, t.label);
  svg('line', { x1: M.l, x2: W - M.r, y1: H - M.b, y2: H - M.b, class: 'axis' }, root);
  const clip = (v) => Math.max(M.l, Math.min(W - M.r, v));
  // A horizontal piece [a, e] drawn twice when the as-of date cuts it: what lies after is dimmed.
  const split = (a, e, draw) => {
    if (asOfX >= e) return draw(a, e, '');
    if (asOfX <= a) return draw(a, e, ' later');
    draw(a, asOfX, ''); draw(asOfX, e, ' later');
  };
  // Overlay washes (medicines, episodes) behind everything, each in its own colour and texture.
  const defs = svg('defs', {}, root);
  const uid = `c${++chartId}`;
  OVERLAY_COLORS.forEach((c, i) => {
    if (!i) return;
    const pat = svg('pattern', { id: `${uid}-o${i}`, width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: `rotate(${i === 1 ? 45 : 135})` }, defs);
    svg('rect', { width: 7, height: 7, fill: c, 'fill-opacity': 0.07 }, pat);
    svg('line', { x1: 0, y1: 0, x2: 0, y2: 7, stroke: c, 'stroke-width': 2, 'stroke-opacity': 0.4 }, pat);
  });
  for (const s of opts.spans ?? []) {
    const a = clip(X(dayNum(s.start))), b = clip(X(dayNum(s.end ?? opts.today ?? isoDay(domain[1]))));
    const i = s.overlay ?? 0;
    if (b >= a) svg('rect', { x: a, y: M.t, width: Math.max(2, b - a), height: H - M.t - M.b, class: 'span',
      fill: i ? `url(#${uid}-o${i})` : OVERLAY_COLORS[0], 'fill-opacity': i ? 1 : 0.12 }, root);
  }
  // The normal-range band, step by step; one-sided ranges and edges beyond the axis run to the plot edge (and are
  // named in words below). A printed range has a dashed outline.
  for (const b of bands) {
    let a = clip(X(dayNum(b.from))), e = clip(X(dayNum(b.to)));
    if (e - a < 8) { const c = (a + e) / 2; a = clip(c - 4); e = clip(c + 4); }
    if ((b.low != null && b.low > y.hi) || (b.high != null && b.high < y.lo)) continue; // entirely off the axis
    const top = b.high == null || b.high > y.hi ? M.t : Y(b.high), bottom = b.low == null || b.low < y.lo ? H - M.b : Y(b.low);
    split(a, e, (x0, x1, later) => {
      svg('rect', { x: x0, y: top, width: Math.max(0, x1 - x0), height: Math.max(1, bottom - top), class: `band ${b.source}${b.ai ? ' ai' : ''}${later}` }, root);
      if (b.high != null && b.high <= y.hi) svg('line', { x1: x0, x2: x1, y1: top, y2: top, class: `band-edge ${b.source}${b.ai ? ' ai' : ''}${later}` }, root);
      if (b.low != null && b.low >= y.lo) svg('line', { x1: x0, x2: x1, y1: bottom, y2: bottom, class: `band-edge ${b.source}${b.ai ? ' ai' : ''}${later}` }, root);
    });
  }
  if (!series.bands.length) svg('text', { x: W - M.r, y: 13, 'text-anchor': 'end', class: 'tick' }, root, 'no normal range');
  let row = 0;
  for (const n of laid) {
    const pos = n.pos ?? { x: W - M.r, anchor: 'end', y: 13 + 14 * row++ }; // above the plot, right of the unit
    const w = noteWidth(n.text);
    svg('rect', { x: pos.anchor === 'end' ? pos.x - w + 5 : pos.x - 5, y: pos.y - 11, width: w, height: 15, rx: 3, class: 'note-plate' }, root);
    svg('text', { x: pos.x, y: pos.y, 'text-anchor': pos.anchor, class: 'band-note' }, root, n.text);
  }
  // The line in date order, then the points on top; after the as-of date the line and points are dimmed, never hidden.
  if (points.length > 1) {
    const xy = points.map((p) => [X(dayNum(p.date)), Y(p.value)]);
    const k = xy.findIndex(([x]) => x > asOfX);
    svg('polyline', { points: xy.map((q) => q.join(',')).join(' '), class: `series${k >= 0 ? ' later' : ''}` }, root);
    if (k !== 0) {
      const before = k < 0 ? xy : xy.slice(0, k);
      if (k > 0) { const [x0, y0] = xy[k - 1], [x1, y1] = xy[k]; before.push([asOfX, y0 + ((asOfX - x0) / (x1 - x0)) * (y1 - y0)]); }
      if (before.length > 1) svg('polyline', { points: before.map((q) => q.join(',')).join(' '), class: 'series' }, root);
    }
  }
  const asOfDay = asOf ? dayNum(asOf) : Infinity;
  for (const p of points) {
    const px = X(dayNum(p.date)), py = Y(p.value);
    const g = svg('g', { class: `point${dayNum(p.date) > asOfDay ? ' later' : ''}` }, root);
    svg('circle', { cx: px, cy: py, r: 12, class: 'hit' }, g);
    mark(g, p.status in STATUS_WORDS ? p.status : 'unknown', px, py);
    const lines = pointLines(series, p);
    pointTarget(g, { lines, label: lines.join('. '), onPick: opts.onPick && (() => opts.onPick(p)), tip, x: px, y: py });
  }
  asOfLine(root, X, asOf, domain, M.t - 6, H - M.b);
  asOfStrip(root, { x0: M.l, x1: W - M.r, y: H - M.b, h: M.b, toDay: linear(M.l, W - M.r, domain[0], domain[1]), onSetAsOf: opts.onSetAsOf });
  box.replaceChildren(root, box.querySelector(':scope > .chart-tip') ?? '');
  return root;
}
let chartId = 0; // unique ids for each chart's texture patterns

function asOfLine(root, X, asOf, domain, top, bottom) {
  if (!asOf) return;
  const d = dayNum(asOf);
  if (d < domain[0] || d > domain[1]) return;
  svg('line', { x1: X(d), x2: X(d), y1: top, y2: bottom, class: 'asof' }, root);
}

// Yes/no and text results: labelled marks on one strip.
function stripChart(box, series, opts, tip) {
  const { width: W, domain, asOf } = opts;
  const H = 74, M = { l: opts.left ?? 12, r: RIGHT, t: 14, b: 26 }, mid = 30;
  const X = xScale(domain, W, M.l);
  const all = [...series.points, ...series.texts].filter((p) => { const n = dayNum(p.date); return n >= domain[0] && n <= domain[1]; });
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${series.name}: ${all.length} result${all.length === 1 ? '' : 's'} shown. The table below lists them.` });
  svg('line', { x1: M.l, x2: W - M.r, y1: mid, y2: mid, class: 'axis' }, root);
  for (const t of timeTicks(domain[0], domain[1], tickCount(W, M.l))) svg('text', { x: X(t.day), y: H - 8, 'text-anchor': 'middle', class: 'tick' }, root, t.label);
  const asOfDay = asOf ? dayNum(asOf) : Infinity;
  let lastLabel = -Infinity;
  for (const p of all) {
    const px = X(dayNum(p.date));
    const g = svg('g', { class: `point${dayNum(p.date) > asOfDay ? ' later' : ''}` }, root);
    svg('circle', { cx: px, cy: mid, r: 12, class: 'hit' }, g);
    mark(g, p.status in STATUS_WORDS ? p.status : 'unknown', px, mid);
    const word = valueWithUnit(p);
    // A label where it fits; the readout and the table always have it.
    if (px - lastLabel > word.length * 6.5 + 8) { svg('text', { x: px, y: mid - 12, 'text-anchor': 'middle', class: 'tick strong' }, g, word.length > 24 ? word.slice(0, 23) + '…' : word); lastLabel = px; }
    const lines = pointLines(series, p);
    pointTarget(g, { lines, label: lines.join('. '), onPick: opts.onPick && (() => opts.onPick(p)), tip, x: px, y: mid });
  }
  asOfLine(root, X, asOf, domain, 4, H - M.b);
  asOfStrip(root, { x0: M.l, x1: W - M.r, y: H - M.b, h: M.b, toDay: linear(M.l, W - M.r, domain[0], domain[1]), onSetAsOf: opts.onSetAsOf });
  box.replaceChildren(root, box.querySelector(':scope > .chart-tip') ?? '');
  return root;
}

// Rows of bars (start to end; an open end runs to `today` and gets an arrow) and ticks. rows: [{ name, cls, items:
// [{ start, end, tick, label }] }]. opts: { width, domain, asOf, today, onPick(item), onSetAsOf, axis: true, left (label width) }.
export function rowChart(box, rows, opts) {
  const tip = tooltip(box);
  tip.hide();
  const { width: W, domain, asOf } = opts;
  const RH = 24, labelW = opts.left ?? Math.min(190, Math.max(90, W * 0.24)), M = { l: labelW, r: RIGHT, t: 6, b: opts.axis === false ? 6 : 26 };
  const H = M.t + rows.length * RH + M.b;
  const X = xScale(domain, W, M.l);
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart rows-chart', role: 'img', 'aria-label': `Timeline of ${rows.map((r) => r.name).join(', ')}. The table below lists every item.` });
  const clip = (v) => Math.max(M.l, Math.min(W - M.r, v));
  for (const t of timeTicks(domain[0], domain[1], tickCount(W, M.l))) {
    svg('line', { x1: X(t.day), x2: X(t.day), y1: M.t, y2: H - M.b, class: 'grid' }, root);
    if (opts.axis !== false) svg('text', { x: X(t.day), y: H - 8, 'text-anchor': 'middle', class: 'tick' }, root, t.label);
  }
  const chars = Math.floor((labelW - 12) / 7);
  const asOfDay = asOf ? dayNum(asOf) : Infinity;
  rows.forEach((row, i) => {
    const cy = M.t + i * RH + RH / 2;
    const name = svg('text', { x: labelW - 8, y: cy + 4, 'text-anchor': 'end', class: 'row-label' }, root, row.name.length > chars ? row.name.slice(0, chars - 1) + '…' : row.name);
    svg('title', {}, name, row.name);
    const seen = new Map(); // ticks on the same day are nudged apart so each stays visible and clickable
    for (const it of row.items) {
      const a = dayNum(it.start), e = dayNum(it.end ?? opts.today);
      if (e < domain[0] || a > domain[1]) continue;
      const g = svg('g', { class: `item ${row.cls ?? ''}${a > asOfDay ? ' later' : ''}` }, root);
      let x0 = clip(X(a));
      const x1 = clip(X(e));
      if (it.tick) {
        const n = seen.get(Math.round(x0)) ?? 0;
        seen.set(Math.round(x0), n + 1);
        x0 += n % 2 ? -4 * Math.ceil(n / 2) : 4 * Math.ceil(n / 2);
        svg('rect', { x: x0 - 9, y: cy - 10, width: 18, height: 20, class: 'hit' }, g);
        svg('line', { x1: x0, x2: x0, y1: cy - 8, y2: cy + 8, class: 'tick-mark' }, g);
      } else {
        svg('rect', { x: x0 - 4, y: cy - 10, width: Math.max(8, x1 - x0) + 8, height: 20, class: 'hit' }, g);
        const style = row.color ? `fill: ${row.color}` : null; // an overlay's own colour (constants, not user input)
        svg('rect', { x: x0, y: cy - 6, width: Math.max(4, x1 - x0), height: 12, rx: 4, class: 'bar', style }, g);
        if (!it.end) svg('path', { d: `M${x1} ${cy - 6}L${x1 + 7} ${cy}L${x1} ${cy + 6}Z`, class: 'bar', style }, g);
      }
      pointTarget(g, { lines: [it.label], label: it.label, onPick: opts.onPick && (() => opts.onPick(it, row)), tip, x: x0, y: cy });
    }
  });
  asOfLine(root, X, asOf, domain, 0, H - M.b);
  if (opts.axis !== false) asOfStrip(root, { x0: M.l, x1: W - M.r, y: H - M.b, h: M.b, toDay: linear(M.l, W - M.r, domain[0], domain[1]), onSetAsOf: opts.onSetAsOf });
  box.replaceChildren(root, box.querySelector(':scope > .chart-tip') ?? '');
  return root;
}
