import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { openStore, buildStore, getPart, validateProfile, hierarchy, readAtlas, getNode, coveredMeshes, search, searchQuery, schema, consoleQuery, capRows, columnOrder, plain, CONSOLE_ROWS } from '../store.js';
import { EXAMPLES, DEMO_EXAMPLES } from '../public/console.js';
import { createServer, safePath, openerCommand, shouldOpen, parsePort } from '../server.js';
import { saveRecords } from '../records.js';
// No key and no network in tests, whatever the environment holds (the chat is tested with a fake client).
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const atlas = JSON.parse(fs.readFileSync(new URL('../public/models/male/atlas.json', import.meta.url)));

test('atlas matches the documented shape', () => {
  assert.equal(atlas.parts.length, 2234);
  assert.equal(atlas.concepts.length, 3432);
  assert.equal(atlas.chunks.length, 15);
});

// tools/male_tuck.py: moved positions live in their own file; the chunks (shared with the female body) do not change.
test('male parts tucked under the skin: offsets fit the file', () => {
  const size = fs.statSync(new URL('../public/models/male/' + atlas.tucked.url, import.meta.url)).size;
  assert.equal(size, atlas.tucked.bytes);
  const tucked = atlas.parts.filter((p) => p.tucked != null);
  assert.ok(tucked.length > 100 && tucked.some((p) => p.name === 'Septal nasal cartilage'));
  let end = 0;
  for (const p of tucked) { assert.equal(p.tucked, end, `${p.id} offset`); end += p.vertexCount * 12; }
  assert.equal(end, size);
  assert.ok(!tucked.some((p) => p.system === 'integumentary' || p.name === 'External ear'));
});

test('store builds from the real atlas', () => {
  const conn = openStore(path.join(tmp, 'build.rl')).connect();
  const counts = buildStore(conn, { sex: 'male', birthDate: '1980-05-01' }, atlas);
  assert.deepEqual(counts, { structures: 3432, meshes: 2234, depicts: 2234, within: 5711 });
  const part = getPart(conn, 'FJ1252');
  assert.equal(part.mesh.name, 'Gingiva of upper jaw');
  assert.equal(part.structure.fma, 'FMA59763');
  assert.deepEqual(part.parents, [{ fma: 'FMA59762', name: 'gingiva' }]);
  const roots = conn.query('MATCH (s:Structure) WHERE NOT (s)-[:WITHIN]->() RETURN s.name AS n ORDER BY n').rows.map((r) => r.n);
  assert.deepEqual(roots, ['anatomical entity', 'physical anatomical entity']);
  assert.equal(getPart(conn, 'FJ0'), null);
  assert.equal(conn.query("MATCH (s:Structure) WHERE toLower(s.name) = 'uterus' RETURN count(s) AS n").rows[0].n, 0);
  // A second build must not touch the existing graph.
  assert.throws(() => buildStore(conn, { sex: 'female', birthDate: '1990-01-01' }, atlas), { status: 409 });
  assert.equal(conn.query('MATCH (p:Profile) RETURN count(p) AS n').rows[0].n, 1);
});

test('a failed build rolls back and a retry succeeds', () => {
  const conn = openStore(path.join(tmp, 'retry.rl')).connect();
  // An invalid date fails on the last statement of the transaction, after all anatomy nodes were created.
  assert.throws(() => buildStore(conn, { sex: 'male', birthDate: 'not-a-date' }, atlas));
  assert.equal(conn.query('MATCH (n) RETURN count(n) AS n').rows[0].n, 0);
  const counts = buildStore(conn, { sex: 'male', birthDate: '1980-05-01' }, atlas);
  assert.equal(counts.structures, 3432);
});

test('hierarchy rejects malformed concepts', () => {
  const parts = [{ id: 'FJ1' }, { id: 'FJ2' }];
  assert.deepEqual(hierarchy({ parts, concepts: [{ id: 'A', elements: ['FJ1'] }, { id: 'B', elements: ['FJ1', 'FJ2'] }] }), [{ child: 'A', parent: 'B' }]);
  assert.throws(() => hierarchy({ parts, concepts: [{ id: 'A', elements: ['FJ9'] }] }), /unknown mesh FJ9/);
  assert.throws(() => hierarchy({ parts, concepts: [{ id: 'A', elements: [] }] }), /no elements/);
});

test('profile validation', () => {
  assert.deepEqual(validateProfile({ sex: 'female', birthDate: '1990-02-28' }), { sex: 'female', birthDate: '1990-02-28' });
  for (const bad of [null, 'x', {}, { sex: 'other', birthDate: '1990-01-01' }, { sex: 'male' },
    { sex: 'male', birthDate: '1990-02-30' }, { sex: 'male', birthDate: '2001-02-29' }, { sex: 'male', birthDate: '01/02/1990' },
    { sex: 'male', birthDate: '2999-01-01' }, { sex: 'male', birthDate: new Date().toLocaleDateString('en-CA') },
    { sex: 'male', birthDate: '1850-01-01' }]) {
    assert.throws(() => validateProfile(bad), { status: 400 }, JSON.stringify(bad));
  }
});

test('safePath rejects traversal', () => {
  const root = fileURLToPath(new URL('../public', import.meta.url));
  assert.equal(safePath(root, '/app.js'), path.join(root, 'app.js'));
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/a/../../x', '/%00', '/%E0%A4%A']) assert.equal(safePath(root, p), null, p);
});

// Raw request so the client does not normalise the path.
function request(port, method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: withToken(port, headers) }, (res) => {
      keepToken(port, res);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json; try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json, type: res.headers['content-type'] });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('HTTP API and static files', async (t) => {
  const server = createServer(path.join(tmp, 'http', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const json = { 'Content-Type': 'application/json' };

  const first = (await request(port, 'GET', '/api/profile')).json;
  assert.deepEqual([first.profile, first.demo, first.demos.map((d) => d.id)], [null, null, ['male', 'female']]); // first run: the demo choices
  assert.equal((await request(port, 'GET', '/api/part/FJ1252')).status, 409);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1980-05-01"}' })).status, 415);
  for (const type of ['application/jsonx', 'application/json-patch+json', 'text/plain; application/json', 'application/json; foo']) {
    assert.equal((await request(port, 'POST', '/api/profile', { body: '{}', headers: { 'Content-Type': type } })).status, 415, type);
  }
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{}', headers: { 'Content-Type': 'application/json; charset=utf-8' } })).status, 400);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{nope', headers: json })).status, 400);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1990-13-01"}', headers: json })).status, 400);
  assert.equal((await request(port, 'POST', '/api/profile', { body: 'x'.repeat(20_000), headers: json })).status, 413);
  assert.ok(!fs.existsSync(path.join(tmp, 'http')), 'invalid input must not create the store');

  const created = await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1985-07-14"}', headers: json });
  assert.equal(created.status, 201);
  assert.deepEqual(created.json.profile, { sex: 'male', birthDate: '1985-07-14' });
  assert.equal(created.json.counts.meshes, 2234);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"female","birthDate":"1980-05-01"}', headers: json })).status, 409);
  assert.deepEqual((await request(port, 'GET', '/api/profile')).json.profile, { sex: 'male', birthDate: '1985-07-14' });

  const part = await request(port, 'GET', '/api/part/FJ1252');
  assert.equal(part.status, 200);
  assert.equal(part.json.structure.fma, 'FMA59763');
  assert.equal((await request(port, 'GET', '/api/part/FJ1423M')).status, 200); // mirrored left-side ids end in M
  assert.equal((await request(port, 'GET', '/api/part/FJ1')).status, 404);
  assert.equal((await request(port, 'GET', "/api/part/x'%20OR%201=1")).status, 400);

  const index = await request(port, 'GET', '/');
  assert.equal(index.status, 200);
  assert.match(index.type, /text\/html/);
  assert.equal((await request(port, 'GET', '/vendor/three/build/three.module.js')).status, 200);
  assert.equal((await request(port, 'GET', '/models/male/atlas.json')).status, 200);
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/%2e%2e%2fserver.js', '/vendor/three/../../package.json', '/vendor/three/%2e%2e/%2e%2e/package.json']) {
    const r = await request(port, 'GET', p);
    assert.ok(r.status === 400 || r.status === 404, `${p} -> ${r.status}`);
    assert.ok(!r.text.includes('"dependencies"') && !r.text.includes('createServer'), `${p} leaked a file`);
  }
  assert.equal((await request(port, 'GET', '/', { headers: { Host: 'evil.example:80' } })).status, 403);
});

// ---------- female body ----------
// The female body is the male model fitted to a female shape (tools/female_reskin.py): the same parts with the same ids
// and concepts, except the sex-specific ones.
const female = readAtlas('female');
const femaleDir = fileURLToPath(new URL('../public/models/female/', import.meta.url));
const MALE_ONLY = /penis|testi[sc]|scrot|prostat|deferent|epididym|seminal|^Urethra$|^Pubic hair$/i;
const HER_OWN_MESH = ['FJ2810', 'FJ2812', 'FJ2813']; // skin, eyebrows, hair of head: the male parts' identities, her own geometry
const maleParts = new Map(atlas.parts.map((p) => [p.id, p]));
const keptMale = atlas.parts.filter((p) => !MALE_ONLY.test(p.name));
const femaleOnly = female.parts.filter((p) => !maleParts.has(p.id));
const HIERARCHY_DIFFERENCES = 0; // links between unchanged structures that differ between the two bodies

test('female atlas: the male parts without the male-only ones, plus the female-only ones', () => {
  assert.equal(female.sex, 'female');
  assert.equal(atlas.parts.length - keptMale.length, 26);
  const byId = new Map(female.parts.map((p) => [p.id, p]));
  assert.equal(byId.size, female.parts.length, 'duplicate part ids');
  for (const m of keptMale) {
    const p = byId.get(m.id);
    assert.ok(p, `${m.id} ${m.name} is missing from the female atlas`);
    assert.deepEqual([p.name, p.conceptId, p.system], [m.name, m.conceptId, m.system], m.id);
  }
  assert.equal(female.parts.length, keptMale.length + femaleOnly.length);
  assert.equal(femaleOnly.length, 58);
  for (const p of femaleOnly) assert.ok(/^VH_F_/.test(p.id) && !p.shared && (p.system === 'reproductive' || /^(Left|Right) uterine (artery|vein)$/.test(p.name)), `${p.id} ${p.name} is not a female-only part`);
  for (const name of ['Left ovary', 'Right ovary', 'Vagina', 'Body of uterus', 'Left nipple', 'Right mammary lobes']) assert.ok(femaleOnly.some((p) => p.name === name), name);
  // Concepts: every male concept that still has a part is there under the same name with the same kept parts; a concept
  // the male atlas does not have covers female-only parts and nothing else.
  const kept = new Set(keptMale.map((p) => p.id)), own = new Set(femaleOnly.map((p) => p.id));
  const concepts = new Map(female.concepts.map((c) => [c.id, c]));
  assert.equal(concepts.size, female.concepts.length, 'duplicate concept ids');
  const maleConcepts = new Map(atlas.concepts.map((c) => [c.id, c]));
  for (const m of atlas.concepts) {
    const want = m.elements.filter((e) => kept.has(e)).sort(), c = concepts.get(m.id);
    if (!want.length && !c) continue; // a male-only structure
    assert.ok(c, `concept ${m.id} ${m.name} is missing`);
    assert.equal(c.name, m.name);
    assert.deepEqual(c.elements.filter((e) => kept.has(e)).sort(), want, `${m.id} ${m.name}`);
  }
  for (const c of female.concepts) {
    assert.ok(c.elements.length && c.elements.every((e) => byId.has(e)), `${c.id} elements`);
    if (!maleConcepts.has(c.id)) assert.ok(c.elements.every((e) => own.has(e)), `${c.id} ${c.name} is not in the male atlas but covers male parts`);
  }
  for (const p of female.parts) assert.ok(concepts.has(p.conceptId), `${p.id} has no concept`);
  // The same hierarchy: a link between two structures that both bodies have, with the same parts in both, is in both.
  const same = (id) => maleConcepts.has(id) && concepts.has(id) && maleConcepts.get(id).elements.length === concepts.get(id).elements.length && concepts.get(id).elements.every((e) => kept.has(e));
  const links = (a) => new Set(hierarchy(a).filter((e) => same(e.child) && same(e.parent)).map((e) => `${e.child}>${e.parent}`));
  const his = links(atlas), hers = links(female);
  const differ = [...his].filter((e) => !hers.has(e)).concat([...hers].filter((e) => !his.has(e)));
  assert.ok(differ.length <= HIERARCHY_DIFFERENCES, `${differ.length} links differ: ${differ.slice(0, 20).join(' ')}`);
});

test('female atlas format is valid', () => {
  const own = female.chunks.filter((c) => !c.shared);
  let bytes = 0;
  const files = female.chunks.map((c) => {
    const file = path.join(femaleDir, c.url);
    assert.ok(c.shared ? c.url.startsWith('../male/body-') : /^body-\d+\.bin$/.test(c.url), c.url);
    const size = fs.statSync(file).size;
    assert.equal(size, c.bytes, c.url);
    assert.ok(size < 100e6);
    if (!c.shared) bytes += size;
    return file;
  });
  assert.ok(bytes < 40e6, `female assets are ${bytes} bytes`);
  const buffers = new Map();
  for (const p of female.parts) {
    const c = female.chunks[p.chunk];
    assert.ok(c, `${p.id} chunk`);
    assert.ok(p.positions % 4 === 0 && p.normals % 2 === 0 && p.indices % 4 === 0, `${p.id} alignment`);
    assert.ok(p.normals >= p.positions + p.vertexCount * 12 && p.indices >= p.normals + p.vertexCount * 6 && p.indices + p.indexCount * 4 <= c.bytes, `${p.id} offsets`);
    assert.equal(p.matrix, undefined, `${p.id}: positions are stored in her body's frame`);
    // Her own meshes: her skin, hair and eyebrows, and the female-only parts. Everything else is male geometry.
    assert.equal(!p.shared, HER_OWN_MESH.includes(p.id) || !maleParts.has(p.id), `${p.id} shared`);
    if (p.shared) {
      const m = maleParts.get(p.id);
      assert.ok(c.shared && c.url.endsWith(path.basename(atlas.chunks[m.chunk].url)) && m.positions === p.positions && m.indices === p.indices && m.vertexCount === p.vertexCount, `${p.id} male reference`);
    } else {
      assert.equal(c.shared, undefined);
      if (!buffers.has(p.chunk)) buffers.set(p.chunk, fs.readFileSync(files[p.chunk]));
      const b = buffers.get(p.chunk);
      const idx = new Uint32Array(b.buffer, b.byteOffset + p.indices, p.indexCount);
      assert.ok(p.indexCount % 3 === 0 && idx.every((i) => i < p.vertexCount), `${p.id} indices`);
    }
  }
  assert.equal(own.length + atlas.chunks.length, female.chunks.length);
});

// tools/female_reskin.py: every male part has its place in her body (positions and normals, in her body's frame) in
// body-tucked.bin; the male chunks only give its triangles.
test('female: the male parts are fitted to her body', () => {
  const size = fs.statSync(path.join(femaleDir, female.tucked.url)).size;
  assert.equal(size, female.tucked.bytes);
  assert.equal(female.tucked.normals, true);
  assert.ok(size < 100e6);
  let end = 0;
  for (const p of female.parts) {
    assert.equal(p.tucked != null, !!p.shared, `${p.id} tucked`);
    if (!p.shared) continue;
    assert.equal(p.tucked, end, `${p.id} offset`);
    end += Math.ceil(p.vertexCount * 18 / 4) * 4;
  }
  // After the positions: the triangle lists of parts that have some triangles left out in her body.
  const tuckedFile = fs.readFileSync(path.join(femaleDir, female.tucked.url));
  for (const p of female.parts.filter((x) => x.tuckedIndices != null)) {
    assert.ok(p.shared && p.tuckedIndices === end && p.tuckedIndexCount % 3 === 0 && p.tuckedIndexCount < p.indexCount, `${p.id} triangle list`);
    const idx = new Uint32Array(tuckedFile.buffer, tuckedFile.byteOffset + p.tuckedIndices, p.tuckedIndexCount);
    assert.ok(idx.every((i) => i < p.vertexCount), `${p.id} indices`);
    end += p.tuckedIndexCount * 4;
  }
  assert.equal(end, size);
  const skin = female.parts.find((p) => p.id === 'FJ2810');
  assert.ok(skin.name === 'Skin' && !skin.shared && skin.bounds[1][1] > 1.55 && skin.bounds[1][1] < 1.7);
  // Every part stays within reach of the skin's box (hair stands a little off it): nothing was flung away by the fit,
  // and the stored positions say the same as the bounds.
  for (const p of female.parts) {
    for (let a = 0; a < 3; a++) assert.ok(p.bounds[0][a] > skin.bounds[0][a] - 0.03 && p.bounds[1][a] < skin.bounds[1][a] + 0.03, `${p.id} ${p.name} lies outside the body`);
    if (!p.shared) continue;
    const v = new Float32Array(tuckedFile.buffer, tuckedFile.byteOffset + p.tucked, p.vertexCount * 3);
    assert.ok(v.every(Number.isFinite), `${p.id} positions`);
    let top = -Infinity;
    for (let k = 1; k < v.length; k += 3) top = Math.max(top, v[k]);
    assert.ok(Math.abs(top - p.bounds[1][1]) < 1e-4, `${p.id} bounds`);
  }
});

test('female store: the male structures, female organs, no male-only parts', () => {
  const conn = openStore(path.join(tmp, 'female.rl')).connect();
  const counts = buildStore(conn, { sex: 'female', birthDate: '1990-03-04' });
  assert.equal(counts.meshes, female.parts.length);
  assert.equal(counts.depicts, female.parts.length);
  assert.equal(counts.structures, female.concepts.length);
  const one = (q) => conn.query(q).rows[0].n;
  assert.ok(one("MATCH (:Mesh)-[:DEPICTS]->(s:Structure)-[:WITHIN]->{0,3}(u:Structure {name: 'uterus'}) RETURN count(s) AS n") > 0, 'uterus has meshes');
  assert.equal(one("MATCH (s:Structure) WHERE toLower(s.name) IN ['prostate', 'testis', 'penis'] RETURN count(s) AS n"), 0);
  assert.equal(one("MATCH (m:Mesh) WHERE m.name IN ['Prostate', 'Left testis', 'Glans penis'] RETURN count(m) AS n"), 0);
  const roots = conn.query('MATCH (s:Structure) WHERE NOT (s)-[:WITHIN]->() RETURN s.name AS n ORDER BY n').rows.map((r) => r.n);
  assert.deepEqual(roots, ['anatomical entity', 'physical anatomical entity']);
  assert.equal(one("MATCH (m:Mesh) WHERE NOT (m)-[:DEPICTS]->(:Structure)-[:WITHIN]->{0,30}(:Structure {fma: 'FMA61775'}) RETURN count(m) AS n"), 0);
  const parents = (name) => conn.query('MATCH (:Structure {name: $name})-[:WITHIN]->(p) RETURN p.name AS n ORDER BY n', { name }).rows.map((r) => r.n);
  assert.deepEqual(parents('uterus'), ['female reproductive system', 'genital system']);
  // The parts the old female body took from another dataset are the male model's now: same ids, same structures.
  assert.equal(getPart(conn, 'VH_F_ilium_compact_bone_L'), null);
  assert.equal(getPart(conn, 'VH_F_femur_L'), null);
  for (const name of ['Left femur', 'Left humerus', 'Stomach', 'Skin']) {
    const m = atlas.parts.find((p) => p.name === name);
    assert.equal(getPart(conn, m.id).structure.fma, m.conceptId, name);
  }
  assert.ok(getPart(conn, 'VH_F_body_of_uterus').parents.some((p) => p.name === 'uterus'));
});

test('API serves a female profile', async (t) => {
  const server = createServer(path.join(tmp, 'http-female', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const created = await request(port, 'POST', '/api/profile', { body: '{"sex":"female","birthDate":"1985-07-14"}', headers: { 'Content-Type': 'application/json' } });
  assert.equal(created.status, 201);
  assert.equal(created.json.counts.meshes, female.parts.length);
  assert.equal((await request(port, 'GET', '/api/part/FJ3262')).json.mesh.name, 'Left humerus');
  assert.equal((await request(port, 'GET', '/api/part/VH_F_left_ovary')).status, 200);
  assert.equal((await request(port, 'GET', '/api/part/FJ3139')).status, 404); // prostate
  assert.equal((await request(port, 'GET', '/models/female/atlas.json')).status, 200);
  assert.equal((await request(port, 'GET', '/models/female/ATTRIBUTION.md')).status, 200);
});

// ---------- opening the browser on npm start ----------
test('npm start opens the browser with the platform opener, never in tests or scripted starts', () => {
  const url = 'http://127.0.0.1:4747';
  assert.deepEqual(openerCommand('darwin', url), ['open', [url]]);
  assert.deepEqual(openerCommand('linux', url), ['xdg-open', [url]]);
  assert.deepEqual(openerCommand('win32', url), ['cmd', ['/c', 'start', '', url]]);
  assert.equal(shouldOpen({}, true), true);
  assert.equal(shouldOpen({}, false), false, 'stdout not a terminal (piped, scripted)');
  assert.equal(shouldOpen({}, undefined), false);
  assert.equal(shouldOpen({ SYNOME_NO_OPEN: '1' }, true), false);
  assert.equal(shouldOpen({ NODE_TEST_CONTEXT: 'child-v8' }, true), false);
  assert.equal(shouldOpen({ NODE_TEST_CONTEXT: 'child' }, false), false);
});

// ---------- PORT ----------
test('PORT must be a whole number from 1 to 65535', async () => {
  assert.equal(parsePort(undefined), 4747);
  assert.equal(parsePort('4791'), 4791);
  assert.equal(parsePort('65535'), 65535);
  for (const bad of ['abc', '0', '99999', '4791; touch x', '', ' 80', '1e3', '-1', '80.5']) assert.equal(parsePort(bad), null, bad);
  const cwd = fs.mkdtempSync(path.join(tmp, 'port-'));
  for (const bad of ['abc', '0', '99999', '4791; touch x']) {
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], { cwd, env: { ...process.env, PORT: bad, SYNOME_STORE: path.join(cwd, 'store', 'synome.rl') }, stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      const timer = setTimeout(() => child.kill(), 15_000);
      child.on('exit', (code) => { clearTimeout(timer); resolve({ code, err }); });
    });
    assert.equal(r.code, 1, bad);
    assert.equal(r.err, `PORT must be a whole number from 1 to 65535 (got ${JSON.stringify(bad)}).\n`);
  }
  assert.deepEqual(fs.readdirSync(cwd), [], 'nothing was opened, created or run');
});

// ---------- second start ----------
function start(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 15_000);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

test('a second start exits with one plain line when the store is held', async () => {
  const store = path.join(tmp, 'held', 'synome.rl');
  // This process holds the store, like a running instance. Relate 1.5 has no close() on Database
  // or Connection, so the handle stays open until the test process exits (the temp dir is removed after).
  const conn = openStore(store).connect();
  buildStore(conn, { sex: 'male', birthDate: '1980-05-01' }, atlas);
  const r = await start({ SYNOME_STORE: store, PORT: '65000' });
  assert.equal(r.code, 1, 'exit code (null means it hung and was killed after 15 s)');
  assert.match(r.err, /^Cannot open the store .+ If Synome is already running, use that window; otherwise another program has the file open or it is damaged\.\n$/);
  assert.equal(r.err.trim().split('\n').length, 1, r.err);
  assert.doesNotMatch(r.err, /\n\s+at /);
});

test('a second start exits with one plain line when the port is taken', async (t) => {
  const blocker = http.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  t.after(() => blocker.close());
  const { port } = blocker.address();
  const r = await start({ SYNOME_STORE: path.join(tmp, 'port', 'synome.rl'), PORT: String(port) });
  assert.equal(r.code, 1, 'exit code (null means it hung and was killed after 15 s)');
  assert.equal(r.err.trim(), `Port ${port} is in use: Synome is already running at http://127.0.0.1:${port}, or another program uses that port.`);
});

// ---------- graph browsing, search, read-only console ----------
const stores = {};
function store(sex) {
  if (!stores[sex]) {
    const db = openStore(path.join(tmp, `browse-${sex}.rl`));
    const conn = db.connect();
    buildStore(conn, { sex, birthDate: '1980-05-01' });
    stores[sex] = { db, conn, console: db.connect() };
  }
  return stores[sex];
}
const idOf = (conn, name) => conn.query('MATCH (s:Structure {name: $name}) RETURN elementId(s) AS id', { name }).rows[0]?.id;

test('neighbourhood of a known node, capped per relationship group', () => {
  const { conn } = store('male');
  const stomach = getNode(conn, idOf(conn, 'stomach'));
  assert.equal(stomach.node.properties.fma, 'FMA7148');
  assert.deepEqual(stomach.node.labels, ['Structure']);
  const g = Object.fromEntries(stomach.groups.map((x) => [`${x.type}:${x.out}`, x]));
  assert.deepEqual(g['WITHIN:true'].nodes.map((n) => n.name), ['organ with organ cavity', 'upper gastrointestinal tract']);
  assert.deepEqual(g['DEPICTS:false'].nodes.map((n) => [n.name, n.labels]), [['Stomach', ['Mesh']]]);
  assert.deepEqual(stomach.meshes, { count: 1, shownOn: [] });
  // A hub: 77 children, 12 returned by default, all of them on request.
  const hub = idOf(conn, 'systemic arterial tree');
  const contains = getNode(conn, hub).groups.find((x) => x.type === 'WITHIN' && !x.out);
  assert.equal(contains.total, 77);
  assert.equal(contains.nodes.length, 12);
  const all = getNode(conn, hub, { limit: 500, only: { type: 'WITHIN', out: false } });
  assert.equal(all.groups.length, 1);
  assert.equal(all.groups[0].nodes.length, 77);
  assert.equal(getNode(conn, '4:rl-id:n999999999'), null);
  // A mesh node shows itself in 3D; the profile has no mesh.
  const mesh = g['DEPICTS:false'].nodes[0].id;
  assert.deepEqual(coveredMeshes(conn, mesh), [{ id: 'FJ2564' }]);
  const profile = conn.query('MATCH (p:Profile) RETURN elementId(p) AS id').rows[0].id;
  assert.deepEqual(coveredMeshes(conn, profile), []);
  assert.equal(getNode(conn, profile).node.properties.birthDate, '1980-05-01');
});

test('a concept covers every mesh at or below it', () => {
  const { conn } = store('male');
  const lung = coveredMeshes(conn, idOf(conn, 'left lung'));
  assert.equal(lung.length, 124);
  assert.equal(new Set(lung.map((m) => m.id)).size, 124);
  assert.equal(coveredMeshes(conn, idOf(conn, 'anatomical entity')).length, 2234);
});

test('female: a multi-mesh concept', () => {
  const { conn } = store('female');
  const uterus = getNode(conn, idOf(conn, 'uterus'));
  assert.ok(uterus.meshes.count > 1, `uterus covers ${uterus.meshes.count} meshes`);
  assert.ok(search(conn, 'uterus').some((r) => r.name === 'uterus'));
  assert.equal(search(store('male').conn, 'uterus').filter((r) => r.name === 'uterus').length, 0);
});

test('search: hits, misses and hostile input', () => {
  const { conn } = store('male');
  const hits = search(conn, 'stomach');
  assert.deepEqual(hits.slice(0, 2).map((r) => [r.name, r.labels[0]]), [['stomach', 'Structure'], ['Stomach', 'Mesh']]);
  assert.equal(hits[0].id, idOf(conn, 'stomach'));
  assert.ok(search(conn, 'Left LUNG').some((r) => r.name === 'left lung'));
  assert.ok(search(conn, 'stom').some((r) => r.name === 'stomach'), 'prefix match');
  assert.deepEqual(search(conn, 'zzqqxx'), []);
  assert.equal(searchQuery('heart "valve" AND x~ y^2 z* \\'), 'heart* AND valve* AND and* AND x* AND y* AND 2* AND z*');
  for (const q of ['"', '*', '~', '?', '^', 'AND', 'OR NOT', '&&', '||', '\\', '\\"', '(', ')', ':', 'name:stomach', '-', '+', '!', '', '   ',
    'x'.repeat(200), 'a '.repeat(100), "'; MATCH (n) DETACH DELETE n //", 'é', '🫀']) {
    assert.ok(Array.isArray(search(conn, q)), JSON.stringify(q));
  }
  // Operators are plain words: "name:stomach" looks for both words, not a field search.
  assert.equal(searchQuery('name:stomach'), 'name* AND stomach*');
  assert.equal(conn.query('MATCH (n) WHERE n.source IS NULL RETURN count(n) AS n').rows[0].n, 3432 + 2234 + 1); // anatomy and profile untouched
});

test('schema summary', () => {
  const s = schema(store('male').conn);
  const count = (label) => s.labels.find((l) => l.label === label)?.count;
  assert.deepEqual(['Mesh', 'Profile', 'Structure'].map(count), [2234, 1, 3432]);
  assert.deepEqual(s.labels.map((l) => l.label), ['Condition', 'Marker', 'Medication', 'Mesh', 'Molecule', 'Process', 'Profile', 'Range', 'Structure', 'Symptom', 'System']);
  assert.deepEqual(s.labels.find((l) => l.label === 'Structure').properties, ['fma', 'name']);
  const rels = Object.fromEntries(s.relationships.map((r) => [r.type, r.count]));
  assert.deepEqual([rels.DEPICTS, rels.WITHIN], [2234, 5711]);
});

// Everything a write could change: counts, property keys and values, labels, indexes, constraints.
function fingerprint(conn) {
  const q = (c) => JSON.stringify(conn.query(c).rows);
  return [
    q('MATCH (n) RETURN count(n) AS n, sum(size(keys(n))) AS k, sum(size(labels(n))) AS l'),
    q('MATCH ()-[r]->() RETURN type(r) AS t, count(r) AS n, sum(size(keys(r))) AS k ORDER BY t'),
    q("MATCH (s:Structure) WHERE s.name IN ['stomach', 'heart'] RETURN s.name AS n, s.fma AS f ORDER BY n"),
    q('SHOW INDEXES YIELD name, type, labelsOrTypes, properties RETURN name, type, labelsOrTypes, properties ORDER BY name'),
    q('SHOW CONSTRAINTS YIELD name RETURN name ORDER BY name'),
    q('CALL db.labels() YIELD label RETURN label ORDER BY label'),
  ].join('\n');
}

test('console runs reads and serialises values', async () => {
  const s = store('male');
  const r = await consoleQuery(s.console, "MATCH p = (m:Mesh {id: 'FJ2564'})-[:DEPICTS]->(st) MATCH (pr:Profile) RETURN m, st.name AS name, p, pr.birthDate AS born, 9007199254740993 AS big");
  assert.deepEqual(r.columns, ['m', 'name', 'p', 'born', 'big']);
  assert.equal(r.rowCount, 1);
  assert.equal(r.truncated, false);
  assert.ok(Number.isInteger(r.ms));
  const [m, name, p, born, big] = r.rows[0];
  assert.equal(m.kind, 'node');
  assert.equal(m.properties.id, 'FJ2564');
  assert.equal(name, 'stomach');
  assert.deepEqual(p.map((x) => x.kind), ['node', 'relationship', 'node']);
  assert.equal(p[1].type, 'DEPICTS');
  assert.equal(born, '1980-05-01');
  assert.equal(big, '9007199254740993');
  assert.match(plain(s.conn.query('RETURN datetime({year: 2020, month: 1, day: 2, hour: 3, minute: 4, second: 5}) AS d').rows[0].d), /^2020-01-02T03:04:05Z$/);
  // EXPLAIN and PROFILE of a read run; the procedures behind the schema panel are reads.
  assert.equal((await consoleQuery(s.console, 'PROFILE MATCH (n:Profile) RETURN count(n) AS n')).rows[0][0], 1);
  assert.ok((await consoleQuery(s.console, 'CALL db.schema.nodeTypeProperties()')).rowCount > 0);
});

test('console caps rows and stops runaway queries', async () => {
  const s = store('male');
  const r = await consoleQuery(s.console, 'UNWIND range(1, 1200) AS x RETURN x');
  assert.equal(r.rowCount, CONSOLE_ROWS);
  assert.equal(r.rows.length, CONSOLE_ROWS);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.rows.slice(0, 3), [[1], [2], [3]]);
  const small = await consoleQuery(s.console, 'UNWIND range(1, 500) AS x RETURN x');
  assert.equal(small.rowCount, 500);
  assert.equal(small.truncated, false);
  await assert.rejects(consoleQuery(s.console, 'UNWIND range(1, 2000000000) AS x RETURN count(x) AS n', 200),
    { status: 400, code: 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration', message: /^The query was stopped after about \d+\.\d s \(limit 0\.2 s\)/ });
  // The connection is clean afterwards (no transaction left open), and the app's own connection still writes.
  assert.equal((await consoleQuery(s.console, 'RETURN 1 AS x')).rows[0][0], 1);
});

test('row cap runs inside the engine where the query can be wrapped', async () => {
  const s = store('male');
  assert.match(capRows(s.conn, 'MATCH (s:Structure) RETURN s'), /^CALL \{\nMATCH \(s:Structure\) RETURN s\n\} RETURN \* LIMIT 501$/);
  // Not wrappable: run as typed, cut afterwards.
  for (const q of ['SHOW INDEXES', 'CALL db.labels()', 'MATCH (s:Structure) RETURN s.name ORDER BY s.name', 'RETURN 1;']) assert.equal(capRows(s.conn, q), null, q);
  // Wrapped results keep the user's column order, row order, own LIMIT and UNION.
  const ordered = await consoleQuery(s.console, 'MATCH (s:Structure) RETURN s.name AS z, s.fma AS a, s ORDER BY z DESC LIMIT 3');
  assert.deepEqual(ordered.columns, ['z', 'a', 's']);
  assert.equal(ordered.rowCount, 3);
  assert.equal(ordered.rows[0][0], 'zygomatic bone');
  assert.equal(ordered.rows[0][2].kind, 'node');
  assert.deepEqual(columnOrder('MATCH (n) RETURN DISTINCT n, labels(n) AS l, n.x AS b', ['b', 'l', 'n']), ['n', 'l', 'b']);
  const union = await consoleQuery(s.console, 'MATCH (s:Structure) RETURN s.name AS n UNION MATCH (m:Mesh) RETURN m.name AS n');
  assert.equal(union.truncated, true);
  assert.equal(union.rows.length, CONSOLE_ROWS);
  assert.ok((await consoleQuery(s.console, 'SHOW INDEXES')).rowCount >= 3);
  const unaliased = await consoleQuery(s.console, 'MATCH (s:Structure) RETURN s.name ORDER BY s.name');
  assert.deepEqual(unaliased.columns, ['s.name']);
  assert.equal(unaliased.truncated, true);
  // About a million rows: only 501 reach JavaScript.
  const big = await consoleQuery(s.console, 'MATCH (a:Structure) MATCH (b:Mesh) WHERE b.system = "skeletal" RETURN a.name AS x, b.name AS y');
  assert.equal(big.truncated, true);
  assert.deepEqual(big.columns, ['x', 'y']);
  // Larger still: Relate refuses to collect it; the message says what to do.
  await assert.rejects(consoleQuery(s.console, 'MATCH (a:Structure) MATCH (b:Mesh) RETURN a.name AS x, b.name AS y'),
    { status: 400, code: 'Neo.ClientError.General.TransactionOutOfMemoryError', message: /too large .* Add a LIMIT/ });
});

test('console errors point at what the user typed', async () => {
  const s = store('male');
  for (const q of ['MATCH (n RETURN n', 'PROFILE MATCH (n RETURN n', '  EXPLAIN MATCH (n RETURN n']) {
    const err = await consoleQuery(s.console, q).catch((e) => e);
    if (!q.includes('EXPLAIN')) assert.doesNotMatch(err.message, /EXPLAIN MATCH/, q);
    const [, echo, caret] = err.message.split('\n');
    assert.equal(echo.trim(), q.trim(), q);
    assert.equal(caret.indexOf('^') - 2, echo.indexOf('RETURN') - 2, `${q}: caret under RETURN`);
  }
});

test('console gives clean errors for bad Cypher', async () => {
  const s = store('male');
  for (const bad of ['RETURN 1 +', 'MATCH (n RETURN n', 'CALL nope.nothing()', '', '   ', null, 42, 'x'.repeat(10_001)]) {
    await assert.rejects(consoleQuery(s.console, bad), (err) => {
      assert.equal(err.status, 400, String(bad));
      assert.doesNotMatch(err.message, /\n\s+at /);
      return true;
    });
  }
  await assert.rejects(consoleQuery(s.console, 'RETURN 1 +'), { code: 'Neo.ClientError.Statement.SyntaxError' });
});

for (const sex of ['male', 'female']) {
  test(`console cannot modify the ${sex} store`, async () => {
    const s = store(sex);
    const before = fingerprint(s.conn);
    const writes = [
      'CREATE (:Hack)', 'create (:Hack)', '/* note */ CREATE (:Hack)', '// note\nCREATE (:Hack)',
      "MERGE (:Hack {name: 'x'})", "MERGE (s:Structure {name: 'stomach'}) ON MATCH SET s.fma = 'x'",
      "MATCH (s:Structure {name: 'stomach'}) SET s.name = 'hacked'", "MATCH (s:Structure {name: 'heart'}) SET s:Hacked",
      "MATCH (s:Structure {name: 'heart'}) SET s += {extra: 1}",
      "MATCH (s:Structure {name: 'stomach'}) REMOVE s.fma", "MATCH (s:Structure {name: 'heart'}) REMOVE s:Structure",
      'MATCH (m:Mesh) WITH m LIMIT 1 DELETE m', 'MATCH ()-[r:DEPICTS]->() WITH r LIMIT 5 DELETE r', 'MATCH (n) DETACH DELETE n',
      'CREATE INDEX hack FOR (s:Structure) ON (s.name)', 'CREATE INDEX hack IF NOT EXISTS FOR (s:Structure) ON (s.name)',
      'DROP INDEX structure_fma', 'DROP INDEX node_name', 'CREATE FULLTEXT INDEX hack FOR (n:Mesh) ON EACH [n.system]',
      'CREATE CONSTRAINT hack FOR (s:Structure) REQUIRE s.fma IS UNIQUE', 'CREATE VECTOR INDEX hack FOR (s:Structure) ON (s.v)',
      'CALL { CREATE (:Hack) } RETURN 1', 'MATCH (s:Structure) CALL { WITH s SET s.hacked = true } RETURN count(*)',
      'MATCH (n) CALL { WITH n DETACH DELETE n } RETURN count(*)', 'UNWIND [1, 2] AS x CALL { CREATE (:Hack) } IN TRANSACTIONS RETURN x',
      "MATCH (s:Structure {name: 'stomach'}) FOREACH (x IN [1] | SET s.name = 'hacked')",
      'MATCH (n:Structure) RETURN n; CREATE (:Hack)', 'CREATE (:Hack); MATCH (n) RETURN n',
      'PROFILE CREATE (:Hack)', 'EXPLAIN CREATE (:Hack)', "CALL db.createLabel('Hack')",
      "LOAD CSV FROM 'file:///etc/hosts' AS line CREATE (:Hack {line: line})",
      "MATCH (s:Structure {name: 'stomach'}) WITH s CREATE (s)-[:HACK]->(s) RETURN s",
    ];
    for (const cypher of writes) {
      await assert.rejects(consoleQuery(s.console, cypher), (err) => {
        assert.equal(err.status, 400, cypher);
        assert.ok(err.message.length > 0 && !/\n\s+at /.test(err.message), cypher);
        return true;
      }, cypher);
    }
    assert.equal(fingerprint(s.conn), before);
    // The fulltext index and the app's own writes are untouched.
    assert.ok(search(s.conn, 'heart').length > 0);
    s.conn.query('CREATE (:Scratch)');
    assert.equal(s.conn.query('MATCH (n:Scratch) DELETE n RETURN count(*) AS n').rows[0].n, 1);
  });

  test(`second guard: a write that slips past the classifier is rolled back (${sex})`, async () => {
    const s = store(sex);
    const before = fingerprint(s.conn);
    // A connection whose EXPLAIN always claims "read", so only the always-rolled-back transaction protects the store.
    const real = s.console;
    const lying = {
      query: (c, p) => (c.startsWith('EXPLAIN') ? { queryType: 'r' } : real.query(c, p)),
      queryAsync: (c, p) => real.queryAsync(c, p),
      begin: () => real.begin(), rollback: () => real.rollback(), setStatementTimeout: (ms) => real.setStatementTimeout(ms),
    };
    for (const cypher of ["CREATE (:Hack {name: 'x'}) RETURN 1", "MATCH (s:Structure {name: 'stomach'}) SET s.name = 'hacked' RETURN s",
      'MATCH (n) DETACH DELETE n RETURN count(*)', 'CREATE INDEX hack FOR (s:Structure) ON (s.name)', 'DROP INDEX node_name']) {
      await consoleQuery(lying, cypher).catch(() => {});
      assert.equal(fingerprint(s.conn), before, cypher);
    }
  });

  test(`every console example runs on a ${sex} store`, async () => {
    const s = store(sex);
    // The personal-data examples need some records: a low result and a recorded symptom.
    const saved = saveRecords(s.conn, { rows: [{ kind: 'result', name: 'Haemoglobin', value: 95, unit: 'g/L', date: '2026-03-01' },
      { kind: 'episode', name: 'fatigue', start: '2026-02-01' }] });
    assert.equal(saved.saved?.length, 2, JSON.stringify(saved.rows?.map((r) => r.errors)));
    // The demo examples need documents and medicines: test/demo.test.js runs them on the demo stores.
    for (const [name, cypher] of EXAMPLES.filter(([n]) => !DEMO_EXAMPLES.some(([d]) => d === n))) {
      const r = await consoleQuery(s.console, cypher);
      assert.ok(r.rowCount > 0, `${name} returned no rows`);
    }
  });
}

test('HTTP: node, meshes, search, schema and console routes', async (t) => {
  const server = createServer(path.join(tmp, 'http-browse', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const json = { 'Content-Type': 'application/json' };
  const get = (u) => request(port, 'GET', u);
  const post = (body, headers = json) => request(port, 'POST', '/api/query', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });

  assert.equal((await get('/api/search?q=stomach')).status, 409);
  assert.equal((await post({ cypher: 'RETURN 1' })).status, 409);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1985-07-14"}', headers: json })).status, 201);

  const part = (await get('/api/part/FJ2564')).json;
  const id = part.structure.id;
  assert.equal(part.structure.name, 'stomach');
  const node = await get(`/api/node?id=${encodeURIComponent(id)}`);
  assert.equal(node.status, 200);
  assert.equal(node.json.node.properties.name, 'stomach');
  assert.deepEqual((await get(`/api/meshes?id=${encodeURIComponent(id)}`)).json, { meshes: ['FJ2564'] });
  const lung = (await get('/api/search?q=left%20lung')).json.results.find((r) => r.name === 'left lung');
  assert.equal((await get(`/api/meshes?id=${encodeURIComponent(lung.id)}`)).json.meshes.length, 124);
  const group = await get(`/api/node?id=${encodeURIComponent(id)}&type=WITHIN&dir=out`);
  assert.deepEqual(group.json.groups.map((g) => [g.type, g.out, g.total]), [['WITHIN', true, 2]]);
  for (const u of ['/api/node', '/api/node?id=', `/api/node?id=${'a'.repeat(101)}`, "/api/node?id=x'%20OR%201=1", '/api/meshes?id=%00',
    `/api/node?id=${encodeURIComponent(id)}&type=WITHIN`, `/api/node?id=${encodeURIComponent(id)}&type=WITHIN&dir=up`,
    `/api/node?id=${encodeURIComponent(id)}&type=a-b&dir=in`, `/api/search?q=${'x'.repeat(201)}`]) {
    assert.equal((await get(u)).status, 400, u);
  }
  assert.equal((await get('/api/node?id=4:rl-id:n999999999')).status, 404);
  for (const q of ['%22', '*', '~', 'AND', '%5C', 'x'.repeat(200), '']) {
    const r = await get(`/api/search?q=${q}`);
    assert.equal(r.status, 200, q);
    assert.ok(Array.isArray(r.json.results));
  }
  const labels = (await get('/api/schema')).json.labels.map((l) => l.label);
  assert.ok(['Structure', 'Mesh', 'Profile', 'Marker', 'Range'].every((l) => labels.includes(l)), labels.join());

  const read = await post({ cypher: "MATCH (s:Structure {name: 'stomach'}) RETURN s" });
  assert.equal(read.status, 200);
  assert.equal(read.json.rows[0][0].properties.fma, 'FMA7148');
  const write = await post({ cypher: 'CREATE (:Hack)' });
  assert.equal(write.status, 400);
  assert.equal(write.json.code, 'Synome.ReadOnlyConsole');
  assert.doesNotMatch(write.text, /\n\s+at /);
  assert.equal((await post({ cypher: 'RETURN 1 +' })).json.code, 'Neo.ClientError.Statement.SyntaxError');
  assert.equal((await post({ cypher: 'RETURN 1' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ cypher: 'x'.repeat(30_000) })).status, 413);
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post({ query: 'RETURN 1' })).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await request(port, 'GET', '/api/schema', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await request(port, 'POST', '/api/query', { body: '{"cypher":"RETURN 1"}', headers: { ...json, Host: 'evil.example' } })).status, 403);
  assert.equal((await get(`/api/search?q=hack`)).json.results.length, 0);
});

test('HTTP: 404 for unknown routes and 405 for wrong methods, before and after a profile', async (t) => {
  const server = createServer(path.join(tmp, 'http-routes', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const json = { 'Content-Type': 'application/json' };
  const check = async () => {
    for (const u of ['/api/nope', '/api/', '/api/node/x', '/api/part/', '/api/part/a/b']) assert.equal((await request(port, 'GET', u)).status, 404, u);
    for (const [m, u] of [['GET', '/api/query'], ['POST', '/api/schema'], ['DELETE', '/api/profile'], ['PUT', '/api/node?id=x'], ['POST', '/api/part/FJ1']]) {
      assert.equal((await request(port, m, u, { body: '{}', headers: { ...json, 'Content-Length': '2' } })).status, 405, `${m} ${u}`);
    }
  };
  await check();
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1985-07-14"}', headers: json })).status, 201);
  await check();
});

test('HTTP: a second console query while one runs gets 503', async (t) => {
  const server = createServer(path.join(tmp, 'http-busy', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const json = { 'Content-Type': 'application/json' };
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1985-07-14"}', headers: json })).status, 201);
  const slow = request(port, 'POST', '/api/query', { body: JSON.stringify({ cypher: 'MATCH (a:Structure) MATCH (b:Mesh) RETURN count(*) AS n' }), headers: json });
  await new Promise((r) => setTimeout(r, 150));
  const busy = await request(port, 'POST', '/api/query', { body: '{"cypher":"RETURN 1 AS x"}', headers: json });
  assert.equal(busy.status, 503);
  assert.match(busy.json.error, /still running/);
  const first = await slow;
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.rows[0][0], 3432 * 2234);
  assert.equal((await request(port, 'POST', '/api/query', { body: '{"cypher":"RETURN 1 AS x"}', headers: json })).json.rows[0][0], 1);
});

test('a store built without the fulltext index gets it at startup', async (t) => {
  const store = path.join(tmp, 'old', 'synome.rl');
  // Build and drop the index in another process, which then exits and releases the file.
  const script = `import { openStore, buildStore } from ${JSON.stringify(new URL('../store.js', import.meta.url).href)};
    const c = openStore(${JSON.stringify(store)}).connect();
    buildStore(c, { sex: 'male', birthDate: '1980-05-01' });
    c.query('DROP INDEX node_name');
    console.log(c.query('SHOW INDEXES YIELD name RETURN name').rows.map((r) => r.name).join(','));`;
  const out = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(`exit ${code}`))));
  });
  assert.doesNotMatch(out, /node_name/);
  const server = createServer(store);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const hits = await request(port, 'GET', '/api/search?q=stomach');
  assert.equal(hits.status, 200);
  assert.equal(hits.json.results[0].name, 'stomach');
});

// ---------- details pane: converted values are shown rounded, internal marks in words ----------
test('the details pane rounds converted values and ranges and names document marks', async () => {
  const { propRow, rangeValue } = await import('../public/graph.js');
  assert.deepEqual(propRow('rangeLow', 145.387), ['Printed range: low', '145']);
  assert.deepEqual(propRow('appliedHigh', 569.004), ['appliedHigh', '569']);
  assert.deepEqual(propRow('value', 12.5), ['Value', '12.5']);
  assert.deepEqual(propRow('aiChatConsentAt', '2026-12-03T23:43:28Z'), ['Consent to show in chat', '2026-12-03 23:43']);
  assert.deepEqual(propRow('aiReadConsentAt', '2026-12-03T23:43:28Z'), ['Consent to read with AI', '2026-12-03 23:43']);
  assert.deepEqual(propRow('id', 'doc:x'), ['Id', 'doc:x']);
  assert.equal(propRow('position', 0), null, 'a chart\'s order is not shown');
  assert.equal(propRow('spec', '{"kind":"markers"}'), null, 'the chart itself shows its spec');
  assert.deepEqual(propRow('asOf', '2026-03-01'), ['As of', '2026-03-01']);
  assert.deepEqual(propRow('runTopic', 'Coeliac disease'), ['Added while researching', 'Coeliac disease']);
  assert.deepEqual(propRow('kind', 'xray-image'), ['Kind', 'X-ray image']);
  assert.deepEqual(propRow('kind', 'lab-report'), ['Kind', 'Lab report']);
  const { groupName } = await import('../public/graph.js');
  assert.equal(groupName({ type: 'OF_IMAGE', out: false }), 'AI observations of this image');
  assert.equal(rangeValue({ low: 145.387, high: 569.004, unit: 'pmol/L' }), '145–569 pmol/L');
  assert.equal(rangeValue({ low: null, high: 5.6, unit: 'mmol/L' }), 'up to 5.6 mmol/L');
});
