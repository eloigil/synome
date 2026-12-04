// What if and symptom trace-back on a synthetic person (male digestive case), checked against the real seed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { openStore, buildStore, consoleQuery } from '../store.js';
import { saveRecords } from '../records.js';
import { SEED } from '../knowledge.js';
import { whatIf, traceBack, whatIfCypher, scorePath, HEADING, ORDER, MAX_HOPS } from '../explore.js';
import { loopNote } from '../public/shared.js';
import { createServer } from '../server.js';
// No key and no network in tests, whatever the environment holds (the chat is tested with a fake client).
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-explore-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
function fresh(sex, name) {
  const db = openStore(path.join(tmp, name, 'synome.rl'));
  const conn = db.connect();
  buildStore(conn, { sex, birthDate: '1980-05-01' });
  return { db, conn, console: db.connect() };
}
const eid = (conn, id) => conn.query('MATCH (n {id: $id}) RETURN elementId(n) AS e', { id }).rows[0].e;
const DATE = '2026-06-01';

// Low ferritin, B12, vitamin D and haemoglobin, fatigue, on omeprazole; plus a high magnesium (omeprazole should lower
// it: a contradiction), a gastrin in range, a high cortisol (counter-evidence for "low cortisol" causes of fatigue)
// and a serum iron in range.
const male = fresh('male', 'male');
const saved = saveRecords(male.conn, { rows: [
  ...[['Ferritin', 10, 'µg/L'], ['Vitamin B12', 100, 'pmol/L'], ['Vitamin D (25-hydroxy)', 25, 'nmol/L'], ['Haemoglobin', 110, 'g/L'],
    ['Magnesium', 1.3, 'mmol/L'], ['Gastrin (fasting)', 50, 'ng/L'], ['Cortisol (morning)', 800, 'nmol/L'], ['Serum iron', 20, 'µmol/L'],
  ].map(([name, value, unit]) => ({ kind: 'result', name, value, unit, date: '2026-03-01' })),
  { kind: 'episode', name: 'fatigue', start: '2026-02-01' },
  { kind: 'taking', name: 'omeprazole', start: '2025-06-01' },
] });
const W = (id, dir = 'high', hops = 3, date = DATE, options) => whatIf(male.conn, { id: eid(male.conn, id), dir, hops, date }, options);
const T = (id, dir = 'high', hops = 4, date = DATE, conn = male.conn) => traceBack(conn, { id: eid(conn, id), dir, hops, date });
const row = (r, name) => r.rows.find((x) => x.name === name);

test('fixture saved with the expected statuses', () => {
  assert.equal(saved.saved?.length, 10, JSON.stringify(saved.rows?.map((r) => r.errors)));
  const s = Object.fromEntries(male.conn.query('MATCH (r:Result)-[:OF]->(m) RETURN m.id AS m, r.status AS s').rows.map((r) => [r.m, r.s]));
  assert.deepEqual(s, { 'marker:ferritin': 'low', 'marker:vitamin-b12': 'low', 'marker:vitamin-d': 'low', 'marker:haemoglobin': 'low',
    'marker:magnesium': 'high', 'marker:gastrin': 'normal', 'marker:cortisol': 'high', 'marker:serum-iron': 'normal' });
});

test('what if omeprazole is taken: B12 and haemoglobin go down and match; contradiction, in range and no data apart', async () => {
  const w3 = await W('medication:omeprazole', 'high', 3);
  const b12 = row(w3, 'Vitamin B12');
  assert.equal(b12.expected, 'down');
  assert.equal(b12.outcome, 'matches');
  assert.deepEqual(b12.evidence.map((e) => [e.of, e.value, e.unit, e.date, e.status]), [['Vitamin B12', 100, 'pmol/L', '2026-03-01', 'low']]);
  assert.equal(b12.paths[0].text, 'Omeprazole taken → stomach acid secretion down ↓ → vitamin B12 absorption down ↓ → vitamin B12 down ↓');
  assert.deepEqual(b12.paths[0].steps.map((s) => [s.sign, s.effect]), [['lowers', 'down'], ['raises', 'down'], ['raises', 'down']]);
  assert.ok(b12.paths[0].steps.every((s) => s.how.length > 5));
  assert.equal(row(w3, 'Magnesium').outcome, 'contradicts');
  assert.equal(row(w3, 'Gastrin').outcome, 'in-range');
  assert.equal(row(w3, 'Gastrin').expected, 'up');
  // Iron is read by two tests: the ferritin test (low: matches) and serum iron (in range).
  assert.deepEqual(row(w3, 'Iron').evidence.map((e) => [e.of, e.outcome]).sort(), [['Ferritin', 'matches'], ['Serum iron', 'in-range']]);
  assert.equal(row(w3, 'Iron').outcome, 'matches');
  assert.equal(row(w3, 'Magnesium (hypomagnesaemia)')?.outcome ?? 'no-data', 'no-data');
  assert.ok(w3.rows.some((r) => r.outcome === 'no-data'));
  // Sorted: matches, mixed, contradicts, in range, no data (then by steps).
  const order = ['matches', 'mixed', 'contradicts', 'in-range', 'no-data', 'not-checked'];
  assert.deepEqual(w3.rows.map((r) => order.indexOf(r.outcome)), [...w3.rows.map((r) => order.indexOf(r.outcome))].sort((a, b) => a - b));
  assert.match(w3.summary, /^If omeprazole is taken: \d+ expected changes, 2 match your records, 1 contradicts, 1 in range, \d+ have no data \(as of 2026-06-01\)\.$/);
  // The person's own state of the start node, and when the question is its opposite.
  assert.equal(w3.recorded, 'Your records as of 2026-06-01: you take omeprazole (since 2025-06-01).');
  const not = await W('medication:omeprazole', 'low', 3);
  assert.match(not.recorded, /This is the opposite of what you recorded\.$/);
  assert.equal(not.opposite, true);
  assert.match(not.summary, /your records describe the other case \(omeprazole taken\), so they are shown, not compared/);
  assert.equal(w3.opposite, false);
  const fer = await W('marker:ferritin', 'high', 3);
  assert.equal(fer.recorded, 'Your records as of 2026-06-01: your latest ferritin is 10 µg/L (2026-03-01), low. This is the opposite of what you recorded.');
  assert.equal((await W('marker:ferritin', 'low', 3)).recorded, 'Your records as of 2026-06-01: your latest ferritin is 10 µg/L (2026-03-01), low.');
  assert.equal((await W('marker:ferritin', 'low', 3, '2026-01-01')).recorded, null, 'nothing recorded yet on that date');
  // Haemoglobin needs 4 steps; there paths disagree (less iron and B12 vs fewer bleeding ulcers): mixed, both shown.
  const w4 = await W('medication:omeprazole', 'high', 4);
  assert.equal(row(w4, 'Ferritin').outcome, 'matches');
  const hb = row(w4, 'Haemoglobin');
  assert.equal(hb.expected, 'mixed');
  assert.equal(hb.outcome, 'mixed');
  assert.deepEqual(new Set(hb.paths.map((p) => p.dir)), new Set(['up', 'down']));
  assert.equal(hb.note, 'Paths disagree: down only via iron absorption; up only via peptic ulcer.');
  assert.ok(hb.paths.some((p) => p.steps.map((s) => s.to.name).join() === 'Stomach acid secretion,Iron absorption,Iron,Haemoglobin'));
  assert.ok(hb.paths.some((p) => p.steps.map((s) => s.to.name).join() === 'Stomach acid secretion,Peptic ulcer,Gut bleeding,Haemoglobin'));
  assert.ok(!row(w3, 'Haemoglobin'), 'haemoglobin is 4 steps away');
});

test('simple paths only, and the shown Cypher runs in the read-only console with the same rows', async () => {
  for (const hops of [3, 5]) {
    const rows = male.conn.query(whatIfCypher(hops), { id: 'process:inflammation', sign: 1, asOf: DATE, kinds: ['Result'], maxPaths: 3000 }).rows;
    assert.ok(rows.length > 20);
    for (const r of rows) for (const p of r.paths) assert.equal(new Set(p.ids).size, p.ids.length, p.names.join(' > '));
  }
  const t = await T('symptom:fatigue', 'high', 5);
  for (const r of t.rows) assert.equal(new Set(r.best.nodes.map((n) => n.id)).size, r.best.nodes.length);
  for (const r of [await W('medication:omeprazole', 'high', 4), await T('symptom:fatigue', 'high', 3)]) {
    assert.match(r.cypher, /^\/\/ /);
    assert.ok(!r.cypher.includes('$'), 'parameters are inlined');
    const c = await consoleQuery(male.console, r.cypher);
    assert.equal(c.rowCount, r.rows.length);
    assert.equal(c.rows.reduce((n, row) => n + Number(row[c.columns.indexOf('pathCount')]), 0), r.pathCount);
  }
});

test('feedback loop note on a thyroid path; a marker that only measures starts from what it measures; low flips directions', async () => {
  const tsh = await W('marker:tsh', 'high', 2);
  assert.equal(tsh.start.via, null, 'same name as what it measures: nothing to explain');
  // The ferritin test is read as iron stores, said up front; its paths start from iron.
  const fer = await W('marker:ferritin', 'high', 2);
  assert.equal(fer.start.via, 'Ferritin is read here as a measure of iron: following from iron too.');
  assert.ok(fer.rows.length && fer.rows.every((r) => r.paths.every((p) => p.text.startsWith('Iron high → '))));
  assert.equal(loopNote(['thyroid feedback']), 'Part of the thyroid feedback loop: the body adjusts this, so a high or low value can be a reaction rather than a cause.');
  const t4 = row(tsh, 'Thyroxine');
  assert.equal(t4.expected, 'up');
  assert.deepEqual(t4.loops, ['thyroid feedback']);
  assert.equal(t4.paths[0].steps[0].loop, 'thyroid feedback');
  const high = await W('medication:omeprazole', 'high', 4), low = await W('medication:omeprazole', 'low', 4);
  assert.equal(low.start.state, 'not taken');
  assert.equal(high.rows.length, low.rows.length);
  const flip = { up: 'down', down: 'up', mixed: 'mixed' };
  for (const r of high.rows) assert.equal(row(low, r.name).expected, flip[r.expected], r.name);
  assert.equal(row(low, 'Vitamin B12').outcome, 'contradicts');
  assert.equal(row(low, 'Magnesium').outcome, 'matches');
});

test('trace back from fatigue: ranked by abnormal results on the path only; medicines and symptoms are context', async () => {
  const t = await T('symptom:fatigue', 'high', 4);
  assert.equal(t.heading, HEADING);
  assert.equal(HEADING, 'Possible explanations to discuss with a doctor');
  assert.equal(t.order, ORDER);
  // Low ferritin now reads the iron stores: "low iron" has two results on its path (ferritin, haemoglobin).
  const iron = t.rows.find((r) => r.words === 'low iron');
  assert.equal(iron.support, 2);
  assert.equal(iron.best.text, 'low iron (your ferritin: 10 µg/L on 2026-03-01, low; your serum iron: 20 µmol/L on 2026-03-01, in range) → haemoglobin down ↓ (your haemoglobin: 110 g/L on 2026-03-01, low) → more fatigue ↑');
  const b12 = t.rows.find((r) => r.words === 'low vitamin B12');
  assert.equal(b12.support, 2);
  // Only results count, each once per path; recorded medicines are context, never counted.
  for (const r of t.rows) {
    const ids = new Set(r.best.nodes.flatMap((n) => n.records.filter((x) => x.verdict === 'supports').map((x) => x.id)));
    assert.equal(r.support, ids.size);
    assert.ok(r.best.nodes.every((n) => n.records.every((x) => x.kind === 'Result' || x.verdict === 'context')));
  }
  // Omeprazole is 5 steps from fatigue (less acid, less iron or B12 absorbed, less haemoglobin).
  const t5 = await T('symptom:fatigue', 'high', 5);
  const ome = t5.rows.find((r) => r.words === 'taking omeprazole');
  assert.deepEqual(ome.context, ['you recorded: taking omeprazole since 2025-06-01']);
  assert.equal(ome.support, 2, 'the taking itself is not counted: its two results are iron (ferritin) or B12, and haemoglobin');
  // Exactly the stated order: group, then results, then recorded context, then "also fits" (direct effects of the cause
  // outside the path), then steps, then results against.
  const G = ['supported', 'recorded', 'in-range', 'against', 'no-data'];
  for (let k = 1; k < t.rows.length; k++) {
    const a = t.rows[k - 1], b = t.rows[k];
    const key = (r) => [G.indexOf(r.group), -r.support, r.own.length ? 0 : 1, -r.alsoFits.length, r.hops, r.counter, r.inRange];
    const [ka, kb] = [key(a), key(b)];
    const cmp = ka.findIndex((x, i) => x !== kb[i]);
    assert.ok(cmp === -1 || ka[cmp] < kb[cmp], `${a.words} before ${b.words}`);
  }
  // A tie on results is broken by recorded context: taking omeprazole comes before causes with the same count and no context.
  const peers = t5.rows.filter((r) => r.support === ome.support && !r.own.length);
  assert.ok(peers.length && peers.every((r) => t5.rows.indexOf(r) > t5.rows.indexOf(ome)));
  // Counter-evidence (high cortisol where the path needs it low) is shown and counted against.
  const cortisol = t.rows.find((r) => r.words === 'low cortisol');
  assert.ok(cortisol.counter >= 1, JSON.stringify(cortisol));
  assert.ok(cortisol.best.nodes[0].records.some((x) => x.verdict === 'against' && x.value === 800));
  // Groups: only-in-range results are not "against".
  for (const r of t.rows) {
    if (r.group === 'against') assert.ok(r.support === 0 && r.counter > 0 && !r.own.length);
    if (r.group === 'in-range') assert.ok(r.support === 0 && r.counter === 0 && r.inRange > 0);
  }
  // Before any result: nothing supported, only context.
  const before = await T('symptom:fatigue', 'high', 5, '2026-01-15');
  assert.equal(before.rows.filter((r) => r.group === 'supported').length, 0);
  assert.ok(before.rows.some((r) => r.group === 'recorded'));
  // Wording: possibilities, no diagnosis, no probabilities, never "<condition> present".
  const sentences = [t.summary, t.order, ...t.rows.map((r) => r.best.text), ...t.rows.map((r) => r.words)];
  for (const s of sentences) for (const banned of [/you have/i, /%/, /probab/i, /diagnos/i, /likely/i, /present/i]) assert.doesNotMatch(s, banned, s);
  assert.ok(t.rows.some((r) => r.words === 'coeliac disease' || r.words === 'malnutrition'));
});

test('trace back from a low marker, and the distinct count of one record on two nodes', async () => {
  const t = await T('marker:ferritin', 'low', 3);
  assert.equal(t.start.state, 'low');
  assert.ok(t.rows.some((r) => r.words === 'low iron absorption'), 'the ferritin test reads the iron stores: causes of low iron');
  assert.ok((await T('marker:ferritin', 'high', 3)).rows.some((r) => r.words === 'high inflammation'), 'a high ferritin can still be explained by inflammation');
  assert.ok(t.rows.every((r) => !(r.type === 'Medication' && r.need === 'down')), 'not taking a medicine is never a cause');
  // One record seen on two nodes of a path counts once.
  const rec = { id: 'r1', kind: 'Result', of: 'X', value: 1, unit: 'u', status: 'low', date: '2026-01-01' };
  const p = scorePath({ hops: 2, ids: ['a', 'b', 'c'], names: ['A', 'B', 'C'], types: ['Molecule', 'Molecule', 'Symptom'],
    links: ['RAISES', 'LOWERS'], hows: ['x', 'y'], loops: [null, null], records: [[rec], [rec]] }, -1);
  assert.deepEqual([p.support, p.counter], [1, 0], 'A low and B low are both needed; one record counts once');
  const q = scorePath({ hops: 2, ids: ['a', 'b', 'c'], names: ['A', 'B', 'C'], types: ['Molecule', 'Molecule', 'Symptom'],
    links: ['RAISES', 'LOWERS'], hows: ['x', 'y'], loops: [null, null], records: [[rec], [rec]] }, 1);
  assert.deepEqual([q.support, q.counter], [0, 1], 'A high and B high are needed; the low record points the other way, once');
});

test('female store: a female-only cause appears, male-only nodes never do', async () => {
  const female = fresh('female', 'female');
  const t = await T('symptom:fatigue', 'high', 5, DATE, female.conn);
  const names = new Set(t.rows.flatMap((r) => r.best.steps.flatMap((s) => [s.from.name, s.to.name])).concat(t.rows.map((r) => r.name)));
  assert.ok(names.has('Heavy periods'), [...names].join());
  const maleOnly = SEED.nodes.filter((n) => n.sex === 'male').map((n) => n.name);
  assert.deepEqual(maleOnly.filter((n) => names.has(n)), []);
  const w = await whatIf(female.conn, { id: eid(female.conn, 'condition:pregnancy'), dir: 'high', hops: 3, date: DATE });
  assert.ok(w.rows.length > 0);
  assert.ok(!w.rows.some((r) => maleOnly.includes(r.name)));
});

test('caps: a path limit says it was capped; a statement over the time limit asks for fewer steps', async () => {
  // Too many paths at 5 steps: the limit drops until every path fits, so the answer is complete up to that step.
  const capped = await W('process:inflammation', 'high', 5, DATE, { maxPaths: 40 });
  assert.equal(capped.capped, true);
  assert.ok(capped.completeTo >= 1 && capped.completeTo < 5 && capped.pathCount < 40);
  assert.ok(capped.rows.every((r) => r.hops <= capped.completeTo));
  assert.match(capped.cypher, new RegExp(`\\{1,${capped.completeTo}\\}`), 'Show Cypher is the query that was used');
  const full = await W('process:inflammation', 'high', capped.completeTo);
  assert.equal(full.pathCount, capped.pathCount);
  assert.equal((await W('process:inflammation', 'high', 3)).capped, false);
  await assert.rejects(traceBack(male.conn, { id: eid(male.conn, 'symptom:fatigue'), dir: 'high', hops: 5, date: DATE }, { timeoutMs: 1 }),
    { status: 422, message: /Lower the step limit/ });
  assert.equal((await W('medication:omeprazole')).rows.length > 0, true, 'the connection is usable afterwards');
});

test('edge states: not body knowledge (400), measurements and end points, a symptom lowered while recorded', async () => {
  const stomach = male.conn.query("MATCH (s:Structure {name: 'stomach'}) RETURN elementId(s) AS e").rows[0].e;
  const profile = male.conn.query('MATCH (p:Profile) RETURN elementId(p) AS e').rows[0].e;
  const record = male.conn.query('MATCH (r:Result) RETURN elementId(r) AS e LIMIT 1').rows[0].e;
  for (const id of [stomach, profile, record]) {
    await assert.rejects(whatIf(male.conn, { id, dir: 'high', hops: 3, date: DATE }), { status: 400, message: /start from body knowledge/ });
    await assert.rejects(traceBack(male.conn, { id, dir: 'high', hops: 3, date: DATE }), { status: 400 });
  }
  assert.equal((await W('marker:ck', 'high')).summary, 'Creatine kinase is a measurement: nothing in the graph depends on it. Use "Trace back" to see what could change it.');
  assert.match((await W('symptom:fatigue', 'high', 3)).summary, /^Nothing in the graph follows from fatigue\./);
  assert.ok((await T('marker:ck', 'high', 3)).rows.some((r) => r.words === 'bone fracture'));
  assert.ok((await T('marker:mcv', 'low', 3)).rows.some((r) => r.words === 'low iron'));
  // Cortisol high lowers inflammation and so fatigue; the recorded fatigue is not a contradiction of that.
  const c = await W('molecule:cortisol', 'high', 3);
  assert.equal(row(c, 'Fatigue').outcome, 'not-checked');
  assert.equal(row(c, 'Fatigue').note, 'Recorded, but it can have other causes: not checked.');
});

test('female trauma case: after a recorded fracture, high CK, ALP and CRP trace back to it first, with the context line', async () => {
  const f = fresh('female', 'trauma');
  const r = saveRecords(f.conn, { rows: [{ kind: 'episode', name: 'fracture', start: '2026-05-01' },
    ...[['Alkaline phosphatase', 250, 'U/L'], ['C-reactive protein', 40, 'mg/L'], ['Creatine kinase', 2000, 'U/L']].map(([name, value, unit]) => ({ kind: 'result', name, value, unit, date: '2026-05-03' }))] });
  assert.equal(r.saved?.length, 4);
  for (const m of ['marker:ck', 'marker:alp', 'marker:crp']) {
    const t = await T(m, 'high', 3, DATE, f.conn);
    assert.equal(t.rows[0].words, 'bone fracture', m);
    assert.deepEqual(t.rows[0].context, ['you recorded: bone fracture since 2026-05-01']);
    assert.equal(t.rows[0].group, 'recorded');
  }
});

test('trace back never counts what it explains; paths stop at the first end node', async () => {
  // Male demo: from a low ferritin, no ferritin result is evidence for its own causes.
  const t = await T('marker:ferritin', 'low', 4);
  assert.ok(t.rows.length > 5);
  assert.ok(t.rows.every((r) => r.best.nodes.every((n) => n.records.every((x) => x.of !== 'Ferritin'))));
  // Ferritin 600 (high), serum iron 6 (low), CRP 50 (high): inflammation explains the ferritin, with the CRP as support;
  // iron-overload causes are not supported by the ferritin itself, and the low serum iron points against them.
  const p = fresh('male', 'overload');
  assert.equal(saveRecords(p.conn, { rows: [['Ferritin', 600, 'µg/L'], ['Serum iron', 6, 'µmol/L'], ['C-reactive protein', 50, 'mg/L']]
    .map(([name, value, unit]) => ({ kind: 'result', name, value, unit, date: '2026-03-01' })) }).saved?.length, 3);
  const h = await T('marker:ferritin', 'high', 3, DATE, p.conn);
  const infl = h.rows.find((r) => r.words === 'high inflammation');
  assert.equal(infl.group, 'supported');
  assert.deepEqual(infl.best.nodes[0].records.map((x) => [x.of, x.verdict]), [['C-reactive protein', 'supports']]);
  const haemo = h.rows.find((r) => r.words === 'haemochromatosis');
  assert.equal(haemo.group, 'against');
  assert.ok(haemo.best.nodes.at(-1).records.some((x) => x.of === 'Serum iron' && x.verdict === 'against'));
  assert.ok(h.rows.every((r) => r.best.nodes.every((n) => n.records.every((x) => x.of !== 'Ferritin'))));
  // No path runs through another end node (iron and ferritin both stand for the ferritin test).
  const ends = new Set(['Iron', 'Ferritin']);
  assert.ok(h.rows.every((r) => r.best.nodes.slice(0, -1).every((n) => !ends.has(n.name))));
});

test('recorded context groups and orders only when the cause itself is recorded', async () => {
  const f = fresh('female', 'bonepain');
  saveRecords(f.conn, { rows: [{ kind: 'episode', name: 'fracture', start: '2026-05-01' }, { kind: 'episode', name: 'bone pain', start: '2026-05-01' }] });
  const t = await T('symptom:bone-pain', 'high', 3, DATE, f.conn);
  const frac = t.rows.find((r) => r.words === 'bone fracture');
  assert.equal(frac.group, 'recorded');
  assert.equal(t.rows[0], frac);
  const osteo = t.rows.find((r) => r.words === 'osteoporosis');
  assert.equal(osteo.group, 'no-data');
  assert.deepEqual(osteo.context, ['you recorded: bone fracture since 2026-05-01'], 'mid-path context is still shown');
  assert.deepEqual(osteo.own, []);
  assert.ok(!t.rows.some((r) => r.best.nodes.at(-1).records.length), 'the bone pain being explained is never evidence');
  assert.match(ORDER, /ties go to causes you recorded yourself/);
  // The rule line names every tie-break of the comparator, in its order (explore.js: support, recorded, also fits,
  // steps, against, in range, name).
  const words = ['abnormal results on the path', 'recorded yourself', 'also fits', 'fewer steps', 'fewer results pointing the other way', 'fewer results in range', 'by name'];
  const at = words.map((w) => ORDER.indexOf(w));
  assert.ok(at.every((i) => i >= 0), `missing: ${words.filter((w, i) => at[i] < 0).join(', ')}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in the comparator\'s order');
});

test('the 3D path event and the body listen on the same key', async () => {
  const sel = await import('../public/selection.js');
  let got = null;
  sel.selection.addEventListener('path', ({ detail }) => { got = detail; });
  sel.showPath(['FJ2564']);
  assert.deepEqual(got, { meshes: ['FJ2564'] });
  const body = fs.readFileSync(new URL('../public/body.js', import.meta.url), 'utf8');
  assert.match(body, /addEventListener\('path', \(\{ detail: \{ meshes \} \}\)/);
});

function request(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: withToken(port, headers) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, text }); });
    }).on('error', reject);
  });
}

test('HTTP: parameters validated, unknown node 404, results for good requests', async (t) => {
  const server = createServer(path.join(tmp, 'http', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal((await request(port, '/api/whatif?id=x')).status, 409, 'no profile yet');
  const made = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/profile', headers: { 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end(JSON.stringify({ sex: 'male', birthDate: '1980-05-01' }));
  });
  assert.equal(made, 201);
  const search = await request(port, '/api/search?q=omeprazole');
  const id = encodeURIComponent(search.json.results.find((r) => r.name === 'Omeprazole').id);
  const ok = await request(port, `/api/whatif?id=${id}&dir=high&hops=3&date=${DATE}`);
  assert.equal(ok.status, 200);
  assert.ok(ok.json.rows.length > 5 && ok.json.cypher && ok.json.date === DATE);
  const fat = encodeURIComponent((await request(port, '/api/search?q=fatigue')).json.results.find((r) => r.name === 'Fatigue').id);
  const tb = await request(port, `/api/traceback?id=${fat}`);
  assert.equal(tb.status, 200);
  assert.equal(tb.json.heading, HEADING);
  assert.equal(tb.json.hops, 3);
  for (const q of ['', 'id=', `id=${'a'.repeat(101)}`, "id=x'%20OR%201=1", `id=${id}&dir=up`, `id=${id}&hops=0`, `id=${id}&hops=${MAX_HOPS + 1}`,
    `id=${id}&hops=2.5`, `id=${id}&hops=abc`, `id=${id}&date=2026-02-30`, `id=${id}&date=today`]) {
    for (const route of ['whatif', 'traceback']) {
      const r = await request(port, `/api/${route}?${q}`);
      assert.equal(r.status, 400, `${route}?${q}`);
      assert.ok(r.json.error && !/at \w+ \(/.test(r.text), 'plain error, no stack');
    }
  }
  assert.equal((await request(port, '/api/whatif?id=4:rl-id:n999999999')).status, 404);
  const stomach = (await request(port, '/api/part/FJ2564')).json.structure.id;
  for (const route of ['whatif', 'traceback']) {
    const r = await request(port, `/api/${route}?id=${encodeURIComponent(stomach)}`);
    assert.equal(r.status, 400);
    assert.match(r.json.error, /^What if and trace-back start from body knowledge/);
  }
  assert.equal((await request(port, `/api/whatif?id=${id}`, { Host: 'evil.example' })).status, 403);
  const post = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/whatif' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end();
  });
  assert.equal(post, 405);
});
