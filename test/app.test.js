import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { openStore, buildStore, getPart, validateProfile, hierarchy, readAtlas } from '../store.js';
import { createServer, safePath } from '../server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const atlas = JSON.parse(fs.readFileSync(new URL('../public/models/male/atlas.json', import.meta.url)));

test('atlas matches the documented shape', () => {
  assert.equal(atlas.parts.length, 2234);
  assert.equal(atlas.concepts.length, 3432);
  assert.equal(atlas.chunks.length, 15);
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
  assert.equal(conn.query('MATCH (m:Mesh) WHERE m.shared RETURN count(m) AS n').rows[0].n, 0);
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
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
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

  assert.deepEqual((await request(port, 'GET', '/api/profile')).json, { profile: null });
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
  assert.equal(part.json.mesh.shared, false);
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
const female = readAtlas('female');
const femaleDir = fileURLToPath(new URL('../public/models/female/', import.meta.url));

test('female atlas format is valid', () => {
  assert.equal(female.sex, 'female');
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
  const maleParts = new Map(atlas.parts.map((p) => [p.id, p]));
  const concepts = new Set(female.concepts.map((c) => c.id));
  const ids = new Set();
  const buffers = new Map();
  for (const p of female.parts) {
    assert.ok(!ids.has(p.id), `duplicate ${p.id}`); ids.add(p.id);
    assert.ok(concepts.has(p.conceptId), `${p.id} has no concept`);
    const c = female.chunks[p.chunk];
    assert.ok(c, `${p.id} chunk`);
    assert.ok(p.positions % 4 === 0 && p.normals % 2 === 0 && p.indices % 4 === 0, `${p.id} alignment`);
    assert.ok(p.normals >= p.positions + p.vertexCount * 12 && p.indices >= p.normals + p.vertexCount * 6 && p.indices + p.indexCount * 4 <= c.bytes, `${p.id} offsets`);
    if (p.shared) {
      const m = maleParts.get(p.id);
      assert.ok(m && c.url.endsWith(path.basename(atlas.chunks[m.chunk].url)) && m.positions === p.positions && m.indices === p.indices, `${p.id} male reference`);
      assert.ok(p.matrix.length === 16 && p.matrix.every(Number.isFinite), `${p.id} matrix`);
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

test('female store: female organs, no male-only parts, shared parts flagged', () => {
  const conn = openStore(path.join(tmp, 'female.rl')).connect();
  const counts = buildStore(conn, { sex: 'female', birthDate: '1990-03-04' });
  assert.equal(counts.meshes, female.parts.length);
  assert.equal(counts.depicts, female.parts.length);
  assert.equal(counts.structures, female.concepts.length);
  const one = (q) => conn.query(q).rows[0].n;
  assert.ok(one("MATCH (:Mesh)-[:DEPICTS]->(s:Structure)-[:WITHIN]->{0,3}(u:Structure {name: 'uterus'}) RETURN count(s) AS n") > 0, 'uterus has meshes');
  assert.equal(one("MATCH (s:Structure) WHERE toLower(s.name) IN ['prostate', 'testis', 'penis'] RETURN count(s) AS n"), 0);
  assert.equal(one("MATCH (m:Mesh) WHERE m.name IN ['Prostate', 'Left testis', 'Glans penis'] RETURN count(m) AS n"), 0);
  assert.equal(one('MATCH (m:Mesh) WHERE m.shared RETURN count(m) AS n'), female.parts.filter((p) => p.shared).length);
  const roots = conn.query('MATCH (s:Structure) WHERE NOT (s)-[:WITHIN]->() RETURN s.name AS n ORDER BY n').rows.map((r) => r.n);
  assert.deepEqual(roots, ['anatomical entity', 'physical anatomical entity']);
  assert.equal(one("MATCH (m:Mesh) WHERE NOT (m)-[:DEPICTS]->(:Structure)-[:WITHIN]->{0,30}(:Structure {fma: 'FMA61775'}) RETURN count(m) AS n"), 0);
  // No structure is shown twice: a shared mesh never depicts a structure that has a female mesh at or below it.
  assert.equal(one('MATCH (m:Mesh {shared: true})-[:DEPICTS]->(s:Structure)<-[:WITHIN*0..]-(:Structure)<-[:DEPICTS]-(:Mesh {shared: false}) RETURN count(DISTINCT s) AS n'), 0);
  const parents = (name) => conn.query('MATCH (:Structure {name: $name})-[:WITHIN]->(p) RETURN p.name AS n ORDER BY n', { name }).rows.map((r) => r.n);
  assert.deepEqual(parents('uterus'), ['female reproductive system', 'genital system']);
  assert.deepEqual(parents('larynx'), ['respiratory system']);
  assert.deepEqual(parents('laryngeal cartilage'), ['larynx']);
  // The complete male hip bones replace the female ilium.
  assert.equal(getPart(conn, 'FJ3288').mesh.shared, true);
  assert.equal(getPart(conn, 'VH_F_ilium_compact_bone_L'), null);
  assert.equal(getPart(conn, 'FJ3262').mesh.shared, true); // left humerus comes from the male model
  const uterus = getPart(conn, 'VH_F_body_of_uterus');
  assert.equal(uterus.mesh.shared, false);
  assert.ok(uterus.parents.some((p) => p.name === 'uterus'));
  // Female parts reuse the male hierarchy where the crosswalk matches it (here: the left femur's FMA id).
  assert.equal(getPart(conn, 'VH_F_femur_L').structure.fma, 'FMA24475');
});

test('API returns the shared flag for a female profile', async (t) => {
  const server = createServer(path.join(tmp, 'http-female', 'synome.rl'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const created = await request(port, 'POST', '/api/profile', { body: '{"sex":"female","birthDate":"1985-07-14"}', headers: { 'Content-Type': 'application/json' } });
  assert.equal(created.status, 201);
  assert.equal(created.json.counts.meshes, female.parts.length);
  const humerus = await request(port, 'GET', '/api/part/FJ3262');
  assert.equal(humerus.json.mesh.shared, true);
  const ovary = await request(port, 'GET', '/api/part/VH_F_left_ovary');
  assert.equal(ovary.status, 200);
  assert.equal(ovary.json.mesh.shared, false);
  assert.equal((await request(port, 'GET', '/api/part/FJ3139')).status, 404); // prostate
  assert.equal((await request(port, 'GET', '/models/female/atlas.json')).status, 200);
  assert.equal((await request(port, 'GET', '/models/female/ATTRIBUTION.md')).status, 200);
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
  const r = await start({ SYNOME_STORE: store, PORT: '0' });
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
