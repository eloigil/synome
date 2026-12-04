// "What if" and symptom trace-back: signed causal paths over the store (RAISES = +1, LOWERS = -1; a path's sign is
// the product of its links), checked against the person's own records as of a date. Each analysis is one Cypher
// statement (quantified path pattern, simple paths only); the page can open it in the query console.
// Wording rule (DESIGN section 6): nothing here may read as a diagnosis: no "you have", no probabilities.
import { AS_OF } from './store.js';
import { isRealDate, today } from './records.js';
import { STATUS_WORDS, PRESENCE_TYPES, CAUSAL_TYPES, stateWord, AI_ADDED, shown } from './public/shared.js';

export const HOPS = 3, MAX_HOPS = 5;
export const MAX_PATHS = 3000; // paths read per analysis (inside the engine); above it the result says it was capped
export const TIMEOUT_MS = 5000; // same limit as the console
// The record kinds read from the person's data. Only Results are evidence (counted, judged); Takings and Episodes are
// shown as context ("you recorded: …") and never counted. AI observations of images are never Records: they are added
// only when the person switches them on (options.observations), after the analysis, as context chips (withObservations).
export const EVIDENCE_KINDS = ['Result', 'Episode', 'Taking'];
export const OBSERVATION_RULE = 'An AI observation of an image is shown beside a cause or step on the path (not the item you started from) that is located in, or happens in, the body part it is about or a part containing it; one about the item you started from is shown once, above. It is shown, never counted: it is not one of your results, and not a diagnosis.';
export const HEADING = 'Possible explanations to discuss with a doctor';
export const NOTICE = 'AI-drafted, unverified biology. Not medical advice, not a diagnosis.';
export const ORDER = 'Order: causes with more of your abnormal results on the path (in the direction the path needs) come first; '
  + 'ties go to causes you recorded yourself (a medicine you take, a symptom or condition), then to causes with more of your other abnormal results that are direct effects of the cause ("also fits": one step from it, in the direction it would move them, not on the path; shown, never added to the count), '
  + 'then fewer steps, then fewer results pointing the other way, then fewer results in range, then by name. '
  + 'Below them: causes you recorded yourself with no results on the path, then causes whose results on the path are in range, then causes your results point against, then causes with no data from you. '
  + 'Recorded medicines, symptoms and conditions are shown, never counted.';
// A start with nothing downstream: a lab test is a measurement; anything else is an end point in the graph.
const endWords = (s) => `${s.type === 'Marker' ? `${s.name} is a measurement: nothing in the graph depends on it.` : `Nothing in the graph follows from ${lc(s.name)}.`} Use "Trace back" to see what could change it.`;

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const PRESENCE = new Set(PRESENCE_TYPES);

const SIMPLE = 'all(x IN nodes(p) WHERE single(y IN nodes(p) WHERE y = x))'; // no node twice on a path
const SIGN = "reduce(d = 1, r IN relationships(p) | d * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END)";
const STEPS = `ids: [n IN nodes(p) | elementId(n)], names: [n IN nodes(p) | n.name], types: [n IN nodes(p) | labels(n)[0]],
    links: [r IN relationships(p) | type(r)], hows: [r IN relationships(p) | r.how], loops: [r IN relationships(p) | r.loop],
    ais: [r IN relationships(p) | ${AI_ADDED('r')}], aiNodes: [n IN nodes(p) | ${AI_ADDED('n')}]`; // added by AI on demand (grow.js), not the seed
// The person's records about a node as of $asOf, of the kinds in $kinds: on the node itself or on a marker that
// MEASURES it; for a result only the latest of that marker; takings and episodes active on the date.
// `skip`: a list variable of nodes whose records are left out (in trace-back: what is being explained).
const RECORDS = (n, skip = null) => `COLLECT { MATCH (${n})<-[:MEASURES*0..1]-(x)<-[:OF]-(rec:Record)
      WHERE any(l IN labels(rec) WHERE l IN $kinds) AND ${AS_OF('rec')}${skip ? ` AND NOT x IN ${skip}` : ''}
        AND (NOT rec:Result OR NOT EXISTS { MATCH (x)<-[:OF]-(newer:Result) WHERE newer.date <= date($asOf)
          AND (newer.date > rec.date OR (newer.date = rec.date AND newer.createdAt > rec.createdAt)) })
      WITH x, rec ORDER BY x.name, rec.start
      RETURN rec {id: elementId(rec), kind: [l IN labels(rec) WHERE l <> 'Record'][0], of: x.name, .value, .valueText, .unit, .status,
        date: toString(coalesce(rec.date, rec.start)), end: toString(rec.end)} AS rec }`;
const START = `MATCH (s) WHERE s.id = $id OR elementId(s) = $id
WITH s, [s] + [(s)-[:MEASURES]->(m) | m] AS ends`; // a marker also stands for what it measures
const MIN_HOPS = (hops) => `reduce(m = ${hops}, x IN paths | CASE WHEN x.hops < m THEN x.hops ELSE m END)`;

export function whatIfCypher(hops) {
  return `${START}
UNWIND ends AS start
MATCH p = (start)-[:RAISES|LOWERS]->{1,${hops}}(t)
WHERE ${SIMPLE} AND NOT t IN ends
WITH p, t, $sign * ${SIGN} AS dir
LIMIT $maxPaths
WITH t, collect({dir: dir, hops: length(p), ${STEPS}}) AS paths
WITH t, paths, ${RECORDS('t')} AS records
RETURN elementId(t) AS id, t.name AS name, labels(t)[0] AS type,
  CASE WHEN all(x IN paths WHERE x.dir = 1) THEN 'up' WHEN all(x IN paths WHERE x.dir = -1) THEN 'down' ELSE 'mixed' END AS expected,
  ${MIN_HOPS(hops)} AS hops, size(paths) AS pathCount, records, paths
ORDER BY hops, name`;
}

// A path ends at one end node and passes through no other. What is being explained (the start node and the markers
// that measure it, e.g. the ferritin result itself) is never evidence on any path.
export function traceBackCypher(hops) {
  return `${START}
WITH s, ends, [s] + [(m:Marker)-[:MEASURES]->(s) | m] AS explained
UNWIND ends AS e
MATCH p = (c)-[:RAISES|LOWERS]->{1,${hops}}(e)
WHERE ${SIMPLE} AND none(n IN nodes(p)[0..-1] WHERE n IN ends)
WITH p, c, explained, $sign * ${SIGN} AS need
// Not having a condition, a symptom or a medicine is not a cause.
WHERE need = 1 OR NOT (c:Condition OR c:Symptom OR c:Medication)
LIMIT $maxPaths
WITH c, need, explained, collect({hops: length(p), ${STEPS},
    records: [n IN nodes(p) | ${RECORDS('n', 'explained')}]}) AS paths
// "Also fits": the person's latest abnormal results that are direct effects of the cause (one seed RAISES / LOWERS link
// from it, to a node a result measures), in the direction the cause would move them; not what is being explained.
WITH c, need, paths, COLLECT { MATCH (c)-[l:RAISES|LOWERS]->(m) WHERE NOT m IN explained AND NOT ${AI_ADDED('l')}
      MATCH (m)<-[:MEASURES*0..1]-(x)<-[:OF]-(rec:Result) WHERE NOT x IN explained AND rec.status IN ['high', 'low'] AND rec.date <= date($asOf)
        AND (rec.status = 'high') = (need * CASE type(l) WHEN 'RAISES' THEN 1 ELSE -1 END = 1)
        AND NOT EXISTS { MATCH (x)<-[:OF]-(newer:Result) WHERE newer.date <= date($asOf) AND (newer.date > rec.date OR (newer.date = rec.date AND newer.createdAt > rec.createdAt)) }
      RETURN DISTINCT rec {id: elementId(rec), kind: 'Result', of: x.name, .value, .valueText, .unit, .status, date: toString(rec.date)} AS rec } AS also
RETURN elementId(c) AS id, c.name AS name, labels(c)[0] AS type, need, ${MIN_HOPS(hops)} AS hops, size(paths) AS pathCount, paths, also
ORDER BY hops, name`;
}

// Parameters written into the query as Cypher literals, so the console can run it as shown. Values are validated
// ids, dates, integers and constant labels; strings are escaped anyway.
const literal = (v) => (typeof v === 'string' ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  : Array.isArray(v) ? `[${v.map(literal).join(', ')}]` : String(v));
export const inline = (cypher, params) => cypher.replace(/\$(\w+)/g, (m, k) => (Object.hasOwn(params, k) ? literal(params[k]) : m));

// ---------- words ----------

const lc = (s) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0].toLowerCase() + s.slice(1) : s); // "Iron" -> "iron", "TSH" stays
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ');
export { stateWord };
// A possible cause in words, never as a statement about the person: "low iron", "taking omeprazole", "coeliac disease"
// (the page puts "Could be linked to:" before it). Absent conditions and untaken medicines are never causes.
export const causeWords = (type, name, d) => (type === 'Medication' ? `${d > 0 ? 'taking' : 'not taking'} ${lc(name)}`
  : PRESENCE.has(type) ? lc(name) : `${d > 0 ? 'high' : 'low'} ${lc(name)}`);
// A change in words: "vitamin B12 down ↓", "more fatigue ↑".
const changeWords = (type, name, d) => (PRESENCE.has(type) ? `${d > 0 ? 'more' : 'less'} ${lc(name)} ${d > 0 ? '↑' : '↓'}`
  : `${lc(name)} ${d > 0 ? 'up ↑' : 'down ↓'}`);
const status = (s) => (Object.hasOwn(STATUS_WORDS, s) ? STATUS_WORDS[s] : STATUS_WORDS.unknown).toLowerCase();
// A result: "your ferritin: 10 µg/L on 2026-03-01, low". A taking or episode (context): "you recorded: taking omeprazole since …".
const recordWords = (r) => (r.kind === 'Result'
  ? `your ${lc(r.of)}: ${shown(r.value) ?? r.valueText ?? '?'}${r.unit ? ' ' + r.unit : ''} on ${r.date}, ${status(r.status)}`
  : `you recorded: ${r.kind === 'Taking' ? 'taking ' : ''}${lc(r.of)} since ${r.date}${r.end ? ` (until ${r.end})` : ''}`);

// One path as steps: each link with its sign and how, and the direction it gives the next node.
function steps(path, start) {
  let d = start;
  return path.links.map((link, i) => {
    d *= link === 'RAISES' ? 1 : -1;
    const ai = (k) => (path.aiNodes?.[k] ? { ai: true } : {});
    return { from: { id: path.ids[i], name: path.names[i], type: path.types[i], ...ai(i) }, to: { id: path.ids[i + 1], name: path.names[i + 1], type: path.types[i + 1], ...ai(i + 1) },
      sign: link === 'RAISES' ? 'raises' : 'lowers', how: path.hows[i], loop: path.loops[i] ?? null, effect: d > 0 ? 'up' : 'down', ...(path.ais?.[i] && { ai: true }) };
  });
}
const loopsOf = (ss) => [...new Set(ss.map((s) => s.loop).filter(Boolean))];

// ---------- running ----------

// The analyses run on their own connection (queryAsync keeps the server responsive), with the console's timeout,
// in a read transaction that is always rolled back.
async function run(conn, cypher, params, timeoutMs) {
  conn.setStatementTimeout(timeoutMs);
  conn.begin();
  const start = performance.now();
  try {
    const r = await conn.queryAsync(cypher, params);
    return { rows: r.rows, ms: Math.round(performance.now() - start) };
  } catch (err) {
    if (err.code === 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration' || err.code === 'Neo.ClientError.General.TransactionOutOfMemoryError') {
      fail(`Too many paths to follow within the time limit. Lower the step limit and try again.`, 422);
    }
    throw err;
  } finally {
    conn.rollback();
    conn.setStatementTimeout(TIMEOUT_MS);
  }
}

// Bounded work: the query at the full step limit first, unordered, so LIMIT stops the engine early. If the path cap is
// hit the answer is incomplete, so the limit drops a step at a time until every path fits: then each path shown is one of
// the shortest, and `completeTo` says up to how many steps the answer is complete.
async function runCapped(conn, q, timeoutMs) {
  let ms = 0;
  for (let h = q.hops; ; h--) {
    const r = await run(conn, q.cypher(h), q.params, timeoutMs);
    ms += r.ms;
    const pathCount = r.rows.reduce((n, x) => n + x.pathCount, 0);
    if (pathCount < q.params.maxPaths || h === 1) {
      return { rows: r.rows, ms, pathCount, cypher: q.shown(h), capped: h < q.hops || pathCount >= q.params.maxPaths, completeTo: pathCount < q.params.maxPaths ? h : 0 };
    }
  }
}

// Validated request: { id, dir: 'high'|'low', hops, date }. The node must exist; `hops` 1..MAX_HOPS.
export function readParams(query) {
  const id = query.get('id') ?? '';
  if (!/^[\w:.-]{1,100}$/.test(id)) fail('Bad node id.');
  const dir = query.get('dir') ?? 'high';
  if (dir !== 'high' && dir !== 'low') fail('dir must be "high" or "low".');
  const h = query.get('hops') ?? String(HOPS);
  if (!/^\d{1,2}$/.test(h) || Number(h) < 1 || Number(h) > MAX_HOPS) fail(`hops must be a whole number from 1 to ${MAX_HOPS}.`);
  const date = query.get('date') || today();
  if (!isRealDate(date)) fail('date must be YYYY-MM-DD.');
  return { id, dir, hops: Number(h), date };
}

// The start node: its kind, whether it takes part in the causal network (itself, or through what it measures), whether
// anything lies downstream, and the person's own records on it as of the date.
function startNode(conn, id, asOf, kinds) {
  const s = conn.query(`MATCH (s) WHERE elementId(s) = $id
    WITH s, [s] + [(s)-[:MEASURES]->(m) | m] AS ends
    RETURN elementId(s) AS eid, s.id AS key, s.name AS name, labels(s) AS labels,
      any(e IN ends WHERE EXISTS { (e)-[:RAISES|LOWERS]-() }) AS causal,
      any(e IN ends WHERE EXISTS { (e)-[:RAISES|LOWERS]->() }) AS downstream,
      [(s)-[:MEASURES]->(m) WHERE NOT (s)-[:RAISES|LOWERS]-() AND toLower(m.name) <> toLower(s.name) | m.name] AS via, ${RECORDS('s')} AS records`, { id, asOf, kinds }).rows[0];
  if (!s) fail('Unknown node id.', 404);
  s.type = s.labels.find((l) => CAUSAL_TYPES.includes(l));
  if (!s.type) fail(`What if and trace-back start from body knowledge (a marker, molecule, process, condition, symptom or medicine), not from a ${s.labels.join(', ') || 'node'}.`);
  return s;
}

// What the person recorded about the start node, and whether the question asks the opposite: "Your records as of …".
function recordedState(s, sign, date) {
  const rec = s.records.find((r) => r.kind !== 'Result') ?? s.records.find((r) => r.kind === 'Result' && r.of === s.name) ?? s.records[0];
  if (!rec) return null;
  const words = rec.kind === 'Result'
    ? `your latest ${lc(rec.of)} is ${rec.value ?? rec.valueText ?? '?'}${rec.unit ? ' ' + rec.unit : ''} (${rec.date}), ${status(rec.status)}`
    : rec.kind === 'Taking' ? `you take ${lc(s.name)} (since ${rec.date})` : `${lc(s.name)} recorded since ${rec.date}`;
  const d = rec.kind === 'Result' ? { high: 1, low: -1 }[rec.status] ?? 0 : 1;
  return { text: `Your records as of ${date}: ${words}.${d === -sign ? ' This is the opposite of what you recorded.' : ''}`, opposite: d === -sign };
}

function prepare(conn, kind, { id, dir, hops, date }, { kinds = EVIDENCE_KINDS, maxPaths = MAX_PATHS } = {}) {
  const s = startNode(conn, id, date, kinds);
  const sign = dir === 'high' ? 1 : -1;
  const params = { id: s.key ?? s.eid, sign, asOf: date, kinds, maxPaths };
  // The query for a step limit, and the same with its parameters written in (for the console).
  const cypher = (h) => (kind === 'whatif' ? whatIfCypher(h) : traceBackCypher(h));
  const shown = (h) => `${kind === 'whatif'
    ? `// What if ${oneLine(s.name)} ${PRESENCE.has(s.type) ? 'is' : 'were'} ${stateWord(s.type, sign)}: expected changes up to ${h} steps downstream, with your records as of ${date}.`
    : `// Trace back: what could lead to ${oneLine(s.name)} being ${stateWord(s.type, sign)}, up to ${h} steps upstream, with your records as of ${date} on each path.`}
// Sign of a path = ${sign} (the starting direction) × the product of its links (RAISES +1, LOWERS -1). Simple paths only.\n${inline(cypher(h), params)}`;
  return { s, sign, params, cypher, shown, hops };
}

// A marker that stands for what it measures: say so, unless the names are the same ("Haemoglobin" measures haemoglobin).
// The ferritin test also reads the iron stores: "Ferritin is read here as a measure of iron: following from iron."
const viaWords = (s, kind) => (s.via.length
  ? `${s.name} is read here as a measure of ${[...s.via].sort().map(lc).join(' and ')}: following ${kind === 'whatif' ? 'from' : 'back from'} ${[...s.via].sort().map(lc).join(' and ')} too.` : null);
const base = (s, sign, kind, { hops, date }) => ({
  start: { id: s.eid, name: s.name, type: s.type, state: stateWord(s.type, sign), via: viaWords(s, kind) }, hops, maxHops: MAX_HOPS, date, ms: 0,
});

// ---------- what if ----------

const OUTCOMES = ['matches', 'mixed', 'contradicts', 'in-range', 'no-data', 'not-checked'];
// One record against an expected direction.
// A recorded symptom or condition matches "up"; when the paths lower it, its presence is no contradiction (it can have
// many other causes), so it is "not checked".
function judgeRecord(r, expected) {
  if (r.kind !== 'Result') return expected === 'up' ? 'matches' : 'not-checked';
  if (r.status === 'normal') return 'in-range';
  if (r.status !== 'high' && r.status !== 'low') return 'no-data';
  if (expected === 'mixed') return 'mixed';
  return (expected === 'up') === (r.status === 'high') ? 'matches' : 'contradicts';
}

// Paths that disagree: name the step where each direction's shortest path parts from the other's.
// "Down via iron absorption; up only via peptic ulcer."
function mixedWords(sorted) {
  const up = sorted.filter((x) => x.dir > 0), down = sorted.filter((x) => x.dir < 0);
  const at = (a, b) => { let i = 1; while (i < a.ids.length - 1 && a.ids[i] === b.ids[i]) i++; return lc(a.names[i]); };
  const part = (word, list, other) => `${word} ${list.length === 1 ? 'only ' : ''}via ${at(list[0], other[0])}`;
  return `Paths disagree: ${part('down', down, up)}; ${part('up', up, down)}.`;
}

// AI observations (as of the date) per node: observations ABOUT a Structure that is, or lies WITHIN, a Structure the
// node is LOCATED_IN / OCCURS_IN. Read-only; changes no ranking.
function observationsFor(conn, ids, asOf) {
  if (!ids.length) return new Map();
  return new Map(conn.query(`UNWIND $ids AS id MATCH (n) WHERE elementId(n) = id
    MATCH (n)-[:LOCATED_IN|OCCURS_IN]->(:Structure)<-[:WITHIN*0..]-(s:Structure)<-[:ABOUT]-(o:Observation) WHERE o.date <= date($asOf)
    WITH id, o, collect(DISTINCT s.name)[0] AS part ORDER BY o.date DESC
    RETURN id, collect({id: o.id, eid: elementId(o), text: o.text, date: toString(o.date), part: part}) AS obs`, { ids: [...new Set(ids)], asOf }).rows.map((r) => [r.id, r.obs]));
}
// `ends`: the start node and what it stands for (a marker's measured nodes). They lie on every path, so their
// observations are shown once (out.observations.start), never on the rows.
function withObservations(conn, out, nodeIds, ends) {
  const skip = new Set(ends);
  const map = observationsFor(conn, [...out.rows.flatMap(nodeIds), ...ends], out.date);
  const uniq = (list) => [...new Map(list.map((o) => [o.id, o])).values()];
  for (const r of out.rows) r.observations = uniq(nodeIds(r).filter((id) => !skip.has(id)).flatMap((id) => map.get(id) ?? []));
  const start = uniq(ends.flatMap((id) => map.get(id) ?? []));
  out.observations = { included: true, rule: OBSERVATION_RULE, start, count: new Set([...start, ...out.rows.flatMap((r) => r.observations)].map((o) => o.id)).size };
  return out;
}
const endsOf = (conn, eid) => conn.query('MATCH (s) WHERE elementId(s) = $id RETURN [elementId(s)] + [(s)-[:MEASURES]->(m) | elementId(m)] AS ends', { id: eid }).rows[0]?.ends ?? [eid];

// options: { kinds, maxPaths, timeoutMs, observations } (defaults above; observations off).
export async function whatIf(conn, params, options = {}) {
  const q = prepare(conn, 'whatif', params, options);
  const { s, sign } = q;
  const rec = recordedState(s, sign, params.date);
  const out = { ...base(s, sign, 'whatif', params), cypher: q.shown(params.hops), recorded: rec?.text ?? null, opposite: rec?.opposite ?? false };
  if (!s.causal) return { ...out, rows: [], pathCount: 0, capped: false, summary: `${s.name} is not part of the graph's network of causes and effects, so there is nothing to follow.` };
  if (!s.downstream) return { ...out, rows: [], pathCount: 0, capped: false, summary: endWords(s) };
  const { rows, ...run1 } = await runCapped(conn, q, options.timeoutMs ?? TIMEOUT_MS);
  Object.assign(out, run1);
  out.rows = rows.map((r) => {
    // The shortest paths, up to 2 per direction (both directions when they disagree).
    const sorted = [...r.paths].sort((a, b) => a.hops - b.hops);
    const shownPaths = [1, -1].flatMap((d) => sorted.filter((x) => x.dir === d).slice(0, 2)).sort((a, b) => a.hops - b.hops)
      .map((x) => { const st = steps(x, sign); return { dir: x.dir > 0 ? 'up' : 'down', hops: x.hops, steps: st, loops: loopsOf(st), ai: st.some((t) => t.ai),
        text: [`${x.names[0]} ${stateWord(x.types[0], sign)}`, ...st.map((t) => changeWords(t.to.type, t.to.name, t.effect === 'up' ? 1 : -1))].join(' → ') }; });
    const evidence = r.type === 'Medication' ? [] : r.records.filter((x) => x.kind !== 'Taking').map((x) => ({ ...x, outcome: judgeRecord(x, r.expected) }));
    const has = (o) => evidence.some((x) => x.outcome === o);
    const outcome = r.type === 'Medication' ? 'not-checked'
      : has('matches') && has('contradicts') ? 'mixed' : OUTCOMES.find((o) => has(o)) ?? 'no-data';
    const note = r.type === 'Medication' ? 'Medicines are not checked against your records.'
      : outcome === 'not-checked' ? 'Recorded, but it can have other causes: not checked.' : r.expected === 'mixed' ? mixedWords(sorted) : null;
    return { id: r.id, name: r.name, type: r.type, expected: r.expected, hops: r.hops, pathCount: r.pathCount, outcome, evidence, note, ai: shownPaths.some((x) => x.ai),
      loops: [...new Set(shownPaths.flatMap((x) => x.loops))], paths: shownPaths };
  }).sort((a, b) => OUTCOMES.indexOf(a.outcome) - OUTCOMES.indexOf(b.outcome) || a.hops - b.hops || a.name.localeCompare(b.name));
  const n = (o) => out.rows.filter((r) => r.outcome === o).length;
  const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = [plural(n('matches'), 'matches your records', 'match your records')];
  if (n('mixed')) parts.push(`${n('mixed')} mixed`);
  parts.push(plural(n('contradicts'), 'contradicts', 'contradict'));
  if (n('in-range')) parts.push(`${n('in-range')} in range`);
  parts.push(`${n('no-data')} ${n('no-data') === 1 ? 'has' : 'have'} no data`);
  if (n('not-checked')) parts.push(`${n('not-checked')} not checked`);
  if (out.opposite) parts.splice(0, parts.length, `your records describe the other case (${lc(s.name)} ${stateWord(s.type, -sign)}), so they are shown, not compared`);
  out.summary = !out.rows.length ? `If ${lc(s.name)} were ${stateWord(s.type, sign)}: nothing changes downstream within ${params.hops} step${params.hops === 1 ? '' : 's'}.`
    : `If ${lc(s.name)} ${PRESENCE.has(s.type) ? 'is' : 'were'} ${stateWord(s.type, sign)}: ${plural(out.rows.length, 'expected change', 'expected changes')}, ${parts.join(', ')} (as of ${params.date}).`;
  return options.observations ? withObservations(conn, out, (r) => [r.id], endsOf(conn, s.eid)) : out;
}

// ---------- trace back ----------

// Evidence on one path: each node (records of what is being explained are already left out by the query), with the direction the path needs it to have. Only results are
// evidence: in that direction they support, the other way they point against, in range they are shown as such (each
// result counted once per path). Takings and episodes on the path are context: shown, never counted.
export function scorePath(path, need) {
  const st = steps(path, need);
  const support = new Set(), counter = new Set(), inRange = new Set(), context = new Map();
  const nodes = path.records.map((records, i) => {
    const req = i === 0 ? need : st[i - 1].effect === 'up' ? 1 : -1;
    const items = records.map((r) => {
      let verdict = 'context';
      if (r.kind === 'Result') verdict = r.status === 'normal' ? 'in-range' : r.status === 'high' || r.status === 'low' ? ((r.status === 'high') === (req > 0) ? 'supports' : 'against') : 'no-range';
      const text = recordWords(r);
      if (verdict === 'supports') support.add(r.id); else if (verdict === 'against') counter.add(r.id); else if (verdict === 'in-range') inRange.add(r.id);
      else if (verdict === 'context') context.set(r.id, text);
      return { ...r, verdict, text };
    });
    return { id: path.ids[i], name: path.names[i], type: path.types[i], needs: req > 0 ? 'up' : 'down', records: items };
  });
  // Plain-language chain with the person's results inline.
  const at = (i) => { const rs = nodes[i]?.records.filter((r) => r.kind === 'Result') ?? []; return rs.length ? ` (${rs.map((r) => r.text).join('; ')})` : ''; };
  const text = [causeWords(path.types[0], path.names[0], need) + at(0),
    ...st.map((t, i) => changeWords(t.to.type, t.to.name, t.effect === 'up' ? 1 : -1) + at(i + 1))].join(' → ');
  // Context on the cause itself (a medicine taken, a symptom or condition recorded) orders and groups; context further
  // along is only shown.
  const own = nodes[0].records.filter((r) => r.verdict === 'context').map((r) => r.text);
  return { hops: path.hops, steps: st, nodes, loops: loopsOf(st), ai: st.some((t) => t.ai), text, support: support.size, counter: counter.size, inRange: inRange.size, context: [...context.values()], own };
}
// Within a group, and to pick a cause's best path: more supporting results, then recorded context, then fewer steps, then
// fewer results against (then fewer in range). Exactly what ORDER says.
const byEvidence = (a, b) => b.support - a.support || (b.own.length > 0) - (a.own.length > 0) || a.hops - b.hops
  || a.counter - b.counter || a.inRange - b.inRange;
const GROUPS = ['supported', 'recorded', 'in-range', 'against', 'no-data'];
const groupOf = (p) => (p.support ? 'supported' : p.own.length ? 'recorded' : p.counter ? 'against' : p.inRange ? 'in-range' : 'no-data');

// options: { kinds, maxPaths, timeoutMs, observations } (defaults above; observations off).
export async function traceBack(conn, params, options = {}) {
  const q = prepare(conn, 'traceback', params, options);
  const { s, sign } = q;
  const out = { ...base(s, sign, 'traceback', params), cypher: q.shown(params.hops), heading: HEADING, notice: NOTICE, order: ORDER };
  const target = PRESENCE.has(s.type) ? lc(s.name) : causeWords(s.type, s.name, sign);
  if (!s.causal) return { ...out, rows: [], pathCount: 0, capped: false, summary: `${s.name} is not part of the graph's network of causes and effects, so there is nothing to trace back.` };
  const { rows, ...run1 } = await runCapped(conn, q, options.timeoutMs ?? TIMEOUT_MS);
  Object.assign(out, run1);
  out.rows = rows.map((r) => {
    const scored = r.paths.map((x) => scorePath(x, r.need)).sort(byEvidence);
    const best = scored[0];
    const onPath = new Set(best.nodes.flatMap((n) => n.records.map((x) => x.id)));
    const alsoFits = (r.also ?? []).filter((x) => !onPath.has(x.id)).map((x) => ({ ...x, text: recordWords(x) }));
    return { id: r.id, name: r.name, type: r.type, need: r.need > 0 ? 'up' : 'down', words: causeWords(r.type, r.name, r.need), group: groupOf(best),
      hops: best.hops, ai: best.ai, support: best.support, alsoFits, counter: best.counter, inRange: best.inRange, context: best.context, own: best.own, pathCount: r.pathCount, otherPaths: r.pathCount - 1, best };
  }).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || b.support - a.support || (b.own.length > 0) - (a.own.length > 0) || b.alsoFits.length - a.alsoFits.length || byEvidence(a, b) || a.name.localeCompare(b.name));
  const k = out.rows.filter((r) => r.group === 'supported').length;
  out.summary = !out.rows.length ? `The graph links nothing to ${target} within ${params.hops} step${params.hops === 1 ? '' : 's'}.`
    : `The graph links ${out.rows.length} possible cause${out.rows.length === 1 ? '' : 's'} to ${target} within ${params.hops} step${params.hops === 1 ? '' : 's'}; for ${k} of them, at least one of your abnormal results lies on the path (as of ${params.date}).`;
  return options.observations ? withObservations(conn, out, (r) => r.best.nodes.map((n) => n.id), endsOf(conn, s.eid)) : out;
}
