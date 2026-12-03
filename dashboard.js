// Dashboards: every marker's results as a series in its own unit with the normal range actually applied, the life
// timeline (medicines, episodes, findings, documents), and pinned charts.
//
//   (:Chart {id, title, name, spec (JSON text), position, source: 'user' | 'chat', createdAt})
//     -[:SHOWS {source}]->(:Marker | :Medication | :Symptom | :Condition)
// The spec names knowledge by stable id ('marker:ferritin'), so it survives a seed refresh; the SHOWS links put the
// chart in those nodes' neighbourhoods and are re-attached by id like every other non-seed link.
import { randomUUID } from 'node:crypto';
import { ageOn, pickRange } from './knowledge.js';
import { isRealDate, normUnit, today } from './records.js';
import { isYesNo, dayNum, isoDay, isAiAdded } from './public/shared.js';
import { getProfile } from './store.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------- range bands ----------

const mid = (a, b) => isoDay(Math.floor((dayNum(a) + dayNum(b)) / 2));

// The shaded normal range over time, as steps { from, to, low, high, source }. Each result sits on the range it was
// judged against, as stored with it (so band and status always agree): that range holds from halfway after the
// previous result to halfway before the next one (or from the birthday where the age band changed, see `cut`),
// labelled 'report' (printed) or 'graph'. After the last result, up
// to `end`, the graph's current range for the person's age ('current'; it steps where a birthday changes the age
// band). Results with no range leave a gap. `points`: sorted by date, each { date, rangeSource, low, high }.
export function bandSegments(points, ranges, profile, end) {
  const segs = [];
  // ai: the band came from an AI lookup (grow.js); the chart marks it.
  const push = (from, to, low, high, source, ai = false) => {
    if (to < from || (low == null && high == null)) return;
    const last = segs.at(-1);
    if (last && last.to === from && last.low === low && last.high === high && last.source === source && !!last.ai === ai) last.to = to;
    else segs.push({ from, to, low, high, source, ...(ai && { ai: true }) });
  };
  const graph = (from, to) => {
    if (!profile) return;
    for (let at = from; at < to || (at === to && from === to);) {
      const age = ageOn(profile.birthDate, at);
      const next = `${String(+profile.birthDate.slice(0, 4) + age + 1).padStart(4, '0')}${profile.birthDate.slice(4)}`;
      const stop = next < to ? next : to;
      const r = pickRange(ranges, profile.sex, age);
      if (r) push(at, stop, r.low, r.high, 'current', isAiAdded(r));
      if (stop === at) break;
      at = stop;
    }
  };
  // Where one result's territory ends and the next one's begins: halfway, except between two results judged by the
  // graph (or one by the graph and one without a range) whose ranges differ because an age band changed: then on the
  // birthday where the person's band changes, if that falls between them.
  const birthday = (age) => `${String(+profile.birthDate.slice(0, 4) + age).padStart(4, '0')}${profile.birthDate.slice(4)}`;
  const band = (age) => { const r = pickRange(ranges, profile.sex, age); return r ? `${r.low}|${r.high}` : null; };
  const cut = (a, b) => {
    const differ = (a.low ?? null) !== (b.low ?? null) || (a.high ?? null) !== (b.high ?? null);
    if (profile && differ && a.rangeSource !== 'report' && b.rangeSource !== 'report') {
      const start = ageOn(profile.birthDate, a.date), before = band(start);
      for (let age = start + 1; birthday(age) < b.date; age++) if (band(age) !== before) return birthday(age);
    }
    return mid(a.date, b.date);
  };
  points.forEach((p, i) => {
    const from = i === 0 ? p.date : cut(points[i - 1], p);
    const to = i === points.length - 1 ? p.date : cut(p, points[i + 1]);
    if (p.rangeSource === 'report' || p.rangeSource === 'graph') push(from, to, p.low, p.high, p.rangeSource, !!p.rangeAi);
  });
  if (points.length && end >= points.at(-1).date) graph(points.at(-1).date, end);
  // Zero-length steps only matter when nothing else is there (one result, today).
  const wide = segs.filter((s) => s.from < s.to);
  return wide.length ? wide : segs.slice(0, 1);
}

// ---------- marker series ----------

// One series per marker: with results (keys null), or the markers named by stable id (pinned charts; a marker
// without results gets an empty series). Values in the marker's own unit: conversions were done on entry; results
// kept in a unit the app does not know are counted (otherUnits), not plotted.
export function markerSeries(conn, profile, end, keys = null) {
  const rows = conn.query(`MATCH (m:Marker) WHERE ($keys IS NULL AND EXISTS { (m)<-[:OF]-(:Result) }) OR m.id IN coalesce($keys, [])
    OPTIONAL MATCH (m)<-[:OF]-(r:Result)
    WITH m, r ORDER BY r.date, r.createdAt
    WITH m, collect(r {.id, eid: elementId(r), date: toString(r.date), .value, .valueText, .unit, .status, .rangeSource,
      .rangeLow, .rangeHigh, .appliedLow, .appliedHigh, .originalValue, .originalUnit, .note, .rangeAi}) AS results
    OPTIONAL MATCH (m)-[:HAS_RANGE]->(x:Range)
    RETURN m.id AS id, elementId(m) AS eid, m.name AS name, m.unit AS unit, coalesce(m.panel, 'Other') AS panel, m.otherSex AS otherSex,
      results, collect(x {.sex, .ageMin, .ageMax, .low, .high, .source, .run}) AS ranges ORDER BY m.name`, { keys }).rows;
  return rows.map((m) => {
    const yesNo = isYesNo(m.unit);
    const points = [], texts = [];
    let otherUnits = 0;
    for (const r of m.results) {
      // The range this result was judged against: printed, or the graph's (re-read from the bands if a record from
      // before applied ranges were stored has none), or none.
      let low = null, high = null;
      if (r.rangeSource === 'report') { low = r.rangeLow ?? null; high = r.rangeHigh ?? null; }
      else if (r.rangeSource === 'graph') {
        low = r.appliedLow ?? null; high = r.appliedHigh ?? null;
        if (low == null && high == null && profile) { const b = pickRange(m.ranges, profile.sex, ageOn(profile.birthDate, r.date)); low = b?.low ?? null; high = b?.high ?? null; }
      }
      const p = { id: r.id, eid: r.eid, date: r.date, value: r.value ?? null, valueText: r.valueText ?? null, unit: r.unit ?? null, status: r.status ?? 'unknown',
        rangeSource: r.rangeSource ?? 'none', rangeAi: r.rangeAi ?? false, low, high, originalValue: r.originalValue ?? null, originalUnit: r.originalUnit ?? null, note: r.note ?? null };
      if (p.value == null) texts.push(p);
      else if (p.unit != null && normUnit(p.unit) === normUnit(m.unit)) points.push(p);
      else otherUnits++;
    }
    const kind = yesNo ? 'yesno' : !points.length && texts.length ? 'text' : 'line';
    const bands = kind === 'line' ? bandSegments(points, m.ranges, profile, end) : [];
    const latest = [...points, ...texts].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).at(-1) ?? null;
    // A result with no range between ranged ones leaves a gap in the band: the page says so.
    const rangeGaps = bands.length > 0 && points.some((p) => p.low == null && p.high == null);
    return { id: m.id, eid: m.eid, name: m.name, unit: m.unit, panel: m.panel, otherSex: m.otherSex ?? false, kind, points, texts, otherUnits, bands, rangeGaps,
      latestStatus: latest?.status ?? null, latestDate: latest?.date ?? null };
  });
}

// ---------- life timeline ----------

// Rows by kind: one row per medicine / symptom / condition (its takings or episodes as bars, an open end runs to
// today), one row of findings and one of documents (ticks).
export function lifeTimeline(conn) {
  const spans = conn.query(`MATCH (r:Record) WHERE r:Taking OR r:Episode
    OPTIONAL MATCH (r)-[:OF]->(t)
    RETURN r.id AS id, elementId(r) AS eid, r:Taking AS taking, toString(r.start) AS start, toString(r.end) AS end, r.dose AS dose, r.severity AS severity,
      t.id AS key, elementId(t) AS teid, t.name AS name, labels(t) AS labels ORDER BY r.start, r.createdAt`).rows;
  const groups = [
    { kind: 'medications', title: 'Medications', rows: [] },
    { kind: 'episodes', title: 'Symptoms and conditions', rows: [] },
  ];
  for (const s of spans) {
    const g = groups[s.taking ? 0 : 1];
    let row = g.rows.find((r) => r.eid === s.teid);
    if (!row) g.rows.push(row = { key: s.key ?? null, eid: s.teid ?? null, name: s.name ?? 'Unlinked', type: s.labels?.find((l) => l !== 'Record') ?? null, items: [] });
    row.items.push({ id: s.id, eid: s.eid, start: s.start, end: s.end ?? null,
      label: `${s.name ?? '?'}${s.dose ? ' ' + s.dose : ''}${s.severity ? ` (${s.severity})` : ''}: ${s.start} to ${s.end ?? 'now (ongoing)'}` });
  }
  for (const g of groups) g.rows.sort((a, b) => a.items[0].start.localeCompare(b.items[0].start) || a.name.localeCompare(b.name));
  const findings = conn.query(`MATCH (r:Finding) OPTIONAL MATCH (r)-[:OF]->(t)
    RETURN r.id AS id, elementId(r) AS eid, toString(r.date) AS date, r.text AS text, t.name AS part ORDER BY r.date`).rows;
  const documents = conn.query(`MATCH (d:Document) RETURN d.id AS id, elementId(d) AS eid, toString(d.date) AS date, d.name AS name ORDER BY d.date`).rows;
  groups.push({ kind: 'findings', title: 'Findings', rows: findings.length ? [{ key: null, eid: null, name: 'Findings', items: findings.map((f) => ({ id: f.id, eid: f.eid, start: f.date, end: f.date, tick: true,
    label: `${f.date}: ${f.part ? f.part + ': ' : ''}${f.text}` })) }] : [] });
  groups.push({ kind: 'documents', title: 'Documents', rows: documents.length ? [{ key: null, eid: null, name: 'Documents', items: documents.map((d) => ({ id: d.id, eid: d.eid, start: d.date, end: d.date, tick: true, label: d.name })) }] : [] });
  return groups;
}

// ---------- pinned charts ----------

// Overlays: at most 3, so each keeps a colour and texture of its own that stays distinguishable where they overlap.
export const MAX_MARKERS = 4, MAX_OVERLAYS = 3, MAX_TITLE = 80, MAX_SPEC = 2000;
const SPEC_KEYS = new Set(['title', 'kind', 'markers', 'from', 'to', 'overlays']);
const KEY = /^[a-z]+:[a-z0-9-]{1,80}$/;
export const CHART_ID = /^chart:[0-9a-f-]{36}$/;

function title(v) {
  if (typeof v !== 'string') fail('Give the chart a title.');
  const t = v.trim();
  if (!t) fail('Give the chart a title.');
  if (t.length > MAX_TITLE) fail(`The title is longer than ${MAX_TITLE} characters.`);
  // Control, bidi, zero-width and line-separator characters could hide or reorder what the title shows.
  if (/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(t)) fail('The title cannot contain control, direction or invisible characters.');
  return t;
}

// A spec from any caller (the page, later the chat), checked in full: known keys only, 1-4 existing markers, overlays
// that are medicines, symptoms or conditions, real dates in order, a small size. Returns the clean spec.
export function validateSpec(conn, input) {
  if (!isObj(input)) fail('Send a chart as a JSON object.');
  for (const k of Object.keys(input)) if (!SPEC_KEYS.has(k)) fail(`Unknown field "${k.slice(0, 40)}".`);
  const spec = { title: title(input.title), kind: input.kind ?? 'markers' };
  if (spec.kind !== 'markers') fail('kind must be "markers".');
  const ids = (v, what, max, min) => {
    if (v === undefined || v === null) v = [];
    if (!Array.isArray(v) || v.length < min || v.length > max) fail(`Choose ${min ? `1 to ${max}` : `at most ${max}`} ${what}.`);
    if (!v.every((x) => typeof x === 'string' && KEY.test(x))) fail(`Bad ${what} id: use stable ids such as "marker:ferritin".`);
    if (new Set(v).size !== v.length) fail(`The same ${what.replace(/s$/, '')} is listed twice.`);
    return v;
  };
  spec.markers = ids(input.markers, 'markers', MAX_MARKERS, 1);
  const markers = conn.query('MATCH (m:Marker) WHERE m.id IN $ids RETURN m.id AS id', { ids: spec.markers }).rows.map((r) => r.id);
  const unknown = spec.markers.filter((x) => !markers.includes(x));
  if (unknown.length) fail(`Not a marker in the graph: ${unknown.join(', ')}.`);
  const overlays = ids(input.overlays, 'overlays', MAX_OVERLAYS, 0);
  if (overlays.length) {
    const found = conn.query('MATCH (n) WHERE n.id IN $ids AND (n:Medication OR n:Symptom OR n:Condition) RETURN n.id AS id', { ids: overlays }).rows.map((r) => r.id);
    const bad = overlays.filter((x) => !found.includes(x));
    if (bad.length) fail(`Overlays must be medications, symptoms or conditions in the graph: ${bad.join(', ')}.`);
    spec.overlays = overlays;
  }
  for (const k of ['from', 'to']) {
    if (input[k] === undefined || input[k] === null || input[k] === '') continue;
    if (!isRealDate(input[k])) fail(`${k} must be a real date (YYYY-MM-DD).`);
    spec[k] = input[k];
  }
  if (spec.from && spec.to && spec.to < spec.from) fail('The window ends before it starts.');
  if (JSON.stringify(spec).length > MAX_SPEC) fail(`The chart spec is larger than ${MAX_SPEC} characters.`);
  return spec;
}

// `source` is set by the server-side caller ('user' for the page, 'chat' for the chat), never by the request body.
export function createChart(conn, input, source = 'user') {
  if (source !== 'user' && source !== 'chat') fail('Bad chart source.', 500);
  const spec = validateSpec(conn, input);
  const id = `chart:${randomUUID()}`;
  conn.begin();
  try {
    const position = conn.query('MATCH (c:Chart) RETURN coalesce(max(c.position), -1) + 1 AS p').rows[0].p;
    conn.query(`CREATE (c:Chart {id: $id, title: $title, name: $title, spec: $spec, position: $position, source: $source, createdAt: datetime()})
      WITH c UNWIND $keys AS k MATCH (n) WHERE n.id = k AND (n:Marker OR n:Medication OR n:Symptom OR n:Condition)
      CREATE (c)-[:SHOWS {source: $source}]->(n)`,
    { id, title: spec.title, spec: JSON.stringify(spec), position, source, keys: [...spec.markers, ...(spec.overlays ?? [])] });
    conn.commit();
  } catch (err) { conn.rollback(); throw err; }
  return chartRow(conn, id);
}

const chartRow = (conn, id) => conn.query(`MATCH (c:Chart {id: $id}) RETURN c.id AS id, c.title AS title, c.spec AS spec, c.position AS position,
  c.source AS source, toString(c.createdAt) AS createdAt`, { id }).rows[0] ?? null;

function checkChart(conn, id) {
  if (typeof id !== 'string' || !CHART_ID.test(id)) fail('Bad chart id.');
  if (!chartRow(conn, id)) fail('Unknown chart.', 404);
}

// Rename and/or move: { title?, position? (0 = top) }. Other fields are refused.
export function updateChart(conn, id, body) {
  checkChart(conn, id);
  if (!isObj(body)) fail('Send a JSON object.');
  for (const k of Object.keys(body)) if (k !== 'title' && k !== 'position') fail(`Unknown field "${k.slice(0, 40)}".`);
  if (body.title === undefined && body.position === undefined) fail('Nothing to change.');
  const t = body.title === undefined ? null : title(body.title);
  if (body.position !== undefined && !(Number.isInteger(body.position) && body.position >= 0 && body.position <= 10_000)) fail('position must be a whole number from 0.');
  conn.begin();
  try {
    if (t) conn.query('MATCH (c:Chart {id: $id}) SET c.title = $t, c.name = $t, c.spec = $spec', { id, t, spec: JSON.stringify({ ...JSON.parse(chartRow(conn, id).spec), title: t }) });
    if (body.position !== undefined) {
      const order = conn.query('MATCH (c:Chart) RETURN c.id AS id ORDER BY c.position, c.createdAt').rows.map((r) => r.id).filter((x) => x !== id);
      order.splice(Math.min(body.position, order.length), 0, id);
      conn.query('UNWIND range(0, size($ids) - 1) AS i MATCH (c:Chart {id: $ids[i]}) SET c.position = i', { ids: order });
    }
    conn.commit();
  } catch (err) { conn.rollback(); throw err; }
  return chartRow(conn, id);
}

export function deleteChart(conn, id) {
  checkChart(conn, id);
  conn.query('MATCH (c:Chart {id: $id}) DETACH DELETE c', { id });
}

// Pinned charts with their data: the markers' series, the overlay rows, and what no longer exists.
function pinned(conn, profile, end, life) {
  const charts = conn.query(`MATCH (c:Chart) RETURN c.id AS id, c.title AS title, c.spec AS spec, c.position AS position, c.source AS source,
    toString(c.createdAt) AS createdAt ORDER BY c.position, c.createdAt`).rows;
  if (!charts.length) return [];
  const specs = charts.map((c) => { try { return JSON.parse(c.spec); } catch { return null; } });
  const keys = [...new Set(specs.flatMap((s) => (Array.isArray(s?.markers) ? s.markers : [])))];
  const series = new Map(markerSeries(conn, profile, end, keys).map((s) => [s.id, s]));
  const rows = new Map(life.slice(0, 2).flatMap((g) => g.rows).filter((r) => r.key).map((r) => [r.key, r]));
  const overlayKeys = [...new Set(specs.flatMap((s) => (Array.isArray(s?.overlays) ? s.overlays : [])))];
  const known = new Map(conn.query(`MATCH (n) WHERE n.id IN $ids AND (n:Medication OR n:Symptom OR n:Condition)
    RETURN n.id AS id, elementId(n) AS eid, n.name AS name, labels(n)[0] AS type`, { ids: overlayKeys }).rows.map((r) => [r.id, r]));
  return charts.map((c, i) => {
    const spec = specs[i];
    if (!spec || !Array.isArray(spec.markers)) return { ...c, spec: null, series: [], overlays: [], missing: ['(unreadable chart)'] };
    const missing = [...spec.markers.filter((k) => !series.has(k)), ...(spec.overlays ?? []).filter((k) => !known.has(k))];
    const overlays = (spec.overlays ?? []).filter((k) => known.has(k)).map((k) => rows.get(k) ?? { key: k, eid: known.get(k).eid, name: known.get(k).name, items: [] });
    return { ...c, spec, series: spec.markers.filter((k) => series.has(k)).map((k) => series.get(k)), overlays, missing };
  });
}

// Everything the Dashboards view draws. Independent of the as-of date (the page draws that as a line).
export function dashboard(conn) {
  const profile = getProfile(conn);
  const end = today();
  const life = lifeTimeline(conn);
  const first = conn.query('MATCH (r) WHERE r:Record OR r:Document RETURN toString(min(coalesce(r.date, r.start))) AS f').rows[0]?.f ?? null;
  return { profile, today: end, first, markers: markerSeries(conn, profile, end), life, charts: pinned(conn, profile, end, life) };
}
