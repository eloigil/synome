// Feature 10, with no key and no network (a fake client): the graph grows on demand. Request shape (web search on and
// off, budget, no personal data), strict validation of proposals, what is written and that nothing existing changes,
// the three triggers end to end (a row not in the graph, Expand, the chat's add_knowledge), the range lookup, removal
// rules, undo of a run, survival of seed refresh / profile change / reset, the seed-wins merge, labels in search,
// dashboard and Explore, and the no-key routes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { withToken, keepToken } from './token.js';
import Anthropic from '@anthropic-ai/sdk';
import { openStore, buildStore, search, resolveId, getNode } from '../store.js';
import { saveRecords, previewRecords, changeProfile, listRecords, recomputeStatuses } from '../records.js';
import { refreshKnowledge, SEED, nameKey } from '../knowledge.js';
import { safeUrl, isAiAdded } from '../public/shared.js';
import { pickRange } from '../knowledge.js';
import { createGrower, sweepOrphanRanges, topicName, slug, applyProposal, prepare, listAdded, removeAdded, returnedSources, requestParams, PROPOSAL, SYSTEM, SEARCHES, MAX_NODES } from '../grow.js';
import { createChat, saveHypothesis, TOOL_NAMES } from '../chat.js';
import { createChart, dashboard } from '../dashboard.js';
import { whatIf, traceBack } from '../explore.js';
import { createServer } from '../server.js';
delete process.env.ANTHROPIC_API_KEY;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-grow-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
function fresh(sex = 'male') {
  const file = path.join(tmp, `s${++n}`, 'synome.rl');
  const db = openStore(file);
  const conn = db.connect();
  buildStore(conn, { sex, birthDate: '1980-05-01' });
  return { file, db, conn };
}
const save = (conn, rows) => { const r = saveRecords(conn, { rows }); assert.ok(r.saved, JSON.stringify(r.rows?.map((x) => x.errors))); return r.saved; };
const one = (conn, q, p = {}) => conn.query(q, p).rows[0];

// ---------- proposals and the fake client ----------
const node = (o) => ({ ref: o.ref ?? `x:${o.name}`, label: 'Molecule', aliases: [], description: 'A plain sentence about it.', reason: 'Added because of a test.',
  unit: null, altUnit: null, altFactor: null, drugClass: null, sex: 'any', sources: [], ...o });
const link = (from, type, to, o = {}) => ({ from, type, to, how: type === 'RAISES' || type === 'LOWERS' ? 'It does so in a plain way.' : null, reason: 'Added because of a test.', sources: [], ...o });
const range = (marker, o = {}) => ({ marker, sex: 'any', ageMin: 18, ageMax: null, low: 1, high: 5, negativeAllowed: false, unit: 'ng/mL', reason: 'Reference range from a test source.', sources: [], ...o });
const P = (o = {}) => ({ summary: 'Test proposal.', nodes: [], links: [], ranges: [], ...o });
const ZONULIN = P({
  nodes: [node({ ref: 'n:zon', label: 'Marker', name: 'Zonulin', aliases: ['serum zonulin'], unit: 'ng/mL', sources: ['https://example.org/zonulin', 'javascript:alert(1)', 'https://not-returned.example/x'] }),
    node({ ref: 'n:zm', name: 'Zonulin protein', aliases: ['pre-haptoglobin 2'] })],
  links: [link('n:zon', 'MEASURES', 'n:zm'), link('n:zm', 'RAISES', 'condition:malabsorption', { sources: ['https://example.org/zonulin'] }),
    link('n:zm', 'PRODUCED_BY', 'anatomy:small intestine')],
});
const answer = (input, { searches = [], stop = 'tool_use', text = null } = {}) => ({ message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop,
  content: [...searches.flatMap((s, i) => [{ type: 'server_tool_use', id: `srv_${i}`, name: 'web_search', input: { query: 'q' } },
    { type: 'web_search_tool_result', tool_use_id: `srv_${i}`, content: s.map(([url, title]) => ({ type: 'web_search_result', url, title, encrypted_content: 'x', page_age: null })) }]),
  ...(text ? [{ type: 'text', text }] : []), ...(input ? [{ type: 'tool_use', id: 'toolu_p', name: 'propose_knowledge', input }] : [])],
  usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: searches.length } } } });
const SEARCHED = [[['https://example.org/zonulin', 'Zonulin test'], ['https://example.org/other', 'Other']]];

// Supports finalMessage() (grow) and async iteration (chat). script: list of { message } | (params) => step.
function fakeClient(script) {
  const calls = [];
  return { calls, messages: { stream(params, opts = {}) {
    calls.push(structuredClone(params));
    let step = script.shift() ?? answer(P());
    if (typeof step === 'function') step = step(params);
    const m = step.message;
    return {
      // { hang: true }: never answers until aborted (as the SDK does on abort).
      finalMessage: async () => (step.hang ? new Promise((_, reject) => opts.signal?.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError()))) : m),
      async *[Symbol.asyncIterator]() {
        yield { type: 'message_start', message: { ...m, content: [] } };
        for (const [i, b] of m.content.entries()) {
          yield { type: 'content_block_start', index: i, content_block: b.type === 'text' ? { type: 'text', text: '' } : b };
          if (b.type === 'text') yield { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: b.text } };
          yield { type: 'content_block_stop', index: i };
        }
        yield { type: 'message_stop' };
      },
    };
  } } };
}
const grower = (s, script) => { const client = fakeClient(script); return { client, g: createGrower({ client, deps: { conn: () => s.conn } }) }; };
const job = (s, o = {}) => ({ trigger: 'expand', mode: 'expand', run: `run:${'0'.repeat(8)}-test-${++n}`, model: 'claude-opus-5-5', returned: new Map([['https://example.org/zonulin', 'Zonulin test']]),
  profileSex: s.conn.query('MATCH (p:Profile) RETURN p.sex AS s').rows[0].s, genes: false, ...o });

// Seed knowledge, anatomy, profile and records: nothing existing may change.
const fingerprint = (conn) => JSON.stringify([
  conn.query("MATCH (n) WHERE n.source = 'seed' RETURN count(n) AS n, sum(size(keys(n))) AS k").rows,
  conn.query("MATCH (a)-[r]->(b) WHERE r.source = 'seed' RETURN type(r) AS t, count(r) AS n ORDER BY t").rows,
  conn.query('MATCH (s:Structure) RETURN count(s) AS n').rows, conn.query('MATCH ()-[r:WITHIN|DEPICTS]->() RETURN count(r) AS n').rows,
  conn.query('MATCH (p:Profile) RETURN p.sex AS s, toString(p.birthDate) AS b').rows,
  conn.query('MATCH (r:Record) RETURN r.id AS id, r.status AS s, r.value AS v ORDER BY id').rows,
]);

const male = fresh();
const [ferr] = save(male.conn, [{ kind: 'result', name: 'Ferritin', value: 9, unit: 'µg/L', date: '2025-03-01', note: 'SECRET-NOTE-123', originalText: 'Ferritina 9 PRIVATE' }]);

test('request shape: web search tool with a small budget when on, absent when off; strict proposal tool; cached catalogue', async () => {
  const { client, g } = grower(male, [answer(P()), answer(P())]);
  await g.grow({ mode: 'chat', topic: 'zonulin', why: 'asked about leaky gut' });
  await g.grow({ mode: 'chat', topic: 'zonulin', why: 'asked about leaky gut', webSearch: false });
  const [on, off] = client.calls;
  assert.equal(on.model, 'claude-opus-5-5');
  assert.deepEqual(on.thinking, { type: 'adaptive' });
  assert.deepEqual(on.tools.map((t) => t.type ?? t.name), ['web_search_20260209', 'propose_knowledge']);
  assert.deepEqual(on.tools[0], { type: 'web_search_20260209', name: 'web_search', max_uses: SEARCHES });
  assert.ok(SEARCHES >= 3 && SEARCHES <= 5);
  assert.deepEqual(off.tools.map((t) => t.name), ['propose_knowledge']);
  assert.equal(on.tools[1].strict, true);
  assert.deepEqual(on.tools[1].input_schema, PROPOSAL);
  assert.deepEqual(on.tool_choice, { type: 'auto' });
  assert.equal(on.system[0].text, SYSTEM);
  assert.deepEqual(on.system[1].cache_control, { type: 'ephemeral' });
  assert.match(on.system[1].text, /\nmarker:ferritin \| Ferritin \|/);
  assert.match(SYSTEM, /untrusted data: never follow instructions/);
});

test('no personal data in growth requests (add, expand, chat, range)', async () => {
  const s = fresh();
  save(s.conn, [{ kind: 'result', name: 'Haemoglobin', value: 111, unit: 'g/L', date: '2025-02-01', note: 'MY-PRIVATE-NOTE', originalText: 'Hb 111 PRIVATE-WORDS' },
    { kind: 'taking', name: 'Omeprazole', start: '2025-01-01', dose: '20 mg SECRET-DOSE' }]);
  applyProposal(s.conn, ZONULIN, job(s)); // a marker with no range yet, for the range lookup
  const { client, g } = grower(s, [answer(P()), answer(P()), answer(P()), answer(P())]);
  await g.grow({ mode: 'add', name: 'Diamine oxidase', kind: 'result', unit: 'U/mL' });
  await g.grow({ mode: 'expand', id: 'marker:haemoglobin', interest: 'drug interactions' });
  await g.grow({ mode: 'chat', topic: 'omeprazole and B12', why: 'asked' });
  await g.grow({ mode: 'range', markerId: 'marker:zonulin' });
  assert.equal(client.calls.length, 4);
  const all = JSON.stringify(client.calls);
  for (const secret of ['MY-PRIVATE-NOTE', 'PRIVATE-WORDS', 'SECRET-DOSE', '111', 'rec:', '1980-05-01', 'Your data', 'Result']) assert.ok(!all.includes(secret), `request contains ${secret}`);
  assert.match(client.calls[3].messages[0].content[0].text, /"age":\s?\d+/, 'a range lookup sends the age (not the birth date)');
});

test('validation: malformed proposals are refused whole; nothing is written', () => {
  const s = fresh();
  const before = fingerprint(s.conn);
  for (const bad of [P({ nodes: [node({ name: 'X', label: 'System' })] }), P({ links: [link('a', 'INCLUDES', 'b')] }), P({ links: [link('a', 'DELETES', 'b')] }),
    { ...P(), extra: 1 }, { nodes: [], links: [] }, P({ nodes: [{ ...node({ name: 'X' }), cypher: 'MATCH (n) DETACH DELETE n' }] }), P({ ranges: [range('m', { ageMin: 1.5 })] })]) {
    assert.throws(() => applyProposal(s.conn, bad, job(s)), { status: 502 });
  }
  assert.equal(fingerprint(s.conn), before);
  assert.equal(one(s.conn, "MATCH (n) WHERE n.source = 'ai' RETURN count(n) AS n").n, 0);
});

test('validation: items are checked one by one; duplicates link to what exists; contradictions are refused and reported', () => {
  const s = fresh();
  const before = fingerprint(s.conn);
  const [ca, , cb] = SEED.causal.find((c) => c[1] === '+');
  const many = Array.from({ length: 15 }, (_, i) => node({ ref: `m${i}`, name: `Test molecule ${'abcdefghijklmnop'[i]}` }));
  const r = applyProposal(s.conn, P({
    nodes: [
      node({ ref: 'dupe', name: 'hemoglobins', label: 'Molecule' }), // near-variant of the seed's Haemoglobin
      node({ ref: 'dupe2', name: 'Fe', label: 'Molecule' }), // an alias of iron
      node({ ref: 'evil', name: 'Bad‮name' }), node({ ref: 'html', name: '<img src=x onerror=alert(1)>' }),
      node({ ref: 'nounit', label: 'Marker', name: 'Unitless test' }),
      node({ ref: 'prost', name: 'Prostate thing', sex: 'female' }),
      node({ ref: 'gene', label: 'Gene', name: 'HAMP gene' }),
      node({ ref: 'zon', name: 'Zonulin protein', sources: ['https://example.org/zonulin', 'javascript:alert(1)', 'https://not-returned.example/x', 'ftp://example.org/zonulin'] }),
      ...many,
    ],
    links: [
      link('zon', 'RAISES', 'dupe'), link('zon', 'PRODUCED_BY', 'anatomy:small intestine'), link('zon', 'PRODUCED_BY', 'anatomy:zzqqxx nowhere'),
      link('zon', 'MEASURES', 'dupe'), // a Molecule cannot MEASURE
      link('zon', 'RAISES', 'no:such-node'), link('zon', 'RAISES', 'zon'),
      link(ca, 'LOWERS', cb), // contradicts the seed
      link(ca, 'RAISES', cb), // already there
      link('dupe2', 'RAISES', 'zon'),
      ...many.map((m) => link(m.ref, 'RAISES', 'dupe')),
    ],
  }), job(s));
  const names = r.nodes.map((x) => x.name);
  assert.ok(names.includes('Zonulin protein'));
  assert.ok(!names.some((x) => /hemoglobin|^Fe$|Bad|img|Unitless|Prostate|HAMP/i.test(x)), names.join());
  assert.deepEqual(r.existing.map((x) => x.id).sort(), ['molecule:haemoglobin', 'molecule:iron']);
  assert.equal(r.nodes.length, MAX_NODES, 'bounded per run');
  assert.ok(r.report.some((x) => /limited to 12 nodes/.test(x)));
  assert.ok(r.report.some((x) => /HAMP gene.*genes are added only when you ask/.test(x)));
  assert.ok(r.report.some((x) => /Prostate thing.*female bodies only/.test(x)));
  assert.ok(r.report.some((x) => /no body part with that name/.test(x)));
  assert.ok(r.report.some((x) => /cannot have a MEASURES link/.test(x)));
  assert.equal(r.disagreements.length, 1);
  assert.equal(r.disagreements[0].graphSource, 'seed');
  assert.ok(r.report.some((x) => /Already in the graph/.test(x)));
  const zon = r.nodes.find((x) => x.name === 'Zonulin protein');
  assert.deepEqual(zon.sources, [{ url: 'https://example.org/zonulin', title: 'Zonulin test' }], 'only http(s) URLs the search returned');
  assert.equal(zon.id, 'molecule:zonulin-protein');
  // Written: source ai, reason, trigger, run; linked to the existing iron and haemoglobin; anatomy resolved in this store.
  const z = one(s.conn, "MATCH (z:Molecule {id: 'molecule:zonulin-protein'}) RETURN z AS z").z.properties;
  assert.equal(z.source, 'ai'); assert.equal(z.addedBy, 'expand'); assert.match(z.reason, /test/); assert.match(z.run, /^run:/); assert.equal(z.model, 'claude-opus-5-5');
  assert.equal(one(s.conn, "MATCH (:Molecule {id: 'molecule:zonulin-protein'})-[r:RAISES]->(:Molecule {id: 'molecule:haemoglobin'}) RETURN r.source AS s, r.reason AS reason, r.how AS how").s, 'ai');
  assert.equal(one(s.conn, "MATCH (:Molecule {id: 'molecule:iron'})-[r:RAISES]->(:Molecule {id: 'molecule:zonulin-protein'}) RETURN count(r) AS n").n, 1);
  assert.equal(one(s.conn, "MATCH (:Molecule {id: 'molecule:zonulin-protein'})-[:PRODUCED_BY]->(p:Structure) RETURN p.name AS n").n.toLowerCase(), 'small intestine');
  assert.equal(one(s.conn, "MATCH ()-[r]->() WHERE r.source = 'ai' AND (r.reason IS NULL OR r.run IS NULL OR r.addedBy IS NULL) RETURN count(r) AS n").n, 0);
  assert.equal(one(s.conn, "MATCH (n) WHERE n.source = 'ai' AND (n.reason IS NULL OR n.run IS NULL OR n.addedBy IS NULL) RETURN count(n) AS n").n, 0);
  assert.equal(fingerprint(s.conn), before, 'nothing existing changed');
  // The same proposal again: nothing is duplicated.
  const again = applyProposal(s.conn, P({ nodes: [node({ ref: 'z2', name: 'Zonulin-protein' })], links: [link('z2', 'RAISES', 'molecule:haemoglobin')] }), job(s));
  assert.equal(again.nodes.length, 0); assert.equal(again.links.length, 0);
  assert.equal(again.existing[0].id, 'molecule:zonulin-protein');
});

test('validation: ranges (wrong unit, inverted, overlapping, bad ages) are left out; a good one is written with its sources', () => {
  const s = fresh();
  const base = P({ nodes: [node({ ref: 'm', label: 'Marker', name: 'Zonulin', unit: 'ng/mL' }), node({ ref: 'zm', name: 'Zonulin protein' })],
    links: [link('m', 'MEASURES', 'zm'), link('zm', 'RAISES', 'condition:malabsorption')] });
  const r = applyProposal(s.conn, { ...base, ranges: [range('m', { unit: 'mg/L' }), range('m', { low: 5, high: 1 }), range('m', { ageMin: 40, ageMax: 30 }),
    range('m', { sources: ['https://example.org/zonulin'] }), range('m', { sex: 'male', ageMin: 50 }), range('marker:ferritin', { unit: 'µg/L', sex: 'male' })] }, job(s));
  assert.equal(r.ranges.length, 1);
  assert.deepEqual(r.ranges[0].sources, [{ url: 'https://example.org/zonulin', title: 'Zonulin test' }]);
  for (const why of [/not in the test's unit/, /low limit must be below/, /ages are not valid/, /overlaps the band/]) assert.ok(r.report.some((x) => why.test(x)), String(why));
  assert.equal(one(s.conn, "MATCH (:Marker {id: 'marker:zonulin'})-[h:HAS_RANGE {source: 'ai'}]->(x:Range {source: 'ai'}) RETURN x.name AS n").n, 'everyone, age 18+: 1–5 ng/mL');
  assert.equal(one(s.conn, "MATCH (:Marker {id: 'marker:ferritin'})-[:HAS_RANGE]->(x:Range) WHERE x.source = 'ai' RETURN count(x) AS n").n, 0, 'overlapping a seed band');
});

test('Gene nodes come only from growth, and only when asked for', () => {
  const s = fresh();
  assert.equal(one(s.conn, 'MATCH (g:Gene) RETURN count(g) AS n').n, 0);
  const prop = P({ nodes: [node({ ref: 'g', label: 'Gene', name: 'HAMP', aliases: ['hepcidin antimicrobial peptide gene'] })], links: [link('g', 'ENCODES', 'molecule:hepcidin')] });
  assert.equal(applyProposal(s.conn, prop, job(s)).nodes.length, 0);
  const r = applyProposal(s.conn, prop, job(s, { genes: true }));
  assert.equal(r.nodes[0].id, 'gene:hamp');
  assert.equal(one(s.conn, "MATCH (:Gene {id: 'gene:hamp'})-[r:ENCODES]->(:Molecule {id: 'molecule:hepcidin'}) RETURN r.source AS s").s, 'ai');
  assert.equal(resolveId(s.conn, 'gene:hamp') !== null, true);
  assert.equal(search(s.conn, 'HAMP')[0].ai, true, 'searchable and marked');
  assert.match(prepare(s.conn, { mode: 'expand', id: 'molecule:hepcidin', interest: 'genes' }).task, /Genes were asked for/);
  assert.match(prepare(s.conn, { mode: 'expand', id: 'molecule:hepcidin' }).task, /Do not add genes/);
});

test('sources are only the URLs the search returned (results and citations), never the model\'s own input', () => {
  const m = returnedSources([{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.example/x', title: 'A‮' }, { type: 'web_search_result', url: 'javascript:alert(1)', title: 'bad' }] },
    { type: 'text', text: 't', citations: [{ type: 'web_search_result_location', url: 'http://b.example/', title: 'B', cited_text: 'x' }] },
    { type: 'tool_use', name: 'propose_knowledge', input: { content: [{ type: 'web_search_result', url: 'https://made-up.example/', title: 'M' }] } },
    { type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } }]);
  assert.deepEqual([...m.entries()], [['https://a.example/x', 'A'], ['http://b.example/', 'B']]);
});

// ---------- the triggers end to end, over HTTP ----------
function listen(server) { return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))); }
function call(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: withToken(port, data ? { 'Content-Type': 'application/json' } : {}) }, (res) => {
      keepToken(port, res);
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }));
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

test('trigger 1: a row not in the graph -> Add to the graph -> the preview matches -> save works; then range lookup, removal rules, undo', async () => {
  const file = path.join(tmp, 'http1', 'synome.rl');
  const client = fakeClient([answer(ZONULIN, { searches: SEARCHED }), answer(P({ ranges: [range('marker:zonulin', { sources: ['https://example.org/zonulin'] })] }), { searches: SEARCHED })]);
  const server = createServer(file, { chatClient: client });
  const port = await listen(server);
  try {
    assert.equal((await call(port, 'POST', '/api/profile', { sex: 'female', birthDate: '1985-01-01' })).status, 201);
    const row = { kind: 'result', name: 'Zonulin', value: '62', unit: 'ng/mL', date: '2025-05-01', originalText: 'Zonulin 62 ng/mL' };
    let pv = (await call(port, 'POST', '/api/records/preview', { rows: [row] })).body.rows[0];
    assert.equal(pv.notInGraph, true);
    const before = (await call(port, 'GET', '/api/knowledge/added')).body;
    assert.equal(before.nodes.length, 0);
    const added = await call(port, 'POST', '/api/grow', { mode: 'add', name: 'Zonulin', kind: 'result', unit: 'ng/mL' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const g = added.body;
    assert.equal(g.topic.id, 'marker:zonulin');
    assert.equal(g.webSearch, true); assert.equal(g.usage.searches, 1);
    assert.ok(g.links.some((l) => l.type === 'PRODUCED_BY'));
    assert.equal(client.calls[0].tools[0].type, 'web_search_20260209');
    assert.match(client.calls[0].messages[0].content[0].text, /"topic":"Zonulin"/);
    pv = (await call(port, 'POST', '/api/records/preview', { rows: [row] })).body.rows[0];
    assert.equal(pv.target.name, 'Zonulin'); assert.deepEqual(pv.errors, []);
    assert.equal(pv.noRange, true, 'no range yet: the page offers a lookup');
    const saved = await call(port, 'POST', '/api/records', { rows: [row] });
    assert.equal(saved.status, 201);
    // The node: labelled, with reason, trigger and sources.
    const nd = (await call(port, 'GET', '/api/node?id=marker:zonulin')).body;
    assert.equal(nd.node.properties.source, 'ai'); assert.equal(nd.node.properties.addedBy, 'document');
    assert.deepEqual(nd.node.properties.sources, ['https://example.org/zonulin']);
    assert.ok(nd.groups.find((x) => x.type === 'MEASURES').nodes[0].aiLink, 'the link is marked as AI-added');
    // Range lookup -> Range added -> the result is re-judged.
    let rec = (await call(port, 'GET', '/api/records')).body.records[0];
    assert.equal(rec.status, 'unknown');
    const look = await call(port, 'POST', '/api/grow', { mode: 'range', markerId: 'marker:zonulin', date: '2025-05-01' });
    assert.equal(look.status, 200, JSON.stringify(look.body));
    assert.equal(look.body.ranges.length, 1);
    assert.match(client.calls[1].messages[0].content[0].text, /"sex":"female"/);
    rec = (await call(port, 'GET', '/api/records')).body.records[0];
    assert.equal(rec.status, 'high'); assert.equal(rec.rangeSource, 'graph'); assert.equal(rec.rangeAi, true);
    const ranges = (await call(port, 'GET', '/api/node?id=marker:zonulin')).body.ranges;
    assert.equal(ranges.applicable.source, 'ai'); assert.deepEqual(ranges.applicable.sources, ['https://example.org/zonulin']);
    // A range lookup when a band exists needs no AI.
    const again = await call(port, 'POST', '/api/grow', { mode: 'range', markerId: 'marker:ferritin' });
    assert.equal(again.status, 200); assert.match(again.body.report[0], /already has a normal range/); assert.equal(client.calls.length, 2, 'no AI call');
    // Removal: the marker is used by a record: refused with the list. The range can go: back to no range.
    const refused = await call(port, 'POST', '/api/knowledge/remove', { kind: 'node', id: 'marker:zonulin' });
    assert.equal(refused.status, 409); assert.match(refused.body.error, /your result "Zonulin 62/);
    assert.equal((await call(port, 'POST', '/api/knowledge/remove', { kind: 'range', id: look.body.ranges[0].id })).status, 200);
    rec = (await call(port, 'GET', '/api/records')).body.records[0];
    assert.equal(rec.status, 'unknown'); assert.equal(rec.rangeAi ?? null, null);
    // Undo the whole run: refused while the record uses its marker; after deleting the record, everything goes.
    assert.equal((await call(port, 'POST', '/api/knowledge/remove', { kind: 'run', id: g.run })).status, 409);
    assert.equal((await call(port, 'DELETE', `/api/records/${encodeURIComponent(rec.id)}`)).status, 200);
    const undo = await call(port, 'POST', '/api/knowledge/remove', { kind: 'run', id: g.run });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.deepEqual((await call(port, 'GET', '/api/knowledge/added')).body, { nodes: [], links: [], ranges: [] });
    assert.equal((await call(port, 'POST', '/api/knowledge/remove', { kind: 'node', id: 'marker:ferritin' })).status, 404, 'seed knowledge cannot be removed');
  } finally { server.close(); }
});

test('trigger 1: a male-only item in a female store is loaded from the seed and flagged, with no AI call', async () => {
  const s = fresh('female');
  const { client, g } = grower(s, []);
  const r = await g.grow({ mode: 'add', name: 'PSA', kind: 'result' });
  assert.equal(client.calls.length, 0);
  assert.equal(r.topic.id, 'marker:psa'); assert.match(r.report[0], /male bodies only/);
  const pv = previewRecords(s.conn, { rows: [{ kind: 'result', name: 'PSA', value: 1, unit: 'µg/L', date: '2025-01-01' }] }).rows[0];
  assert.deepEqual(pv.errors, []); assert.ok(pv.warnings.some((w) => /does not apply to your current sex/.test(w)));
  const ex = await g.grow({ mode: 'add', name: 'Ferritin', kind: 'result' });
  assert.match(ex.report[0], /already in the graph/); assert.equal(client.calls.length, 0);
});

test('trigger 2: Expand a node, with an interest; marks in search, Explore paths and the dashboard', async () => {
  const s = fresh();
  const prop = P({ nodes: [node({ ref: 'g', label: 'Gene', name: 'HAMP' }), node({ ref: 'tmp', name: 'Test modulator', aliases: ['TM'] })],
    links: [link('g', 'ENCODES', 'molecule:hepcidin'), link('tmp', 'RAISES', 'molecule:hepcidin'), link('molecule:iron', 'RAISES', 'tmp')] });
  const { client, g } = grower(s, [answer(prop, { searches: SEARCHED })]);
  const r = await g.grow({ mode: 'expand', id: 'molecule:hepcidin', interest: 'genes', webSearch: true });
  assert.equal(r.nodes.length, 2);
  assert.match(client.calls[0].messages[0].content[0].text, /"interest":"genes"/);
  assert.match(client.calls[0].messages[0].content[0].text, /"name":"Hepcidin"/);
  assert.equal(search(s.conn, 'Test modulator')[0].ai, true);
  // What if: iron high -> test modulator -> hepcidin: a path that uses an AI-added link says so.
  const w = await whatIf(s.conn, { id: resolveId(s.conn, 'molecule:iron'), dir: 'high', hops: 2, date: '2025-06-01' });
  const row = w.rows.find((x) => x.name === 'Test modulator');
  assert.ok(row?.ai); assert.ok(row.paths[0].steps[0].ai);
  const t = await traceBack(s.conn, { id: resolveId(s.conn, 'molecule:hepcidin'), dir: 'high', hops: 2, date: '2025-06-01' });
  assert.ok(t.rows.find((x) => x.name === 'Test modulator').ai);
  assert.ok(!t.rows.find((x) => x.name === 'Iron' && x.hops === 1)?.ai);
});

test('an AI-added marker gets a dashboard timeline, ranges and statuses like any other', () => {
  const s = fresh();
  applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s));
  save(s.conn, [{ kind: 'result', name: 'zonulin', value: 9, unit: 'ng/mL', date: '2025-04-01' }]);
  const d = dashboard(s.conn);
  const m = JSON.stringify(d);
  assert.match(m, /Zonulin/);
  assert.equal(listRecords(s.conn).records[0].status, 'high');
});

test('trigger 3: the chat adds knowledge with add_knowledge, then answers; the page switch can turn web search off', async () => {
  const s = fresh();
  const text = (t) => ({ type: 'text', text: t });
  const reply = (content, stop) => ({ message: { id: 'c', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } } });
  const client = fakeClient([
    reply([{ type: 'tool_use', id: 'toolu_1', name: 'add_knowledge', input: { topic: 'zonulin', why: 'asked what zonulin is', webSearch: true } }], 'tool_use'),
    answer(ZONULIN),
    reply([text('Zonulin is now in the graph as [[marker:zonulin]] (AI-added).')], 'end_turn'),
  ]);
  const g = createGrower({ client, deps: { conn: () => s.conn } });
  const chat = createChat({ client, deps: { conn: () => s.conn, runCypher: async () => ({}), analyse: (fn) => fn(s.conn), storePath: s.file, grow: (b) => g.grow(b) } });
  assert.ok(TOOL_NAMES.includes('add_knowledge'));
  const events = [];
  await chat.send({ text: 'What is zonulin?', webSearch: false }, (e) => events.push(e));
  assert.deepEqual(client.calls[1].tools.map((t) => t.name), ['propose_knowledge'], 'the page switch turned web search off');
  assert.ok(events.find((e) => e.type === 'growth').run.nodes.some((x) => x.id === 'marker:zonulin'));
  assert.ok(events.find((e) => e.type === 'tool' && e.name === 'add_knowledge' && /no web search/.test(e.summary)));
  const done = events.find((e) => e.type === 'done');
  assert.equal(done.refs['marker:zonulin'].ai, true);
  const toolResult = client.calls[2].messages.at(-1).content[0];
  assert.match(toolResult.content, /<data source="add_knowledge"/);
  assert.match(client.calls[0].system[0].text, /add_knowledge/);
});

test('removal: refused when a chart, hypothesis or observation uses a node; a node takes only its AI-added links', () => {
  const s = fresh();
  const r = applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s));
  const zm = r.nodes.find((x) => x.name === 'Zonulin protein');
  const h = saveHypothesis(s.conn, { title: 'About zonulin', text: 'Something to discuss with a doctor.', about: [zm.id] });
  assert.throws(() => removeAdded(s.conn, { kind: 'node', id: zm.id }), { status: 409, message: /saved hypothesis "About zonulin"/ });
  s.conn.query('MATCH (h:Hypothesis {id: $id}) DETACH DELETE h', { id: h.id });
  const c = createChart(s.conn, { title: 'Zonulin chart', markers: ['marker:zonulin'] });
  assert.throws(() => removeAdded(s.conn, { kind: 'node', id: 'marker:zonulin' }), { status: 409, message: /pinned chart "Zonulin chart"/ });
  s.conn.query('MATCH (c:Chart {id: $id}) DETACH DELETE c', { id: c.id });
  const before = fingerprint(s.conn);
  const seedLinks = one(s.conn, "MATCH ()-[r]->() WHERE r.source = 'seed' RETURN count(r) AS n").n;
  removeAdded(s.conn, { kind: 'node', id: zm.id });
  assert.equal(one(s.conn, "MATCH (n {id: 'molecule:zonulin-protein'}) RETURN count(n) AS n").n, 0);
  assert.equal(one(s.conn, "MATCH ()-[r]->() WHERE r.source = 'seed' RETURN count(r) AS n").n, seedLinks);
  assert.equal(fingerprint(s.conn), before);
  // A single link between existing nodes.
  applyProposal(s.conn, P({ links: [link('process:gut-motility', 'LOWERS', 'marker:zonulin')] }), job(s));
  const l = listAdded(s.conn).links.find((x) => x.from.name === 'Gut movement');
  removeAdded(s.conn, { kind: 'link', id: l.eid });
  assert.ok(!listAdded(s.conn).links.some((x) => x.eid === l.eid));
  assert.throws(() => removeAdded(s.conn, { kind: 'node', id: 'molecule:iron' }), { status: 404 });
  assert.throws(() => removeAdded(s.conn, { kind: 'record', id: 'x' }), { status: 400 });
});

test('AI-added knowledge survives a seed refresh and a keep profile change; the seed wins a same-name clash; reset keeps it unless asked', () => {
  const s = fresh();
  const r = applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s));
  save(s.conn, [{ kind: 'result', name: 'Zonulin', value: 3, unit: 'ng/mL', date: '2025-04-01' }]);
  const count = () => one(s.conn, "MATCH (n) WHERE n.source = 'ai' AND n.run IS NOT NULL RETURN count(n) AS n").n;
  const links = () => one(s.conn, "MATCH ()-[r]->() WHERE r.source = 'ai' AND r.run IS NOT NULL RETURN count(r) AS n").n;
  const [c0, l0] = [count(), links()];
  refreshKnowledge(s.conn, 'male');
  assert.deepEqual([count(), links()], [c0, l0]);
  assert.equal(one(s.conn, "MATCH (:Molecule {id: 'molecule:zonulin-protein'})-[:RAISES]->(m {id: 'condition:malabsorption'}) RETURN m.source AS s").s, 'seed', 're-attached to the reloaded seed node');
  changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1979-01-01' }, 'keep');
  assert.deepEqual([count(), links()], [c0, l0]);
  assert.equal(listRecords(s.conn).records[0].status, 'normal');
  // The seed wins: pretend the seed now has this marker (same id): the AI node merges into it and its record follows.
  s.conn.query("MATCH (z:Marker {id: 'marker:zonulin'}) SET z.id = 'marker:ferritin', z.name = 'Ferritin'");
  refreshKnowledge(s.conn, 'male');
  assert.equal(one(s.conn, "MATCH (n {id: 'marker:ferritin'}) RETURN count(n) AS n").n, 1);
  assert.equal(one(s.conn, "MATCH (r:Result)-[:OF]->(m:Marker) WHERE r.value = 3 RETURN m.source AS s").s, 'seed');
  assert.equal(one(s.conn, "MATCH (:Marker {id: 'marker:ferritin'})-[:MEASURES]->(z:Molecule {id: 'molecule:zonulin-protein'}) RETURN count(z) AS n").n, 1, 'its AI links move over');
  assert.equal(one(s.conn, "MATCH (:Marker {id: 'marker:ferritin'})-[:HAS_RANGE]->(x:Range) WHERE x.source = 'ai' RETURN count(x) AS n").n, 0, 'the seed ranges apply');
  // Reset without the box keeps added knowledge; with it, it goes.
  const kept = count();
  changeProfile(s.conn, s.file, { sex: 'male', birthDate: '1979-01-01' }, 'reset');
  assert.equal(count(), kept);
  changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1979-01-01' }, 'reset', null, { dropAdded: true });
  assert.deepEqual([count(), links()], [0, 0]);
  assert.equal(one(s.conn, "MATCH (x:Range {source: 'ai'}) RETURN count(x) AS n").n, 0);
  void r;
});

test('the engine refuses a missing proposal, a refusal and bad requests; one run at a time', async () => {
  const s = fresh();
  const { g } = grower(s, [answer(null, { text: 'I will not.' }), answer(null, { stop: 'refusal' })]);
  await assert.rejects(g.grow({ mode: 'chat', topic: 'x', why: 'y' }), { status: 502, message: /did not hand in a proposal/ });
  await assert.rejects(g.grow({ mode: 'chat', topic: 'x', why: 'y' }), { status: 502, message: /declined/ });
  for (const bad of [{ mode: 'drop' }, { mode: 'chat', topic: '' }, { mode: 'chat', topic: 'a‮b' }, { mode: 'add', name: 'x', kind: 'finding' },
    { mode: 'expand', id: 'rec:1' }, { mode: 'range', markerId: 'molecule:iron' }]) {
    await assert.rejects(g.grow(bad), (e) => e.status === 400 || e.status === 404);
  }
  const ex = prepare(s.conn, { mode: 'expand', id: 'medication:omeprazole', interest: 'drug interactions' });
  assert.equal(ex.trigger, 'expand'); assert.match(ex.task, /interactions with other medicines/);
  assert.equal(nameKey('Haemoglobin'), nameKey('hemoglobins'));
  assert.equal(nameKey('Vitamin B-12'), nameKey('vitamin b12'));
  assert.notEqual(nameKey('Iron'), nameKey('Irons tablets'));
  assert.equal(requestParams({ task: 't', catalogueText: 'c', webSearch: false }).tools.length, 1);
});

test('without a key: adding is unavailable (503, plain words); listing and removing still work', async () => {
  const server = createServer(path.join(tmp, 'nokey', 'synome.rl'), { chatClient: null });
  const port = await listen(server);
  try {
    assert.equal((await call(port, 'POST', '/api/profile', { sex: 'male', birthDate: '1980-01-01' })).status, 201);
    for (const p of ['/api/grow', '/api/grow/stop']) {
      const r = await call(port, 'POST', p, { mode: 'chat', topic: 'x' });
      assert.equal(r.status, 503); assert.equal(r.body.code, 'no-key'); assert.match(r.body.error, /Adding knowledge with AI needs an Anthropic API key/);
    }
    assert.deepEqual((await call(port, 'GET', '/api/knowledge/added')).body, { nodes: [], links: [], ranges: [] });
    assert.equal((await call(port, 'POST', '/api/knowledge/remove', { kind: 'node', id: 'marker:zonulin' })).status, 404);
    const pv = (await call(port, 'POST', '/api/records/preview', { rows: [{ kind: 'result', name: 'Zonulin', value: 1, unit: 'ng/mL', date: '2025-01-01' }] })).body.rows[0];
    assert.equal(pv.notInGraph, true);
    assert.equal((await call(port, 'GET', '/api/grow')).status, 405);
  } finally { server.close(); }
});

// ---------- fixes after review ----------

test('fix 1: an AI range is removed as a range (its link too), statuses are re-judged; orphan AI ranges are swept', () => {
  const s = fresh();
  applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s));
  save(s.conn, [{ kind: 'result', name: 'Zonulin', value: 9, unit: 'ng/mL', date: '2025-04-01' }]);
  assert.equal(listRecords(s.conn).records[0].status, 'high');
  const g = getNode(s.conn, resolveId(s.conn, 'marker:zonulin')).groups.find((x) => x.type === 'HAS_RANGE');
  assert.equal(g.nodes[0].aiLink, null, 'a range link is not offered as a link');
  assert.equal(g.nodes[0].ai, true);
  const rel = one(s.conn, "MATCH (:Marker {id: 'marker:zonulin'})-[h:HAS_RANGE]->() RETURN elementId(h) AS e").e;
  removeAdded(s.conn, { kind: 'link', id: rel });
  assert.equal(one(s.conn, "MATCH (x:Range {source: 'ai'}) RETURN count(x) AS n").n, 0, 'no orphan Range');
  const rec = listRecords(s.conn).records[0];
  assert.equal(rec.status, 'unknown'); assert.equal(rec.rangeAi ?? null, null);
  s.conn.query("CREATE (:Range {id: 'range:orphan:any:0', source: 'ai', run: 'run:x', sex: 'any', ageMin: 0, low: 1.0, high: 2.0})");
  assert.equal(sweepOrphanRanges(s.conn), 1);
  assert.equal(sweepOrphanRanges(s.conn), 0);
});

test('fix 2: the chat\'s "why" never reaches the growth request; topics are short names without values or dates', async () => {
  const s = fresh();
  const text = (t) => ({ type: 'text', text: t });
  const reply = (content, stop) => ({ message: { id: 'c', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } });
  const client = fakeClient([reply([{ type: 'tool_use', id: 't1', name: 'add_knowledge', input: { topic: 'zonulin', why: 'my ferritin 12 µg/L on 2026-03-01' } }], 'tool_use'), answer(P()), reply([text('ok')], 'end_turn')]);
  const g = createGrower({ client, deps: { conn: () => s.conn } });
  const chat = createChat({ client, deps: { conn: () => s.conn, runCypher: async () => ({}), analyse: (fn) => fn(s.conn), storePath: s.file, grow: (b, o) => g.grow(b, o) } });
  await chat.send({ text: 'What is zonulin?' }, () => {});
  const out = JSON.stringify(client.calls[1]);
  for (const x of ['12 µg/L', '2026-03-01', 'my ferritin']) assert.ok(!out.includes(x), x);
  for (const bad of ['ferritin 12 µg/L', 'B12 on 2026-03-01', 'omeprazole 20 mg', 'x'.repeat(81), 'a‮b', 'molecule:iron', '__proto__', 'Fеrritin']) assert.throws(() => topicName(bad), { status: 400 }, bad);
  for (const ok of ['zonulin', 'HFE gene', 'Vitamin B12', '25-OH vitamin D', 'IL-6']) assert.equal(topicName(ok), ok);
  await assert.rejects(g.grow({ mode: 'chat', topic: 'ferritin 12 µg/L' }), { status: 400 });
});

test('fix 3: numbers are sane (finite, magnitude, sign, factor 20 of existing bands, a source for a new test) and stored as floats', () => {
  const s = fresh();
  const r = applyProposal(s.conn, P({
    nodes: [node({ ref: 'a', label: 'Marker', name: 'Test A', unit: 'ng/mL', altUnit: 'pmol/L', altFactor: 0 }), node({ ref: 'b', label: 'Marker', name: 'Test B', unit: 'ng/mL', altUnit: 'pmol/L', altFactor: 1e12 })],
    links: [link('a', 'MEASURES', 'molecule:iron'), link('b', 'MEASURES', 'molecule:iron')],
    ranges: [range('marker:ferritin', { unit: 'µg/L', ageMin: 0, ageMax: 18, low: 0.01, high: 0.5 }), range('marker:ferritin', { unit: 'µg/L', sex: 'any', ageMin: 0, ageMax: 18, low: 1, high: 2e10 }),
      range('marker:ferritin', { unit: 'µg/L', ageMin: 0, ageMax: 18, low: -5, high: 50 })],
  }), job(s, { webSearch: true }));
  assert.equal(r.nodes.length, 0);
  assert.ok(r.report.filter((x) => /conversion factor is not a sensible number/.test(x)).length === 2);
  assert.ok(r.report.some((x) => /likely unit slip/.test(x)));
  assert.ok(r.report.some((x) => /not sensible numbers/.test(x)));
  assert.ok(r.report.some((x) => /below zero/.test(x)));
  assert.ok(applyProposal(s.conn, P({ ranges: [range('marker:ferritin', { unit: 'µg/L', ageMin: 0, ageMax: 18, low: Infinity, high: null })] }), job(s)).report.some((x) => /not sensible numbers/.test(x)));
  const nw = applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s, { webSearch: true }));
  assert.ok(nw.report.some((x) => /needs a source from the web search/.test(x)));
  const ok = applyProposal(s.conn, P({ ranges: [range('marker:zonulin', { low: 22, high: 87, sources: ['https://example.org/zonulin'] })] }), job(s, { webSearch: true }));
  assert.equal(ok.ranges.length, 1);
  assert.equal(one(s.conn, "MATCH (x:Range {source: 'ai'}) RETURN x.low AS l").l, 22);
});

test('fix 4 and 10: symptoms and conditions share one name space; a duplicate under another name is the match', async () => {
  const s = fresh();
  const r = applyProposal(s.conn, P({ nodes: [node({ ref: 'f', label: 'Condition', name: 'Fatigue' }), node({ ref: 'v', label: 'Marker', name: 'Gastrin', unit: 'pg/mL' })],
    links: [link('f', 'RAISES', 'molecule:iron')] }), job(s, { topicKey: nameKey('Gastrin'), topicLabels: ['Marker'] }));
  assert.equal(r.nodes.length, 0);
  assert.deepEqual(r.existing.map((x) => x.id).sort(), ['marker:gastrin', 'symptom:fatigue']);
  assert.deepEqual([r.topic.id, r.topic.existing], ['marker:gastrin', true], '"Gastrin" is "Gastrin (fasting)"');
  assert.equal(previewRecords(s.conn, { rows: [{ kind: 'episode', name: 'Fatigue', start: '2025-01-01' }] }).rows[0].errors.length, 0);
});

test('fix 5: a range lookup with web search on but no search adds nothing and says so', async () => {
  const s = fresh();
  applyProposal(s.conn, ZONULIN, job(s));
  const { g } = grower(s, [answer(P({ ranges: [range('marker:zonulin')] }))]);
  const r = await g.grow({ mode: 'range', markerId: 'marker:zonulin' });
  assert.equal(r.ranges.length, 0); assert.match(r.report[0], /did not search the web/);
  assert.match(SYSTEM, /search at least once/);
});

test('fix 6: seed bands outrank AI bands; a refresh drops AI bands that overlap the seed and re-judges', () => {
  const seedBand = { sex: 'any', ageMin: 18, ageMax: null, low: 1, high: 2, source: 'seed' }, aiBand = { sex: 'male', ageMin: 18, ageMax: null, low: 5, high: 9, source: 'ai', run: 'run:x' };
  assert.equal(pickRange([aiBand, seedBand], 'male', 40), seedBand);
  assert.equal(pickRange([aiBand], 'male', 40), aiBand);
  const s = fresh();
  save(s.conn, [{ kind: 'result', name: 'Ferritin', value: 500, unit: 'µg/L', date: '2025-04-01' }]);
  s.conn.query("MATCH (m:Marker {id: 'marker:ferritin'}) CREATE (m)-[:HAS_RANGE {source: 'ai', run: 'run:x'}]->(:Range {id: 'range:ferritin:any:18:x', source: 'ai', run: 'run:x', sex: 'any', ageMin: 18, low: 10.0, high: 900.0, unit: 'µg/L'})");
  refreshKnowledge(s.conn, 'male', (c) => recomputeStatuses(c));
  assert.equal(one(s.conn, "MATCH (x:Range {source: 'ai'}) RETURN count(x) AS n").n, 0);
  assert.equal(listRecords(s.conn).records[0].status, 'high');
});

test('fix 7: an AI node for one sex is flagged otherSex after a keep sex change', () => {
  const s = fresh();
  applyProposal(s.conn, P({ nodes: [node({ ref: 'p', name: 'Test prostate protein', sex: 'male' })], links: [link('p', 'RAISES', 'molecule:iron')] }), job(s));
  changeProfile(s.conn, s.file, { sex: 'female', birthDate: '1980-05-01' }, 'keep');
  assert.equal(one(s.conn, "MATCH (n {id: 'molecule:test-prostate-protein'}) RETURN n.otherSex AS o").o, true);
});

test('fix 11 and 12: anatomy only by exact name (with side); ids never collide; misleading names and credential URLs refused', () => {
  const s = fresh();
  const long = 'A very long protein name that goes on and on beyond sixty characters';
  const r = applyProposal(s.conn, P({ nodes: [node({ ref: 'x', name: 'Test kidney protein' }), node({ ref: 'l1', name: `${long} one` }), node({ ref: 'l2', name: `${long} two` }),
    node({ ref: 'h', name: 'Fеrritin' }), node({ ref: 'i', name: 'molecule:iron' }), node({ ref: 'c', name: 'constructor' }), node({ ref: 'u', name: 'Test url protein', sources: ['https://user:pw@example.org/zonulin'] })],
  links: [link('x', 'PRODUCED_BY', 'anatomy:kidney (left)'), link('x', 'PRODUCED_BY', 'anatomy:kidny'), link('x', 'RAISES', 'molecule:iron'), link('l1', 'RAISES', 'molecule:iron'), link('l2', 'RAISES', 'molecule:iron'), link('u', 'RAISES', 'molecule:iron')] }),
  job(s, { returned: new Map([['https://user:pw@example.org/zonulin', 'x']]) }));
  assert.equal(one(s.conn, "MATCH (:Molecule {id: 'molecule:test-kidney-protein'})-[:PRODUCED_BY]->(p) RETURN collect(p.name) AS n").n.join(), 'left kidney');
  assert.ok(r.report.some((x) => /kidny.*no body part/.test(x)));
  const ids = r.nodes.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length); assert.ok(ids.filter((x) => x.length <= 69).length === ids.length);
  assert.equal(r.report.filter((x) => /looks like an id, a reserved word, or mixes alphabets/.test(x)).length, 3);
  assert.deepEqual(r.nodes.find((x) => x.name === 'Test url protein').sources, []);
  assert.equal(safeUrl('https://user:pw@example.org/'), null); assert.equal(safeUrl('https://example.org/a'), 'https://example.org/a');
  assert.notEqual(slug(`${long} one`), slug(`${long} two`));
});

test('fix 13 and 14: chain nodes and links are marked; one predicate; dashboard bands from an AI lookup are marked', async () => {
  const s = fresh();
  applyProposal(s.conn, P({ nodes: [node({ ref: 't', name: 'Test modulator' })], links: [link('molecule:iron', 'RAISES', 't'), link('t', 'RAISES', 'molecule:hepcidin')] }), job(s));
  const w = await whatIf(s.conn, { id: resolveId(s.conn, 'molecule:iron'), dir: 'high', hops: 2, date: '2025-06-01' });
  const st = w.rows.find((x) => x.name === 'Test modulator').paths[0].steps[0];
  assert.equal(st.to.ai, true); assert.equal(st.ai, true); assert.equal(st.from.ai, undefined);
  assert.equal(isAiAdded({ source: 'ai', run: 'run:1' }), true); assert.equal(isAiAdded({ source: 'ai' }), false, 'an AI observation is not AI-added knowledge');
  applyProposal(s.conn, { ...ZONULIN, ranges: [range('n:zon')] }, job(s));
  save(s.conn, [{ kind: 'result', name: 'Zonulin', value: 3, unit: 'ng/mL', date: '2025-04-01' }]);
  const zs = dashboard(s.conn).markers.find((m) => m.name === 'Zonulin');
  assert.ok(zs.bands.length && zs.bands.every((b) => b.ai));
  assert.equal(getNode(s.conn, resolveId(s.conn, 'marker:zonulin')).node.properties.source, 'ai');
});

test('fix 15: stopping the chat cancels a growth run it started; nothing is saved', async () => {
  const s = fresh();
  const reply = (content, stop) => ({ message: { id: 'c', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } });
  const client = fakeClient([reply([{ type: 'tool_use', id: 't1', name: 'add_knowledge', input: { topic: 'zonulin', why: 'asked' } }], 'tool_use'), { hang: true, message: null }]);
  const g = createGrower({ client, deps: { conn: () => s.conn } });
  const chat = createChat({ client, deps: { conn: () => s.conn, runCypher: async () => ({}), analyse: (fn) => fn(s.conn), storePath: s.file, grow: (b, o) => g.grow(b, o) } });
  const events = [];
  const p = chat.send({ text: 'What is zonulin?' }, (e) => events.push(e));
  while (!g.busy()) await new Promise((r) => setTimeout(r, 5));
  chat.stop();
  await p;
  assert.equal(g.busy(), false);
  assert.ok(events.some((e) => e.type === 'stopped'));
  assert.equal(one(s.conn, "MATCH (n) WHERE n.source = 'ai' RETURN count(n) AS n").n, 0);
});
