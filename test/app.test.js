import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { openStore, buildStore, getPart, validateProfile, hierarchy } from '../store.js';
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

  const created = await request(port, 'POST', '/api/profile', { body: '{"sex":"female","birthDate":"1985-07-14"}', headers: json });
  assert.equal(created.status, 201);
  assert.deepEqual(created.json.profile, { sex: 'female', birthDate: '1985-07-14' });
  assert.equal(created.json.counts.meshes, 2234);
  assert.equal((await request(port, 'POST', '/api/profile', { body: '{"sex":"male","birthDate":"1980-05-01"}', headers: json })).status, 409);
  assert.deepEqual((await request(port, 'GET', '/api/profile')).json.profile, { sex: 'female', birthDate: '1985-07-14' });

  const part = await request(port, 'GET', '/api/part/FJ1252');
  assert.equal(part.status, 200);
  assert.equal(part.json.structure.fma, 'FMA59763');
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
