// The user's own data: results, medications taken, symptom/condition episodes and findings (all :Record), the
// documents they come from and their files, "the state of the person at a date", and profile changes.
// Everything here is source: 'user', stays on this machine and calls no network service.
//
// Model (later features rely on these names):
//   (:Result:Record {date, value | valueText, unit, rangeLow, rangeHigh, status, rangeSource})-[:OF]->(:Marker)
//   (:Taking:Record {start, end?, dose})-[:OF]->(:Medication)
//   (:Episode:Record {start, end?, severity?})-[:OF]->(:Symptom | :Condition)
//   (:Finding:Record {date, text})-[:OF]->(:Structure)   (link optional)
//   every Record: {id, source: 'user', createdAt, name, note?, originalText?}; (:Record)-[:FROM]->(:Document)
//   (:Document {id, kind, date, originalName, path, mime, size, sha256, text?})-[:SHOWS]->(:Structure),
//   (:Document {kind: 'xray-report'})-[:DESCRIBES]->(:Document {kind: 'xray-image'})
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { markerRanges, replaceKnowledge, SEED, LABELS } from './knowledge.js';
import { AI_ADDED, isAiAdded, SEVERITIES, DOC_KINDS, MAX_FILE, MAX_FILE_TEXT, STATUS_WORDS, own, parseNumber, looksNumeric, isYesNo, yesNoValue, shown } from './public/shared.js';
import { getProfile, buildAnatomy, readAtlas, coveredMeshes, search, plain, NODE_ID } from './store.js';

export const KINDS = {
  result: { label: 'Result', targets: ['Marker'], what: 'marker (lab test)' },
  taking: { label: 'Taking', targets: ['Medication'], what: 'medication' },
  episode: { label: 'Episode', targets: ['Symptom', 'Condition'], what: 'symptom or condition' },
  finding: { label: 'Finding', targets: ['Structure'], what: 'body part' },
};
const KIND_OF = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v.label, k]));
export { DOC_KINDS, MAX_FILE };
const MAX = { name: 200, unit: 60, dose: 100, valueText: 200, note: 2000, originalText: 5000, text: 5000, originalName: 200, docText: 50_000 };
export const MAX_ROWS = 200;
export const today = () => new Date().toLocaleDateString('en-CA');
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

// ---------- field checks: each pushes a plain-words message and returns null when the value is unusable ----------

function str(v, key, label, errors, max = MAX[key]) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') { errors.push(`${label} must be text.`); return null; }
  const t = v.trim();
  if (t.length > max) { errors.push(`${label} is longer than ${max} characters.`); return null; }
  return t || null;
}

export function isRealDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1900;
}

function date(v, label, profile, errors, required) {
  if (v === undefined || v === null || v === '') { if (required) errors.push(`${label} is missing.`); return null; }
  if (!isRealDate(v)) { errors.push(`${label} must be a real date (YYYY-MM-DD).`); return null; }
  if (v > today()) { errors.push(`${label} ${v} is in the future.`); return null; }
  if (profile && v < profile.birthDate) { errors.push(`${label} ${v} is before your birth date (${profile.birthDate}).`); return null; }
  return v;
}

// A number never guessed: "6,500" could be 6.5 or 6500, so it is an error until the user retypes it (shared parser).
function num(v, label, errors) {
  const p = parseNumber(v);
  if (p.ambiguous) {
    errors.push(`${label} "${String(v).trim()}" could be ${p.ambiguous.length > 1 ? `${p.ambiguous[0]} or ${p.ambiguous[1]}` : p.ambiguous[0]}? Retype it without thousands separators.`);
    return null;
  }
  if (p.invalid) { errors.push(`${label} must be a number${/^\s*[<>≤≥]/.test(String(v)) ? ' (a result such as "<5" goes in as text)' : ''}.`); return null; }
  return p.value ?? null;
}

// Units compared loosely: case, spaces, micro sign spellings (µ, μ, u, mc), "x10^9" vs "×10^9", "UI" for "IU", and
// spellings that are the same quantity exactly: pg/mL = ng/L, ng/mL = µg/L, ×10^3/µL = ×10^9/L, /mm³ = cells/µL = /µL.
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
const SAME = { 'pg/ml': 'ng/l', 'ng/ml': 'µg/l', '×10^3/µl': '×10^9/l', '/mm^3': '/µl', '/mm3': '/µl' };
// spellUnit: the same spelling, loosely; normUnit: the same quantity.
const spellUnit = (u) => String(u).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (d) => '^' + [...d].map((c) => SUP[c]).join('')).normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/μ/g, 'µ')
    .replace(/(^|\/)(u|mc)(?=g|mol|l|iu|kat)/g, '$1µ').replace(/^(x|\*)?10\^/, '×10^').replace(/^x10/, '×10').replace(/(^|m|µ|k)ui(?=\/)/, '$1iu').replace(/^(k|thou)\/µl$/, '×10^3/µl');
export const normUnit = (u) => { const n = spellUnit(u).replace(/^cells?(?=\/)/, ''); return Object.hasOwn(SAME, n) ? SAME[n] : n; };
const sig = (n) => Number(n.toPrecision(6));

// ---------- matching a typed name to a graph node ----------

const NODE = (v) => `${v} {id: elementId(${v}), name: ${v}.name, labels: labels(${v}), key: ${v}.id, unit: ${v}.unit, altUnit: ${v}.altUnit, altFactor: ${v}.altFactor, otherSex: ${v}.otherSex}`;
function matchTarget(conn, kind, row, errors) {
  const { targets, what } = KINDS[kind];
  const pattern = targets.join('|'); // constant labels, never user input
  const id = row.targetId;
  if (id !== undefined && id !== null && id !== '') {
    if (typeof id !== 'string' || !NODE_ID.test(id)) { errors.push(`Bad ${what} id.`); return {}; }
    const t = conn.query(`MATCH (n:${pattern}) WHERE elementId(n) = $id OR n.id = $id RETURN ${NODE('n')} AS t LIMIT 1`, { id }).rows[0]?.t;
    if (!t) errors.push(`That ${what} is not in the graph.`);
    return { target: t ?? null };
  }
  const name = str(row.name, 'name', 'Name', errors);
  if (!name) { if (kind !== 'finding') errors.push(`Choose a ${what}.`); return {}; }
  const hits = conn.query(`MATCH (n:${pattern}) WHERE toLower(n.name) = $x OR $x IN [a IN coalesce(n.aliases, []) | toLower(a)]
    RETURN ${NODE('n')} AS t ORDER BY n.name LIMIT 10`, { x: name.toLowerCase() }).rows.map((r) => r.t);
  if (hits.length === 1) return { target: hits[0] };
  if (hits.length > 1) { errors.push(`"${name}" matches ${hits.length} ${what}s: choose one.`); return { candidates: hits.map(brief) }; }
  // A sex-restricted seed item of the other sex: say so, rather than "not in the graph yet".
  const x = name.toLowerCase();
  const other = SEED.nodes.find((n) => n.sex && targets.includes(LABELS[n.id.split(':')[0]])
    && (n.name.toLowerCase() === x || (n.aliases ?? []).some((a) => a.toLowerCase() === x)));
  if (other) { errors.push(`${other.name} applies to ${other.sex} bodies only, so it is not in this graph.`); return { notInGraph: true, candidates: [] }; }
  errors.push(`"${name}" is not in the graph yet, so this row cannot be saved. Pick a suggestion, or leave it out.`);
  return { notInGraph: true, candidates: search(conn, name, 6, targets) };
}
const brief = (t) => t && clean({ id: t.id, name: t.name, labels: t.labels, unit: t.unit, altUnit: t.altUnit, otherSex: t.otherSex });

// ---------- one candidate row -> normalised row ----------

// The range that applies to a result and its status. A printed range (same unit as the value) wins; else the graph's
// band for the profile's sex and age on the result's date, when the unit is the marker's own; else none.
export function judge(conn, profile, markerEid, { value, date, unitKnown, rangeLow, rangeHigh }) {
  let range = null;
  if (rangeLow != null || rangeHigh != null) range = { low: rangeLow, high: rangeHigh, source: 'report' };
  else if (unitKnown && date && profile) {
    const r = markerRanges(conn, { eid: markerEid }, profile, date);
    // A band added by an AI lookup (grow.js) is still the graph's range; `ai` lets the page say so, with its sources.
    if (r.applicable) range = { low: r.applicable.low, high: r.applicable.high, source: 'graph', text: r.applicable.name, age: r.age,
      ...(isAiAdded(r.applicable) && { ai: true, withNewTest: !!r.applicable.withNewTest, sources: r.applicable.sources ?? [], sourceTitles: r.applicable.sourceTitles ?? [] }) };
  }
  const status = value == null || !range ? 'unknown' : range.low != null && value < range.low ? 'low' : range.high != null && value > range.high ? 'high' : 'normal';
  return { range, status, rangeSource: range?.source ?? 'none', rangeAi: range?.ai ? true : null };
}

// Input that cannot be a result of this test, refused like any other invalid input (no guessing about what was
// meant: the user checks the number and unit against the report): below zero, unless the normal range itself reaches
// zero or below (base excess).
export function impossible(v, { low }) {
  if (v < 0 && !(low != null && low <= 0)) return 'A negative value is not possible for this test.';
  return null; // zero is always accepted: it is simply Low when below the range
}

export function normalize(conn, profile, row, { documentId = null } = {}) {
  const errors = [], warnings = [];
  if (!isObj(row)) return { errors: ['Each row must be an object.'], warnings };
  const kind = row.kind;
  if (!own(KINDS, kind)) return { kind: null, errors: [`Unknown kind ${JSON.stringify(String(kind)).slice(0, 40)}: use result, taking, episode or finding.`], warnings };
  const out = { kind, include: row.include !== false };
  // Editing an existing record of the same kind.
  if (row.id !== undefined && row.id !== null && row.id !== '') {
    const old = typeof row.id === 'string' && NODE_ID.test(row.id)
      ? conn.query('MATCH (r:Record {id: $id}) OPTIONAL MATCH (r)-[:FROM]->(d:Document) RETURN labels(r) AS labels, d.id AS doc', { id: row.id }).rows[0] : null;
    if (!old || !old.labels.includes(KINDS[kind].label)) errors.push('The record being edited does not exist (or is another kind).');
    else { out.id = row.id; documentId ??= old.doc; }
  }
  // A row's own documentId wins, and an explicit null unlinks (an edit); otherwise the table's or the old one.
  const doc = Object.hasOwn(row, 'documentId') ? row.documentId : documentId;
  if (doc !== undefined && doc !== null && doc !== '') {
    if (typeof doc !== 'string' || !NODE_ID.test(doc) || !conn.query('MATCH (d:Document {id: $doc}) RETURN d.id AS id', { doc }).rows.length) errors.push('Unknown document.');
    else out.documentId = doc;
  }
  out.typedName = str(row.name, 'name', 'Name', []);
  const { target, candidates, notInGraph } = matchTarget(conn, kind, row, errors);
  out.target = brief(target); if (candidates) out.candidates = candidates; if (notInGraph) out.notInGraph = true;
  if (target?.otherSex) warnings.push(`${target.name} does not apply to your current sex; kept from earlier records.`);
  out.note = str(row.note, 'note', 'Note', errors);
  out.originalText = str(row.originalText, 'originalText', 'Original wording', errors);

  if (kind === 'result') {
    out.date = date(row.date, 'Date', profile, errors, true);
    // A number sent as text ("1 200", "12") is read as a number, so it is never saved without a status.
    const asText = looksNumeric(row.valueText) && (row.value === undefined || row.value === null || row.value === '');
    // A yes/no test: "negative" / "positive" (any case) are its 0 / 1, in its own unit.
    const word = isYesNo(target?.unit) && (row.value === undefined || row.value === null || row.value === '') ? yesNoValue(row.valueText) : undefined;
    if (word !== undefined && !row.unit) row = { ...row, unit: target.unit };
    const value = word ?? num(asText ? row.valueText : row.value, 'Value', errors);
    const valueText = asText || word !== undefined ? null : str(row.valueText, 'valueText', 'Result text', errors);
    if (row.value != null && row.value !== '' && valueText) errors.push('Give a number or a text result, not both.');
    if (value == null && !valueText && !errors.some((e) => e.startsWith('Value'))) errors.push('Value is missing.');
    let low = num(row.rangeLow, 'Range low', errors), high = num(row.rangeHigh, 'Range high', errors);
    if (low != null && high != null && !(low < high)) { errors.push('The printed range: low must be below high.'); low = high = null; }
    const unit = str(row.unit, 'unit', 'Unit', errors);
    // Unit: the marker's own, its alternative (converted), or unknown (kept as entered, no graph range).
    let factor = null, ambiguous = false, bun = false;
    if (target && unit) {
      const u = normUnit(unit);
      if (u === normUnit(target.unit)) factor = 1;
      else if (target.key === 'marker:urea' && u === 'mg/dl') {
        // US reports give BUN (blood urea nitrogen) in mg/dL; urea itself in mg/dL is a different number (÷ 6.006).
        if (/\bbun\b|urea\s*nitrogen/i.test(`${out.typedName ?? ''} ${out.originalText ?? ''}`)) {
          factor = target.altFactor; bun = true;
          warnings.push(`Read as BUN (blood urea nitrogen) in mg/dL and converted to urea in ${target.unit} (÷ ${target.altFactor}).`);
        } else {
          ambiguous = true;
          warnings.push(`mg/dL for urea is ambiguous: BUN (÷ 2.8) or urea itself (÷ 6.006)? If the report says BUN, set the unit to "${target.altUnit}". Kept as entered, no status from the graph.`);
        }
      } else if (target.altUnit && u === normUnit(target.altUnit)) factor = target.altFactor;
    }
    if (target && factor === null && !ambiguous) {
      warnings.push(unit ? `Unit "${unit}" is not one this app knows for ${target.name} (${target.unit}${target.altUnit ? ` or ${target.altUnit}` : ''}): kept as entered, no status from the graph's range.`
        : `No unit given: no status from the graph's range. ${target.name} is usually in ${target.unit}.`);
    }
    if (factor !== null && spellUnit(unit) !== spellUnit(target.unit)) { // shown as entered too ("8 ng/mL = 8 µg/L")
      out.originalValue = value; out.originalUnit = bun ? target.altUnit : unit;
      out.value = value == null ? null : sig(value / factor); out.unit = target.unit;
      if (low != null || high != null) { out.originalRangeLow = low; out.originalRangeHigh = high; }
      out.rangeLow = low == null ? null : sig(low / factor); out.rangeHigh = high == null ? null : sig(high / factor);
    } else Object.assign(out, { value, unit: factor ? target.unit : unit, rangeLow: low, rangeHigh: high });
    out.valueText = valueText;
    if (valueText) warnings.push('A text result (not a number): saved as written, with no status.');
    if (target) {
      const j = judge(conn, profile, target.id, { value: out.value, date: out.date, unitKnown: factor !== null, rangeLow: out.rangeLow, rangeHigh: out.rangeHigh });
      Object.assign(out, j);
      out.appliedLow = j.range?.low ?? null; out.appliedHigh = j.range?.high ?? null;
      const bad = j.range && out.value != null && impossible(out.value, j.range);
      if (bad) errors.push(`Value: ${bad} Check the number and the unit on the report.`);
      // No printed range and no band for this sex and age: the page offers a web lookup of the range (grow.js).
      if (out.date && !out.range && out.value != null && factor !== null) { warnings.push(`The graph has no range for your sex and age on ${out.date}: no status.`); out.noRange = true; }
    } else out.status = 'unknown';
  } else if (kind === 'taking' || kind === 'episode') {
    out.start = date(row.start, 'Start', profile, errors, true);
    out.end = date(row.end, 'End', profile, errors, false);
    if (out.start && out.end && out.end < out.start) { errors.push('End is before start.'); out.end = null; }
    if (kind === 'taking') out.dose = str(row.dose, 'dose', 'Dose', errors);
    else if (row.severity !== undefined && row.severity !== null && row.severity !== '') {
      if (!SEVERITIES.includes(row.severity)) errors.push('Severity must be mild, moderate or severe.'); else out.severity = row.severity;
    }
  } else {
    out.date = date(row.date, 'Date', profile, errors, true);
    out.text = str(row.text, 'text', 'Finding', errors);
    if (!out.text && !errors.some((e) => e.startsWith('Finding'))) errors.push('Write the finding as stated in the report.');
  }
  // Possible duplicate: the same thing on the same date already stored (the record being edited aside).
  const when = out.date ?? out.start;
  if (target && when && !errors.length) {
    out.duplicate = conn.query(`MATCH (r:${KINDS[kind].label})-[:OF]->(t) WHERE elementId(t) = $t AND coalesce(r.date, r.start) = date($d) AND r.id <> $self
      AND ($text IS NULL OR r.text = $text) AND ($dose IS NULL OR toLower(coalesce(r.dose, '')) = $dose) RETURN count(r) AS n`,
    { t: target.id, d: when, self: out.id ?? '', text: kind === 'finding' ? out.text : null, dose: kind === 'taking' ? (out.dose ?? '').toLowerCase() : null }).rows[0].n > 0;
  }
  out.title = recordName(out);
  return { ...out, errors, warnings };
}

const fmt = (n) => (n == null ? '' : String(shown(n)));
export function recordName(r) {
  const t = r.target?.name ?? r.typedName ?? '?';
  const span = `${r.start ?? '?'}${r.end ? ` to ${r.end}` : ' onwards'}`;
  switch (r.kind) {
    case 'result': return `${t} ${r.value != null ? (isYesNo(r.unit) && (r.value === 0 || r.value === 1) ? (r.value ? 'positive' : 'negative') : `${fmt(r.value)}${r.unit ? ' ' + r.unit : ''}`) : r.valueText ?? '?'} · ${r.date ?? '?'} · ${own(STATUS_WORDS, r.status) ? STATUS_WORDS[r.status] : 'No range'}`;
    case 'taking': return `${t}${r.dose ? ' ' + r.dose : ''} · ${span}`;
    case 'episode': return `${t}${r.severity ? ` (${r.severity})` : ''} · ${span}`;
    case 'finding': return `Finding${r.target ? ` (${r.target.name})` : ''}: ${r.text && r.text.length > 60 ? r.text.slice(0, 59) + '…' : r.text ?? ''} · ${r.date ?? '?'}`;
  }
  return '?';
}

// The same item on the same date twice in one table: the later row is flagged (not blocking, starts unticked).
// The same item on the same date in two ticked rows of one table: both are flagged (batchDuplicate) and the user
// chooses; unlike a duplicate of a stored record (duplicate), neither starts unticked.
// What else must match for two rows to be the same: a finding's words, a medicine's dose.
const sameIf = (r) => (r.kind === 'finding' ? `|${r.text ?? ''}` : r.kind === 'taking' ? `|${(r.dose ?? '').toLowerCase()}` : '');
function batchDuplicates(rows) {
  const groups = new Map();
  for (const r of rows) {
    // Two findings on one body part on one date are the same only with the same words.
    const key = r.include !== false && r.target && (r.date ?? r.start) && `${r.kind}|${r.target.id}|${r.date ?? r.start}${sameIf(r)}`; // unticked rows do not count
    if (key) groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const g of groups.values()) if (g.length > 1) for (const r of g) { r.batchDuplicate = true; r.warnings.push('Same item and date as another row in this table.'); }
  return rows;
}

function readRows(body) {
  if (!isObj(body) || !Array.isArray(body.rows)) fail('Send { rows: [...] }.');
  if (body.rows.length > MAX_ROWS) fail(`At most ${MAX_ROWS} rows at a time.`);
  if (body.documentId !== undefined && body.documentId !== null && (typeof body.documentId !== 'string' || !NODE_ID.test(body.documentId))) fail('Bad document id.');
  return body.rows;
}

// Preview: normalise every row, write nothing.
export function previewRecords(conn, body) {
  const rows = readRows(body);
  const profile = getProfile(conn);
  return { rows: batchDuplicates(rows.map((r) => normalize(conn, profile, r, { documentId: body.documentId ?? null }))) };
}

// Save the included rows. Everything is re-validated here from the loose input (a preview's output is never trusted);
// any row with an error saves nothing. One transaction. Returns { saved: [ids] } or { rows } with the errors.
export function saveRecords(conn, body) {
  const input = readRows(body).filter((r) => !isObj(r) || r.include !== false);
  if (!input.length) fail('No rows to save.');
  const profile = getProfile(conn);
  const rows = batchDuplicates(input.map((r) => normalize(conn, profile, r, { documentId: body.documentId ?? null })));
  if (rows.some((r) => r.errors.length)) return { rows };
  const ids = [];
  conn.begin();
  try {
    for (const r of rows) ids.push(writeRecord(conn, r));
    conn.commit();
  } catch (err) {
    conn.rollback();
    throw err;
  }
  return { saved: ids };
}

const RECORD_KEYS = { result: ['date', 'value', 'valueText', 'unit', 'originalValue', 'originalUnit', 'rangeLow', 'rangeHigh', 'originalRangeLow', 'originalRangeHigh', 'status', 'rangeSource', 'rangeAi', 'appliedLow', 'appliedHigh'],
  taking: ['start', 'end', 'dose'], episode: ['start', 'end', 'severity'], finding: ['date', 'text'] };
// A new record, or an edit in place: the node keeps its identity, id and createdAt (other nodes may link to it); only
// its properties change, and its OF / FROM links are replaced only when the target or document changed.
function writeRecord(conn, r) {
  const id = r.id ?? `rec:${randomUUID()}`;
  const fields = { name: r.title, note: r.note ?? null, originalText: r.originalText ?? null, ...Object.fromEntries(RECORD_KEYS[r.kind].map((k) => [k, r[k] ?? null])) };
  if (r.id) {
    conn.query(`MATCH (r:Record {id: $id}) SET r += $fields
      SET r.date = date(r.date), r.start = date(r.start), r.end = date(r.end), r.updatedAt = datetime()`, { id, fields });
  } else {
    conn.query(`CREATE (r:${KINDS[r.kind].label}:Record) SET r = $props
      SET r.date = date(r.date), r.start = date(r.start), r.end = date(r.end), r.createdAt = datetime()`, { props: clean({ id, source: 'user', ...fields }) });
  }
  const now = conn.query(`MATCH (r:Record {id: $id}) OPTIONAL MATCH (r)-[:OF]->(t) OPTIONAL MATCH (r)-[:FROM]->(d:Document)
    RETURN elementId(t) AS t, d.id AS doc`, { id }).rows[0];
  if ((now.t ?? null) !== (r.target?.id ?? null)) {
    conn.query('MATCH (r:Record {id: $id})-[o:OF]->() DELETE o', { id });
    if (r.target) conn.query("MATCH (r:Record {id: $id}), (t) WHERE elementId(t) = $t CREATE (r)-[:OF {source: 'user'}]->(t)", { id, t: r.target.id });
  }
  if ((now.doc ?? null) !== (r.documentId ?? null)) {
    conn.query('MATCH (r:Record {id: $id})-[f:FROM]->() DELETE f', { id });
    if (r.documentId) conn.query("MATCH (r:Record {id: $id}), (d:Document {id: $doc}) CREATE (r)-[:FROM {source: 'user'}]->(d)", { id, doc: r.documentId });
  }
  return id;
}

// ---------- reading ----------

const RECORD_ROW = `r {.*, id: r.id, eid: elementId(r), kind: [l IN labels(r) WHERE l <> 'Record'][0]} AS r,
  t {id: elementId(t), name: t.name, labels: labels(t), otherSex: t.otherSex, sex: t.sex, notInBody: t.notInBody, ai: CASE WHEN ${AI_ADDED('t')} THEN true END} AS target, d.id AS documentId`;
const recordOut = ({ r, target, documentId }) => ({ ...plain(r), kind: own(KIND_OF, r.kind) ? KIND_OF[r.kind] : r.kind, target: target && clean(target), documentId });

export function listRecords(conn) {
  const records = conn.query(`MATCH (r:Record) OPTIONAL MATCH (r)-[:OF]->(t) OPTIONAL MATCH (r)-[:FROM]->(d:Document)
    RETURN ${RECORD_ROW} ORDER BY coalesce(r.date, r.start) DESC, r.createdAt DESC`).rows.map(recordOut);
  return { records, documents: listDocuments(conn) };
}

function listDocuments(conn, where = 'true', params = {}) {
  return conn.query(`MATCH (d:Document) WHERE ${where}
    OPTIONAL MATCH (d)-[:SHOWS]->(s:Structure) WITH d, collect(s {id: elementId(s), .name}) AS shows
    OPTIONAL MATCH (d)-[:DESCRIBES]->(i:Document) WITH d, shows, collect(i.id) AS describes
    OPTIONAL MATCH (rep:Document)-[:DESCRIBES]->(d) WITH d, shows, describes, collect(rep.id) AS describedBy
    OPTIONAL MATCH (o:Observation)-[:OF_IMAGE]->(d) WITH d, shows, describes, describedBy, collect(o {.id, eid: elementId(o), .text, .model, createdAt: toString(o.createdAt)}) AS observations
    OPTIONAL MATCH (rec:Record)-[:FROM]->(d)
    RETURN d {.*, eid: elementId(d)} AS d, shows, describes, describedBy, observations, collect(rec.name) AS records ORDER BY d.date DESC`, params).rows
    .map(({ d, shows, describes, describedBy, observations, records }) => ({ ...plain(d), shows, describes: describes[0] ?? null, describedBy: describedBy[0] ?? null, observations, records }));
}

export function deleteRecord(conn, id) {
  if (typeof id !== 'string' || !NODE_ID.test(id)) fail('Bad record id.');
  const n = conn.query('MATCH (r:Record {id: $id}) DETACH DELETE r RETURN count(*) AS n', { id }).rows[0]?.n ?? 0;
  if (!n) fail('Unknown record.', 404);
}

// The state of the person on `date`: per marker the latest result on or before it, takings and episodes active on it,
// findings and documents dated on or before it, and what to tint in 3D (abnormal markers, active symptoms and
// conditions, findings), each with the meshes that show it.
export function stateAt(conn, d) {
  if (!isRealDate(d)) fail('Date must be YYYY-MM-DD.');
  const q = (cypher) => conn.query(cypher, { d }).rows.map(recordOut);
  const results = q(`MATCH (r:Result)-[:OF]->(t:Marker) WHERE r.date <= date($d)
    WITH t, r ORDER BY r.date DESC, r.createdAt DESC WITH t, collect(r)[0] AS r
    OPTIONAL MATCH (r)-[:FROM]->(d:Document) RETURN ${RECORD_ROW} ORDER BY t.name`);
  const active = (label) => q(`MATCH (r:${label}) WHERE r.start <= date($d) AND (r.end IS NULL OR r.end >= date($d))
    OPTIONAL MATCH (r)-[:OF]->(t) OPTIONAL MATCH (r)-[:FROM]->(d:Document) RETURN ${RECORD_ROW} ORDER BY r.start`);
  const takings = active('Taking'), episodes = active('Episode');
  const findings = q(`MATCH (r:Finding) WHERE r.date <= date($d) OPTIONAL MATCH (r)-[:OF]->(t) OPTIONAL MATCH (r)-[:FROM]->(d:Document)
    RETURN ${RECORD_ROW} ORDER BY r.date DESC`);
  const documents = listDocuments(conn, 'd.date <= date($d)', { d });
  const tint = [];
  const add = (r, reason) => {
    if (!r.target) return;
    const t = tint.find((x) => x.id === r.target.id);
    if (t) t.reasons.push(reason);
    else tint.push({ id: r.target.id, name: r.target.name, reasons: [reason], meshes: coveredMeshes(conn, r.target.id).map((m) => m.id) });
  };
  for (const r of results) if (r.status === 'low' || r.status === 'high') add(r, `${r.target.name} ${r.status}`);
  for (const r of episodes) add(r, r.target.name);
  for (const r of findings) add(r, `finding (${r.target?.name})`);
  // Every day something was recorded, oldest first: the stops of the timeline.
  const dates = conn.query('MATCH (r) WHERE r:Record OR r:Document RETURN DISTINCT toString(coalesce(r.date, r.start)) AS d ORDER BY d').rows.map((r) => r.d).filter(Boolean);
  return { date: d, first: dates[0] ?? null, dates, results, takings, episodes, findings, documents, tint };
}

// The latest result of one marker on or before a date, for the details pane.
export function latestResult(conn, markerEid, d) {
  const row = conn.query(`MATCH (r:Result)-[:OF]->(t:Marker) WHERE elementId(t) = $m AND r.date <= date($d)
    OPTIONAL MATCH (r)-[:FROM]->(d:Document)
    RETURN ${RECORD_ROW} ORDER BY r.date DESC, r.createdAt DESC LIMIT 1`, { m: markerEid, d }).rows[0];
  return row ? recordOut(row) : null;
}

// ---------- documents and files ----------

export const filesDir = (storePath) => path.join(path.dirname(path.resolve(storePath)), 'files');
const EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'text/plain': 'txt' };
const FILE_NAME = /^[0-9a-f]{64}\.(pdf|png|jpg|webp|txt)$/;

// The type from the content's first bytes, never from the declared type or name. Plain text: valid UTF-8, no NUL.
export function sniff(buf) {
  const head = (a, b) => buf.subarray(a, b).toString('latin1');
  if (head(0, 5) === '%PDF-') return 'application/pdf';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (head(0, 4) === 'RIFF' && head(8, 12) === 'WEBP') return 'image/webp';
  if (buf.length && !buf.includes(0)) { try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return 'text/plain'; } catch {} }
  return null;
}

// Create a Document (and its file, stored once under its content hash). For an X-ray image with pasted report text,
// the report becomes a second Document that DESCRIBES the image. Body (JSON): { kind, date, name, text, mime,
// file (base64), structureId, describesId }.
export function createDocument(conn, storePath, body) {
  if (!isObj(body)) fail('Expected a JSON object.');
  const errors = [];
  const profile = getProfile(conn);
  if (!own(DOC_KINDS, body.kind)) fail('Kind must be one of: ' + Object.keys(DOC_KINDS).join(', ') + '.');
  const d = date(body.date, 'Date', profile, errors, true);
  const originalName = str(body.name, 'originalName', 'File name', errors);
  const text = str(body.text, 'docText', 'Text', errors);
  let structure = null, describes = null;
  if (body.structureId) {
    if (typeof body.structureId !== 'string' || !NODE_ID.test(body.structureId)) errors.push('Bad body part id.');
    else if (!(structure = conn.query('MATCH (s:Structure) WHERE elementId(s) = $id RETURN elementId(s) AS id', { id: body.structureId }).rows[0]?.id)) errors.push('Unknown body part.');
  }
  if (body.describesId) {
    if (body.kind !== 'xray-report') errors.push('Only an X-ray report describes an image.');
    else if (typeof body.describesId !== 'string' || !(describes = conn.query("MATCH (i:Document {id: $id, kind: 'xray-image'}) RETURN i.id AS id", { id: body.describesId }).rows[0]?.id)) errors.push('Unknown X-ray image.');
  }
  let file = null;
  if (body.file !== undefined && body.file !== null && body.file !== '') {
    if (typeof body.file !== 'string' || body.file.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.file)) fail('The file must be base64.');
    const buf = Buffer.from(body.file, 'base64');
    if (buf.length > MAX_FILE) fail(`The file is larger than ${MAX_FILE_TEXT}.`, 413);
    const mime = sniff(buf);
    if (!mime) fail('Only PDF, JPEG, PNG, WebP and plain text files are accepted.', 415);
    // Any text/* declaration (CSV, Markdown…) is fine for plain text content; it is stored as text/plain.
    const declared = typeof body.mime === 'string' ? body.mime.split(';')[0].trim().toLowerCase() : body.mime;
    if (declared && declared !== mime && !(mime === 'text/plain' && /^text\/[\w.+-]+$/.test(declared))) fail(`The file's content is ${mime}, not ${String(body.mime).slice(0, 50)}.`, 415);
    if (body.kind === 'xray-image' && !mime.startsWith('image/')) fail('An X-ray image must be a JPEG, PNG or WebP image.', 415);
    file = { buf, mime, sha256: createHash('sha256').update(buf).digest('hex'), size: buf.length };
    file.path = `${file.sha256}.${EXT[mime]}`;
  }
  if (body.kind === 'xray-image' && !file) errors.push('Choose the X-ray image file.');
  if (!file && !text) errors.push('Choose a file or paste the text.');
  if (errors.length) fail(errors.join(' '));

  const dir = filesDir(storePath), target = file && path.join(dir, file.path);
  const wrote = file && !fs.existsSync(target);
  if (wrote) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const tmp = `${target}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, file.buf, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  }
  const ids = [];
  conn.begin();
  try {
    const make = (props) => {
      const id = `doc:${randomUUID()}`;
      conn.query("CREATE (d:Document) SET d = $props SET d.date = date($date), d.createdAt = datetime(), d.source = 'user'",
        { props: clean({ ...props, id, name: `${DOC_KINDS[props.kind]} · ${d}${props.originalName ? ' · ' + props.originalName : ''}` }), date: d });
      if (structure) conn.query("MATCH (d:Document {id: $id}), (s) WHERE elementId(s) = $s CREATE (d)-[:SHOWS {source: 'user'}]->(s)", { id, s: structure });
      ids.push(id);
      return id;
    };
    const fileProps = file ? { originalName, path: file.path, mime: file.mime, size: file.size, sha256: file.sha256 } : { originalName };
    if (body.kind === 'xray-image') {
      const image = make({ kind: 'xray-image', ...fileProps });
      if (text) conn.query("MATCH (r:Document {id: $r}), (i:Document {id: $i}) CREATE (r)-[:DESCRIBES {source: 'user'}]->(i)", { r: make({ kind: 'xray-report', text }), i: image });
    } else {
      const id = make({ kind: body.kind, ...fileProps, text });
      if (describes) conn.query("MATCH (r:Document {id: $r}), (i:Document {id: $i}) CREATE (r)-[:DESCRIBES {source: 'user'}]->(i)", { r: id, i: describes });
    }
    conn.commit();
  } catch (err) {
    conn.rollback();
    if (wrote) removeUnreferenced(conn, storePath, file.path);
    throw err;
  }
  return { documents: listDocuments(conn, 'd.id IN $ids', { ids }) };
}

// A file is deleted from disk only when neither the live store nor any kept backup (its .files.json sidecar) uses it,
// so a backup restored later still finds its files.
function removeUnreferenced(conn, storePath, file) {
  if (!FILE_NAME.test(file)) return false;
  if (conn.query('MATCH (d:Document {path: $p}) RETURN count(d) AS n', { p: file }).rows[0].n) return false;
  if (backups(storePath).some((b) => b.all || b.files.includes(file))) return false;
  fs.rmSync(path.join(filesDir(storePath), file), { force: true });
  return true;
}

// Delete a Document node (records that came from it stay, only the link goes); its file only when no other
// Document holds the same content.
export function deleteDocument(conn, storePath, id) {
  if (typeof id !== 'string' || !NODE_ID.test(id)) fail('Bad document id.');
  const doc = conn.query('MATCH (d:Document {id: $id}) RETURN d.path AS path', { id }).rows[0];
  if (!doc) fail('Unknown document.', 404);
  // AI observations of this image describe nothing once it is gone: they go with it.
  conn.query('MATCH (d:Document {id: $id}) OPTIONAL MATCH (o:Observation)-[:OF_IMAGE]->(d) DETACH DELETE o, d', { id });
  return { fileRemoved: doc.path ? removeUnreferenced(conn, storePath, doc.path) : false };
}

// The stored file of a Document, looked up by id. Returns { file, mime, name, size } or throws 404.
export function documentFile(conn, storePath, id) {
  if (typeof id !== 'string' || !NODE_ID.test(id)) fail('Bad document id.');
  const d = conn.query('MATCH (d:Document {id: $id}) RETURN d.path AS path, d.mime AS mime, d.originalName AS name', { id }).rows[0];
  if (!d?.path || !FILE_NAME.test(d.path) || !own(EXT, d.mime)) fail('This document has no file.', 404);
  return { file: path.join(filesDir(storePath), d.path), mime: d.mime, name: d.name || d.path };
}

// ---------- sending a document to the AI (feature 9) ----------

// What may be sent to Claude, checked before any request (no resizing here: an over-limit file is refused, with
// manual entry as the way on). Images: the API takes up to 10 MB base64 and 8000 x 8000 px; 5 MB keeps every
// platform's limit. PDFs: the API takes 600 pages and 32 MB per request; 100 pages / 20 MB keep one read affordable.
export const AI_LIMITS = { image: 5 * 1024 * 1024, imageText: '5 MB', pixels: 8000, pdf: 20 * 1024 * 1024, pdfText: '20 MB', pages: 100, text: 100_000 };
const tooBig = (what) => fail(`${what} That is over what Synome sends to the AI, so it was not sent. Type the values by hand instead ("Add rows from it").`, 413);

// Width and height from the file header (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X), or null.
export function imageSize(buf, mime) {
  try {
    if (mime === 'image/png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === 'image/webp') {
      const kind = buf.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
      if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (mime === 'image/jpeg') {
      for (let i = 2; i + 9 < buf.length;) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}

// Page objects in a PDF ("/Type /Page", not "/Pages"). ponytail: a byte scan, not a PDF parser; pages kept inside
// compressed object streams are not seen (null), and then the API's own limit applies (its refusal is mapped to the
// same plain message by the reader).
export function pdfPages(buf) {
  // Stream data (fonts, images, content) is skipped: its bytes can look like anything.
  const outside = buf.toString('latin1').replace(/\bstream\r?\n[\s\S]*?\bendstream\b/g, ' ');
  const n = (outside.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
  return n || null;
}

// A Document and its stored content as Claude API content blocks (PDF document, image, or plain-text document
// blocks: the content is always data, never instructions). Throws a plain 4xx when there is nothing to send or it
// is over a limit. `imagesOnly`: the chat's image tool (only image documents of this store, by id).
export function aiContent(conn, storePath, id, { imagesOnly = false } = {}) {
  if (typeof id !== 'string' || !NODE_ID.test(id)) fail('Bad document id.');
  const d = conn.query(`MATCH (d:Document {id: $id}) OPTIONAL MATCH (d)-[:SHOWS]->(s:Structure)
    RETURN d {.id, .kind, .name, .path, .mime, .text, .originalName, date: toString(d.date), chatConsent: d.aiChatConsentAt IS NOT NULL} AS d,
      collect(s {id: elementId(s), .name}) AS shows`, { id }).rows[0];
  if (!d) fail('Unknown document.', 404);
  const doc = { ...d.d, shows: d.shows };
  const blocks = [];
  const file = doc.path && FILE_NAME.test(doc.path) && own(EXT, doc.mime) ? path.join(filesDir(storePath), doc.path) : null;
  if (imagesOnly && !(file && doc.mime.startsWith('image/'))) fail('This document is not a stored image: only image documents can be looked at.', 415);
  if (file) {
    let buf;
    try { buf = fs.readFileSync(file); } catch { fail('The file is missing from the files folder.', 404); }
    if (doc.mime.startsWith('image/')) {
      if (buf.length > AI_LIMITS.image) tooBig(`The image is larger than ${AI_LIMITS.imageText}.`);
      const size = imageSize(buf, doc.mime);
      if (!size) fail('Could not read the size of this image. Type the values by hand instead.', 415);
      if (size.width > AI_LIMITS.pixels || size.height > AI_LIMITS.pixels) tooBig(`The image is ${size.width} x ${size.height} pixels (at most ${AI_LIMITS.pixels} on each side).`);
      blocks.push({ type: 'image', source: { type: 'base64', media_type: doc.mime, data: buf.toString('base64') } });
    } else if (doc.mime === 'application/pdf') {
      if (buf.length > AI_LIMITS.pdf) tooBig(`The PDF is larger than ${AI_LIMITS.pdfText}.`);
      const pages = pdfPages(buf);
      if (pages > AI_LIMITS.pages) tooBig(`The PDF has ${pages} pages (at most ${AI_LIMITS.pages}).`);
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } });
    } else {
      const text = buf.toString('utf8');
      if (text.length > AI_LIMITS.text) tooBig(`The text is longer than ${AI_LIMITS.text.toLocaleString('en')} characters.`);
      blocks.push({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: text }, title: 'The document (text file)' });
    }
  }
  if (!imagesOnly && doc.text) blocks.push({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: doc.text }, title: 'Text pasted with the document' });
  if (!blocks.length) fail('This document has no file or text to read.');
  return { doc, blocks };
}

// Consent is per document and per purpose: reading it for values (aiReadConsentAt, set by each reading request that
// carries consent) and showing it to the chat (aiChatConsentAt, set only here, from the chat's "Send this image").
export function giveConsent(conn, id, consent) {
  if (consent !== true) fail('Sending a document to the AI needs your explicit consent for that document.', 403);
  if (typeof id !== 'string' || !NODE_ID.test(id)) fail('Bad document id.');
  const n = conn.query('MATCH (d:Document {id: $id}) SET d.aiChatConsentAt = coalesce(d.aiChatConsentAt, datetime()) RETURN count(d) AS n', { id }).rows[0].n;
  if (!n) fail('Unknown document.', 404);
}

// ---------- profile change ----------

// What a change would do: records pointing at things that the new sex does not have, records dated before the new
// birth date, and how much personal data there is.
export function profileChangePlan(conn, profile) {
  const old = getProfile(conn);
  let missing = [];
  if (old.sex !== profile.sex) {
    const fmas = new Set(readAtlas(profile.sex).concepts.map((c) => c.id));
    missing = conn.query(`MATCH (x)-[r]->(s:Structure) WHERE x:Record OR x:Document RETURN DISTINCT x.name AS name, s.fma AS fma, s.name AS part`).rows
      .filter((r) => !fmas.has(r.fma)).map((r) => `${r.name} (${r.part}: not in the ${profile.sex} body)`);
  }
  const linked = conn.query("MATCH (r:Record)-[:OF]->(t) WHERE t.source = 'seed' AND t.sex IS NOT NULL AND t.sex <> $sex RETURN r.name AS name, t.name AS t, t.sex AS sex",
    { sex: profile.sex }).rows.map((r) => `${r.name} (${r.t} applies to ${r.sex} bodies only)`);
  const before = (label) => conn.query(`MATCH (r:${label}) WHERE coalesce(r.date, r.start) < date($b) RETURN r.name AS name`, { b: profile.birthDate }).rows.map((r) => r.name);
  const beforeBirthRecords = before('Record'), beforeBirthDocuments = before('Document');
  const count = (l) => conn.query(`MATCH (n:${l}) RETURN count(n) AS n`).rows[0].n;
  return { from: old, to: profile, records: count('Record'), documents: count('Document'), charts: count('Chart'), hypotheses: count('Hypothesis'), observations: count('Observation'), otherSex: [...linked, ...missing],
    beforeBirth: [...beforeBirthRecords, ...beforeBirthDocuments], beforeBirthRecords, beforeBirthDocuments };
}

// Everything that can refuse a profile change, checked before any backup or write. Throws with .status.
export function checkProfileChange(conn, profile, mode, confirm = null, { typed = false } = {}) {
  if (mode !== 'keep' && mode !== 'reset') fail('Mode must be "keep" or "reset".');
  if (typed && mode === 'reset' && confirm !== 'delete my records') fail('To reset, type "delete my records".');
  if (mode === 'keep') {
    const { beforeBirthRecords: r, beforeBirthDocuments: d, beforeBirth } = profileChangePlan(conn, profile);
    if (beforeBirth.length) {
      const parts = [r.length && `${r.length} record${r.length === 1 ? '' : 's'}`, d.length && `${d.length} document${d.length === 1 ? '' : 's'}`].filter(Boolean);
      fail(`${parts.join(' and ')} ${beforeBirth.length === 1 ? 'is' : 'are'} dated before the new birth date, e.g. ${beforeBirth[0]}. Correct them first, or reset.`, 409);
    }
  }
}

// Copy the store to "<store>.backup-<YYYYMMDD-HHMMSS-mmm>-<nn>.rl" next to it (fixed width, so names sort in time
// order), with a "<backup>.files.json" sidecar listing the document files it references; keep the newest 3. The app's
// handle stays open (Relate has no close): a checkpoint flushes it first, and nothing writes meanwhile (writes are
// synchronous on this thread). Files used only by a rotated-out backup are then deleted.
export function backupStore(db, conn, storePath) {
  db.checkpoint();
  const dir = path.dirname(path.resolve(storePath)), base = path.basename(storePath);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').replace('Z', '');
  let name, n = 0;
  do name = `${base}.backup-${stamp}-${String(n++).padStart(2, '0')}.rl`; while (fs.existsSync(path.join(dir, name)));
  const files = conn.query('MATCH (d:Document) WHERE d.path IS NOT NULL RETURN DISTINCT d.path AS p').rows.map((r) => r.p);
  // The sidecar first: a backup never exists without the list of files it needs (and one without a readable list
  // is treated as needing every file).
  fs.writeFileSync(path.join(dir, `${name}.files.json`), JSON.stringify({ files }), { mode: 0o600, flag: 'wx' });
  try {
    fs.copyFileSync(storePath, path.join(dir, name), fs.constants.COPYFILE_EXCL);
    fs.chmodSync(path.join(dir, name), 0o600);
  } catch (err) {
    fs.rmSync(path.join(dir, name), { force: true });
    fs.rmSync(path.join(dir, `${name}.files.json`), { force: true });
    throw err;
  }
  const all = backups(storePath);
  const dropped = all.slice(0, -3);
  for (const b of dropped) for (const f of [b.name, `${b.name}.files.json`]) fs.rmSync(path.join(dir, f), { force: true });
  const freed = dropped.some((b) => b.all) ? safeList(filesDir(storePath)) : dropped.flatMap((b) => b.files);
  for (const f of new Set(freed)) removeUnreferenced(conn, storePath, f);
  return name;
}

// The store's backups, oldest first, with the files each one references.
export function backups(storePath) {
  const dir = path.dirname(path.resolve(storePath)), base = path.basename(storePath);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((f) => f.startsWith(`${base}.backup-`) && f.endsWith('.rl')).sort().map((name) => {
    try {
      const files = JSON.parse(fs.readFileSync(path.join(dir, `${name}.files.json`), 'utf8')).files;
      if (Array.isArray(files) && files.every((f) => typeof f === 'string')) return { name, files, all: false };
    } catch {}
    return { name, files: [], all: true }; // no readable list: assume it needs every file
  });
}
const safeList = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

// Re-judge every result whose range came from the graph (or had none) for the current profile and the current seed
// (after a profile change or a seed refresh). No transaction.
export function recomputeStatuses(conn) {
  const profile = getProfile(conn);
  const rows = conn.query(`MATCH (r:Result)-[:OF]->(m:Marker) WHERE r.rangeSource <> 'report'
    RETURN r.id AS id, toString(r.date) AS date, r.value AS value, r.valueText AS valueText, r.unit AS unit,
           elementId(m) AS m, m.name AS marker, m.unit AS markerUnit, r.status AS status`).rows;
  let changed = 0;
  for (const r of rows) {
    const j = judge(conn, profile, r.m, { value: r.value, date: r.date, unitKnown: r.unit === r.markerUnit });
    if (j.status !== r.status) changed++;
    const name = recordName({ kind: 'result', target: { name: r.marker }, value: r.value, valueText: r.valueText, unit: r.unit, date: r.date, status: j.status });
    conn.query('MATCH (r:Result {id: $id}) SET r.status = $status, r.rangeSource = $src, r.rangeAi = $ai, r.name = $name, r.appliedLow = $lo, r.appliedHigh = $hi',
      { id: r.id, status: j.status, src: j.rangeSource, ai: j.rangeAi, name, lo: j.range?.low ?? null, hi: j.range?.high ?? null });
  }
  return { results: rows.length, changed };
}

// Change sex and/or birth date. mode 'keep' keeps records (refused if any would fall before the new birth date);
// 'reset' deletes records, documents, pinned charts and saved hypotheses (and the files, after the commit). Rebuilds the anatomy when the sex
// changes (personal links to body parts are re-attached by FMA id; a part the new body lacks is kept as a flagged
// Structure), reloads the body knowledge (other-sex seed nodes that records point at are kept, flagged), and
// re-judges results. One transaction: a failure leaves the store as it was.
// Same sex, same birth date, records kept: nothing to rebuild or back up.
export const isNoChange = (conn, profile, mode) => {
  const old = getProfile(conn);
  return mode === 'keep' && old.sex === profile.sex && old.birthDate === profile.birthDate;
};

// `dropAdded` (reset only): also delete the knowledge added by AI (grow.js); by default it is kept.
export function changeProfile(conn, storePath, profile, mode, atlas = null, { dropAdded = false } = {}) {
  const old = getProfile(conn);
  checkProfileChange(conn, profile, mode);
  if (isNoChange(conn, profile, mode)) return { profile: old, unchanged: true, recomputed: { results: 0, changed: 0 } };
  const sexChanged = old.sex !== profile.sex;
  if (sexChanged) atlas ??= readAtlas(profile.sex);
  let files = [], recomputed;
  conn.begin();
  try {
    if (mode === 'reset') {
      files = conn.query('MATCH (d:Document) WHERE d.path IS NOT NULL RETURN DISTINCT d.path AS p').rows.map((r) => r.p);
      conn.query('MATCH (n) WHERE n:Record OR n:Document OR n:Chart OR n:Hypothesis OR n:Observation DETACH DELETE n'); // reset: pinned charts, saved hypotheses and AI observations go too
      if (dropAdded) { conn.query(`MATCH ()-[r]->() WHERE ${AI_ADDED('r')} DELETE r`); conn.query(`MATCH (n) WHERE ${AI_ADDED('n')} DETACH DELETE n`); }
    }
    if (sexChanged) {
      const links = conn.query(`MATCH (x)-[r]-(s:Structure) WHERE NOT x:Structure AND NOT x:Mesh AND coalesce(x.source, '') <> 'seed'
        RETURN type(r) AS type, properties(r) AS props, startNode(r) = s AS fromPart, elementId(x) AS x, s.fma AS fma, s.name AS name`).rows;
      conn.query('MATCH (n) WHERE n:Structure OR n:Mesh DETACH DELETE n');
      buildAnatomy(conn, atlas);
      const have = new Set(conn.query('MATCH (s:Structure) WHERE s.fma IN $f RETURN s.fma AS fma', { f: links.map((l) => l.fma) }).rows.map((r) => r.fma));
      const missing = [...new Map(links.filter((l) => !have.has(l.fma)).map((l) => [l.fma, l.name])).entries()];
      conn.query('UNWIND $rows AS r CREATE (:Structure {fma: r[0], name: r[1], notInBody: true})', { rows: missing });
      for (const fromPart of [true, false]) {
        conn.query(`UNWIND $rows AS r MATCH (x) WHERE elementId(x) = r.x MATCH (s:Structure {fma: r.fma})
          CREATE ${fromPart ? '(s)-[y:$(r.type)]->(x)' : '(x)-[y:$(r.type)]->(s)'} SET y = r.props`, { rows: links.filter((l) => l.fromPart === fromPart) });
      }
    }
    conn.query('MATCH (p:Profile) SET p.sex = $sex, p.birthDate = date($birthDate)', profile);
    replaceKnowledge(conn, profile.sex);
    recomputed = recomputeStatuses(conn);
    conn.commit();
  } catch (err) {
    conn.rollback();
    throw err;
  }
  const removed = files.filter((f) => removeUnreferenced(conn, storePath, f)).length;
  return { profile: getProfile(conn), recomputed, files: { removed, keptForBackups: files.length - removed } };
}
