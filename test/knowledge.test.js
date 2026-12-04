// The AI-drafted body-knowledge layer: seed integrity, ranges, causal content, upgrade and refresh.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { spawn } from 'node:child_process';
import { openStore, buildStore, readAtlas, search, coveredMeshes, getNode } from '../store.js';
import { compileSeed, SEED, SEED_VERSION, pickRange, ageOn, rangeText, markerRanges, refreshKnowledge, ensureKnowledge, loadKnowledge } from '../knowledge.js';
import { createServer } from '../server.js';
import { saveRecords, createDocument } from '../records.js';
// No key and no network in tests, whatever the environment holds (the chat is tested with a fake client).
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-knowledge-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const structuresOf = (sex) => new Map(readAtlas(sex).concepts.map((c) => [c.id, { name: c.name, eid: c.id }]));
const stores = {};
function store(sex) {
  if (!stores[sex]) {
    const conn = openStore(path.join(tmp, `${sex}.rl`)).connect();
    buildStore(conn, { sex, birthDate: '1980-05-01' });
    stores[sex] = conn;
  }
  return stores[sex];
}
const one = (conn, q, p) => conn.query(q, p).rows[0]?.n;
const eidOf = (conn, id) => conn.query('MATCH (n {id: $id}) RETURN elementId(n) AS e', { id }).rows[0]?.e;

// ---------- seed integrity ----------
for (const sex of ['male', 'female']) {
  test(`seed compiles cleanly against the ${sex} anatomy, with the expected sizes`, () => {
    const { nodes, ranges, links, problems } = compileSeed(sex, structuresOf(sex));
    assert.deepEqual(problems, []);
    const count = (kind) => nodes.filter((n) => n.id.startsWith(kind + ':')).length;
    const within = (kind, lo, hi) => assert.ok(count(kind) >= lo && count(kind) <= hi, `${kind}: ${count(kind)}`);
    within('marker', 130, 170); within('condition', 80, 120); within('symptom', 60, 100); within('medication', 80, 120);
    within('system', 8, 20); within('process', 25, 60); within('molecule', 40, 100);
    assert.ok(ranges.length >= count('marker'));
    assert.ok(links.filter((l) => l.type === 'RAISES' || l.type === 'LOWERS').length > 600);
  });

  test(`${sex} store: knowledge loaded, no genes, sex-restricted items only where they belong`, () => {
    const conn = store(sex);
    const other = sex === 'male' ? 'female' : 'male';
    assert.equal(one(conn, 'MATCH (n:Gene) RETURN count(n) AS n'), 0);
    assert.equal(one(conn, 'MATCH (p:Profile) RETURN p.seedVersion AS n'), SEED_VERSION);
    assert.equal(one(conn, 'MATCH (n {sex: $other}) WHERE n.source = "seed" AND NOT n:Range RETURN count(n) AS n', { other }), 0);
    const has = (id) => one(conn, 'MATCH (n {id: $id}) RETURN count(n) AS n', { id }) === 1;
    assert.equal(has('marker:psa'), sex === 'male');
    assert.equal(has('condition:prostate-cancer'), sex === 'male');
    assert.equal(has('marker:hcg'), sex === 'female');
    assert.equal(has('condition:pregnancy'), sex === 'female');
    assert.equal(has('marker:ferritin'), true);
    // Every seed node (ranges included) has a link; every marker has a unit and a range.
    assert.equal(one(conn, "MATCH (n) WHERE n.source = 'seed' AND NOT (n)--() RETURN count(n) AS n"), 0);
    assert.equal(one(conn, "MATCH (m:Marker) WHERE m.unit IS NULL OR NOT (m)-[:HAS_RANGE]->(:Range) RETURN count(m) AS n"), 0);
    // Every link to anatomy reached a Structure, and every seed relationship is marked as seed.
    assert.ok(one(conn, 'MATCH (:Process)-[r:OCCURS_IN]->(:Structure) RETURN count(r) AS n') > 30);
    assert.equal(one(conn, "MATCH (a)-[r]->() WHERE a.source = 'seed' AND r.source IS NULL RETURN count(r) AS n"), 0);
  });
}

test('the seed validator lists every problem instead of dropping anything', () => {
  const marker = (id, ranges) => ({ id, name: 'X', description: 'A test marker for validation.', unit: 'u', ranges, MEASURES: ['molecule:iron'] });
  const seed = {
    nodes: [
      { id: 'molecule:iron', name: 'Iron', description: 'Test molecule for validation.', PRODUCED_BY: ['FMA7197 liver', 'FMA7197 spleen', 'FMA0 nowhere', { male: 'FMA9600 prostate', female: 'FMA9600 prostate' }] },
      { id: 'molecule:iron', name: 'Iron again', description: 'Duplicate id for validation.' },
      marker('marker:a', [['any', 18, null, 5, 1], ['male', 30, 50, 1, 2], ['any', 40, null, 1, 2], ['other', 1, 2, 1, 2]]),
      marker('marker:b', []),
      { id: 'condition:c', name: 'C', description: 'A female-only condition.', sex: 'female' },
      { id: 'condition:d', name: 'D', description: 'A male-only condition.', sex: 'male' },
      { id: 'gene:x', name: 'G', description: 'Genes are not seeded.' },
    ],
    causal: [['condition:c', '+', 'condition:d', 'Cross-sex link.'], ['molecule:iron', '+', 'molecule:nope', 'Unknown target.'], ['molecule:iron', '*', 'marker:a', 'Bad sign.']],
  };
  const { problems } = compileSeed('female', structuresOf('female'), seed);
  const text = problems.join('\n');
  for (const expected of [/Duplicate id molecule:iron/, /FMA7197 is "liver" in the female store, not "spleen"/, /"FMA0 nowhere" not found in the female store/,
    /"FMA9600 prostate" not found in the female store/, /low 5 is not below high 1/, /overlap/, /sex must be any, male or female/, /marker:b: no normal range/,
    /links a female-only and a male-only node/, /unknown molecule:nope/, /sign must be/, /Bad id "gene:x"/, /condition:c: no links/]) {
    assert.match(text, expected);
  }
  // Loading refuses a seed with problems, listing them, and the store is left as it was (the caller rolls back).
  const conn = openStore(path.join(tmp, 'bad.rl')).connect();
  assert.throws(() => loadKnowledge(conn, 'male'), /does not fit the male store/); // no anatomy at all: every reference fails
  assert.equal(one(conn, 'MATCH (n) RETURN count(n) AS n'), 0);
});

// ---------- ranges ----------
test('pickRange: sex, age band edges, child vs adult, one-sided and missing ranges', () => {
  const seed = (id) => SEED.nodes.find((n) => n.id === id).ranges.map(([sex, ageMin, ageMax, low, high]) => ({ sex, ageMin, ageMax, low, high }));
  const hb = seed('marker:haemoglobin');
  assert.deepEqual([pickRange(hb, 'male', 40).low, pickRange(hb, 'female', 40).low], [130, 120]);
  assert.equal(pickRange(hb, 'female', 18).low, 120); // ageMin is inclusive
  assert.equal(pickRange(hb, 'female', 17), null); // 12–17: no band in the seed
  assert.equal(pickRange(hb, 'male', 8).low, 115); // child band applies to both sexes
  assert.equal(pickRange(hb, 'male', 12), null); // ageMax is exclusive
  const esr = seed('marker:esr');
  assert.deepEqual([pickRange(esr, 'female', 49).high, pickRange(esr, 'female', 50).high], [20, 30]);
  assert.equal(pickRange(esr, 'male', 49).low, null); // one-sided: upper limit only
  assert.equal(pickRange(seed('marker:egfr'), 'male', 60).high, null); // one-sided: lower limit only
  const psa = seed('marker:psa');
  assert.equal(pickRange(psa, 'male', 35), null);
  assert.deepEqual([45, 55, 65, 80].map((a) => pickRange(psa, 'male', a).high), [2.5, 3.5, 4.5, 6.5]);
  assert.equal(pickRange(seed('marker:p1np'), 'male', 40), null); // female bands only
  assert.equal(pickRange(seed('marker:alp'), 'female', 8).high, 400);
  assert.equal(pickRange(seed('marker:alp'), 'female', 30).high, 130);
  assert.equal(ageOn('1980-05-01', '2026-04-30'), 45);
  assert.equal(ageOn('1980-05-01', '2026-05-01'), 46);
  assert.equal(ageOn('2000-02-29', '2026-02-28'), 25);
  assert.equal(rangeText({ sex: 'female', ageMin: 18, ageMax: null, low: 15, high: 150, unit: 'µg/L' }), 'female, age 18+: 15–150 µg/L');
  assert.equal(rangeText({ sex: 'any', ageMin: 18, ageMax: 75, low: null, high: 125, unit: 'ng/L' }), 'everyone, age 18 to under 75: up to 125 ng/L');
});

test('markerRanges reads the store for a profile and a date', () => {
  const conn = store('female');
  const r = markerRanges(conn, { id: 'marker:ferritin' }, { sex: 'female', birthDate: '1990-06-15' }, '2026-06-14');
  assert.equal(r.age, 35);
  assert.deepEqual([r.applicable.low, r.applicable.high, r.applicable.unit], [15, 150, 'µg/L']);
  assert.deepEqual(r.all.map((x) => x.sex), ['female', 'male']);
  const fsh = (date) => markerRanges(conn, { id: 'marker:fsh' }, { sex: 'female', birthDate: '1970-01-01' }, date).applicable;
  assert.equal(fsh('2014-12-31').high, 12.5); // 44
  assert.equal(fsh('2020-01-01'), null); // 50: between the premenopausal and postmenopausal bands
  assert.equal(fsh('2026-01-01').low, 25.8); // 56
});

// ---------- causal content ----------
const signs = (conn, from, to, hops) => conn.query(`MATCH p = (a {id: $from})-[:RAISES|LOWERS]->{1,${hops}}(b {id: $to})
  WHERE all(x IN nodes(p) WHERE single(y IN nodes(p) WHERE y = x))
  RETURN [n IN nodes(p) | n.id] AS ids, reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS sign`, { from, to }).rows;
const pathSign = (rows, ids) => rows.find((r) => r.ids.join() === ids.join())?.sign;

for (const sex of ['male', 'female']) {
  test(`causal paths with the right signs (${sex})`, () => {
    const conn = store(sex);
    // Omeprazole lowers stomach acid and so B12 absorption: every path to B12 is negative.
    const b12 = signs(conn, 'medication:omeprazole', 'molecule:vitamin-b12', 5);
    assert.ok(b12.length > 0 && b12.every((r) => r.sign === -1), JSON.stringify(b12));
    assert.equal(pathSign(b12, ['medication:omeprazole', 'process:gastric-acid-secretion', 'process:b12-absorption', 'molecule:vitamin-b12']), -1);
    // ... and haemoglobin, through B12 and through iron. (A positive path also exists: less acid, fewer bleeding ulcers.)
    const hb = signs(conn, 'medication:omeprazole', 'molecule:haemoglobin', 5);
    assert.equal(pathSign(hb, ['medication:omeprazole', 'process:gastric-acid-secretion', 'process:b12-absorption', 'molecule:vitamin-b12', 'process:erythropoiesis', 'molecule:haemoglobin']), -1);
    assert.equal(pathSign(hb, ['medication:omeprazole', 'process:gastric-acid-secretion', 'process:iron-absorption', 'molecule:iron', 'molecule:haemoglobin']), -1);
    // Low iron causes fatigue: iron lowers fatigue along every path.
    const fatigue = signs(conn, 'molecule:iron', 'symptom:fatigue', 3);
    assert.ok(fatigue.length >= 2 && fatigue.every((r) => r.sign === -1), JSON.stringify(fatigue));
    // Poor gut absorption (coeliac disease) lowers iron, vitamin D and calcium.
    for (const to of ['molecule:iron', 'molecule:vitamin-d', 'molecule:calcium', 'molecule:folate']) {
      assert.ok(signs(conn, 'condition:coeliac-disease', to, 3).some((r) => r.sign === -1), to);
    }
    // Trauma: a fracture raises bone pain, bone formation (P1NP), CK (muscle) and inflammation (CRP).
    assert.equal(pathSign(signs(conn, 'condition:fracture', 'symptom:bone-pain', 1), ['condition:fracture', 'symptom:bone-pain']), 1);
    assert.equal(pathSign(signs(conn, 'condition:fracture', 'process:bone-formation', 2), ['condition:fracture', 'process:fracture-healing', 'process:bone-formation']), 1);
    assert.equal(one(conn, "MATCH (:Marker {id: 'marker:p1np'})-[:MEASURES]->(:Process {id: 'process:bone-formation'}) RETURN count(*) AS n"), 1);
    assert.equal(pathSign(signs(conn, 'condition:fracture', 'molecule:creatine-kinase', 2), ['condition:fracture', 'condition:muscle-injury', 'molecule:creatine-kinase']), 1);
    assert.equal(one(conn, "MATCH (:Marker {id: 'marker:ck'})-[:MEASURES]->(:Molecule {id: 'molecule:creatine-kinase'}) RETURN count(*) AS n"), 1);
    assert.ok(signs(conn, 'condition:fracture', 'molecule:crp', 2).some((r) => r.sign === 1));
    assert.ok(signs(conn, 'medication:ibuprofen', 'symptom:bone-pain', 2).every((r) => r.sign === -1));
    // Poor gut absorption (the generic condition) lowers ferritin, B12 and vitamin D, and raises fatigue.
    for (const [to, sign, hops] of [['molecule:ferritin', -1, 4], ['molecule:vitamin-b12', -1, 3], ['molecule:vitamin-d', -1, 3], ['symptom:fatigue', 1, 4]]) {
      const rows = signs(conn, 'condition:malabsorption', to, hops);
      assert.ok(rows.length > 0 && rows.every((r) => r.sign === sign), `malabsorption -> ${to}: ${JSON.stringify(rows)}`);
    }
    assert.ok(signs(conn, 'condition:coeliac-disease', 'condition:malabsorption', 1).length === 1);
    // Every specific anaemia raises the umbrella; low haemoglobin is anaemia.
    assert.equal(one(conn, "MATCH (c:Condition)-[:RAISES]->(:Condition {id: 'condition:anaemia'}) RETURN count(c) AS n"), 6);
    assert.equal(pathSign(signs(conn, 'molecule:haemoglobin', 'condition:anaemia', 1), ['molecule:haemoglobin', 'condition:anaemia']), -1);
    // Conditions that cause fatigue in practice say so directly (not only through a misleading longer path).
    for (const c of ['condition:hyperthyroidism', 'condition:hypothyroidism', 'condition:cushings-syndrome']) {
      assert.equal(pathSign(signs(conn, c, 'symptom:fatigue', 1), [c, 'symptom:fatigue']), 1, c);
    }
    // No one-directional sign from a level whose both extremes cause the symptom.
    assert.equal(one(conn, "MATCH (m:Molecule)-[:RAISES|LOWERS]->(:Symptom) WHERE m.id IN ['molecule:sodium', 'molecule:potassium'] RETURN count(*) AS n"), 0);
    assert.equal(one(conn, "MATCH (:Molecule {id: 'molecule:glucose'})-[:RAISES|LOWERS]->(:Symptom {id: 'symptom:blurred-vision'}) RETURN count(*) AS n"), 0);
    // Medicines TARGET their mechanism; side effects are causal links.
    assert.equal(one(conn, "MATCH (m:Medication)-[:TARGETS]->(:Process {id: 'process:pain-signalling'}) WHERE m.id IN ['medication:codeine', 'medication:morphine', 'medication:tramadol'] RETURN count(m) AS n"), 3);
    assert.equal(one(conn, "MATCH (:Medication {id: 'medication:morphine'})-[:LOWERS]->(:Process {id: 'process:ventilation'}) RETURN count(*) AS n"), 1);
    // TSH / T4 feedback loop.
    assert.equal(one(conn, "MATCH (:Molecule {id: 'molecule:tsh'})-[:RAISES]->(:Molecule {id: 'molecule:thyroxine'})-[:LOWERS]->(:Molecule {id: 'molecule:tsh'}) RETURN count(*) AS n"), 1);
    // Every relationship on a causal link says how.
    assert.equal(one(conn, 'MATCH ()-[r:RAISES|LOWERS]->() WHERE r.how IS NULL OR size(r.how) < 5 RETURN count(r) AS n'), 0);
  });

  test(`every symptom traces back to a condition, every marker reaches the causal network (${sex})`, () => {
    const conn = store(sex);
    const orphans = conn.query(`MATCH (s:Symptom) WHERE NOT EXISTS { MATCH (:Condition)-[:RAISES|LOWERS]->{1,4}(s) } RETURN s.id AS id`).rows.map((r) => r.id);
    assert.deepEqual(orphans, []);
    const loose = conn.query(`MATCH (m:Marker) WHERE NOT (m)-[:RAISES|LOWERS]-() AND NOT EXISTS { MATCH (m)-[:MEASURES]->(t) WHERE (t)-[:RAISES|LOWERS]-() } RETURN m.id AS id`).rows.map((r) => r.id);
    assert.deepEqual(loose, []);
    const noCause = conn.query('MATCH (n) WHERE (n:Condition OR n:Symptom OR n:Medication OR n:Process OR n:Molecule) AND NOT (n)-[:RAISES|LOWERS]-() RETURN n.id AS id').rows;
    assert.deepEqual(noCause, []);
  });
}

test('exactly the known two-node feedback loops exist, and both links of each are marked', () => {
  const conn = store('female');
  const rows = conn.query(`MATCH (a)-[r1:RAISES|LOWERS]->(b)-[r2:RAISES|LOWERS]->(a) WHERE a.id < b.id
    RETURN a.id + ' / ' + b.id AS pair, r1.loop AS l1, r2.loop AS l2 ORDER BY pair`).rows;
  assert.deepEqual(rows.map((r) => [r.pair, r.l1]), [
    ['molecule:acth / molecule:cortisol', 'cortisol feedback'],
    ['molecule:calcitriol / molecule:parathyroid-hormone', 'vitamin D and PTH feedback'],
    ['molecule:calcium / molecule:parathyroid-hormone', 'calcium feedback'],
    ['molecule:gastrin / process:gastric-acid-secretion', 'stomach acid feedback'],
    ['molecule:glucose / molecule:insulin', 'blood sugar feedback'],
    ['molecule:lh / molecule:testosterone', 'testosterone feedback'],
    ['molecule:parathyroid-hormone / molecule:phosphate', 'phosphate and PTH feedback'],
    ['molecule:thyroxine / molecule:tsh', 'thyroid feedback'],
  ]);
  assert.ok(rows.every((r) => r.l1 === r.l2));
  assert.equal(one(conn, 'MATCH ()-[r]->() WHERE r.loop IS NOT NULL RETURN count(r) AS n'), 16);
  const tsh = conn.query("MATCH (n {id: 'molecule:tsh'}) RETURN elementId(n) AS e").rows[0].e;
  assert.ok(getNode(conn, tsh).groups.some((g) => g.nodes.some((n) => n.loop === 'thyroid feedback')));
});

test('no alias is shared by two nodes of the same kind (it would mis-map lab results)', () => {
  const seen = new Map();
  for (const n of SEED.nodes) {
    for (const a of n.aliases ?? []) {
      const key = `${n.id.split(':')[0]}|${a.toLowerCase()}`;
      seen.set(key, [...(seen.get(key) ?? []), n.id]);
    }
  }
  assert.deepEqual([...seen].filter(([, ids]) => ids.length > 1), []);
  const aliases = (id) => SEED.nodes.find((n) => n.id === id).aliases.map((a) => a.toLowerCase());
  for (const [id, gone] of [['marker:nt-probnp', 'bnp'], ['marker:free-t4', 't4'], ['marker:free-t4', 'thyroxine'], ['marker:free-t3', 't3'],
    ['medication:alfacalcidol', 'calcitriol'], ['condition:atherosclerosis', 'angina']]) assert.ok(!aliases(id).includes(gone), `${id} ${gone}`);
  assert.deepEqual(SEED.nodes.find((n) => n.id === 'marker:urea').alt, ['mg/dL BUN', 2.8]); // BUN is findable and tied to its conversion
});

// ---------- search and 3D ----------
test('search finds knowledge by alias and shows its type; 3D highlight of knowledge nodes', () => {
  const conn = store('male');
  for (const [q, id] of [['ALT', 'marker:alt'], ['gpt', 'marker:alt'], ['Hb', 'marker:haemoglobin'], ['TSH', 'marker:tsh'], ['ferritin', 'marker:ferritin'],
    ['omeprazole', 'medication:omeprazole'], ['fatigue', 'symptom:fatigue'], ['anemia', 'condition:anaemia'], ['anaemia', 'condition:anaemia'],
    ['malabsorption', 'condition:malabsorption'], ['poor absorption', 'condition:malabsorption'], ['celiac disease', 'condition:coeliac-disease']]) {
    const hits = search(conn, q);
    assert.ok(hits.length > 0, q);
    if (id) assert.equal(hits[0].id, eidOf(conn, id), `${q}: ${hits.map((h) => h.name).join(', ')}`);
  }
  assert.ok(search(conn, 'statin').some((h) => h.id === eidOf(conn, 'medication:atorvastatin')), 'drug class is searchable');
  assert.ok(search(conn, 'PPI').some((h) => h.id === eidOf(conn, 'medication:omeprazole')));
  assert.deepEqual(search(conn, 'ALT').slice(0, 2).map((h) => h.labels[0]).sort(), ['Marker', 'Molecule']);
  assert.equal(search(conn, 'stomach')[0].labels[0], 'Structure');
  const meshes = (id) => coveredMeshes(conn, eidOf(conn, id)).map((m) => m.id).sort();
  const liver = coveredMeshes(conn, conn.query("MATCH (s:Structure {fma: 'FMA7197'}) RETURN elementId(s) AS e").rows[0].e).map((m) => m.id).sort();
  assert.deepEqual(meshes('marker:alt'), liver); // marker -> measures enzyme -> made in liver
  // -> acts on acid secretion (stomach), treats reflux and ulcers (oesophagus, stomach, duodenum)
  const omeprazole = meshes('medication:omeprazole');
  assert.ok(omeprazole.includes('FJ2564') && omeprazole.length < 10, omeprazole.join());
  assert.ok(meshes('condition:fracture').length > 100); // located in bone
  assert.deepEqual(meshes('symptom:fatigue'), []);
});

// ---------- upgrade and refresh ----------
function runChild(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
  });
}
function request(port, urlPath, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: withToken(port, body ? { 'Content-Type': 'application/json' } : {}) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('an anatomy-only store gains the knowledge layer and the wider search index at startup', async (t) => {
  const file = path.join(tmp, 'old', 'synome.rl');
  // Recreate what a store built before this feature looked like, in another process that then releases the file.
  const out = await runChild(`import { openStore, buildStore } from ${JSON.stringify(new URL('../store.js', import.meta.url).href)};
    const c = openStore(${JSON.stringify(file)}).connect();
    buildStore(c, { sex: 'female', birthDate: '1990-03-04' });
    c.query("MATCH (n) WHERE n.source = 'seed' DETACH DELETE n");
    c.query('MATCH (p:Profile) REMOVE p.seedVersion');
    c.query('DROP INDEX node_name');
    c.query('CREATE FULLTEXT INDEX node_name FOR (n:Structure|Mesh) ON EACH [n.name]');
    console.log(c.query('MATCH (n) RETURN count(n) AS n').rows[0].n);`);
  assert.equal(Number(out), readAtlas('female').concepts.length + readAtlas('female').parts.length + 1);
  const server = createServer(file);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const hit = (await request(port, '/api/search?q=ALT')).json.results[0];
  assert.equal(hit.name, 'Alanine aminotransferase');
  const marker = (await request(port, `/api/search?q=ferritin`)).json.results.find((r) => r.labels[0] === 'Marker');
  const node = (await request(port, `/api/node?id=${encodeURIComponent(marker.id)}`)).json;
  assert.equal(node.node.properties.source, 'seed');
  assert.equal(node.ranges.applicable.sex, 'female');
  assert.equal(node.ranges.applicable.low, 15);
  assert.equal(node.ranges.all.length, 2);
  assert.ok(node.groups.some((g) => g.type === 'HAS_RANGE'));
  assert.ok((await request(port, `/api/search?q=uterus`)).json.results.some((r) => r.name === 'uterus'));
  assert.equal((await request(port, `/api/search?q=PSA`)).json.results.filter((r) => r.labels[0] === 'Marker' && r.name.includes('Prostate')).length, 0);
  // A knowledge node lights up its anatomy in 3D.
  assert.ok((await request(port, `/api/meshes?id=${encodeURIComponent(marker.id)}`)).json.meshes.length > 0);
});

test('API: a marker node carries its ranges; other nodes do not', async (t) => {
  const server = createServer(path.join(tmp, 'http', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal((await request(port, '/api/profile', { method: 'POST', body: '{"sex":"male","birthDate":"1950-02-01"}' })).status, 201);
  const psa = (await request(port, '/api/search?q=PSA')).json.results.find((r) => r.labels[0] === 'Marker');
  const node = (await request(port, `/api/node?id=${encodeURIComponent(psa.id)}`)).json;
  assert.equal(node.ranges.applicable.high, 6.5); // over 70
  assert.equal(node.ranges.applicable.name, 'male, age 70+: up to 6.5 µg/L');
  const med = (await request(port, '/api/search?q=omeprazole')).json.results[0];
  assert.equal((await request(port, `/api/node?id=${encodeURIComponent(med.id)}`)).json.ranges, undefined);
  assert.equal((await request(port, '/api/search?q=hcg')).json.results.filter((r) => r.labels[0] === 'Marker').length, 0);
});

test('a seed refresh keeps anatomy, profile and non-seed nodes, and re-attaches their links by id', () => {
  const conn = openStore(path.join(tmp, 'refresh.rl')).connect();
  buildStore(conn, { sex: 'male', birthDate: '1980-05-01' });
  const before = conn.query("MATCH (n) WHERE n.source = 'seed' RETURN count(n) AS n").rows[0].n;
  const rels = (q) => one(conn, q);
  const anatomy = () => conn.query('MATCH (n) WHERE n.source IS NULL RETURN count(n) AS n').rows[0].n;
  const anatomyBefore = anatomy();
  const oldFerritin = eidOf(conn, 'marker:ferritin');
  // A personal result linked to a seed marker, an AI-added link between seed nodes, and an AI note pointing at anatomy.
  conn.query(`MATCH (m {id: 'marker:ferritin'}), (i {id: 'molecule:iron'}), (z {id: 'symptom:restless-legs'}), (s:Structure {fma: 'FMA7197'})
    CREATE (r:Result {source: 'personal', value: 8, unit: 'µg/L'})-[:RESULT_OF {on: date('2026-01-02'), note: 'fasting'}]->(m)
    CREATE (z)-[:MENTIONED_WITH {source: 'ai', reason: 'test'}]->(i)
    CREATE (:Note {source: 'ai', name: 'liver note'})-[:ABOUT]->(s)`);
  // Real personal records (feature 5): a result, a medication taken, from a document.
  const doc = createDocument(conn, path.join(tmp, 'refresh.rl'), { kind: 'lab-report', date: '2026-01-02', text: 'Ferritin 8 µg/L' }).documents[0].id;
  const recIds = saveRecords(conn, { documentId: doc, rows: [{ kind: 'result', name: 'ferritin', value: 8, unit: 'µg/L', date: '2026-01-02' },
    { kind: 'taking', name: 'omeprazole', dose: '20 mg', start: '2026-01-01' }] }).saved;
  conn.query("MATCH (p:Profile) SET p.seedVersion = 'old'");
  assert.equal(ensureKnowledge(conn), true);
  assert.deepEqual(conn.query(`MATCH (d:Document {id: $doc})<-[:FROM]-(r:Record)-[:OF {source: 'user'}]->(t) WHERE r.id IN $ids
    RETURN t.id AS t, t.source AS s ORDER BY t`, { ids: recIds, doc }).rows, [{ t: 'marker:ferritin', s: 'seed' }, { t: 'medication:omeprazole', s: 'seed' }]);
  assert.equal(conn.query("MATCH (r:Result {status: 'low', rangeSource: 'graph'}) RETURN count(r) AS n").rows[0].n, 1);
  assert.equal(ensureKnowledge(conn), false); // now current
  assert.equal(one(conn, "MATCH (n) WHERE n.source = 'seed' RETURN count(n) AS n"), before);
  assert.notEqual(eidOf(conn, 'marker:ferritin'), oldFerritin, 'seed nodes were recreated');
  assert.equal(anatomy(), anatomyBefore); // anatomy and profile untouched
  assert.equal(one(conn, "MATCH (n) WHERE n.source IN ['personal', 'ai'] RETURN count(n) AS n"), 2); // the Result and the Note survive
  assert.equal(one(conn, "MATCH (n) WHERE n.source = 'user' RETURN count(n) AS n"), 3); // two records and their document
  const kept = conn.query("MATCH (:Result {value: 8})-[r:RESULT_OF]->(m:Marker) RETURN m.id AS id, r.note AS note, toString(r.on) AS on").rows;
  assert.deepEqual(kept, [{ id: 'marker:ferritin', note: 'fasting', on: '2026-01-02' }]);
  assert.equal(rels("MATCH (:Symptom {id: 'symptom:restless-legs'})-[r:MENTIONED_WITH {reason: 'test'}]->(:Molecule {id: 'molecule:iron'}) RETURN count(r) AS n"), 1);
  assert.equal(rels("MATCH (:Note)-[:ABOUT]->(:Structure {fma: 'FMA7197'}) RETURN count(*) AS n"), 1);
  assert.equal(one(conn, 'MATCH (p:Profile) RETURN p.seedVersion AS n'), SEED_VERSION);
  assert.equal(one(conn, 'MATCH (p:Profile) RETURN toString(p.birthDate) AS n'), '1980-05-01');

  // A link to a seed node that the new seed no longer has: the refresh refuses and changes nothing.
  conn.query(`CREATE (:Marker {id: 'marker:retired', name: 'Retired', source: 'seed'})<-[:RESULT_OF]-(:Result {source: 'personal', value: 1})`);
  const snapshot = conn.query('MATCH (n) RETURN count(n) AS n').rows[0].n;
  assert.throws(() => refreshKnowledge(conn, 'male'), /would orphan links to: marker:retired/);
  assert.equal(conn.query('MATCH (n) RETURN count(n) AS n').rows[0].n, snapshot);
  assert.equal(one(conn, "MATCH (:Result)-[:RESULT_OF]->(m {id: 'marker:retired'}) RETURN count(m) AS n"), 1);
});

test('a startup that cannot update the body knowledge says why in one line and exits 1, leaving the store unchanged', async () => {
  const file = path.join(tmp, 'stuck', 'synome.rl');
  const storeUrl = JSON.stringify(new URL('../store.js', import.meta.url).href);
  const count = `console.log(c.query('MATCH (n) RETURN count(n) AS n').rows[0].n + ' ' + c.query('MATCH (p:Profile) RETURN p.seedVersion AS v').rows[0].v);`;
  // A personal result linked to a seed node that the current seed does not have, and an outdated seed version.
  const before = await runChild(`import { openStore, buildStore } from ${storeUrl};
    const c = openStore(${JSON.stringify(file)}).connect();
    buildStore(c, { sex: 'male', birthDate: '1980-05-01' });
    c.query("CREATE (:Marker {id: 'marker:retired', name: 'Retired', source: 'seed'})<-[:RESULT_OF]-(:Result {source: 'personal', value: 1})");
    c.query("MATCH (p:Profile) SET p.seedVersion = 'old'");
    ${count}`);
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, [new URL('../server.js', import.meta.url).pathname], { env: { ...process.env, SYNOME_STORE: file, PORT: '65000' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 15_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, err }); });
  });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /^Cannot update the body knowledge in .+synome\.rl: Refreshing the knowledge seed would orphan links to: marker:retired\. .*Your data was not changed\.\n$/);
  assert.equal(r.err.trim().split('\n').length, 1);
  assert.doesNotMatch(r.err, /another program|\n\s+at /);
  const after = await runChild(`import { openStore } from ${storeUrl}; const c = openStore(${JSON.stringify(file)}).connect(); ${count}`);
  assert.equal(after, before);
  assert.match(after, / old\n$/);
});
