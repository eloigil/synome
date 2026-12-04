// Personal records: confirmation (preview/save), units and status, validation, as-of state, documents and files,
// profile change with backup. Everything in temp dirs; no real health data.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { execFileSync } from 'node:child_process';
import { openStore, buildStore, getNode, consoleQuery, readAtlas } from '../store.js';
import { previewRecords, saveRecords, listRecords, deleteRecord, stateAt, createDocument, deleteDocument, changeProfile,
  profileChangePlan, backupStore, backups, filesDir, sniff, normUnit, today } from '../records.js';
import { parseNumber, statusText, valueWithUnit } from '../public/shared.js';
import { createServer } from '../server.js';
// No key and no network in tests, whatever the environment holds (the chat is tested with a fake client).
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-records-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
function fresh(sex = 'male', birthDate = '1980-05-01') {
  const file = path.join(tmp, `s${++n}`, 'synome.rl');
  const db = openStore(file);
  const conn = db.connect();
  buildStore(conn, { sex, birthDate });
  return { file, db, conn };
}
const one = (conn, q, p) => conn.query(q, p).rows[0]?.n;
const count = (conn) => one(conn, 'MATCH (n) RETURN count(n) AS n') + one(conn, 'MATCH ()-[r]->() RETURN count(r) AS n') * 1e6;
const preview1 = (conn, row) => previewRecords(conn, { rows: [row] }).rows[0];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

const male = fresh();

test('preview normalises every kind and writes nothing; save round-trips them', () => {
  const { conn } = male;
  const before = count(conn);
  const rows = [
    { kind: 'result', name: 'serum ferritin', value: '12', unit: 'ng/mL', date: '2026-03-01', note: 'fasting', originalText: 'Ferritine 12 ng/mL' },
    { kind: 'taking', name: 'omeprazole', dose: '20 mg', start: '2026-01-03' },
    { kind: 'episode', name: 'Fatigue', start: '2026-02-01', end: '2026-04-01', severity: 'moderate' },
    { kind: 'finding', name: 'femur', date: '2026-02-03', text: 'Hairline fracture of the femoral shaft.' },
  ];
  const out = previewRecords(conn, { rows }).rows;
  assert.equal(count(conn), before, 'preview wrote nothing');
  assert.deepEqual(out.map((r) => r.errors), [[], [], [], []]);
  assert.deepEqual(out.map((r) => r.target.name), ['Ferritin', 'Omeprazole', 'Fatigue', 'femur']);
  assert.equal(out[0].status, 'low');
  assert.equal(out[0].rangeSource, 'graph');
  assert.equal(out[0].unit, 'µg/L');
  assert.equal(out[0].originalUnit, 'ng/mL');
  assert.equal(out[0].title, 'Ferritin 12 µg/L · 2026-03-01 · Low');

  const { saved } = saveRecords(conn, { rows });
  assert.equal(saved.length, 4);
  const list = listRecords(conn).records;
  const res = list.find((r) => r.kind === 'result');
  assert.equal(res.source, 'user');
  assert.equal(res.date, '2026-03-01');
  assert.equal(res.value, 12);
  assert.equal(res.note, 'fasting');
  assert.equal(res.originalText, 'Ferritine 12 ng/mL');
  assert.equal(res.status, 'low');
  assert.match(res.id, /^rec:[0-9a-f-]{36}$/);
  assert.ok(res.createdAt);
  assert.equal(one(conn, "MATCH (r:Record:Result {id: $id})-[:OF {source: 'user'}]->(:Marker {id: 'marker:ferritin'}) RETURN count(r) AS n", { id: res.id }), 1);
  assert.equal(one(conn, "MATCH (r:Record:Taking {dose: '20 mg'})-[:OF]->(:Medication {id: 'medication:omeprazole'}) WHERE r.start = date('2026-01-03') AND r.end IS NULL RETURN count(r) AS n"), 1);
  assert.equal(one(conn, "MATCH (r:Record:Episode {severity: 'moderate'})-[:OF]->(:Symptom {id: 'symptom:fatigue'}) WHERE r.end = date('2026-04-01') RETURN count(r) AS n"), 1);
  assert.equal(one(conn, "MATCH (r:Record:Finding)-[:OF]->(:Structure {name: 'femur'}) RETURN count(r) AS n"), 1);
  // Records show in the marker's neighbourhood with a readable name.
  const fer = getNode(conn, res.target.id);
  assert.ok(fer.groups.find((g) => g.type === 'OF' && !g.out).nodes.some((x) => x.name === 'Ferritin 12 µg/L · 2026-03-01 · Low'));
});

test('units: alternative unit converted, urea vs BUN, unknown unit kept without status', () => {
  const { conn } = male;
  const bun = preview1(conn, { kind: 'result', name: 'BUN', value: 14, unit: 'mg/dL', date: '2026-03-01' });
  assert.equal(bun.target.name, 'Urea');
  assert.equal(bun.value, 5);
  assert.equal(bun.unit, 'mmol/L');
  assert.equal(bun.originalUnit, 'mg/dL BUN');
  assert.equal(bun.status, 'normal');
  const bun2 = preview1(conn, { kind: 'result', name: 'Urea', value: 14, unit: 'mg/dL BUN', date: '2026-03-01' });
  assert.equal(bun2.value, 5);
  const ambiguous = preview1(conn, { kind: 'result', name: 'urea', value: 30, unit: 'mg/dL', date: '2026-03-01' });
  assert.equal(ambiguous.value, 30);
  assert.equal(ambiguous.unit, 'mg/dL');
  assert.equal(ambiguous.status, 'unknown');
  assert.match(ambiguous.warnings.join(' '), /ambiguous/);
  const glucose = preview1(conn, { kind: 'result', name: 'glucose', value: '90', unit: 'mg/dl', date: '2026-03-01' });
  assert.equal(glucose.value, 4.99445);
  assert.equal(glucose.status, 'normal');
  const unknown = preview1(conn, { kind: 'result', name: 'ferritin', value: 12, unit: 'furlongs', date: '2026-03-01' });
  assert.equal(unknown.unit, 'furlongs');
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.rangeSource, 'none');
  assert.match(unknown.warnings[0], /not one this app knows/);
  assert.equal(preview1(conn, { kind: 'result', name: 'Vitamin B12', value: 200, unit: 'pmol/l', date: '2026-03-01' }).unit, 'pmol/L');
  assert.equal(normUnit('umol/L'), normUnit('µmol/L'));
  assert.equal(normUnit('μmol/L'), normUnit('µmol/L'));
  assert.equal(normUnit('mcg/L'), normUnit('µg/L'));
});

test('status: printed range wins, else the graph range on the result date (child band), else none', () => {
  const { conn } = male;
  const printed = preview1(conn, { kind: 'result', name: 'ferritin', value: 12, unit: 'µg/L', rangeLow: 10, rangeHigh: 100, date: '2026-03-01' });
  assert.equal(printed.status, 'normal');
  assert.equal(printed.rangeSource, 'report');
  // A printed range in the alternative unit is converted with the value.
  const printedAlt = preview1(conn, { kind: 'result', name: 'glucose', value: 120, unit: 'mg/dL', rangeLow: 70, rangeHigh: 99, date: '2026-03-01' });
  assert.equal(printedAlt.status, 'high');
  assert.equal(printedAlt.originalRangeHigh, 99);
  // Haemoglobin 110 g/L at age 9 (born 1980): child band 115–155 -> low; at 45: male band 130–170 -> low too, 120 is
  // normal for the child band at 120 but low for the adult one.
  const child = preview1(conn, { kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '1990-03-01' });
  assert.equal(child.status, 'normal');
  assert.match(child.range.text, /age 6 to under 12/);
  const adult = preview1(conn, { kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '2026-03-01' });
  assert.equal(adult.status, 'low');
  // Age 3: no haemoglobin band in the graph.
  const none = preview1(conn, { kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '1983-06-01' });
  assert.equal(none.status, 'unknown');
  assert.equal(none.rangeSource, 'none');
  // Text results have no status.
  const text = preview1(conn, { kind: 'result', name: 'ferritin', valueText: 'haemolysed sample', date: '2026-03-01' });
  assert.equal(text.status, 'unknown');
  assert.deepEqual(text.errors, []);
  // Zero is always accepted (Low when below the range); a negative value is refused where the range starts at 0 or above.
  const zero = preview1(conn, { kind: 'result', name: 'Hb', value: 0, unit: 'g/L', date: '2026-03-01' });
  assert.deepEqual(zero.errors, []);
  assert.equal(zero.status, 'low');
  assert.deepEqual(preview1(conn, { kind: 'result', name: 'base excess', value: -3, unit: 'mmol/L', date: '2026-03-01' }).errors, []);
});

test('validation: dates, numbers, sizes, names, ids, kinds; nothing saved when any row fails', () => {
  const { conn } = male;
  const errs = (row) => preview1(conn, row).errors.join(' | ');
  const r = { kind: 'result', name: 'ferritin', value: 12, unit: 'µg/L', date: '2026-03-01' };
  assert.match(errs({ ...r, date: '2026-02-30' }), /real date/);
  assert.match(errs({ ...r, date: '03/01/2026' }), /real date/);
  assert.match(errs({ ...r, date: '2999-01-01' }), /future/);
  assert.match(errs({ ...r, date: '1970-01-01' }), /before your birth date/);
  assert.match(errs({ ...r, date: undefined }), /Date is missing/);
  assert.match(errs({ kind: 'taking', name: 'omeprazole', start: '2026-03-01', end: '2026-02-01' }), /End is before start/);
  assert.match(errs({ ...r, value: 'twelve' }), /must be a number/);
  assert.match(errs({ ...r, value: 'Infinity' }), /must be a number/);
  assert.match(errs({ ...r, value: 1e12 }), /must be a number/);
  assert.match(errs({ ...r, value: { $gt: 1 } }), /must be a number/);
  assert.match(errs({ ...r, value: undefined }), /Value is missing/);
  assert.match(errs({ ...r, rangeLow: 50, rangeHigh: 10 }), /low must be below high/);
  assert.match(errs({ ...r, note: 'x'.repeat(2001) }), /Note is longer/);
  assert.match(errs({ ...r, name: 'x'.repeat(201) }), /Name is longer/);
  assert.match(errs({ ...r, name: 'flux capacitor' }), /not in the graph yet/);
  assert.match(errs({ ...r, name: undefined }), /Choose a marker/);
  assert.match(errs({ ...r, name: undefined, targetId: 'medication:omeprazole' }), /not in the graph/); // wrong label for a result
  assert.match(errs({ ...r, targetId: 'x) DETACH DELETE (n' }), /Bad marker/);
  assert.match(errs({ kind: 'episode', name: 'fatigue', start: '2026-01-01', severity: 'deadly' }), /Severity/);
  assert.match(errs({ kind: 'finding', date: '2026-01-01' }), /Write the finding/);
  assert.match(errs({ kind: 'nope' }), /Unknown kind/);
  assert.match(errs({ ...r, id: 'rec:does-not-exist' }), /does not exist/);
  assert.match(errs({ ...r, documentId: 'doc:nope' }), /Unknown document/);
  assert.match(previewRecords(conn, { rows: ['x'] }).rows[0].errors[0], /object/);
  assert.throws(() => previewRecords(conn, {}), { status: 400 });
  assert.throws(() => previewRecords(conn, { rows: Array(201).fill(r) }), { status: 400 });
  // A target found by stable id works; an ambiguous name lists candidates.
  assert.equal(preview1(conn, { ...r, name: undefined, targetId: 'marker:ferritin' }).target.name, 'Ferritin');
  const before = count(conn);
  const res = saveRecords(conn, { rows: [r, { ...r, date: '2999-01-01' }] });
  assert.equal(res.saved, undefined);
  assert.match(res.rows[1].errors[0], /future/);
  assert.equal(count(conn), before, 'one bad row: nothing saved');
});

test('save never trusts preview output: status, target and conversions are recomputed', () => {
  const { conn } = fresh();
  const p = preview1(conn, { kind: 'result', name: 'ferritin', value: 5, unit: 'µg/L', date: '2026-03-01' });
  // Tamper: claim normal, a different range source and a converted value; point the target at a medication.
  const tampered = { ...p, kind: 'result', name: 'ferritin', status: 'normal', rangeSource: 'report', title: 'fine', errors: [] };
  const { saved } = saveRecords(conn, { rows: [tampered] });
  const rec = listRecords(conn).records.find((r) => r.id === saved[0]);
  assert.equal(rec.status, 'low');
  assert.equal(rec.rangeSource, 'graph');
  assert.equal(rec.name, 'Ferritin 5 µg/L · 2026-03-01 · Low');
  const med = conn.query("MATCH (m:Medication {id: 'medication:omeprazole'}) RETURN elementId(m) AS id").rows[0].id;
  assert.match(saveRecords(conn, { rows: [{ ...tampered, targetId: med }] }).rows[0].errors[0], /not in the graph/);
  // Unticked rows are not saved; no rows at all is an error.
  assert.throws(() => saveRecords(conn, { rows: [{ ...tampered, include: false }] }), /No rows/);
});

test('duplicates are flagged; edit keeps id and createdAt; delete removes only the record', () => {
  const { conn } = fresh();
  const row = { kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' };
  const [id] = saveRecords(conn, { rows: [row] }).saved;
  assert.equal(preview1(conn, row).duplicate, true);
  assert.equal(preview1(conn, { ...row, date: '2026-03-02' }).duplicate, false);
  assert.equal(preview1(conn, { ...row, id }).duplicate, false, 'editing a record is not a duplicate of itself');
  const created = listRecords(conn).records[0].createdAt;
  const markers = one(conn, 'MATCH (m:Marker) RETURN count(m) AS n');
  assert.deepEqual(saveRecords(conn, { rows: [{ ...row, id, value: 50 }] }).saved, [id]);
  const edited = listRecords(conn).records;
  assert.equal(edited.length, 1);
  assert.equal(edited[0].value, 50);
  assert.equal(edited[0].status, 'normal');
  assert.equal(edited[0].createdAt, created);
  assert.ok(edited[0].updatedAt);
  // Editing as another kind is refused.
  assert.match(preview1(conn, { kind: 'taking', id, name: 'omeprazole', start: '2026-01-01' }).errors[0], /does not exist/);
  deleteRecord(conn, id);
  assert.equal(listRecords(conn).records.length, 0);
  assert.equal(one(conn, 'MATCH (m:Marker) RETURN count(m) AS n'), markers, 'the marker stays');
  assert.throws(() => deleteRecord(conn, id), { status: 404 });
});

test('as of a date: latest result per marker, active takings and episodes at their boundaries, graph filter, tint', () => {
  const { conn } = fresh();
  saveRecords(conn, { rows: [
    { kind: 'result', name: 'ferritin', value: 10, unit: 'µg/L', date: '2026-01-10' },
    { kind: 'result', name: 'ferritin', value: 60, unit: 'µg/L', date: '2026-03-10' },
    { kind: 'taking', name: 'omeprazole', start: '2026-02-01', end: '2026-02-28' },
    { kind: 'episode', name: 'abdominal pain', start: '2026-02-15' },
    { kind: 'finding', name: 'femur', date: '2026-02-20', text: 'Old healed fracture.' },
  ] });
  const at = (d) => stateAt(conn, d);
  assert.deepEqual(at('2026-01-09').results, []);
  assert.equal(at('2026-01-10').results[0].value, 10);
  assert.equal(at('2026-03-09').results[0].value, 10);
  assert.equal(at('2026-03-10').results[0].value, 60);
  assert.equal(at('2026-01-31').takings.length, 0);
  assert.equal(at('2026-02-01').takings.length, 1);
  assert.equal(at('2026-02-28').takings.length, 1);
  assert.equal(at('2026-03-01').takings.length, 0);
  assert.equal(at('2026-02-14').episodes.length, 0);
  assert.equal(at('2026-12-01').episodes.length, 1, 'no end: still active');
  assert.equal(at('2026-02-19').findings.length, 0);
  assert.equal(at('2026-02-20').findings.length, 1);
  assert.equal(at('2026-02-20').first, '2026-01-10');
  // Tint: low ferritin, the active symptom, the finding; none of them before the first record.
  assert.deepEqual(at('2026-01-01').tint, []);
  const tint = at('2026-02-20').tint;
  assert.deepEqual(tint.map((t) => t.reasons[0]).sort(), ['Abdominal pain', 'Ferritin low', 'finding (femur)']);
  assert.ok(tint.every((t) => t.meshes.length > 0));
  assert.ok(!at('2026-03-10').tint.some((t) => t.name === 'Ferritin'), 'back in range');
  // The graph pane's view of the marker as of a date.
  const fer = conn.query("MATCH (m:Marker {id: 'marker:ferritin'}) RETURN elementId(m) AS id").rows[0].id;
  const records = (d) => getNode(conn, fer, { asOf: d }).groups.find((g) => g.type === 'OF')?.total ?? 0;
  assert.equal(records('2026-01-01'), 0);
  assert.equal(records('2026-02-01'), 1);
  assert.equal(records('2026-12-01'), 2);
  assert.equal(records(null), 2);
  assert.throws(() => stateAt(conn, '2026-13-01'), { status: 400 });
});

test('sniffing by content, not by declared type', () => {
  assert.equal(sniff(PNG), 'image/png');
  assert.equal(sniff(Buffer.from('%PDF-1.4\n...')), 'application/pdf');
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(sniff(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(sniff(Buffer.from('Ferritin 12 µg/L\n')), 'text/plain');
  assert.equal(sniff(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03])), null); // an executable
  assert.equal(sniff(Buffer.from([0xc3, 0x28])), null); // invalid UTF-8
  assert.equal(sniff(Buffer.alloc(0)), null);
});

function request(port, method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: withToken(port, headers) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json; try { json = JSON.parse(buf.toString('utf8')); } catch {}
        resolve({ status: res.statusCode, buf, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const J = { 'Content-Type': 'application/json' };
const post = (port, url, obj, method = 'POST') => request(port, method, url, { body: JSON.stringify(obj), headers: J });

test('HTTP: records, documents and files', async (t) => {
  const file = path.join(tmp, 'http', 'synome.rl');
  const server = createServer(file);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal((await request(port, 'GET', '/api/records')).status, 409, 'no profile yet');
  assert.equal((await post(port, '/api/profile', { sex: 'male', birthDate: '1980-05-01' })).status, 201);

  // Records: JSON only, preview then save.
  assert.equal((await request(port, 'POST', '/api/records/preview', { body: '{"rows":[]}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await request(port, 'POST', '/api/records', { body: JSON.stringify({ rows: [{ kind: 'finding', date: '2026-01-01', text: 'x'.repeat(600_000) }] }), headers: J })).status, 413);
  const rows = [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2026-03-01' }];
  const p = await post(port, '/api/records/preview', { rows });
  assert.equal(p.json.rows[0].status, 'low');
  assert.equal((await request(port, 'GET', '/api/records')).json.records.length, 0);
  const bad = await post(port, '/api/records', { rows: [{ ...rows[0], date: '2999-01-01' }] });
  assert.equal(bad.status, 400);
  assert.match(bad.json.rows[0].errors[0], /future/);
  const saved = await post(port, '/api/records', { rows });
  assert.equal(saved.status, 201);
  const id = saved.json.saved[0];
  const state = (await request(port, 'GET', '/api/state?date=2026-03-01')).json;
  assert.equal(state.results[0].id, id);
  assert.equal((await request(port, 'GET', '/api/state?date=2026-02-30')).status, 400);
  const fer = state.results[0].target.id;
  const node = (await request(port, 'GET', `/api/node?id=${encodeURIComponent(fer)}&asOf=2026-03-01`)).json;
  assert.equal(node.latest.id, id);
  assert.equal((await request(port, 'GET', `/api/node?id=${encodeURIComponent(fer)}&asOf=2026-02-01`)).json.latest, null);
  assert.equal((await request(port, 'GET', `/api/node?id=${encodeURIComponent(fer)}&asOf=yesterday`)).status, 400);
  assert.equal((await request(port, 'GET', '/api/search?q=omep&labels=Medication')).json.results[0].name, 'Omeprazole');
  assert.equal((await request(port, 'GET', '/api/search?q=omep&labels=Marker')).json.results.length, 0);
  assert.equal((await request(port, 'GET', '/api/search?q=omep&labels=Record')).status, 400);
  // The 3D view of a record is the view of what it is about.
  assert.ok((await request(port, 'GET', `/api/meshes?id=${encodeURIComponent(state.results[0].eid)}`)).json.meshes.length > 0);
  assert.equal((await request(port, 'DELETE', `/api/records/${encodeURIComponent(id)}`)).status, 200);
  assert.equal((await request(port, 'DELETE', `/api/records/${encodeURIComponent(id)}`)).status, 404);
  assert.equal((await request(port, 'DELETE', '/api/records/%E0%A4%A')).status, 400);
  assert.equal((await request(port, 'GET', `/api/records/${encodeURIComponent(id)}`)).status, 405);
  // Writes from other sites: DELETE needs a preflight, JSON posts need application/json; a foreign Host is refused.
  assert.equal((await request(port, 'GET', '/api/records', { headers: { Host: 'evil.example' } })).status, 403);

  // Documents and files.
  const femur = (await request(port, 'GET', '/api/search?q=femur&labels=Structure')).json.results[0];
  const doc = (body) => post(port, '/api/documents', body);
  const up = await doc({ kind: 'xray-image', date: '2026-02-03', name: '../../../etc/évil".png', mime: 'image/png', file: PNG.toString('base64'), text: 'Hairline fracture of the femoral shaft.', structureId: femur.id });
  assert.equal(up.status, 201, JSON.stringify(up.json));
  const [image, report] = up.json.documents.sort((a, b) => (a.kind < b.kind ? -1 : 1));
  assert.equal(image.kind, 'xray-image');
  assert.equal(report.kind, 'xray-report');
  assert.equal(report.describes, image.id);
  assert.equal(image.shows[0].name, 'femur');
  assert.match(image.path, /^[0-9a-f]{64}\.png$/, 'stored under its hash, never the client name');
  const dir = filesDir(file);
  assert.deepEqual(fs.readdirSync(dir), [image.path]);
  assert.ok(!JSON.stringify(up.json).includes(tmp), 'no absolute paths in responses');
  const got = await request(port, 'GET', `/api/documents/${encodeURIComponent(image.id)}/file`);
  assert.equal(got.status, 200);
  assert.ok(got.buf.equals(PNG));
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.match(got.headers['content-security-policy'], /default-src 'none'.*sandbox/);
  assert.match(got.headers['content-disposition'], /^inline; filename="[^"/\\]*"; filename\*=UTF-8''/);
  assert.doesNotMatch(got.headers['content-disposition'], /\.\.\/|évil/);
  assert.match((await request(port, 'GET', `/api/documents/${encodeURIComponent(image.id)}/file?download=1`)).headers['content-disposition'], /^attachment/);
  assert.equal((await request(port, 'GET', `/api/documents/${encodeURIComponent(report.id)}/file`)).status, 404, 'a text-only document has no file');
  for (const bad of ['..%2F..%2Fpackage.json', '%2e%2e', 'doc%3Anope']) {
    const r = await request(port, 'GET', `/api/documents/${bad}/file`);
    assert.ok(r.status === 400 || r.status === 404, `${bad} -> ${r.status}`);
  }
  // A text file is downloaded, never shown inline, even if it looks like HTML.
  const html = await doc({ kind: 'note', date: '2026-02-04', name: 'note.html', file: Buffer.from('<script>alert(1)</script>').toString('base64') });
  assert.equal(html.status, 201);
  assert.equal(html.json.documents[0].mime, 'text/plain');
  const h = await request(port, 'GET', `/api/documents/${encodeURIComponent(html.json.documents[0].id)}/file`);
  assert.equal(h.headers['content-type'], 'text/plain; charset=utf-8');
  assert.match(h.headers['content-disposition'], /^attachment/);
  // Type allow-list by content: a spoofed type, an executable, an SVG, a PDF posing as an X-ray image.
  assert.equal((await doc({ kind: 'lab-report', date: '2026-02-04', mime: 'image/png', file: Buffer.from('%PDF-1.4 fake').toString('base64') })).status, 415);
  assert.equal((await doc({ kind: 'lab-report', date: '2026-02-04', mime: 'application/pdf', file: Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0]).toString('base64') })).status, 415);
  assert.equal((await doc({ kind: 'lab-report', date: '2026-02-04', mime: 'image/svg+xml', file: Buffer.from('<svg onload="alert(1)"/>').toString('base64') })).status, 415);
  assert.equal((await doc({ kind: 'xray-image', date: '2026-02-04', file: Buffer.from('%PDF-1.4 fake').toString('base64') })).status, 415);
  assert.equal((await doc({ kind: 'lab-report', date: '2026-02-04', file: 'not base64!' })).status, 400);
  assert.equal((await doc({ kind: 'invoice', date: '2026-02-04', text: 'x' })).status, 400);
  assert.equal((await doc({ kind: 'note', date: '2999-02-04', text: 'x' })).status, 400);
  assert.equal((await doc({ kind: 'note', date: '2026-02-04' })).status, 400, 'a file or text is needed');
  assert.equal((await doc({ kind: 'note', date: '2026-02-04', text: 'x', structureId: 'nope' })).status, 400);
  // Size cap: 25 MB.
  const big = await doc({ kind: 'lab-report', date: '2026-02-04', file: Buffer.alloc(25 * 1024 * 1024 + 3, 0x41).toString('base64') });
  assert.equal(big.status, 413);
  assert.equal(fs.readdirSync(dir).length, 2, 'rejected uploads leave no file');
  // Same content twice: one file; deleting one Document keeps it, deleting the last removes it.
  const again = await doc({ kind: 'xray-image', date: '2026-02-05', name: 'copy.png', file: PNG.toString('base64') });
  assert.equal(again.json.documents[0].path, image.path);
  assert.equal(fs.readdirSync(dir).length, 2);
  // A record from a document; deleting the document keeps the record.
  const fromDoc = await post(port, '/api/records', { rows: [{ kind: 'finding', name: 'femur', date: '2026-02-03', text: 'Hairline fracture.' }], documentId: report.id });
  assert.equal(fromDoc.status, 201);
  const docs = (await request(port, 'GET', '/api/records')).json.documents;
  assert.deepEqual(docs.find((d) => d.id === report.id).records, ['Finding (femur): Hairline fracture. · 2026-02-03']);
  assert.equal((await request(port, 'DELETE', `/api/documents/${encodeURIComponent(image.id)}`)).status, 200);
  assert.ok(fs.existsSync(path.join(dir, image.path)), 'still used by the copy');
  assert.equal((await request(port, 'DELETE', `/api/documents/${encodeURIComponent(again.json.documents[0].id)}`)).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, image.path)), 'last reference gone: file removed');
  assert.equal((await request(port, 'DELETE', `/api/documents/${encodeURIComponent(report.id)}`)).status, 200);
  const left = (await request(port, 'GET', '/api/records')).json;
  assert.equal(left.records.length, 1, 'the record from the deleted document stays');
  assert.equal(left.records[0].documentId, null);
  assert.equal((await request(port, 'DELETE', `/api/documents/${encodeURIComponent(report.id)}`)).status, 404);
});

test('the console cannot write personal data', async () => {
  const { db, conn } = fresh();
  saveRecords(conn, { rows: [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2026-03-01' }] });
  const c = db.connect();
  for (const q of ['MATCH (r:Record) DETACH DELETE r', "MATCH (r:Result) SET r.status = 'normal' RETURN r", "CREATE (:Record:Result {source: 'user'})"]) {
    await assert.rejects(consoleQuery(c, q), { code: 'Synome.ReadOnlyConsole' });
  }
  assert.equal(one(conn, "MATCH (r:Result {status: 'low'}) RETURN count(r) AS n"), 1);
});

// ---------- profile change ----------

const openCopy = (file) => Number(execFileSync(process.execPath, ['--input-type=module', '-e',
  `import { openStore } from ${JSON.stringify(new URL('../store.js', import.meta.url).href)};
   const c = openStore(${JSON.stringify(file)}).connect();
   console.log(c.query('MATCH (r:Record) RETURN count(r) AS n').rows[0].n);`]).toString());

test('profile change, keep: backup openable, statuses re-judged for the new age, records kept', () => {
  const s = fresh('male', '1980-05-01');
  saveRecords(s.conn, { rows: [
    { kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '2026-03-01' }, // low for a man 18+
    { kind: 'result', name: 'Hb', value: 120, unit: 'g/L', date: '2026-02-01', rangeLow: 110, rangeHigh: 150 }, // printed: stays
    { kind: 'taking', name: 'omeprazole', start: '2026-01-01' },
  ] });
  const backup = backupStore(s.db, s.conn, s.file);
  assert.match(backup, /^synome\.rl\.backup-\d{8}-\d{6}-\d{3}-\d{2}\.rl$/);
  assert.equal(openCopy(path.join(path.dirname(s.file), backup)), 3, 'the copy opens in another process with the records');
  // A birth date that would put the child band on the 2026 result: born 2016 -> age 9.
  const plan = profileChangePlan(s.conn, { sex: 'male', birthDate: '2016-01-01' });
  assert.deepEqual(plan.beforeBirth, []);
  const r = changeProfile(s.conn, s.file, { sex: 'male', birthDate: '2016-01-01' }, 'keep');
  assert.deepEqual(r.profile, { sex: 'male', birthDate: '2016-01-01' });
  const recs = listRecords(s.conn).records;
  assert.equal(recs.length, 3);
  const graph = recs.find((x) => x.date === '2026-03-01');
  assert.equal(graph.status, 'normal'); // child band 115–155
  assert.match(graph.name, / · In range$/);
  assert.equal(recs.find((x) => x.date === '2026-02-01').rangeSource, 'report');
  // Keeping records dated before the new birth date is refused, and nothing changes.
  const before = count(s.conn);
  assert.throws(() => changeProfile(s.conn, s.file, { sex: 'male', birthDate: '2026-01-15' }, 'keep'), { status: 409 });
  assert.equal(count(s.conn), before);
  // Backups: only the last 3 are kept.
  for (let i = 0; i < 4; i++) backupStore(s.db, s.conn, s.file);
  assert.equal(fs.readdirSync(path.dirname(s.file)).filter((f) => f.includes('.backup-') && f.endsWith('.rl')).length, 3);
});

test('profile change, sex: a male-only record is kept and flagged, anatomy rebuilt, personal body-part links re-attached', () => {
  const s = fresh('male', '1980-05-01');
  saveRecords(s.conn, { rows: [
    { kind: 'result', name: 'PSA', value: 2, unit: 'µg/L', date: '2026-03-01' },
    { kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' }, // low for a man (30–400), normal for a woman (15–150)
    { kind: 'finding', name: 'stomach', date: '2026-03-01', text: 'Mild gastritis on endoscopy.' },
  ] });
  createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64'), structureId: s.conn.query("MATCH (x:Structure {name: 'stomach'}) RETURN elementId(x) AS id").rows[0].id });
  const plan = profileChangePlan(s.conn, { sex: 'female', birthDate: '1980-05-01' });
  assert.ok(plan.otherSex.some((x) => x.startsWith('Prostate-specific antigen')));
  changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1980-05-01' }, 'keep');
  assert.equal(one(s.conn, "MATCH (p:Profile {sex: 'female'}) RETURN count(p) AS n"), 1);
  assert.equal(one(s.conn, 'MATCH (m:Mesh) RETURN count(m) AS n'), readAtlas('female').parts.length);
  assert.ok(one(s.conn, "MATCH (s:Structure) WHERE toLower(s.name) = 'uterus' RETURN count(s) AS n") > 0);
  const psa = s.conn.query("MATCH (r:Result)-[:OF]->(m:Marker {id: 'marker:psa'}) RETURN m.otherSex AS flag, r.status AS status").rows;
  assert.deepEqual(psa, [{ flag: true, status: 'unknown' }]);
  assert.equal(one(s.conn, "MATCH (:Result)-[:OF]->(m:Marker {id: 'marker:ferritin'}) MATCH (r:Result)-[:OF]->(m) RETURN r.status AS n"), 'normal'); // female 15–150
  assert.equal(one(s.conn, "MATCH (:Finding)-[:OF]->(s:Structure {name: 'stomach'}) WHERE s.notInBody IS NULL RETURN count(s) AS n"), 1, 'finding re-attached to the female stomach');
  assert.equal(one(s.conn, "MATCH (:Document)-[:SHOWS]->(s:Structure {name: 'stomach'}) RETURN count(s) AS n"), 1);
  assert.equal(listRecords(s.conn).records.length, 3);
  // Searching the female store still finds no PSA marker for new entries... but the kept one is there, flagged.
  assert.equal(one(s.conn, "MATCH (m:Marker {id: 'marker:psa'}) RETURN count(m) AS n"), 1);
});

test('profile change, reset: records, documents and files deleted; a failure rolls everything back', () => {
  const s = fresh('male', '1980-05-01');
  saveRecords(s.conn, { rows: [{ kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' }] });
  createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64') });
  const dir = filesDir(s.file);
  assert.equal(fs.readdirSync(dir).length, 1);
  // A failure inside the transaction (a broken atlas, after the reset step) leaves everything as it was.
  const before = count(s.conn);
  assert.throws(() => changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1980-05-01' }, 'reset', { concepts: [{ id: 'A', elements: ['nope'] }], parts: [] }));
  assert.equal(count(s.conn), before);
  assert.equal(fs.readdirSync(dir).length, 1);
  assert.equal(one(s.conn, "MATCH (p:Profile) RETURN p.sex AS n"), 'male');
  assert.throws(() => changeProfile(s.conn, s.file, { sex: 'male', birthDate: 'not-a-date' }, 'keep'));
  assert.equal(count(s.conn), before);
  // Reset.
  changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1985-01-01' }, 'reset');
  assert.equal(one(s.conn, 'MATCH (n) WHERE n:Record OR n:Document RETURN count(n) AS n'), 0);
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.equal(one(s.conn, 'MATCH (p:Profile) RETURN toString(p.birthDate) AS n'), '1985-01-01');
  assert.throws(() => changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1985-01-01' }, 'wipe'), { status: 400 });
});

test('HTTP: profile change needs the typed confirmation to reset, makes a backup, and checks first on request', async (t) => {
  const file = path.join(tmp, 'http2', 'synome.rl');
  const server = createServer(file);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  await post(port, '/api/profile', { sex: 'male', birthDate: '1980-05-01' });
  await post(port, '/api/records', { rows: [{ kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' }] });
  const dry = await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'keep', dryRun: true });
  assert.equal(dry.json.records, 1);
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.backup-')).length, 0, 'a check makes no backup');
  assert.equal((await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'reset' })).status, 400);
  assert.equal((await post(port, '/api/profile/change', { sex: 'other', birthDate: '1990-01-01', mode: 'keep' })).status, 400);
  const ok = await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'keep' });
  assert.equal(ok.status, 200);
  assert.match(ok.json.backup, /^synome\.rl\.backup-/);
  assert.ok(fs.existsSync(path.join(path.dirname(file), ok.json.backup)));
  assert.equal((await request(port, 'GET', '/api/profile')).json.profile.birthDate, '1990-01-01');
  const reset = await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'reset', confirm: 'delete my records' });
  assert.equal(reset.status, 200);
  assert.equal((await request(port, 'GET', '/api/records')).json.records.length, 0);
  assert.equal(today().length, 10);
});

// ---------- fixes after review ----------

test('numbers: decimal comma accepted, thousands separators never guessed (values and printed ranges)', () => {
  const { conn } = male;
  const cases = { '6,5': 6.5, '6.5': 6.5, ' 12 ': 12, '12e3': 12000, '0,500': 0.5 };
  for (const [t, v] of Object.entries(cases)) assert.deepEqual(parseNumber(t), { value: v }, t);
  assert.deepEqual(parseNumber('6,500'), { ambiguous: [6.5, 6500] });
  assert.deepEqual(parseNumber('1.200'), { ambiguous: [1.2, 1200] });
  assert.deepEqual(parseNumber('1,234.5'), { ambiguous: [1234.5] });
  assert.deepEqual(parseNumber('1.234,5'), { ambiguous: [1234.5] });
  assert.deepEqual(parseNumber('<5'), { invalid: true });
  const r = { kind: 'result', name: 'ferritin', unit: 'µg/L', date: '2026-03-01' };
  const e = (row) => preview1(conn, { ...r, ...row });
  assert.equal(e({ value: '6,5' }).value, 6.5);
  for (const v of ['6,500', '1.200', '1,234.5', '1.234,5']) {
    const out = e({ value: v });
    assert.match(out.errors[0], /could be .*\? Retype it without thousands separators/, v);
    assert.equal(out.value, null);
  }
  assert.match(e({ value: '6,500' }).errors[0], /could be 6\.5 or 6500\?/);
  assert.match(e({ value: 9, rangeLow: '1,500', rangeHigh: 2000 }).errors[0], /Range low "1,500" could be 1\.5 or 1500\?/);
  // Digit groups with spaces or apostrophes: refused too, also when sent as a text result.
  for (const v of ['1 200', "1'200", '1\u202f200', '1\u2009200', '1\u00a0200', '1\u200b200', '1\t200', '1_200']) {
    assert.deepEqual(parseNumber(v), { ambiguous: [1200] }, v);
    assert.match(e({ value: v }).errors[0], /could be 1200\? Retype/, v);
    assert.match(e({ valueText: v }).errors[0], /could be 1200\? Retype/, v);
  }
  assert.match(e({ valueText: '12_5' }).errors[0], /could be 125\? Retype/);
  assert.equal(e({ valueText: '12' }).value, 12, 'a plain number sent as text is read as a number');
  assert.equal(e({ valueText: '12' }).status, 'low');
  assert.equal(e({ value: 9, rangeLow: '6,5', rangeHigh: '15,5' }).status, 'normal');
  assert.match(e({ value: '<5' }).errors[0], /must be a number \(a result such as "<5" goes in as text\)/);
  // "<5" and ">100" are kept as text results, with no numeric status (not judged against the range).
  for (const t of ['<5', '>100']) {
    const out = e({ valueText: t });
    assert.deepEqual(out.errors, []);
    assert.equal(out.status, 'unknown');
  }
  const before = count(conn);
  assert.ok(saveRecords(conn, { rows: [{ ...r, value: '6,500' }] }).rows, 'an ambiguous number is never saved');
  assert.equal(count(conn), before);
});

test('no guessing: far-out real results are just Low or High, with both units shown; only zero/negative is refused', () => {
  const { conn } = male; // male, 45-46 in 2026
  const f = fresh('female', '1990-05-01');
  const p = (name, value, unit, c = conn) => preview1(c, { kind: 'result', name, value, unit, date: '2026-03-01' });
  for (const [name, value, unit, c] of [['hCG', 100000, 'IU/L', f.conn], ['troponin', 20000, 'ng/L'], ['procalcitonin', 100, 'µg/L'],
    ['fasting insulin', 100, 'mU/L'], ['fasting insulin', 150, 'mU/L'], ['CRP', 300, 'mg/L'], ['ALT', 2000, 'U/L'], ['Hb', 120, 'g/dL'], ['glucose', 95, 'mmol/L']]) {
    const r = p(name, value, unit, c);
    assert.deepEqual(r.errors, [], `${name} ${value}`);
    assert.deepEqual(r.warnings, [], `${name} ${value} ${unit}: ${r.warnings}`);
    assert.equal(r.status, 'high', `${name} ${value} ${unit}`);
  }
  const hb = p('Hb', 120, 'g/dL');
  assert.deepEqual([hb.originalValue, hb.originalUnit, hb.value, hb.unit], [120, 'g/dL', 1200, 'g/L']);
  assert.equal(valueWithUnit(hb), '120 g/dL = 1200 g/L');
  assert.equal(p('Hb', 120, 'g/dL').target.altUnit, 'g/dL', 'the unit choices come with the match');
  // Zero and negative: refused where the test cannot be zero or below, accepted where it can.
  assert.match(p('potassium', -1, 'mmol/L').errors[0], /negative value is not possible/);
  assert.match(p('ferritin', -4, 'µg/L').errors[0], /negative value is not possible/);
  for (const [name, value, unit] of [['CRP', 0, 'mg/L'], ['troponin', 0, 'ng/L'], ['base excess', -15, 'mmol/L'], ['eosinophils', 0, '×10^9/L'],
    ['Hb', 0, 'g/L'], ['neutrophils', 0, '×10^9/L'], ['lymphocytes', 0, '×10^9/L'], ['reticulocytes', 0, '%'], ['TSH', 0, 'mU/L'], ['LH', 0, 'IU/L'], ['FSH', 0, 'IU/L']]) {
    assert.deepEqual(p(name, value, unit).errors, [], `${name} ${value}`);
  }
});

test('one status wording for one- and two-sided ranges', () => {
  assert.equal(statusText('high', null, 5, 'IU/L'), 'High (normal up to 5 IU/L)');
  assert.equal(statusText('low', 15, null, 'µg/L'), 'Low (normal at least 15 µg/L)');
  assert.equal(statusText('high', 30, 400, 'µg/L'), 'High (normal 30–400 µg/L)');
  assert.equal(statusText('normal', 30, 400, 'µg/L'), 'In range (normal 30–400 µg/L)');
  assert.equal(statusText('unknown', null, null, null), 'No range');
  assert.equal(valueWithUnit({ value: 12, unit: 'µg/L' }), '12 µg/L');
});

test('inherited keys are never accepted as kinds', async (t) => {
  const { conn } = male;
  for (const kind of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.match(preview1(conn, { kind, name: 'x' }).errors[0], /Unknown kind/);
    assert.throws(() => createDocument(conn, male.file, { kind, date: '2026-01-01', text: 'x' }), { status: 400 });
  }
  const file = path.join(tmp, 'http3', 'synome.rl');
  const server = createServer(file);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  await post(port, '/api/profile', { sex: 'male', birthDate: '1980-05-01' });
  assert.equal((await post(port, '/api/records/preview', { rows: [{ kind: '__proto__' }] })).status, 200);
  assert.equal((await post(port, '/api/documents', { kind: '__proto__', date: '2026-01-01', text: 'x' })).status, 400);
  assert.equal((await post(port, '/api/documents', { kind: 'constructor', date: '2026-01-01', text: 'x' })).status, 400);
  assert.equal((await request(port, 'GET', '/x.constructor')).status, 404);
});

test('duplicates within one table are flagged on the later row', () => {
  const { conn } = fresh();
  const row = { kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' };
  const out = previewRecords(conn, { rows: [row, { ...row, value: 21 }, { ...row, date: '2026-03-02' }] }).rows;
  assert.deepEqual(out.map((r) => r.batchDuplicate ?? false), [true, true, false], 'both rows flagged');
  assert.deepEqual(out.map((r) => r.duplicate), [false, false, false], 'not stored duplicates: nothing starts unticked');
  assert.match(out[1].warnings.join(' '), /Same item and date as another row/);
});

test('an edit keeps the node, its id, createdAt and links from other nodes; OF and FROM follow the new values', () => {
  const { file, conn } = fresh();
  const doc = createDocument(conn, file, { kind: 'lab-report', date: '2026-03-01', text: 'Ferritin 20' }).documents[0].id;
  const [id] = saveRecords(conn, { documentId: doc, rows: [{ kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01', note: 'old note' }] }).saved;
  const eid = one(conn, 'MATCH (r:Record {id: $id}) RETURN elementId(r) AS n', { id });
  // Something a later feature might link to a record (a hypothesis, a pinned chart).
  conn.query("MATCH (r:Record {id: $id}) CREATE (:Hypothesis {source: 'ai', name: 'h'})-[:ABOUT]->(r)", { id });
  const created = listRecords(conn).records[0].createdAt;
  saveRecords(conn, { rows: [{ id, kind: 'result', name: 'Haemoglobin', value: 120, unit: 'g/L', date: '2026-03-02' }] });
  assert.equal(one(conn, 'MATCH (r:Record {id: $id}) RETURN elementId(r) AS n', { id }), eid, 'same node');
  assert.equal(one(conn, 'MATCH (:Hypothesis)-[:ABOUT]->(r:Record {id: $id}) RETURN count(r) AS n', { id }), 1);
  const rec = listRecords(conn).records[0];
  assert.equal(rec.createdAt, created);
  assert.ok(rec.updatedAt);
  assert.equal(rec.target.name, 'Haemoglobin');
  assert.equal(rec.note, undefined, 'a cleared field is removed');
  assert.equal(rec.documentId, doc, 'the document link is kept');
  assert.equal(one(conn, 'MATCH (r:Record {id: $id})-[o:OF]->() RETURN count(o) AS n', { id }), 1);
  assert.equal(rec.name, 'Haemoglobin 120 g/L · 2026-03-02 · Low');
});

test('PSA on a female profile says it applies to male bodies only; kept other-sex records are flagged in the list', () => {
  const f = fresh('female', '1980-05-01');
  assert.match(preview1(f.conn, { kind: 'result', name: 'PSA', value: 1, unit: 'µg/L', date: '2026-03-01' }).errors[0], /applies to male bodies only/);
  const m = fresh('male', '1980-05-01');
  saveRecords(m.conn, { rows: [{ kind: 'result', name: 'PSA', value: 1, unit: 'µg/L', date: '2026-03-01' }] });
  changeProfile(m.conn, m.file, { sex: 'female', birthDate: '1980-05-01' }, 'keep');
  const t = listRecords(m.conn).records[0].target;
  assert.equal(t.otherSex, true);
  assert.equal(t.sex, 'male');
});

test('a refused profile change makes no backup; rotation keeps the newest 3, including same-second ones', async (t) => {
  const s = fresh('male', '1980-05-01');
  saveRecords(s.conn, { rows: [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2026-03-01' }] });
  const file = path.join(tmp, 'http4', 'synome.rl');
  const srv = createServer(file);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const { port } = srv.address();
  await post(port, '/api/profile', { sex: 'male', birthDate: '1980-05-01' });
  await post(port, '/api/records', { rows: [{ kind: 'result', name: 'ferritin', value: 9, unit: 'µg/L', date: '2026-03-01' }] });
  const nBackups = () => fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.rl') && f.includes('.backup-')).length;
  assert.equal((await post(port, '/api/profile/change', { sex: 'male', birthDate: '2026-06-01', mode: 'keep' })).status, 409);
  assert.equal((await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'wipe' })).status, 400);
  assert.equal((await post(port, '/api/profile/change', { sex: 'male', birthDate: '1990-01-01', mode: 'reset', confirm: 'yes' })).status, 400);
  assert.equal(nBackups(), 0, 'refused changes make no backup');
  const refused = await post(port, '/api/profile/change', { sex: 'male', birthDate: '2026-06-01', mode: 'keep' });
  assert.match(refused.json.error, /^1 record is dated before the new birth date/);
  // Same-second backups sort in time order; the newest 3 are kept.
  const names = [];
  for (let i = 0; i < 5; i++) names.push(backupStore(s.db, s.conn, s.file));
  assert.deepEqual([...names].sort(), names, 'names sort chronologically');
  assert.deepEqual(backups(s.file).map((b) => b.name), names.slice(-3));
  for (const b of names.slice(-3)) assert.equal(fs.statSync(path.join(path.dirname(s.file), b)).mode & 0o777, 0o600);
});

test('files are kept while a backup still references them; folder 0700, files 0600', () => {
  const s = fresh('male', '1980-05-01');
  const dir = filesDir(s.file);
  const docId = createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64') }).documents[0].id;
  const [name] = fs.readdirSync(dir);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600);
  // Without a backup, deleting the only document removes the file.
  assert.deepEqual(deleteDocument(s.conn, s.file, docId), { fileRemoved: true });
  assert.deepEqual(fs.readdirSync(dir), []);
  // With a backup referencing it, delete and reset keep the file; once the backup rotates out, the file goes.
  const d2 = createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64') }).documents[0].id;
  const b = backupStore(s.db, s.conn, s.file);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(s.file), `${b}.files.json`), 'utf8')).files, [name]);
  assert.deepEqual(deleteDocument(s.conn, s.file, d2), { fileRemoved: false });
  assert.deepEqual(fs.readdirSync(dir), [name]);
  createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64') });
  const r = changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1980-05-01' }, 'reset');
  assert.deepEqual(r.files, { removed: 0, keptForBackups: 1 });
  assert.deepEqual(fs.readdirSync(dir), [name]);
  for (let i = 0; i < 3; i++) backupStore(s.db, s.conn, s.file); // these reference no files; the first backup rotates out
  assert.deepEqual(fs.readdirSync(dir), [], 'swept once no backup uses it');
  assert.ok(!fs.existsSync(path.join(path.dirname(s.file), `${b}.files.json`)));
});

test('text/* declarations are fine for plain text content', () => {
  const s = fresh();
  for (const mime of ['text/csv', 'text/markdown', 'text/plain; charset=utf-8']) {
    const d = createDocument(s.conn, s.file, { kind: 'lab-report', date: '2026-03-01', mime, file: Buffer.from(`marker,value\nferritin,${mime.length}\n`).toString('base64') }).documents[0];
    assert.equal(d.mime, 'text/plain');
  }
  assert.throws(() => createDocument(s.conn, s.file, { kind: 'lab-report', date: '2026-03-01', mime: 'text/csv', file: PNG.toString('base64') }), { status: 415 });
});

test('a backup without a readable file list protects every file; the list is written before the copy', () => {
  const s = fresh();
  createDocument(s.conn, s.file, { kind: 'xray-image', date: '2026-03-01', file: PNG.toString('base64') });
  const dir = filesDir(s.file), [name] = fs.readdirSync(dir);
  const b = backupStore(s.db, s.conn, s.file);
  fs.writeFileSync(path.join(path.dirname(s.file), `${b}.files.json`), '{broken');
  assert.equal(backups(s.file)[0].all, true);
  changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1980-05-01' }, 'reset');
  assert.deepEqual(fs.readdirSync(dir), [name], 'kept: the backup may need it');
  fs.rmSync(path.join(path.dirname(s.file), `${b}.files.json`));
  assert.equal(backups(s.file)[0].all, true, 'a missing list counts as all files too');
  for (let i = 0; i < 3; i++) backupStore(s.db, s.conn, s.file);
  assert.deepEqual(fs.readdirSync(dir), [], 'swept once that backup rotated out');
  // A failed copy leaves neither a backup nor its list.
  const before = fs.readdirSync(path.dirname(s.file)).length;
  assert.throws(() => backupStore(s.db, s.conn, path.join(path.dirname(s.file), 'missing.rl')));
  assert.equal(fs.readdirSync(path.dirname(s.file)).length, before);
});

test('a profile change that changes nothing makes no backup and no rebuild', async (t) => {
  const file = path.join(tmp, 'http5', 'synome.rl');
  const srv = createServer(file);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const { port } = srv.address();
  await post(port, '/api/profile', { sex: 'male', birthDate: '1980-05-01' });
  const eid = (await request(port, 'GET', '/api/search?q=ferritin&labels=Marker')).json.results[0].id;
  const r = await post(port, '/api/profile/change', { sex: 'male', birthDate: '1980-05-01', mode: 'keep' });
  assert.deepEqual(r.json, { profile: { sex: 'male', birthDate: '1980-05-01' }, unchanged: true });
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.backup-')).length, 0);
  assert.equal((await request(port, 'GET', '/api/search?q=ferritin&labels=Marker')).json.results[0].id, eid, 'seed not rebuilt');
  const s = fresh();
  assert.equal(changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1980-05-01' }, 'keep').unchanged, true);
});

test('in-table duplicates ignore unticked rows; an edit can unlink its document; applied range is stored', () => {
  const { file, conn } = fresh();
  const row = { kind: 'result', name: 'ferritin', value: 20, unit: 'µg/L', date: '2026-03-01' };
  const out = previewRecords(conn, { rows: [{ ...row, include: false }, row] }).rows;
  assert.deepEqual(out.map((r) => r.batchDuplicate ?? false), [false, false]);
  const doc = createDocument(conn, file, { kind: 'lab-report', date: '2026-03-01', text: 'x' }).documents[0].id;
  const [id] = saveRecords(conn, { documentId: doc, rows: [row] }).saved;
  let rec = listRecords(conn).records[0];
  assert.equal(rec.documentId, doc);
  assert.deepEqual([rec.appliedLow, rec.appliedHigh], [30, 400]);
  saveRecords(conn, { rows: [{ ...row, id, documentId: doc, value: 25 }] });
  assert.equal(listRecords(conn).records[0].documentId, doc, 'kept when given');
  saveRecords(conn, { rows: [{ ...row, id, value: 26 }] });
  assert.equal(listRecords(conn).records[0].documentId, doc, 'kept when not mentioned');
  saveRecords(conn, { rows: [{ ...row, id, value: 27, documentId: null }] });
  rec = listRecords(conn).records[0];
  assert.equal(rec.documentId, null, 'explicit null unlinks');
  assert.equal(one(conn, 'MATCH (d:Document {id: $doc}) RETURN count(d) AS n', { doc }), 1, 'the document stays');
});

test('every seed unit and alternative unit is accepted on both sexes; yes/no tests take "negative" / "positive"', async () => {
  const { default: markers } = await import('../seed/markers.js');
  const f = fresh('female', '1980-05-01');
  for (const [sex, conn] of [['male', male.conn], ['female', f.conn]]) {
    for (const m of markers.filter((x) => !x.sex || x.sex === sex)) {
      for (const unit of [m.unit, m.alt?.[0]].filter(Boolean)) {
        const r = preview1(conn, { kind: 'result', targetId: m.id, value: 1, unit, date: '2026-03-01' });
        assert.deepEqual(r.errors, [], `${sex} ${m.id} ${unit}`);
        assert.ok(!r.warnings.some((w) => /not one this app knows/.test(w)), `${sex} ${m.id} ${unit}`);
      }
    }
  }
  const s = fresh();
  const neg = preview1(s.conn, { kind: 'result', targetId: 'marker:h-pylori-antigen', valueText: 'Negative', date: '2026-03-01' });
  assert.deepEqual(neg.errors, [], JSON.stringify(neg.errors));
  assert.deepEqual([neg.value, neg.unit, neg.status], [0, 'result (0 negative, 1 positive)', 'normal']);
  const pos = preview1(s.conn, { kind: 'result', targetId: 'marker:h-pylori-antigen', valueText: 'POSITIVE', date: '2026-03-01' });
  assert.deepEqual([pos.value, pos.status], [1, 'high']);
  assert.equal(valueWithUnit(pos), 'positive');
  saveRecords(s.conn, { rows: [{ kind: 'result', targetId: 'marker:h-pylori-antigen', valueText: 'positive', date: '2026-03-01' }] });
  assert.match(listRecords(s.conn).records[0].name, / positive · 2026-03-01 · High$/);
  assert.equal(preview1(s.conn, { kind: 'result', name: 'ferritin', valueText: 'negative', date: '2026-03-01' }).valueText, 'negative', 'only yes/no tests map the words');
});
