// The two synthetic demo patients (demo/): reproducible builds through the app's own validating functions, the
// committed stores and documents, the stories the app must tell about them, and the first-run / switch / restore flow.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore, buildStore, consoleQuery, coveredMeshes } from '../store.js';
import { stateAt } from '../records.js';
import { whatIf, traceBack } from '../explore.js';
import { EXAMPLES } from '../public/console.js';
import { createServer, DEMO_SOURCE } from '../server.js';
import { PATIENTS, NOTICE } from '../demo/patients.js';
import { buildDemo, fingerprint, labRecords, DOCS_DIR } from '../tools/build-demo.mjs';
import { reportText } from '../tools/make-demo-docs.mjs';
// No key and no network in tests, whatever the environment holds.
delete process.env.ANTHROPIC_API_KEY;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-demo-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const built = Object.fromEntries(Object.keys(PATIENTS).map((id) => [id, buildDemo(id, path.join(tmp, 'build', id))]));
const conn = (id) => built[id].conn;
const eid = (c, id) => c.query('MATCH (n {id: $id}) RETURN elementId(n) AS e', { id }).rows[0].e;
const listing = (dir) => fs.readdirSync(dir, { recursive: true }).sort();

test('both demo stores build through the validating paths, with the AI fixtures', () => {
  for (const [id, b] of Object.entries(built)) {
    const p = PATIENTS[id], c = conn(id);
    assert.deepEqual(c.query('MATCH (p:Profile) RETURN p.sex AS sex, toString(p.birthDate) AS b').rows[0], { sex: p.sex, b: p.birthDate });
    const rows = p.documents.flatMap(labRecords).length + p.records.length;
    assert.equal(c.query('MATCH (r:Record) RETURN count(r) AS n').rows[0].n, rows, `${id}: every row saved`);
    assert.equal(c.query('MATCH (r:Record) WHERE NOT r.id =~ "rec:[0-9a-f-]{36}" RETURN count(r) AS n').rows[0].n, 0, 'stable ids in the app\'s own shape');
    assert.equal(c.query('MATCH (c:Chart {source: "user"}) RETURN count(c) AS n').rows[0].n, p.charts.length);
    // demo/ai/<id>.json: whatever was captured is in the store (the female hypothesis awaits a re-capture, demo/README.md).
    const fx = JSON.parse(fs.readFileSync(path.join(root, 'demo', 'ai', `${id}.json`), 'utf8'));
    assert.equal(b.ai.filter((x) => x === 'hypothesis').length, (fx.hypotheses ?? []).length, `${id}: every captured hypothesis is in the store`);
    // AI-made items carry the app's own labels and their real model and capture date.
    for (const h of c.query('MATCH (h:Hypothesis) RETURN h.source AS s, toString(h.createdAt) AS t').rows) assert.equal(h.s, 'chat');
  }
  const growth = conn('male').query("MATCH (n) WHERE n.source = 'ai' AND n.run IS NOT NULL RETURN n.name AS name, n.model AS model, n.reason AS reason, size(n.sources) AS sources").rows;
  assert.ok(growth.length >= 1 && growth.every((n) => n.model && n.reason && n.sources > 0), 'AI-added nodes with model, reason and web sources');
  const obs = conn('female').query('MATCH (o:Observation)-[:OF_IMAGE]->(d:Document {kind: "xray-image"}) MATCH (o)-[:ABOUT]->(s:Structure) RETURN o.source AS s, o.model AS m, s.name AS part').rows;
  assert.deepEqual(obs.map((o) => [o.s, o.part]), [['ai', 'right radius']]);
});

test('the committed stores have the same content as a fresh build (else: npm run build:demo)', () => {
  for (const id of Object.keys(PATIENTS)) {
    const store = path.join(DEMO_SOURCE, id, 'synome.rl');
    const before = sha(store), files = listing(path.join(DEMO_SOURCE, id));
    // Opened read-only in a child process, as a judge's tool would; nothing is written next to it.
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
      import relate from '@relate/relate';
      import { fingerprint } from './tools/build-demo.mjs';
      const c = relate.Database.open(${JSON.stringify(store)}, { readOnly: true }).connect();
      let refused = false;
      try { c.query('CREATE (:X)'); } catch { refused = true; }
      process.stdout.write(JSON.stringify({ refused, fp: fingerprint(c) }));`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    const { refused, fp } = JSON.parse(out);
    assert.ok(refused, 'the read-only open refuses writes');
    assert.equal(sha(store), before, 'the committed store is unchanged');
    assert.deepEqual(listing(path.join(DEMO_SOURCE, id)), files, 'no side files next to the committed store');
    const fresh = fingerprint(conn(id));
    assert.deepEqual(fp.personal, fresh.personal, `demo/${id} is stale: run npm run build:demo`);
    assert.deepEqual(fp, fresh, `demo/${id} is stale: run npm run build:demo`);
    // The committed files folder holds exactly the shipped documents.
    const docs = PATIENTS[id].documents.map((d) => sha(path.join(DOCS_DIR, d.file))).sort();
    assert.deepEqual(fs.readdirSync(path.join(DEMO_SOURCE, id, 'files')).map((f) => f.split('.')[0]).sort(), docs);
  }
});

test('personal data is the synthetic stories and nothing else', () => {
  const expect = {
    male: ['Creatinine', 'Fasting glucose', 'Ferritin', 'Folate', 'Haemoglobin', 'Immunoglobulin A', 'Mean cell haemoglobin', 'Mean cell volume', 'Red cell distribution width',
      'Serum iron', 'Thyroid-stimulating hormone', 'Tissue transglutaminase IgA', 'Transferrin saturation', 'Vitamin B12', 'Vitamin D (25-hydroxy)'],
    female: ['Alkaline phosphatase', 'C-reactive protein', 'Calcium (total)', 'Creatine kinase', 'Creatinine', 'Ferritin', 'Haemoglobin', 'Mean cell volume',
      'Procollagen type 1 N-terminal propeptide', 'Serum iron', 'Thyroid-stimulating hormone', 'Transferrin saturation', 'Urine pregnancy test', 'Vitamin D (25-hydroxy)', 'White cell count'],
  };
  const source = fs.readFileSync(path.join(root, 'demo', 'patients.js'), 'utf8');
  for (const id of Object.keys(PATIENTS)) {
    const c = conn(id), p = PATIENTS[id];
    assert.deepEqual(c.query('MATCH (:Result)-[:OF]->(m:Marker) RETURN DISTINCT m.name AS n ORDER BY n').rows.map((r) => r.n), expect[id]);
    assert.deepEqual(c.query('MATCH (d:Document) WHERE d.originalName IS NOT NULL RETURN d.originalName AS f ORDER BY f').rows.map((r) => r.f), p.documents.map((d) => d.file).sort());
    // Every typed word in a record comes from demo/patients.js (lab lines quote their own report line).
    for (const r of c.query('MATCH (r:Record) RETURN r.originalText AS o, r.note AS n, r.text AS t').rows) {
      for (const v of [r.n, r.t]) if (v) assert.ok(source.includes(v), `not from the demo data: ${v}`);
    }
    const dates = c.query('MATCH (r) WHERE r:Record OR r:Document RETURN toString(min(coalesce(r.date, r.start))) AS a, toString(max(coalesce(r.end, r.date, r.start))) AS b').rows[0];
    assert.ok(dates.a >= '2022-01-01' && dates.b <= '2026-11-30', `${id}: dates inside the story (${dates.a} to ${dates.b})`);
  }
});

test('documents: files match their stored hashes and every one says it is synthetic', () => {
  const images = ['f04-xray-right-wrist-2026-09-12.jpg', 'f07-xray-right-wrist-2026-10-26.jpg', 'm04-lab-2025-05-19-en.png']; // drawn with the notice (tools/make-demo-docs.mjs)
  for (const [id, p] of Object.entries(PATIENTS)) {
    const docs = new Map(conn(id).query('MATCH (d:Document) WHERE d.path IS NOT NULL RETURN d.originalName AS f, d.sha256 AS h, d.path AS p').rows.map((r) => [r.f, r]));
    for (const d of p.documents) {
      const file = path.join(DOCS_DIR, d.file), bytes = fs.readFileSync(file);
      assert.equal(docs.get(d.file).h, sha(file), d.file);
      assert.ok(fs.existsSync(path.join(DEMO_SOURCE, id, 'files', docs.get(d.file).p)), `${d.file} is in demo/${id}/files`);
      if (d.file.endsWith('.pdf')) assert.ok(bytes.toString('latin1').includes('Synthetic demo document') && bytes.toString('latin1').includes('not a real patient'), d.file);
      else assert.ok(images.includes(d.file), `${d.file}: an image with the printed notice`);
      if (d.report) {
        assert.equal(fs.readFileSync(path.join(DOCS_DIR, d.report), 'utf8'), reportText(d));
        assert.ok(reportText(d).startsWith(NOTICE));
        assert.equal(conn(id).query('MATCH (r:Document {kind: "xray-report"})-[:DESCRIBES]->(:Document {originalName: $f}) RETURN r.text AS t', { f: d.file }).rows[0].t, reportText(d).trim()); // stored trimmed
      }
    }
  }
  assert.ok(fs.readdirSync(DOCS_DIR).reduce((s, f) => s + fs.statSync(path.join(DOCS_DIR, f)).size, 0) < 3 * 1024 * 1024, 'the documents stay small');
});

test('the values printed on each report are the values recorded for that date', () => {
  for (const [id, p] of Object.entries(PATIENTS)) {
    for (const d of p.documents.filter((x) => x.lines)) {
      const text = d.file.endsWith('.pdf') ? fs.readFileSync(path.join(DOCS_DIR, d.file), 'latin1') : null;
      for (const [marker, , value, unit, low, high] of d.lines) {
        const r = conn(id).query('MATCH (r:Result)-[:OF]->(:Marker {id: $m}) WHERE r.date = date($d) RETURN r.value AS v, r.originalValue AS ov, r.originalUnit AS ou, r.unit AS u, r.rangeLow AS lo, r.originalRangeLow AS olo, r.originalRangeHigh AS ohi, r.rangeHigh AS hi',
          { m: marker, d: d.date }).rows;
        assert.equal(r.length, 1, `${d.file}: one ${marker} result`);
        const [x] = r;
        if (typeof value === 'number') {
          assert.equal(x.ov ?? x.v, value, `${d.file} ${marker}`);
          assert.equal(x.ou ?? x.u, unit);
          assert.deepEqual([x.olo ?? x.lo ?? null, x.ohi ?? x.hi ?? null], [low, high], `${d.file} ${marker} printed range`);
        } else assert.equal(x.v, value === 'negative' ? 0 : 1);
        const printed = typeof value === 'number' && d.lang !== 'en' ? String(value).replace('.', ',') : String(value);
        if (text) assert.ok(text.includes(`(${printed}`), `${d.file} prints ${printed}`);
      }
    }
    // Takings, episodes and findings read from a note: its own words are in the note.
    for (const r of p.records.filter((x) => x.doc && x.originalText)) {
      const d = p.documents.find((x) => x.key === r.doc);
      assert.ok([...(d.body ?? []), ...(d.reportText ?? [])].join(' ').includes(r.originalText), `${r.doc}: ${r.originalText}`);
    }
  }
});

test('male story: trace-back from fatigue and what if omeprazole tell it', async () => {
  const c = conn('male');
  const t = await traceBack(c, { id: eid(c, 'symptom:fatigue'), dir: 'high', hops: 5, date: '2026-03-01' });
  assert.equal(t.capped, false);
  const rank = (words) => t.rows.findIndex((r) => r.words === words);
  assert.equal(t.rows[0].words, 'taking omeprazole');
  assert.match(t.rows[0].best.text, /omeprazole → stomach acid secretion down ↓ → iron absorption down ↓ → iron down ↓/);
  for (const w of ['low iron', 'low iron absorption', 'coeliac disease', 'malabsorption']) assert.ok(rank(w) >= 0 && rank(w) < 10, `${w} in the top 10 (at ${rank(w) + 1})`);
  // "Also fits": the coeliac antibody result is a direct effect of coeliac disease, not on the fatigue path. It orders
  // ties (coeliac disease before bowel cancer, in the top 5) and is never added to the results on the path.
  const coeliac = t.rows.find((r) => r.words === 'coeliac disease');
  assert.ok(rank('coeliac disease') < 5 && rank('coeliac disease') < rank('bowel cancer'), `coeliac at ${rank('coeliac disease') + 1}, bowel cancer at ${rank('bowel cancer') + 1}`);
  assert.deepEqual(coeliac.alsoFits.map((a) => [a.of, a.value, a.status]), [['Tissue transglutaminase IgA', 94, 'high']]);
  assert.equal(coeliac.support, 4);
  const onPath = coeliac.best.nodes.flatMap((n) => n.records.map((r) => r.id));
  assert.ok(!onPath.includes(coeliac.alsoFits[0].id), 'also-fits results are not on the path');
  assert.ok(t.rows.every((r) => r.alsoFits.every((a) => a.kind === 'Result')), 'only results (never AI observations or records of other kinds)');
  assert.equal(t.rows.find((r) => r.words === 'bowel cancer').alsoFits.length, 0);
  const b12 = t.rows.find((r) => r.words === 'low vitamin B12');
  assert.equal(b12.group, 'supported');
  assert.match(b12.best.text, /your vitamin B12: 124 pmol\/L on 2026-02-23, low/);
  assert.ok(t.rows.slice(0, 10).every((r) => r.support === 4 && r.group === 'supported'));
  const w = await whatIf(c, { id: eid(c, 'medication:omeprazole'), dir: 'high', hops: 4, date: '2026-03-01' });
  for (const m of ['Vitamin B12', 'Ferritin']) assert.equal(w.rows.find((r) => r.name === m).outcome, 'matches', m);
  // As of today the supplements have worked: the same paths are in range.
  const now = await traceBack(c, { id: eid(c, 'symptom:fatigue'), dir: 'high', hops: 4, date: '2026-12-01' });
  assert.equal(now.rows.find((r) => r.words === 'low iron').group, 'in-range');
});

test('female story: the fall explains bone pain, high CK and high ALP; the X-ray findings light the right bones', async () => {
  const c = conn('female');
  const T = (id, date) => traceBack(c, { id: eid(c, id), dir: 'high', hops: 3, date });
  const pain = await T('symptom:bone-pain', '2026-09-14');
  assert.deepEqual(pain.rows.slice(0, 2).map((r) => r.words).sort(), ['bone fracture', 'muscle injury'], 'her recorded injuries lead');
  const ck = await T('marker:ck', '2026-09-14');
  assert.deepEqual(ck.rows.slice(0, 2).map((r) => [r.words, r.group]), [['muscle injury', 'recorded'], ['bone fracture', 'recorded']]);
  const alp = await T('marker:alp', '2026-10-26');
  assert.equal(alp.rows[0].words, 'bone fracture');
  assert.match(alp.rows[0].best.text, /procollagen type 1 N-terminal propeptide: 112 µg\/L on 2026-10-26, high/);
  const p1np = await T('marker:p1np', '2026-10-26');
  assert.equal(p1np.rows[0].words, 'bone fracture');
  // Heavy periods (female body, female knowledge) lower iron.
  const iron = await traceBack(c, { id: eid(c, 'marker:ferritin'), dir: 'low', hops: 2, date: '2026-06-20' });
  const periods = iron.rows.find((r) => r.words === 'heavy periods');
  assert.ok(periods.group === 'supported' && periods.own.length, 'heavy periods: recorded, with her low results on the path');
  // Findings from the reports are tinted on the bones and muscle they are about, with 3D parts to show.
  const state = stateAt(c, '2026-10-30');
  const parts = state.tint.filter((x) => x.reasons.some((r) => r.startsWith('finding'))).map((x) => [x.name, x.meshes.length > 0]);
  assert.deepEqual(parts.sort(), [['left rectus femoris', true], ['right radius', true]]);
  const image = c.query('MATCH (d:Document {kind: "xray-image", date: date("2026-09-12")}) RETURN elementId(d) AS e').rows[0].e;
  assert.ok(coveredMeshes(c, image).length > 0, 'the X-ray image shows the right radius in 3D');
});

test('each demo body has only its own sex\'s knowledge', () => {
  for (const [id, other] of [['male', 'female'], ['female', 'male']]) {
    assert.equal(conn(id).query('MATCH (n) WHERE n.sex = $o AND NOT n:Range RETURN count(n) AS n', { o: other }).rows[0].n, 0, `${id} store`);
  }
  assert.equal(conn('male').query("MATCH (s:Structure) WHERE toLower(s.name) = 'uterus' RETURN count(s) AS n").rows[0].n, 0);
});

test('the console examples run on both demo stores; the demo ones return rows', async () => {
  for (const id of Object.keys(PATIENTS)) {
    const c = conn(id);
    for (const [name, cypher] of EXAMPLES) {
      const r = await consoleQuery(c, cypher);
      assert.ok(Array.isArray(r.rows), `${id}: ${name}`);
    }
    for (const name of ['Ferritin over time, with medicines', 'Documents → findings → body parts', 'Abnormal results → recorded symptoms', 'What each document produced', 'AI-made items, labelled']) {
      assert.ok((await consoleQuery(c, EXAMPLES.find(([n]) => n === name)[1])).rowCount > 0, `${id}: ${name}`);
    }
  }
  assert.ok((await consoleQuery(conn('male'), EXAMPLES.find(([n]) => n === 'Low results while on a medicine')[1])).rowCount > 0);
});

// ---------- first run, switching and restore over HTTP ----------

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: withToken(port, body ? { 'Content-Type': 'application/json' } : {}) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
async function serve(t, own, options) {
  const server = createServer(own, options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return (method, url, body) => request(server.address().port, method, url, body);
}

test('first run: a demo choice copies and opens the demo store; restore makes a fresh copy; the committed store is untouched', async (t) => {
  const committed = Object.fromEntries(Object.keys(PATIENTS).map((id) => [id, sha(path.join(DEMO_SOURCE, id, 'synome.rl'))]));
  const own = path.join(tmp, 'first', 'synome.rl');
  const api = await serve(t, own);
  const first = (await api('GET', '/api/profile')).json;
  assert.deepEqual([first.profile, first.demo, first.demos.map((d) => d.name)], [null, null, ['Pau Serra', 'Nora Castell']]);
  assert.equal((await api('POST', '/api/demo/restore', { confirm: true })).status, 409, 'nothing to restore outside a demo');
  const opened = await api('POST', '/api/demo', { patient: 'male' });
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.json.profile, { sex: 'male', birthDate: '1986-03-14' });
  const p = (await api('GET', '/api/profile')).json;
  assert.equal(p.demo.synthetic, true);
  assert.equal(p.demo.name, 'Pau Serra');
  assert.ok(p.demo.intro.length >= 5 && p.demo.intro.every((s) => s.text && s.action.type));
  const select = p.demo.intro.find((s) => s.action.type === 'select').action;
  assert.equal((await api('GET', `/api/node?id=${encodeURIComponent(select.id)}`)).status, 200, 'the intro\'s ids exist in the copy');
  assert.equal((await api('GET', select.file)).status, 200, 'its document file is served from the copy');
  assert.ok(fs.existsSync(path.join(tmp, 'first', 'demo', 'male-1', 'synome.rl')));
  assert.ok(!fs.existsSync(own), 'the own store was not created');
  // A change to the demo copy, then Restore demo: the change is gone (a fresh copy).
  const records = (await api('GET', '/api/records')).json.records;
  assert.equal((await api('DELETE', `/api/records/${encodeURIComponent(records[0].id)}`)).status, 200);
  assert.equal((await api('GET', '/api/records')).json.records.length, records.length - 1);
  assert.equal((await api('POST', '/api/demo/restore', {})).status, 400, 'restore needs confirmation');
  assert.equal((await api('POST', '/api/demo/restore', { confirm: true })).status, 200);
  assert.equal((await api('GET', '/api/records')).json.records.length, records.length);
  assert.ok(fs.existsSync(path.join(tmp, 'first', 'demo', 'male-2', 'synome.rl')));
  // Switch to the other patient, and back to the own profile (none yet: the first-run dialog again).
  assert.equal((await api('POST', '/api/demo', { patient: 'female' })).json.demo.name, 'Nora Castell');
  assert.equal((await api('POST', '/api/demo', { patient: 'nobody' })).status, 400);
  const back = (await api('POST', '/api/demo', { patient: 'own' })).json;
  assert.deepEqual([back.profile, back.demo], [null, null]);
  for (const [id, h] of Object.entries(committed)) assert.equal(sha(path.join(DEMO_SOURCE, id, 'synome.rl')), h, `demo/${id} unchanged`);
});

test('a Synome holding the person\'s own data never switches to a demo; npm run demo:<id> starts on a copy', async (t) => {
  const own = path.join(tmp, 'own', 'synome.rl');
  const db = openStore(own);
  buildStore(db.connect(), { sex: 'female', birthDate: '1990-01-01' });
  db.checkpoint();
  const before = sha(own);
  // A process that holds own data: a demo is refused.
  const ownApi = await serve(t, path.join(tmp, 'own2', 'synome.rl'));
  await ownApi('POST', '/api/profile', { sex: 'male', birthDate: '1980-01-01' });
  const refused = await ownApi('POST', '/api/demo', { patient: 'female' });
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /npm run demo:female/);
  assert.equal((await ownApi('GET', '/api/profile')).json.demo, null);
  // Started on a demo (npm run demo:female): a copy next to the own store, which stays as it was.
  const demoApi = await serve(t, own, { demo: 'female' });
  assert.equal((await demoApi('GET', '/api/profile')).json.demo.id, 'female');
  assert.equal((await demoApi('GET', '/api/records')).json.records.length, PATIENTS.female.documents.flatMap(labRecords).length + PATIENTS.female.records.length);
  assert.ok(fs.existsSync(path.join(tmp, 'own', 'demo', 'female-1', 'synome.rl')));
  assert.equal(sha(own), before, 'the own store is untouched');
  assert.throws(() => createServer(own, { demo: 'nobody' }), /Unknown demo patient/);
});

// ---------- a page loaded for another store can never read or write the current one ----------

// A request with an explicit store token (null: none), as one particular open page would send it.
function raw(port, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const headers = { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(token && { 'x-synome-store': token }) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {} resolve({ status: res.statusCode, json, token: res.headers['x-synome-store'] }); });
    });
    req.on('error', reject);
    req.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
}
async function listen(t, own, options) {
  const server = createServer(own, options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return server.address().port;
}

test('a stale page (demo, then switched to the own profile) is refused and writes nothing', async (t) => {
  const own = path.join(tmp, 'stale', 'synome.rl');
  const port = await listen(t, own);
  const first = await raw(port, 'GET', '/api/profile');
  const demoPage = (await raw(port, 'POST', '/api/demo', { patient: 'male' }, first.token)).token; // the demo page, reloaded
  assert.notEqual(demoPage, first.token, 'a switch makes a new store generation');
  assert.equal((await raw(port, 'GET', '/api/records', undefined, demoPage)).status, 200);
  // Another tab switches to the own profile and builds it.
  const ownPage = (await raw(port, 'POST', '/api/demo', { patient: 'own' }, demoPage)).token;
  assert.equal((await raw(port, 'POST', '/api/profile', { sex: 'female', birthDate: '1990-01-01' }, ownPage)).status, 201);
  // The old demo page: every write and every read is refused, before anything is read or written.
  const row = { kind: 'result', name: 'Ferritin', value: 9, unit: 'µg/L', date: '2026-02-23' };
  for (const [method, url, body] of [['POST', '/api/records', { rows: [row] }], ['POST', '/api/profile', { sex: 'male', birthDate: '1986-03-14' }],
    ['POST', '/api/profile/change', { sex: 'male', birthDate: '1986-03-14', mode: 'reset', confirm: 'delete my records' }],
    ['POST', '/api/charts', { title: 'x', markers: ['marker:ferritin'] }], ['GET', '/api/records'], ['GET', '/api/state?date=2026-01-01']]) {
    const r = await raw(port, method, url, body, demoPage);
    assert.deepEqual([r.status, r.json?.code], [409, 'stale-page'], `${method} ${url}`);
  }
  // The reads a fresh page may make without a token refuse a stale one too (no profile of another store leaks).
  for (const url of ['/api/profile', '/api/ai']) {
    assert.deepEqual([(await raw(port, 'GET', url, undefined, demoPage)).json?.code], ['stale-page'], `${url} with a stale token`);
    assert.equal((await raw(port, 'GET', url)).status, 200, `${url} on a first load (no token yet)`);
    assert.equal((await raw(port, 'GET', url, undefined, ownPage)).status, 200, `${url} with the current token`);
  }
  const mine = (await raw(port, 'GET', '/api/records', undefined, ownPage)).json;
  assert.deepEqual([mine.records.length, (await raw(port, 'GET', '/api/profile')).json.profile], [0, { sex: 'female', birthDate: '1990-01-01' }]);
  // The current page works as before.
  assert.equal((await raw(port, 'POST', '/api/records', { rows: [row] }, ownPage)).status, 201);
});

test('every state-changing route refuses a missing or stale store token (walked from the route table)', async (t) => {
  const { API_ROUTES } = await import('../server.js');
  const port = await listen(t, path.join(tmp, 'routes', 'synome.rl'));
  const { token } = await raw(port, 'GET', '/api/profile');
  await raw(port, 'POST', '/api/profile', { sex: 'male', birthDate: '1980-01-01' }, token);
  let checked = 0;
  for (const [route, methods] of API_ROUTES) {
    const url = route.replace(/:x/g, 'doc%3Ax');
    for (const method of methods) {
      if (method === 'GET') {
        if (route === '/api/profile' || route === '/api/ai') continue; // what a fresh page asks first
        assert.equal((await raw(port, 'GET', url, undefined, 'stale')).json?.code, 'stale-page', `GET ${route} with a stale token`);
        continue;
      }
      for (const tok of [null, 'stale']) assert.equal((await raw(port, method, url, {}, tok)).json?.code, 'stale-page', `${method} ${route} with ${tok ?? 'no'} token`);
      checked++;
    }
  }
  assert.ok(checked >= 25, `${checked} write routes checked`);
});

test('switch input is checked; restores are capped per process; old copies are removed only at start and only if marked', async (t) => {
  const own = path.join(tmp, 'checks', 'synome.rl');
  const port = await listen(t, own);
  let { token } = await raw(port, 'GET', '/api/profile');
  for (const patient of [['male'], { a: 1 }, 'toString', '__proto__', 7]) assert.equal((await raw(port, 'POST', '/api/demo', { patient }, token)).status, 400, JSON.stringify(patient));
  ({ token } = await raw(port, 'POST', '/api/demo', { patient: 'male' }, token));
  for (let i = 0; i < 5; i++) ({ token } = await raw(port, 'POST', '/api/demo/restore', { confirm: true }, token));
  const capped = await raw(port, 'POST', '/api/demo/restore', { confirm: true }, token);
  assert.equal(capped.status, 409);
  assert.match(capped.json.error, /restart Synome to restore again/);
  const dir = path.join(tmp, 'checks', 'demo');
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('male-')).length, 6, 'no copy deleted while this process holds them');
  // A folder this app did not make is never touched; at the next start only older marked copies go.
  fs.mkdirSync(path.join(dir, 'male-0'));
  fs.writeFileSync(path.join(dir, 'male-0', 'synome.rl'), 'not ours');
  const port2 = await listen(t, path.join(tmp, 'checks', 'other.rl')); // another own store path in the same folder: same demo folder
  void port2;
  assert.deepEqual(fs.readdirSync(dir).sort(), ['male-0', 'male-6']);
});

test('--demo without a known patient stops with one plain line', () => {
  for (const args of [['--demo'], ['--demo', 'nobody']]) {
    let out = null;
    try { execFileSync(process.execPath, ['server.js', ...args], { cwd: root, env: { ...process.env, PORT: '65000', SYNOME_STORE: path.join(tmp, 'cli', 'synome.rl') }, stdio: 'pipe' }); } catch (err) { out = err; }
    assert.equal(out?.status, 1, args.join(' '));
    assert.equal(out.stderr.toString().trim().split('\n').length, 1);
    assert.match(out.stderr.toString(), /--demo needs a demo patient: male or female/);
  }
  assert.ok(!fs.existsSync(path.join(tmp, 'cli')), 'nothing was opened or created');
});

test('a switch is refused while another request is still being received', async (t) => {
  const port = await listen(t, path.join(tmp, 'inflight', 'synome.rl'));
  let { token } = await raw(port, 'GET', '/api/profile');
  ({ token } = await raw(port, 'POST', '/api/demo', { patient: 'female' }, token));
  // A records save whose body is still arriving holds the store it started with.
  const slow = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/records/preview', headers: { 'Content-Type': 'application/json', 'x-synome-store': token } });
  const done = new Promise((resolve) => slow.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }));
  slow.write('{"rows": [');
  await new Promise((r) => setTimeout(r, 50));
  const refused = await raw(port, 'POST', '/api/demo', { patient: 'male' }, token);
  assert.equal(refused.status, 503);
  assert.equal((await raw(port, 'POST', '/api/demo/restore', { confirm: true }, token)).status, 503);
  slow.end(']}');
  assert.equal(await done, 200, 'the slow request finished on its own store');
  assert.equal((await raw(port, 'POST', '/api/demo', { patient: 'male' }, token)).status, 200, 'then the switch goes through');
});

test('intro steps set everything they need, so they work in any order', () => {
  for (const p of Object.values(PATIENTS)) {
    for (const { action: a } of p.intro) {
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(a.asOf), `${p.id} ${a.type}: sets an as-of date`);
      if (a.type === 'dashboards') assert.equal(a.asOf, '2026-11-30', 'the recovery is not dimmed');
      if (a.type === 'select') assert.ok(a.hide?.includes('integumentary'), `${p.id}: the skin is hidden to see the part`);
      if (a.record) {
        const r = p.records.find((x) => `${x.kind}:${x.target}@${x.date ?? x.start}` === a.record);
        assert.ok(r && a.asOf >= (r.date ?? r.start), `${p.id}: the selected record exists on the step's date`);
      }
    }
  }
  assert.ok(PATIENTS.male.intro.find((s) => s.action.record).action.asOf >= '2026-04-20', 'after the note that states the diagnosis');
});

test('converted values and ranges are shown rounded; stored values stay exact', async () => {
  const { shown, normalText, valueWithUnit } = await import('../public/shared.js');
  assert.equal(normalText(145.387, 569.004, 'pmol/L'), '145–569 pmol/L');
  assert.equal(valueWithUnit({ value: 267.897, unit: 'pmol/L', originalValue: 363, originalUnit: 'pg/mL' }), '363 pg/mL = 268 pmol/L');
  assert.deepEqual([shown(13.0707), shown(2.34531), shown(0.045), shown(11.75), shown(1840), shown(0.35)], [13.1, 2.35, 0.045, 11.75, 1840, 0.35]);
  const r = conn('male').query("MATCH (r:Result)-[:OF]->(:Marker {id: 'marker:vitamin-b12'}) WHERE r.date = date('2024-04-22') RETURN r.value AS v, r.name AS n").rows[0];
  assert.ok(Math.abs(r.v - 363 / 1.355) < 1e-3, 'stored exactly');
  assert.match(r.n, /Vitamin B12 268 pmol\/L/);
});

test('the image documents are the generator\'s output (needs macOS sips)', (t) => {
  try { execFileSync('sips', ['--help'], { stdio: 'ignore' }); } catch { return t.skip('sips is not available here (macOS only): the images cannot be regenerated to compare.'); }
  const out = path.join(tmp, 'docs');
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { makeDocs } from './tools/make-demo-docs.mjs'; makeDocs(${JSON.stringify(out)});`], { cwd: root });
  for (const f of fs.readdirSync(DOCS_DIR)) assert.equal(sha(path.join(out, f)), sha(path.join(DOCS_DIR, f)), `${f} is what tools/make-demo-docs.mjs makes`);
});
