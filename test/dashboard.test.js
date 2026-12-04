// Dashboards: marker series with applied range bands, the life timeline, pinned charts (CRUD, validation, survival of
// seed refresh and profile change), the shared node-id resolver, and the pure chart helpers. Temp stores only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { openStore, buildStore, getNode, consoleQuery, resolveId } from '../store.js';
import { saveRecords, createDocument, changeProfile, recomputeStatuses, today } from '../records.js';
import { ensureKnowledge } from '../knowledge.js';
import { dashboard, bandSegments, createChart } from '../dashboard.js';
import { createServer } from '../server.js';
import { niceTicks, yDomain, bandNotes, placeNote, noteWidth, timeTicks, dayNum, isoDay, timeDomain, tickText, xScale, tickCount } from '../public/charts.js';
// No key and no network in tests, whatever the environment holds (the chat is tested with a fake client).
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-dash-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
function fresh(sex = 'male', birthDate = '1980-05-01') {
  const file = path.join(tmp, `s${++n}`, 'synome.rl');
  const db = openStore(file);
  const conn = db.connect();
  buildStore(conn, { sex, birthDate });
  return { file, db, conn };
}
const save = (conn, rows) => { const r = saveRecords(conn, { rows }); assert.ok(r.saved, JSON.stringify(r.rows?.map((x) => x.errors))); return r.saved; };

// A boy who grows up: born 2006-03-10. Haemoglobin at 10 (child band), at 13 with a printed range, at 18 (adult band).
const kid = fresh('male', '2006-03-10');
save(kid.conn, [
  { kind: 'result', name: 'Hb', value: 12.5, unit: 'g/dL', date: '2024-06-01' }, // converted to 125 g/L; low for a man
  { kind: 'result', name: 'Hb', value: 130, unit: 'g/L', date: '2016-05-01' },
  { kind: 'result', name: 'Hb', value: 112, unit: 'g/L', date: '2020-01-01', rangeLow: 110, rangeHigh: 150 },
  { kind: 'result', name: 'MCV', value: 78, unit: 'fL', date: '2016-05-01' }, // no band at 10; the adult band from 18
  { kind: 'result', name: 'eosinophils', value: 0.7, unit: '×10^9/L', date: '2025-01-01' }, // one-sided: up to 0.5
  { kind: 'result', name: 'ferritin', value: 20, unit: 'ng/mL', date: '2025-01-01' },
  { kind: 'result', name: 'ferritin', value: 20, unit: 'mmol/L', date: '2025-02-01' }, // unknown unit: counted, not plotted
  { kind: 'result', name: 'Helicobacter pylori stool antigen', valueText: 'positive', date: '2025-03-01' },
  { kind: 'result', name: 'Urine protein', valueText: 'trace', date: '2025-03-01' },
  { kind: 'taking', name: 'omeprazole', dose: '20 mg', start: '2025-01-01' },
  { kind: 'taking', name: 'omeprazole', start: '2023-01-01', end: '2023-06-01' },
  { kind: 'episode', name: 'fatigue', start: '2025-02-01', end: '2025-05-01', severity: 'mild' },
  { kind: 'finding', name: 'femur', date: '2025-04-01', text: 'Hairline fracture.' },
]);
createDocument(kid.conn, kid.file, { kind: 'lab-report', date: '2025-01-01', text: 'Ferritin 20 ng/mL' });
const mid = (a, b) => isoDay(Math.floor((dayNum(a) + dayNum(b)) / 2));

test('series: canonical units, date order, band steps from the ranges stored with each result, then the current range', () => {
  const d = dashboard(kid.conn);
  const hb = d.markers.find((m) => m.id === 'marker:haemoglobin');
  assert.equal(hb.unit, 'g/L');
  assert.equal(hb.kind, 'line');
  assert.deepEqual(hb.points.map((p) => [p.date, p.value, p.status, p.rangeSource]), [
    ['2016-05-01', 130, 'normal', 'graph'], ['2020-01-01', 112, 'normal', 'report'], ['2024-06-01', 125, 'low', 'graph']]);
  assert.equal(hb.points[2].originalUnit, 'g/dL');
  assert.deepEqual([hb.points[1].low, hb.points[1].high], [110, 150]);
  assert.deepEqual(hb.bands, [
    { from: '2016-05-01', to: mid('2016-05-01', '2020-01-01'), low: 115, high: 155, source: 'graph' }, // child band, as applied at 10
    { from: mid('2016-05-01', '2020-01-01'), to: mid('2020-01-01', '2024-06-01'), low: 110, high: 150, source: 'report' },
    { from: mid('2020-01-01', '2024-06-01'), to: '2024-06-01', low: 130, high: 170, source: 'graph' }, // adult band, as applied at 18
    { from: '2024-06-01', to: d.today, low: 130, high: 170, source: 'current' },
  ]);
  assert.equal(hb.rangeGaps, false);
  assert.equal(hb.latestStatus, 'low');
  const mcv = d.markers.find((m) => m.id === 'marker:mcv');
  assert.deepEqual(mcv.points.map((p) => [p.status, p.low, p.high]), [['unknown', null, null]]);
  // No range at 10; the current range for the age starts at the 18th birthday.
  assert.deepEqual(mcv.bands, [{ from: '2024-03-10', to: d.today, low: 80, high: 100, source: 'current' }]);
  const eos = d.markers.find((m) => m.id === 'marker:eosinophils');
  assert.deepEqual(eos.bands, [{ from: '2025-01-01', to: d.today, low: null, high: 0.5, source: 'current' }]);
  assert.equal(eos.points[0].status, 'high');
  const fer = d.markers.find((m) => m.id === 'marker:ferritin');
  assert.equal(fer.points.length, 1);
  assert.equal(fer.otherUnits, 1);
  assert.equal(fer.points[0].unit, 'µg/L');
});

test('qualitative and yes/no markers; markers without results are left out; panels from the seed', () => {
  const d = dashboard(kid.conn);
  const hp = d.markers.find((m) => m.id === 'marker:h-pylori-antigen');
  assert.equal(hp.kind, 'yesno');
  assert.deepEqual(hp.points.map((p) => p.value), [1]);
  assert.deepEqual(hp.bands, []);
  const up = d.markers.find((m) => m.name === 'Urine protein');
  assert.equal(up.kind, 'text');
  assert.deepEqual(up.texts.map((p) => p.valueText), ['trace']);
  assert.ok(!d.markers.some((m) => m.id === 'marker:tsh'));
  assert.equal(d.markers.find((m) => m.id === 'marker:haemoglobin').panel, 'Full blood count');
  assert.equal(d.markers.find((m) => m.id === 'marker:ferritin').panel, 'Iron studies');
});

test('bands follow the stored applied range (so band and status agree); a seed refresh re-judges graph-range results', () => {
  const s = fresh();
  save(s.conn, [{ kind: 'result', name: 'ferritin', value: 25, unit: 'µg/L', date: '2024-01-01' }, { kind: 'result', name: 'ferritin', value: 50, unit: 'µg/L', date: '2025-01-01' }]);
  // As if an older seed had judged the first result against 10–20.
  s.conn.query("MATCH (r:Result {date: date('2024-01-01')}) SET r.appliedLow = 10, r.appliedHigh = 20, r.status = 'high'");
  let fer = dashboard(s.conn).markers.find((m) => m.id === 'marker:ferritin');
  assert.deepEqual([fer.points[0].status, fer.bands[0].low, fer.bands[0].high, fer.bands[0].source], ['high', 10, 20, 'graph']);
  s.conn.query("MATCH (p:Profile) SET p.seedVersion = 'old'");
  assert.equal(ensureKnowledge(s.conn, recomputeStatuses), true);
  fer = dashboard(s.conn).markers.find((m) => m.id === 'marker:ferritin');
  assert.deepEqual([fer.points[0].status, fer.bands[0].low, fer.bands[0].high], ['low', 30, 400]);
  assert.match(s.conn.query("MATCH (r:Result {date: date('2024-01-01')}) RETURN r.name AS n").rows[0].n, / · Low$/);
});

test('an age-band change between two results steps on the birthday, not halfway', () => {
  // A man born 1975-07-15: ESR is "up to 15" until 50, "up to 20" from 50 (birthday 2025-07-15).
  const man = fresh('male', '1975-07-15');
  save(man.conn, [{ kind: 'result', name: 'ESR', value: 10, unit: 'mm/h', date: '2024-07-01' }, { kind: 'result', name: 'ESR', value: 12, unit: 'mm/h', date: '2025-12-01' }]);
  const esr = dashboard(man.conn).markers.find((m) => m.id === 'marker:esr');
  assert.deepEqual(esr.bands.slice(0, 2).map((b) => [b.from, b.to, b.high, b.source]), [['2024-07-01', '2025-07-15', 15, 'graph'], ['2025-07-15', '2025-12-01', 20, 'graph']]);
  // A girl born 2012-04-20: no haemoglobin band at 5, the child band from her 6th birthday.
  const girl = fresh('female', '2012-04-20');
  save(girl.conn, [{ kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '2017-05-01' }, { kind: 'result', name: 'Hb', value: 125, unit: 'g/L', date: '2019-01-01' }]);
  const hb = dashboard(girl.conn).markers.find((m) => m.id === 'marker:haemoglobin');
  assert.deepEqual(hb.bands[0], { from: '2018-04-20', to: '2019-01-01', low: 115, high: 155, source: 'graph' });
  // A printed range keeps the halfway rule.
  const p = [{ date: '2024-01-01', rangeSource: 'report', low: 1, high: 2 }, { date: '2024-12-31', rangeSource: 'graph', low: 3, high: 4 }];
  assert.equal(bandSegments(p, [], { sex: 'male', birthDate: '1975-07-15' }, '2024-12-31')[0].to, mid('2024-01-01', '2024-12-31'));
});

test('a result with no range between ranged ones is reported as a gap', () => {
  const s = fresh();
  save(s.conn, [{ kind: 'result', name: 'ferritin', value: 25, unit: 'µg/L', date: '2024-01-01' }, { kind: 'result', name: 'ferritin', value: 50, unit: 'µg/L', date: '2024-06-01' }]);
  s.conn.query("MATCH (r:Result {date: date('2024-01-01')}) SET r.rangeSource = 'none', r.appliedLow = null, r.appliedHigh = null, r.status = 'unknown'");
  assert.equal(dashboard(s.conn).markers[0].rangeGaps, true);
});

test('one result and no range at all: still a series; bands are empty without any range', () => {
  const profile = { sex: 'male', birthDate: '1980-05-01' };
  assert.deepEqual(bandSegments([{ date: '2025-01-01', rangeSource: 'none', low: null, high: null }], [], profile, '2025-06-01'), []);
  const one = bandSegments([{ date: '2025-06-01', rangeSource: 'graph', low: 1, high: 2 }], [{ sex: 'any', ageMin: 18, ageMax: null, low: 1, high: 2 }], profile, '2025-06-01');
  assert.deepEqual(one, [{ from: '2025-06-01', to: '2025-06-01', low: 1, high: 2, source: 'graph' }], 'a lone result on the last day keeps its band');
  assert.deepEqual(bandSegments([], [], profile, '2025-06-01'), []);
});

test('life timeline: open-ended and ended takings, episodes, findings and documents', () => {
  const d = dashboard(kid.conn);
  const [meds, eps, finds, docs] = d.life;
  assert.deepEqual(meds.rows.map((r) => [r.key, r.items.map((i) => [i.start, i.end])]), [['medication:omeprazole', [['2023-01-01', '2023-06-01'], ['2025-01-01', null]]]]);
  assert.match(meds.rows[0].items[1].label, /20 mg: 2025-01-01 to now \(ongoing\)/);
  assert.deepEqual(eps.rows.map((r) => [r.key, r.type, r.items[0].end]), [['symptom:fatigue', 'Symptom', '2025-05-01']]);
  assert.equal(finds.rows[0].items[0].tick, true);
  assert.match(finds.rows[0].items[0].label, /femur: Hairline fracture/);
  assert.equal(docs.rows[0].items.length, 1);
  assert.equal(d.first, '2016-05-01');
});

// ---------- HTTP ----------

function request(port, method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: withToken(port, headers) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const J = { 'Content-Type': 'application/json' };
const send = (port, method, url, obj) => request(port, method, url, { body: JSON.stringify(obj), headers: J });

// A server on a new store (one handle per store file), with a profile and these records.
async function serve(t, rows) {
  const server = createServer(path.join(tmp, `h${++n}`, 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal((await send(port, 'POST', '/api/profile', { sex: 'male', birthDate: '1980-05-01' })).status, 201);
  const saved = await send(port, 'POST', '/api/records', { rows });
  assert.equal(saved.status, 201);
  return { port, saved: saved.json.saved };
}

test('HTTP: dashboard is as-of independent; chart CRUD with validation, ordering, rename, unpin', async (t) => {
  const { port } = await serve(t, [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2025-03-01' }, { kind: 'taking', name: 'omeprazole', start: '2025-01-01' }]);
  const d1 = await request(port, 'GET', '/api/dashboard');
  assert.equal(d1.status, 200);
  assert.deepEqual((await request(port, 'GET', '/api/dashboard?asOf=2020-01-01')).json, d1.json);
  assert.deepEqual(d1.json.charts, []);

  const ok = { title: 'Iron', kind: 'markers', markers: ['marker:ferritin', 'marker:haemoglobin'], overlays: ['medication:omeprazole'], from: '2024-01-01' };
  const made = await send(port, 'POST', '/api/charts', ok);
  assert.equal(made.status, 201);
  assert.equal(made.json.chart.source, 'user');
  assert.equal(made.json.chart.position, 0);
  assert.deepEqual(JSON.parse(made.json.chart.spec), ok);

  const bad = [
    [{ ...ok, markers: [] }, /1 to 4/], [{ ...ok, markers: ['marker:a', 'marker:b', 'marker:c', 'marker:d', 'marker:e'] }, /1 to 4/],
    [{ ...ok, markers: ['marker:nope'] }, /Not a marker/], [{ ...ok, markers: ['medication:omeprazole'] }, /Not a marker/],
    [{ ...ok, markers: ['4:rl-id:n1'] }, /stable ids/], [{ ...ok, markers: ['marker:ferritin', 'marker:ferritin'] }, /twice/],
    [{ ...ok, overlays: ['marker:ferritin'] }, /Overlays must be/], [{ ...ok, title: '' }, /title/], [{ ...ok, title: 'x'.repeat(81) }, /longer than 80/],
    [{ ...ok, title: 'a\u0007b' }, /control/], [{ ...ok, title: 'abc\u202Edef' }, /direction/], [{ ...ok, title: 'a\u2066b' }, /direction/],
    [{ ...ok, title: 'a\u2028b' }, /invisible/], [{ ...ok, title: '\u200b\u200b' }, /invisible/], [{ ...ok, title: 'a\ufeffb' }, /invisible/],
    [{ ...ok, title: '\u3000 ' }, /title/], [{ ...ok, overlays: ['medication:omeprazole', 'symptom:fatigue', 'condition:coeliac-disease', 'medication:ferrous-sulfate'] }, /at most 3/], [{ ...ok, source: 'chat' }, /Unknown field "source"/], [{ ...ok, extra: 1 }, /Unknown field/],
    [{ ...ok, kind: 'bars' }, /kind/], [{ ...ok, from: '2024-02-30' }, /real date/], [{ ...ok, to: '2023-01-01' }, /ends before/],
    [[ok], /JSON object/], [{ ...ok, markers: 'marker:ferritin' }, /1 to 4/],
  ];
  for (const [body, re] of bad) {
    const r = await send(port, 'POST', '/api/charts', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, re);
    assert.ok(!/at \w+ \(/.test(r.text), 'no stack trace');
  }
  assert.equal((await send(port, 'POST', '/api/charts', { ...ok, title: 'x', pad: 'y'.repeat(5000) })).status, 413);
  assert.equal((await request(port, 'POST', '/api/charts', { body: JSON.stringify(ok), headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await send(port, 'PUT', '/api/charts', ok)).status, 405);
  assert.equal((await request(port, 'GET', '/api/charts', { headers: { Host: 'evil.example' } })).status, 403);

  // A hostile title is stored as plain text (the page only ever sets it with textContent).
  const hostile = '<img src=x onerror=alert(1)>';
  const b = (await send(port, 'POST', '/api/charts', { title: hostile, markers: ['marker:ferritin'] })).json.chart;
  const c = (await send(port, 'POST', '/api/charts', { title: 'Third', markers: ['marker:ferritin'] })).json.chart;
  assert.equal(b.title, hostile);
  const order = async () => (await request(port, 'GET', '/api/dashboard')).json.charts.map((x) => x.title);
  assert.deepEqual(await order(), ['Iron', hostile, 'Third']);
  assert.equal((await send(port, 'PATCH', `/api/charts/${encodeURIComponent(c.id)}`, { position: 0 })).status, 200);
  assert.deepEqual(await order(), ['Third', 'Iron', hostile]);
  assert.equal((await send(port, 'PATCH', `/api/charts/${encodeURIComponent(c.id)}`, { position: 99 })).status, 200);
  assert.deepEqual(await order(), ['Iron', hostile, 'Third']);
  const renamed = await send(port, 'PATCH', `/api/charts/${encodeURIComponent(made.json.chart.id)}`, { title: '  Iron and B12  ' });
  assert.equal(renamed.json.chart.title, 'Iron and B12');
  assert.equal(JSON.parse(renamed.json.chart.spec).title, 'Iron and B12');
  for (const [body, status] of [[{ position: -1 }, 400], [{ position: 1.5 }, 400], [{ title: '' }, 400], [{ source: 'chat' }, 400], [{}, 400]]) {
    assert.equal((await send(port, 'PATCH', `/api/charts/${encodeURIComponent(c.id)}`, body)).status, status, JSON.stringify(body));
  }
  assert.equal((await send(port, 'PATCH', '/api/charts/chart%3A00000000-0000-0000-0000-000000000000', { title: 'x' })).status, 404);
  assert.equal((await send(port, 'PATCH', '/api/charts/rec%3Ax', { title: 'x' })).status, 400);

  // Resolved data: the series, the overlay rows, nothing missing.
  const iron = (await request(port, 'GET', '/api/dashboard')).json.charts[0];
  assert.deepEqual(iron.series.map((x) => [x.id, x.points.length]), [['marker:ferritin', 1], ['marker:haemoglobin', 0]]);
  assert.deepEqual(iron.overlays.map((r) => [r.key, r.items.length]), [['medication:omeprazole', 1]]);
  assert.deepEqual(iron.missing, []);

  assert.equal((await request(port, 'DELETE', `/api/charts/${encodeURIComponent(b.id)}`)).status, 200);
  assert.equal((await request(port, 'DELETE', `/api/charts/${encodeURIComponent(b.id)}`)).status, 404);
  assert.deepEqual(await order(), ['Iron and B12', 'Third']);
});

test('charts: in the marker neighbourhood, source set only server-side, survive a seed refresh and a kept profile change, gone after reset; the console cannot write them', async () => {
  const s = fresh();
  const user = createChart(s.conn, { title: 'Ferritin', markers: ['marker:ferritin'], overlays: ['symptom:fatigue'] });
  const chat = createChart(s.conn, { title: 'From chat', markers: ['marker:ferritin'] }, 'chat');
  assert.equal(user.source, 'user');
  assert.equal(chat.source, 'chat');
  assert.throws(() => createChart(s.conn, { title: 'x', markers: ['marker:ferritin'] }, 'browser'));
  const shows = (conn) => conn.query("MATCH (c:Chart)-[:SHOWS]->(n) RETURN c.title AS c, n.id AS n ORDER BY c, n").rows;
  const before = shows(s.conn);
  assert.deepEqual(before, [{ c: 'Ferritin', n: 'marker:ferritin' }, { c: 'Ferritin', n: 'symptom:fatigue' }, { c: 'From chat', n: 'marker:ferritin' }]);
  const node = getNode(s.conn, resolveId(s.conn, 'marker:ferritin'));
  const g = node.groups.find((x) => x.type === 'SHOWS' && !x.out);
  assert.deepEqual(g.nodes.map((x) => x.name).sort(), ['Ferritin', 'From chat']);
  assert.ok(g.nodes[0].labels.includes('Chart'));

  await assert.rejects(consoleQuery(s.db.connect(), 'MATCH (c:Chart) DETACH DELETE c'), { code: 'Synome.ReadOnlyConsole' });
  await assert.rejects(consoleQuery(s.db.connect(), "CREATE (:Chart {title: 'x'})"), { code: 'Synome.ReadOnlyConsole' });

  s.conn.query("MATCH (p:Profile) SET p.seedVersion = 'old'");
  const old = resolveId(s.conn, 'marker:ferritin');
  assert.equal(ensureKnowledge(s.conn), true);
  assert.notEqual(resolveId(s.conn, 'marker:ferritin'), old, 'seed recreated');
  assert.deepEqual(shows(s.conn), before);

  changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1985-01-01' }, 'keep');
  assert.deepEqual(shows(s.conn), before);
  assert.equal(dashboard(s.conn).charts.length, 2);
  changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1985-01-01' }, 'reset');
  assert.equal(s.conn.query('MATCH (c:Chart) RETURN count(c) AS n').rows[0].n, 0);
});

test('a spec that points at something no longer there is shown as missing, not an error', () => {
  const s = fresh();
  createChart(s.conn, { title: 'Gone', markers: ['marker:ferritin'], overlays: ['medication:omeprazole'] });
  s.conn.query("MATCH (c:Chart) SET c.spec = $spec", { spec: JSON.stringify({ title: 'Gone', kind: 'markers', markers: ['marker:retired', 'marker:ferritin'], overlays: ['medication:retired'] }) });
  const [c] = dashboard(s.conn).charts;
  assert.deepEqual(c.missing, ['marker:retired', 'medication:retired']);
  assert.deepEqual(c.series.map((x) => x.id), ['marker:ferritin']);
  s.conn.query("MATCH (c:Chart) SET c.spec = 'not json'");
  assert.deepEqual(dashboard(s.conn).charts[0].series, []);
});

test('HTTP: node, meshes, what if and trace-back accept element ids and stable ids', async (t) => {
  const { port, saved: [rec] } = await serve(t, [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2025-03-01' }]);
  const eid = (await request(port, 'GET', '/api/search?q=ferritin&labels=Marker')).json.results.find((r) => r.key === 'marker:ferritin').id;
  assert.equal(resolveId(kid.conn, resolveId(kid.conn, 'marker:ferritin')), resolveId(kid.conn, 'marker:ferritin'));
  assert.equal(resolveId(kid.conn, 'marker:nope'), null);
  assert.equal(resolveId(kid.conn, "x' OR 1=1"), null);
  for (const id of [eid, 'marker:ferritin']) {
    const q = encodeURIComponent(id);
    const node = await request(port, 'GET', `/api/node?id=${q}`);
    assert.equal(node.status, 200);
    assert.equal(node.json.node.id, eid);
    assert.equal(node.json.latest.value, 9);
    assert.ok((await request(port, 'GET', `/api/meshes?id=${q}`)).json.meshes.length > 0);
    assert.equal((await request(port, 'GET', `/api/whatif?id=${q}&dir=low`)).status, 200);
  }
  const tb = await request(port, 'GET', '/api/traceback?id=symptom:fatigue');
  assert.equal(tb.status, 200);
  assert.equal(tb.json.start.name, 'Fatigue');
  assert.equal((await request(port, 'GET', `/api/node?id=${encodeURIComponent(rec)}`)).json.node.properties.id, rec);
  assert.ok((await request(port, 'GET', `/api/meshes?id=${encodeURIComponent(rec)}`)).json.meshes.length > 0, 'a record by its id shows where its marker is');
  for (const route of ['node', 'whatif', 'traceback']) assert.equal((await request(port, 'GET', `/api/${route}?id=marker:nope`)).status, 404, route);
  assert.equal((await request(port, 'GET', '/api/meshes?id=marker:nope')).status, 404);
  assert.equal((await request(port, 'GET', '/api/meshes?id=nolabel:x')).status, 404, 'an unknown prefix is never looked up');
  assert.equal((await request(port, 'GET', `/api/node?id=${encodeURIComponent("x' OR 1=1")}`)).status, 400);
});

test('value axis focuses on the data; band edges beyond it are named in words', () => {
  const ax = (values, bands) => { const y = yDomain(values, bands); return { ...y, notes: bandNotes(bands, y.lo, y.hi, 'u').map((n) => n.text) }; };
  // Ferritin 10–80 against 30–400: the axis is about the data, the low edge 30 is in view, 400 is named.
  let y = ax([10, 25, 80], [{ low: 30, high: 400 }]);
  assert.ok(y.lo <= 10 && y.hi >= 80 && y.hi < 150, `${y.lo}..${y.hi}`);
  assert.ok(y.lo <= 30 && y.hi >= 30, 'the low edge the values are compared with is visible');
  assert.deepEqual(y.notes, ['↑ normal range continues up to 400 u']);
  // Values all inside a wide band: both edges named.
  y = ax([100, 120], [{ low: 30, high: 400 }]);
  assert.ok(y.lo >= 60 && y.hi <= 160, `${y.lo}..${y.hi}`);
  assert.deepEqual(y.notes, ['↑ normal range continues up to 400 u', '↓ normal range continues down to 30 u']);
  // CRP 2–200 against "up to 5": the edge is near the data, shown; nothing to name.
  y = ax([2, 40, 200], [{ low: null, high: 5 }]);
  assert.ok(y.lo === 0 && y.hi >= 200 && y.hi <= 250);
  assert.deepEqual(y.notes, []);
  // Values far above a one-sided range: the band is off the axis and said to be below it.
  y = ax([180, 200], [{ low: null, high: 5 }]);
  assert.ok(y.lo > 5);
  assert.deepEqual(y.notes, ['↓ normal range is up to 5 u, below this axis']);
  // A single point near its band: the near edge is in view.
  y = ax([125], [{ low: 130, high: 170 }]);
  assert.ok(y.lo <= 125 && y.hi >= 170);
  // An outlier widens the axis to itself and the band; never a broken axis.
  y = ax([20, 25, 30, 900], [{ low: 30, high: 400 }]);
  assert.ok(y.lo === 0 && y.hi >= 900);
  assert.deepEqual(y.notes, []);
  // A two-sided range entirely off the axis names both edges.
  y = ax([20, 22], [{ low: 3.9, high: 5.5 }]);
  assert.deepEqual(y.notes, ['↓ normal range is 3.9–5.5 u, below this axis']);
  // Ticks come from the pure helper and are evenly spaced.
  const steps = y.ticks.slice(1).map((t, i) => Number((t - y.ticks[i]).toPrecision(6)));
  assert.equal(new Set(steps).size, 1);
});

test('band notes go to a corner with no data near it, else outside the plot', () => {
  const plot = { l: 50, r: 450, t: 22, b: 164 };
  const text = '↑ normal range continues up to 400 u';
  assert.equal(placeNote('top', text, plot, []).anchor, 'end');
  assert.equal(placeNote('top', text, plot, [[440, 30]]).anchor, 'start', 'a point in the top right: left corner');
  assert.equal(placeNote('top', text, plot, [[440, 30], [60, 28]]), null, 'both corners taken: outside');
  assert.equal(placeNote('bottom', text, plot, [[440, 30]]).anchor, 'end', 'a top point does not block the bottom');
  assert.ok(noteWidth(text) > text.length * 5);
});

test('one time scale for all panels and rows of a chart; enough date ticks on narrow charts', () => {
  const domain = [dayNum('2019-01-01'), dayNum('2026-12-02')];
  const x = xScale(domain, 500, 64);
  assert.equal(x(domain[0]), 64);
  assert.equal(x(domain[1]), 500 - 14);
  assert.equal(xScale(domain, 500, 64)(dayNum('2022-03-01')), x(dayNum('2022-03-01')), 'same window, width and left: same x');
  const ten = timeTicks(dayNum('2016-01-01'), dayNum('2026-12-02'), tickCount(370, 56));
  assert.ok(ten.length >= 4, `${ten.length} ticks over 10 years at 370 px`);
  const window = timeTicks(dayNum('2024-01-01'), dayNum('2026-06-01'), tickCount(500, 64));
  assert.ok(window.length >= 4 && window.some((t) => !/^\d{4}$/.test(t.label)), `half-years or quarters: ${window.map((t) => t.label)}`);
  // A 3.5-year window in a card at 1024 px (about 470 px wide) gets half-years.
  const half = timeTicks(dayNum('2022-01-01'), dayNum('2025-07-01'), tickCount(470, 48));
  assert.ok(half.some((t) => t.label === 'Jul'), `half-years: ${half.map((t) => t.label)}`);
  const src = fs.readFileSync(new URL('../public/charts.js', import.meta.url), 'utf8');
  assert.equal((src.match(/const X = xScale\(domain, W, M\.l\)/g) ?? []).length, 3, 'line, strip and row charts all use the shared scale');
  assert.match(src, /M = \{ l: opts\.left \?\? 12/, 'the strip honours the shared left margin');
});

test('chart helpers: ticks, value axis, date ticks, time window', () => {
  assert.deepEqual(niceTicks(0, 10, 5).ticks, [0, 2, 4, 6, 8, 10]);
  const y = yDomain([120, 125], [{ low: 130, high: 170 }]);
  assert.ok(y.lo <= 120 && y.hi >= 130, 'points and the near band edge inside');
  assert.ok(y.lo > 0, 'far from zero: not forced to zero');
  assert.ok(yDomain([0.2, 0.3], [{ low: null, high: 0.5 }]).lo <= 0.2);
  assert.equal(yDomain([2, 6], [{ low: 1, high: 8 }]).lo, 0, 'close to zero: starts at zero');
  assert.ok(yDomain([-3], [{ low: -2, high: 2 }]).lo < -3, 'negative values (base excess) stay inside');
  assert.deepEqual(yDomain([5, 5]).ticks.length > 1, true, 'a single value gets a usable axis');
  for (const [a, b] of [['2015-01-01', '2026-12-02'], ['2026-01-01', '2026-03-01'], ['2026-11-25', '2026-12-02'], ['2020-05-05', '2020-05-05']]) {
    const ticks = timeTicks(dayNum(a), dayNum(b), 6);
    assert.ok(ticks.length <= 7, `${a}..${b}: ${ticks.length}`);
    assert.ok(ticks.every((t) => t.day >= dayNum(a) && t.day <= dayNum(b) && t.label));
  }
  assert.deepEqual(timeTicks(dayNum('2015-01-01'), dayNum('2026-12-02'), 6).map((t) => t.label), ['2016', '2018', '2020', '2022', '2024', '2026']);
  const [d0, d1] = timeDomain(['2025-01-01'], '2025-01-01');
  assert.ok(d0 < dayNum('2025-01-01') && d1 > dayNum('2025-01-01'));
  assert.equal(tickText(0.30000000000000004), '0.3');
  assert.equal(tickText(25000), '25K');
  assert.equal(isoDay(dayNum('2024-02-29')), '2024-02-29');
  assert.equal(today().length, 10);
});
