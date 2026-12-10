// Local web server: static files from public/, three.js from node_modules, and a small JSON API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { spawn } from 'node:child_process';
import { openStore, validateProfile, getProfile, buildStore, getPart, ensureIndexes, getNode, coveredMeshes, search, schema, consoleQuery, resolveId, NODE_ID, REL_TYPE } from './store.js';
import { dashboard, createChart, updateChart, deleteChart } from './dashboard.js';
import { ensureKnowledge, markerRanges, KNOWLEDGE_LABELS } from './knowledge.js';
import { recomputeStatuses, previewRecords, saveRecords, listRecords, deleteRecord, stateAt, latestResult, createDocument, deleteDocument, documentFile,
  profileChangePlan, checkProfileChange, isNoChange, changeProfile, backupStore, isRealDate, today, MAX_FILE, giveConsent } from './records.js';
import { own } from './public/shared.js';
import { whatIf, traceBack, readParams } from './explore.js';
import { createChat, anthropicClient, listHypotheses, deleteHypothesis, listObservations, deleteObservation, MODEL, MAX_MESSAGE } from './chat.js';
import { createExtractor } from './extract.js';
import { createGrower, listAdded, removeAdded, sweepOrphanRanges } from './grow.js';
import { PATIENTS, demoId } from './demo/patients.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');
const THREE = path.join(here, 'node_modules', 'three');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.bin': 'application/octet-stream', '.md': 'text/markdown; charset=utf-8',
};

// Map a URL path to a file under root, or null if it escapes root or is malformed.
export function safePath(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const file = path.join(root, decoded);
  return file.startsWith(root + path.sep) ? file : null;
}

function send(res, status, body, type = 'application/json', headers = {}) {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.req?.resume(); // discard any unread request body, so a keep-alive connection stays usable
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(data);
}

function serveFile(res, file) {
  if (!file) return send(res, 400, { error: 'Bad path.' });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, { error: 'Not found.' });
    res.writeHead(200, {
      'Content-Type': own(TYPES, path.extname(file)) ? TYPES[path.extname(file)] : 'application/octet-stream',
      'Content-Length': stat.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// A user's own file: only the stored, sniffed type; never sniffable or scriptable; images and PDFs shown inline,
// anything else downloaded.
function serveDocument(res, { file, mime, name: given }, download) {
  const name = given.split(/[\\/]/).pop() || 'file'; // only ever a suggested name; the file on disk is its hash
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, { error: 'The file is missing from the files folder.' });
    const inline = !download && (mime.startsWith('image/') || mime === 'application/pdf');
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    res.writeHead(200, {
      'Content-Type': mime === 'text/plain' ? 'text/plain; charset=utf-8' : mime, 'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache',
      'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'${mime === 'application/pdf' ? "; object-src 'self'" : '; sandbox'}`,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
    fs.createReadStream(file).pipe(res);
  });
}

function readJson(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) return chunks.push(c);
      // Drop the rest of the body but keep the socket so the 413 reaches the client.
      req.removeAllListeners('data');
      req.resume();
      reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Body is not valid JSON.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

// ---------- demo patients (demo/README.md) ----------
// The committed demo stores (demo/<id>/synome.rl and files/) are only ever copied, never opened for writing: a demo runs
// on a copy next to the person's own store, in <own store folder>/demo/<id>-<n>/ (gitignored data/). "Restore demo" makes
// a fresh copy (n + 1). Older copies are removed only when a process starts (cleanDemoCopies), and only folders this
// app made (they carry a marker file). ponytail: another Synome process still running on an older copy would lose it;
// one process per data folder is the expected use.
export const DEMO_SOURCE = path.join(here, 'demo');
const demoRoot = (ownStore) => path.join(path.dirname(path.resolve(ownStore)), 'demo');
export function demoCopies(ownStore, id) {
  let names = [];
  try { names = fs.readdirSync(demoRoot(ownStore)); } catch {}
  return names.map((f) => new RegExp(`^${id}-(\\d+)$`).exec(f)).filter(Boolean).map((m) => ({ n: Number(m[1]), store: path.join(demoRoot(ownStore), m[0], 'synome.rl') }))
    .filter((c) => fs.existsSync(c.store) && fs.existsSync(path.join(path.dirname(c.store), DEMO_MARK))).sort((a, b) => a.n - b.n);
}
const DEMO_MARK = '.synome-demo-copy'; // written into every copy folder: only such folders are ever deleted
// At process start (nothing of them is open here yet): every demo copy but the newest of each patient is removed.
export function cleanDemoCopies(ownStore) {
  for (const id of Object.keys(PATIENTS)) for (const c of demoCopies(ownStore, id).slice(0, -1)) fs.rmSync(path.dirname(c.store), { recursive: true, force: true });
}
// A fresh copy of a committed demo store and its files; returns the copy's store path.
export function copyDemo(ownStore, id, source = DEMO_SOURCE) {
  const from = path.join(source, id);
  if (!fs.existsSync(path.join(from, 'synome.rl'))) throw Object.assign(new Error(`The demo store demo/${id}/synome.rl is missing. Run npm run build:demo.`), { status: 500 });
  const n = (demoCopies(ownStore, id).at(-1)?.n ?? 0) + 1;
  const dir = path.join(demoRoot(ownStore), `${id}-${n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, DEMO_MARK), `A copy of the Synome demo patient "${id}" (synthetic data). Safe to delete when Synome is not running.\n`);
  fs.cpSync(path.join(from, 'files'), path.join(dir, 'files'), { recursive: true });
  fs.copyFileSync(path.join(from, 'synome.rl'), path.join(dir, 'synome.rl'));
  return path.join(dir, 'synome.rl');
}
// The demo copy to open: the newest one (the person's own changes to it are kept), or a fresh one.
export function demoStore(ownStore, id, source = DEMO_SOURCE) {
  return demoCopies(ownStore, id).at(-1)?.store ?? copyDemo(ownStore, id, source);
}
// Relate cannot close a store, so every restore leaves the previous copy open in this process: a few per process.
export const MAX_RESTORES = 5;
// Every API answer names the store generation it came from; the page sends it back (X-Synome-Store). A request from a
// page loaded for another store (before a switch or restore) is refused, so it can never write into, or read, the wrong
// one. Only these work without it: what the very first request of a page needs.
export const STORE_HEADER = 'X-Synome-Store';
const NO_TOKEN = new Set(['GET /api/profile', 'GET /api/ai']);
// What the page needs about a demo patient: who, the intro steps (document keys resolved to document ids).
function demoInfo(id) {
  const p = PATIENTS[id];
  return { id, name: p.name, label: p.label, sex: p.sex, birthDate: p.birthDate, blurb: p.blurb, start: p.start, synthetic: true,
    intro: p.intro.map(({ text, action: { record, doc, open, ...a } }) => ({ text, action: { ...a,
      ...(record && { id: demoId('rec', id, record) }), ...(doc && { id: demoId('doc', id, doc) }), ...(open && { file: `/api/documents/${demoId('doc', id, open)}/file` }) } })) };
}
export const DEMOS = Object.values(PATIENTS).map((p) => ({ id: p.id, name: p.name, label: p.label, blurb: p.blurb }));

// Every API route and its methods (anything else is 404, a wrong method 405). ":x" is one path segment. Tests walk this
// table, so a new route is covered by the store-token check automatically.
export const API_ROUTES = [
  ['/api/profile', ['GET', 'POST']], ['/api/records', ['GET', 'POST']],
  ...['/api/chat', '/api/chat/ack', '/api/chat/stop', '/api/chat/reset', '/api/extract/stop', '/api/grow', '/api/grow/stop', '/api/knowledge/remove',
    '/api/documents/:x/extract', '/api/documents/:x/consent', '/api/demo', '/api/demo/restore',
    '/api/query', '/api/records/preview', '/api/documents', '/api/profile/change', '/api/charts'].map((r) => [r, ['POST']]),
  ...['/api/hypotheses/:x', '/api/observations/:x', '/api/records/:x', '/api/documents/:x'].map((r) => [r, ['DELETE']]),
  ['/api/charts/:x', ['PATCH', 'DELETE']], ['/api/settings/key', ['GET', 'POST', 'DELETE']],
  ...['/api/ai', '/api/hypotheses', '/api/observations', '/api/knowledge/added', '/api/node', '/api/meshes', '/api/search', '/api/schema', '/api/state',
    '/api/whatif', '/api/traceback', '/api/dashboard', '/api/part/:x', '/api/documents/:x/file'].map((r) => [r, ['GET']]),
];
const ROUTE_RE = API_ROUTES.map(([r, m]) => [new RegExp(`^${r.replace(/:x/g, '[^/]+')}$`), m]);
export const apiMethods = (p) => ROUTE_RE.find(([re]) => re.test(p))?.[1] ?? null;

// The Anthropic key's line in a .env file: read, replaced or removed here, every other line kept as it was. The file is
// written readable by its owner only.
const KEY_LINE = /^\s*(export\s+)?ANTHROPIC_API_KEY\s*=/;
export function readEnvKey(file) {
  try { return parseEnv(fs.readFileSync(file, 'utf8')).ANTHROPIC_API_KEY || null; }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
export function writeEnvKey(file, key) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const lines = text.split(/\r?\n/).filter((l) => !KEY_LINE.test(l));
  while (lines.length && lines.at(-1) === '') lines.pop();
  if (key) lines.push(`ANTHROPIC_API_KEY=${key}`);
  fs.writeFileSync(file, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

// options.chatClient: the Anthropic client for the chat (tests pass a fake; null = no key). Default: from ANTHROPIC_API_KEY.
// options.keyInfo: where that key came from ({ source: 'file' | 'environment', hint: its last 4 characters }).
// options.envFile: the .env where a key set in Settings is saved (none: the key cannot be changed here);
// options.shellKey: the key from the environment, used again when the saved one is removed;
// options.makeClient(key): a client for a key set in Settings (tests pass a fake). Default: the real one.
// options.demo: start on a copy of that demo patient's store ('male' | 'female') instead of the store at storePath, which
// stays the person's own store (never touched by a demo). options.demoSource: where the committed demo stores are.
export function createServer(ownStore, options = {}) {
  const demoSource = options.demoSource ?? DEMO_SOURCE;
  if (options.demo != null && !(typeof options.demo === 'string' && Object.hasOwn(PATIENTS, options.demo))) throw new Error(`Unknown demo patient "${options.demo}": use ${Object.keys(PATIENTS).join(' or ')}.`);
  let storePath = null, demo = null, db = null, conn = null, generation = null, restores = 0, inflight = 0;
  // Relate cannot close a store, and refuses a second open of the same file: each store opened by this process is kept.
  const handles = new Map();
  function use(file, demoId1) {
    generation = randomUUID();
    let h = handles.get(file);
    if (!h) {
      if (!fs.existsSync(file)) { storePath = file; demo = demoId1; db = conn = null; return; }
      const d = openStore(file);
      h = { db: d, conn: d.connect() };
      // Stores built before an index or the knowledge layer existed, or with an older seed, are brought up to date.
      // A refreshed seed may have new ranges: results judged against the graph are re-judged in the same transaction.
      ensureIndexes(h.conn); ensureKnowledge(h.conn, recomputeStatuses); sweepOrphanRanges(h.conn);
      handles.set(file, h);
    }
    storePath = file; demo = demoId1; db = h.db; conn = h.conn;
    consoleConn = null; analysisConn = null; // new connections on this store
  }
  let consoleConn = null, consoleBusy = false; // the console gets its own connection (own transaction and timeout)
  // What if and trace-back too (queryAsync with a timeout), one at a time on that connection.
  let analysisConn = null, analysisQueue = Promise.resolve(), analyses = 0;
  cleanDemoCopies(ownStore);
  use(options.demo ? demoStore(ownStore, options.demo, demoSource) : ownStore, options.demo ?? null);
  const analyse = (fn) => {
    analyses++;
    const p = analysisQueue.then(() => fn(analysisConn ??= db.connect()));
    analysisQueue = p.catch(() => {});
    return p.finally(() => { analyses--; });
  };
  // The console's guard (EXPLAIN classification, always rolled back, timeout, row cap), for the console and the chat.
  async function runConsole(cypher) {
    if (consoleBusy) throw Object.assign(new Error('Another console query is still running; try again in a moment.'), { status: 503, busy: true });
    consoleBusy = true;
    try {
      consoleConn ??= db.connect();
      return await consoleQuery(consoleConn, cypher);
    } finally {
      consoleBusy = false;
    }
  }
  // The AI features share one client; a key set in Settings replaces it (and them) while the server runs.
  let grower = null, chat = null, extractor = null;
  const useClient = (client) => {
    grower = client ? createGrower({ client, deps: { conn: () => conn } }) : null;
    chat = client ? createChat({ client, deps: { conn: () => conn, runCypher: runConsole, analyse, get storePath() { return storePath; }, grow: (body, opts) => grower.grow(body, opts) } }) : null;
    extractor = client ? createExtractor({ client, deps: { conn: () => conn, get storePath() { return storePath; } } }) : null;
  };
  const initial = Object.hasOwn(options, 'chatClient') ? options.chatClient : anthropicClient();
  useClient(initial);
  let keyInfo = initial ? options.keyInfo ?? { source: 'environment', hint: null } : null;
  const makeClient = options.makeClient ?? anthropicClient;
  // Never the key itself: whether there is one, where it came from, its last 4 characters, and whether it can be changed.
  const keyStatus = () => ({ set: !!keyInfo, source: keyInfo?.source ?? null, hint: keyInfo?.hint ?? null, editable: !!options.envFile, fromEnvironment: !!options.shellKey });
  const busy = () => consoleBusy || analyses || chat?.info().busy || extractor?.busy() || grower?.busy();

  // Switch this process to a demo patient's copy, a fresh copy (restore), or back to the person's own store.
  // Never while another request is under way (this one aside): every request uses the store it started with.
  async function switchTo(target, { fresh = false } = {}) {
    if (busy() || inflight > 1) throw Object.assign(new Error('Something is still running; try again in a moment.'), { status: 503 });
    if (target === 'own') use(ownStore, null);
    else use(fresh ? copyDemo(ownStore, target, demoSource) : demoStore(ownStore, target, demoSource), target);
    await chat?.reset(); // nothing of the other store stays in the chat's memory
  }

  // Requiring JSON forces a CORS preflight, so other websites cannot post here.
  const isJson = (req) => /^application\/json\s*(;\s*charset=[\w-]+\s*)?$/i.test(req.headers['content-type'] ?? '');

  // Known routes and their methods: anything else is 404, a wrong method 405.
  const methods = apiMethods;
  const SEARCHABLE = new Set(['Structure', ...KNOWLEDGE_LABELS]);
  const asOfParam = (query) => {
    const d = query.get('asOf');
    if (d === null || d === '') return null;
    if (!isRealDate(d)) throw Object.assign(new Error('asOf must be YYYY-MM-DD.'), { status: 400 });
    return d;
  };
  const json = async (req, limit) => {
    if (!isJson(req)) throw Object.assign(new Error('Send application/json.'), { status: 415 });
    return readJson(req, limit);
  };

  async function api(req, res, pathname, query) {
    const allowed = methods(pathname);
    if (!allowed) return send(res, 404, { error: 'Unknown API route.' });
    if (!allowed.includes(req.method)) return send(res, 405, { error: 'Method not allowed.' }, 'application/json', { Allow: allowed.join(', ') });
    // A page loaded for another store generation: refused before anything is read. Writes need the token; reads only
    // refuse a stale one (a plain link, such as a document file opened in a new tab, cannot send a header).
    const token = req.headers[STORE_HEADER.toLowerCase()];
    // First run (no profile in this store yet): choosing a demo or building a profile may come before any token.
    const firstRun = !token && req.method === 'POST' && (pathname === '/api/profile' || pathname === '/api/demo') && !(conn && getProfile(conn));
    // The exempt reads are exempt only for a page that has no token yet (a first load, a reload): a stale one is refused.
    if (!(!token && NO_TOKEN.has(`${req.method} ${pathname}`)) && !firstRun && (token ? token !== generation : req.method !== 'GET')) {
      // The body is never read: the connection closes after the answer, so nothing else is sent on it.
      return send(res, 409, { error: 'This page is out of date (the store was switched). Reload.', code: 'stale-page' }, 'application/json', { Connection: 'close' });
    }
    if (pathname === '/api/profile' && req.method === 'GET') {
      return send(res, 200, { profile: conn ? getProfile(conn) : null, demo: demo ? demoInfo(demo) : null, demos: DEMOS });
    }
    // Explore a demo patient (from the first-run dialog or the demo banner), or go back to the own store. A process that
    // holds the person's own data never switches to a demo: that is a separate start (npm run demo:male).
    if (pathname === '/api/demo' || pathname === '/api/demo/restore') {
      const body = await json(req);
      if (pathname === '/api/demo/restore') {
        if (!demo) return send(res, 409, { error: 'Restore is only for a demo patient: your own data is never restored or reset here.' });
        if (body?.confirm !== true) return send(res, 400, { error: 'Confirm the restore.' });
        if (restores >= MAX_RESTORES) return send(res, 409, { error: `The demo was restored ${MAX_RESTORES} times since Synome started: restart Synome to restore again.` });
        await switchTo(demo, { fresh: true });
        restores++;
      } else {
        const target = body?.patient;
        if (typeof target !== 'string' || (target !== 'own' && !Object.hasOwn(PATIENTS, target))) return send(res, 400, { error: `patient must be ${Object.keys(PATIENTS).join(', ')} or own.` });
        if (!demo && conn && getProfile(conn)) {
          return send(res, 409, { error: `This Synome holds your own data, so it does not switch to a demo. To explore a demo patient, stop Synome and run npm run demo:${target === 'own' ? 'male' : target}.` });
        }
        try { await switchTo(target); }
        catch (err) {
          if (err.status) throw err;
          return send(res, 409, { error: `Could not open ${target === 'own' ? 'your own store' : 'the demo store'} (${err.message}). If another Synome is running with it, use that one.` });
        }
      }
      res.setHeader(STORE_HEADER, generation); // the new store's generation, for the page that reloads onto it
      return send(res, 200, { profile: conn ? getProfile(conn) : null, demo: demo ? demoInfo(demo) : null });
    }
    if (pathname === '/api/profile' && req.method === 'POST') {
      if (!isJson(req)) return send(res, 415, { error: 'Send application/json.' });
      const profile = validateProfile(await readJson(req));
      // Built in place: the same store for this page, so the store generation stays.
      if (!conn) { db = openStore(storePath); conn = db.connect(); handles.set(storePath, { db, conn }); consoleConn = analysisConn = null; }
      // A failed build rolls back its transaction, leaving no Profile, so the next POST simply retries.
      const counts = buildStore(conn, profile);
      return send(res, 201, { profile: getProfile(conn), counts });
    }
    // The Anthropic key from Settings: saved to .env (it then wins over the environment's), or removed from it.
    if (pathname === '/api/settings/key') {
      if (req.method === 'GET') return send(res, 200, keyStatus());
      if (!options.envFile) return send(res, 409, { error: 'The key cannot be changed here.' });
      if (busy() || inflight > 1) return send(res, 503, { error: 'Something is still running; try again in a moment.' });
      let key = null;
      if (req.method === 'POST') {
        key = (await json(req, 4096))?.key;
        key = typeof key === 'string' ? key.trim() : '';
        if (!/^[\x21-\x7e]{20,300}$/.test(key)) return send(res, 400, { error: 'Paste the whole key on one line, with no spaces (Anthropic keys start with sk-ant-).' });
      }
      writeEnvKey(options.envFile, key);
      await chat?.reset();
      key ??= options.shellKey ?? null;
      useClient(key ? makeClient(key) : null);
      keyInfo = key ? { source: req.method === 'POST' ? 'file' : 'environment', hint: key.slice(-4) } : null;
      return send(res, 200, keyStatus());
    }
    // Whether the chat can be used: never the key itself.
    if (pathname === '/api/ai') return send(res, 200, { available: !!chat, model: MODEL, ...(chat ? chat.info() : {}) });
    const reading = pathname === '/api/extract/stop' || /^\/api\/documents\/[^/]+\/(extract|consent)$/.test(pathname);
    if ((pathname.startsWith('/api/chat') || pathname.startsWith('/api/grow') || reading) && !chat) {
      const what = reading ? 'Reading documents with AI' : pathname.startsWith('/api/grow') ? 'Adding knowledge with AI' : 'The chat';
      return send(res, 503, { error: `${what} needs an Anthropic API key: add one in Settings (the gear at the top right), or put ANTHROPIC_API_KEY=… in a file named .env in the project folder and restart Synome.`, code: 'no-key' });
    }
    if (!conn || !getProfile(conn)) return send(res, 409, { error: 'No profile yet.' });
    const part = pathname.match(/^\/api\/part\/([^/]+)$/);
    if (part && req.method === 'GET') {
      if (!/^[A-Za-z0-9_]{1,100}$/.test(part[1])) return send(res, 400, { error: 'Bad mesh id.' }); // FJ1234, FJ1234M, VH_F_uterus, Allen_…
      const row = getPart(conn, part[1]);
      return row ? send(res, 200, row) : send(res, 404, { error: 'Unknown mesh id.' });
    }
    if ((pathname === '/api/node' || pathname === '/api/meshes') && req.method === 'GET') {
      const given = query.get('id') ?? '';
      if (!NODE_ID.test(given)) return send(res, 400, { error: 'Bad node id.' });
      const id = resolveId(conn, given); // element id or stable id
      if (!id) return send(res, 404, { error: 'Unknown node id.' });
      if (pathname === '/api/meshes') return send(res, 200, { meshes: coveredMeshes(conn, id).map((m) => m.id) });
      // ?type=WITHIN&dir=in lists one relationship group in full (up to 500) instead of the capped neighbourhood.
      let options = {};
      if (query.has('type') || query.has('dir')) {
        const type = query.get('type') ?? '', dir = query.get('dir');
        if (!REL_TYPE.test(type) || (dir !== 'in' && dir !== 'out')) return send(res, 400, { error: 'Bad relationship type or direction.' });
        options = { limit: 500, only: { type, out: dir === 'out' } };
      }
      const asOf = asOfParam(query);
      const node = getNode(conn, id, { ...options, asOf });
      if (!node) return send(res, 404, { error: 'Unknown node id.' });
      // A marker also gets its normal ranges (every band, and the one for this profile on the as-of date) and the
      // user's latest result on or before that date.
      if (node.node.labels.includes('Marker')) {
        node.ranges = markerRanges(conn, { eid: id }, getProfile(conn), asOf ?? today());
        node.latest = latestResult(conn, id, asOf ?? today());
      }
      return send(res, 200, node);
    }
    if (pathname === '/api/search' && req.method === 'GET') {
      const q = query.get('q') ?? '';
      if (q.length > 200) return send(res, 400, { error: 'Search text is longer than 200 characters.' });
      const labels = query.get('labels') ? query.get('labels').split(',') : null;
      if (labels && (labels.length > 10 || !labels.every((l) => SEARCHABLE.has(l)))) return send(res, 400, { error: 'Bad labels.' });
      return send(res, 200, { results: search(conn, q, 12, labels) });
    }
    if (pathname === '/api/schema' && req.method === 'GET') return send(res, 200, schema(conn));
    // ---------- personal records ----------
    if (pathname === '/api/records' && req.method === 'GET') return send(res, 200, listRecords(conn));
    if (pathname === '/api/records/preview') return send(res, 200, previewRecords(conn, await json(req, 500_000)));
    if (pathname === '/api/records') {
      const r = saveRecords(conn, await json(req, 500_000));
      return r.saved ? send(res, 201, r) : send(res, 400, { error: 'Some rows have errors, so nothing was saved.', rows: r.rows });
    }
    if (pathname === '/api/state') {
      return send(res, 200, stateAt(conn, query.get('date') || today()));
    }
    if (pathname === '/api/whatif' || pathname === '/api/traceback') {
      const params = readParams(query);
      params.id = resolveId(conn, params.id) ?? params.id; // unknown ids answer 404 below
      const observations = query.get('obs') === '1'; // AI observations as context: only when the person switches them on
      return send(res, 200, await analyse((c) => (pathname === '/api/whatif' ? whatIf : traceBack)(c, params, { observations })));
    }
    // ---------- dashboards and pinned charts ----------
    if (pathname === '/api/dashboard') return send(res, 200, dashboard(conn));
    if (pathname === '/api/charts') return send(res, 201, { chart: createChart(conn, await json(req, 4000), 'user') }); // source never from the body
    const chart = pathname.match(/^\/api\/charts\/([^/]+)$/);
    if (chart) {
      let id;
      try { id = decodeURIComponent(chart[1]); } catch { return send(res, 400, { error: 'Bad id.' }); }
      if (req.method === 'DELETE') { deleteChart(conn, id); return send(res, 200, { deleted: id }); }
      return send(res, 200, { chart: updateChart(conn, id, await json(req, 4000)) });
    }
    if (pathname === '/api/documents') return send(res, 201, createDocument(conn, storePath, await json(req, Math.ceil(MAX_FILE / 3) * 4 + 300_000)));
    const del = pathname.match(/^\/api\/(records|documents)\/([^/]+)$/);
    if (del) {
      let id;
      try { id = decodeURIComponent(del[2]); } catch { return send(res, 400, { error: 'Bad id.' }); }
      if (del[1] === 'records') { deleteRecord(conn, id); return send(res, 200, { deleted: id }); }
      // Not while it is being read with AI; and nothing of it stays in the chat's memory.
      if (extractor?.isReading(id)) return send(res, 409, { error: 'This document is being read with AI right now. Wait for it, or cancel the reading, then delete it.' });
      const out = deleteDocument(conn, storePath, id);
      chat?.forget(id);
      return send(res, 200, { deleted: id, ...out });
    }
    // ---------- reading a document with AI; consent per document ----------
    const ai = pathname.match(/^\/api\/documents\/([^/]+)\/(extract|consent)$/);
    if (ai) {
      let id;
      try { id = decodeURIComponent(ai[1]); } catch { return send(res, 400, { error: 'Bad id.' }); }
      const body = await json(req);
      if (ai[2] === 'consent') { giveConsent(conn, id, body?.consent); return send(res, 200, { consent: true }); }
      // A closed connection cancels the upstream request.
      res.on('close', () => { if (!res.writableFinished) extractor.stop(); });
      return send(res, 200, await extractor.read(id, body));
    }
    if (pathname === '/api/extract/stop') { await json(req); return send(res, 200, { stopped: extractor.stop() }); }
    const file = pathname.match(/^\/api\/documents\/([^/]+)\/file$/);
    if (file) {
      let id;
      try { id = decodeURIComponent(file[1]); } catch { return send(res, 400, { error: 'Bad id.' }); }
      return serveDocument(res, documentFile(conn, storePath, id), query.get('download') === '1');
    }
    if (pathname === '/api/profile/change') {
      const body = await json(req);
      const profile = validateProfile(body);
      if (body.dryRun === true) return send(res, 200, profileChangePlan(conn, profile));
      // Everything that can refuse the change is checked first: a refused change makes no backup.
      checkProfileChange(conn, profile, body.mode, body.confirm, { typed: true });
      if (isNoChange(conn, profile, body.mode)) return send(res, 200, { profile, unchanged: true });
      if (busy()) return send(res, 503, { error: 'A query is running; try again in a moment.' });
      // Then the backup; a change that still fails rolls back, and the backup is there either way.
      const backup = backupStore(db, conn, storePath);
      const result = changeProfile(conn, storePath, profile, body.mode, null, { dropAdded: body.mode === 'reset' && body.dropAdded === true });
      return send(res, 200, { ...result, backup });
    }
    if (pathname === '/api/query') {
      if (!isJson(req)) return send(res, 415, { error: 'Send application/json.' });
      const body = await readJson(req, 20_000);
      try {
        return send(res, 200, await runConsole(body?.cypher));
      } catch (err) {
        if (err.status) return send(res, err.status, { error: err.message, code: err.code ?? null });
        throw err;
      }
    }
    // ---------- knowledge added by AI (grow.js): add, list, remove ----------
    if (pathname === '/api/grow') {
      const body = await json(req, 4000);
      res.on('close', () => { if (!res.writableFinished) grower.stop(); }); // a closed connection cancels the request
      return send(res, 200, await grower.grow(body));
    }
    if (pathname === '/api/grow/stop') { await json(req); return send(res, 200, { stopped: grower.stop() }); }
    if (pathname === '/api/knowledge/added') return send(res, 200, listAdded(conn));
    if (pathname === '/api/knowledge/remove') {
      if (grower?.busy()) return send(res, 409, { error: 'Knowledge is being added right now. Wait for it, then remove.' });
      return send(res, 200, removeAdded(conn, await json(req)));
    }
    // ---------- hypotheses (saved by the chat; the user can delete them) ----------
    if (pathname === '/api/hypotheses') return send(res, 200, { hypotheses: listHypotheses(conn) });
    if (pathname === '/api/observations') return send(res, 200, { observations: listObservations(conn) });
    const hyp = pathname.match(/^\/api\/(hypotheses|observations)\/([^/]+)$/);
    if (hyp) {
      let id;
      try { id = decodeURIComponent(hyp[2]); } catch { return send(res, 400, { error: 'Bad id.' }); }
      (hyp[1] === 'hypotheses' ? deleteHypothesis : deleteObservation)(conn, id);
      return send(res, 200, { deleted: id });
    }
    // ---------- chat ----------
    if (pathname === '/api/chat/ack') { await json(req); chat.acknowledge(); return send(res, 200, chat.info()); }
    if (pathname === '/api/chat/stop') { await json(req); return send(res, 200, { stopped: chat.stop() }); }
    if (pathname === '/api/chat/reset') { await json(req); await chat.reset(); return send(res, 200, chat.info()); }
    if (pathname === '/api/chat') {
      const body = await json(req, 20_000);
      const text = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!text) return send(res, 400, { error: 'Type a message.' });
      if (text.length > MAX_MESSAGE) return send(res, 400, { error: `A message can be at most ${MAX_MESSAGE} characters.` });
      if (body.selection != null && (typeof body.selection !== 'string' || !NODE_ID.test(body.selection))) return send(res, 400, { error: 'Bad selection id.' });
      if (body.asOf != null && !isRealDate(body.asOf)) return send(res, 400, { error: 'asOf must be YYYY-MM-DD.' });
      if (body.outcome != null && body.outcome !== 'saved' && body.outcome !== 'cancelled') return send(res, 400, { error: 'Bad outcome.' });
      if (!chat.info().acknowledged) return send(res, 403, { error: 'First confirm that you understand what is sent to Anthropic.', code: 'ack' });
      if (chat.info().busy) return send(res, 409, { error: 'The chat is still answering. Stop it first.' });
      // Newline-delimited JSON events, streamed as they come. A closed connection stops the answer.
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      res.on('close', () => { if (!res.writableFinished) chat.stop(); });
      const emit = (ev) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + '\n'); };
      await chat.send({ text, selection: body.selection ?? null, asOf: body.asOf ?? today(), outcome: body.outcome ?? null, webSearch: body.webSearch !== false }, emit);
      return res.end();
    }
  }

  return http.createServer(async (req, res) => {
    // Only answer to local names (blocks DNS-rebinding pages from reading the API).
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, { error: 'Forbidden host.' });
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    try {
      if (pathname.startsWith('/api/')) {
        res.setHeader(STORE_HEADER, generation);
        inflight++;
        res.on('close', () => { inflight--; });
        return await api(req, res, pathname, searchParams);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
      // Use the raw path so encoded traversal like %2e%2e is checked by safePath, not pre-normalised away.
      const raw = req.url.split('?')[0];
      if (raw.startsWith('/vendor/three/')) return serveFile(res, safePath(THREE, raw.slice('/vendor/three'.length)));
      serveFile(res, safePath(PUBLIC, raw === '/' ? '/index.html' : raw));
    } catch (err) {
      if (!err.status) console.error(err);
      if (!res.headersSent) send(res, err.status ?? 500, { error: err.status ? err.message : 'Internal error.' });
    }
  });
}

// `npm start` opens the page in the default browser: the platform's opener, as a command and an argument array (no
// shell string). Not for scripted starts (stdout not a terminal), tests, or SYNOME_NO_OPEN=1.
export function openerCommand(platform, url) {
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', url]]; // windowsHide below: no console window flashes
  return ['xdg-open', [url]];
}
// PORT from the environment: unset = 4747; else a whole number 1-65535, or null.
export function parsePort(v) {
  if (v === undefined) return 4747;
  return /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535 ? Number(v) : null;
}
export const shouldOpen = (env, isTTY) => !!isTTY && env.SYNOME_NO_OPEN !== '1' && !env.NODE_TEST_CONTEXT;
function openBrowser(url) {
  if (!shouldOpen(process.env, process.stdout.isTTY)) return;
  const [cmd, args] = openerCommand(process.platform, url);
  try { spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref(); } catch {}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const storePath = process.env.SYNOME_STORE ?? path.join(here, 'data', 'synome.rl');
  // One plain line and a non-zero exit, no stack trace: the usual cause is a second start.
  const quit = (line) => { console.error(line); process.exit(1); };
  const port = parsePort(process.env.PORT);
  if (port === null) quit(`PORT must be a whole number from 1 to 65535 (got ${JSON.stringify(process.env.PORT)}).`);
  // npm run demo:male → node server.js --demo male: a copy of that demo patient's store (the own store is not opened).
  const url = `http://127.0.0.1:${port}`;
  const at = process.argv.indexOf('--demo');
  const demo = at > 0 ? process.argv[at + 1] ?? '' : null;
  if (demo !== null && !Object.hasOwn(PATIENTS, demo)) quit(`--demo needs a demo patient: ${Object.keys(PATIENTS).join(' or ')} (npm run demo:male, npm run demo:female).`);
  // A path as the person knows it: relative to the project when inside it, else absolute.
  const shown = (p) => { const r = path.relative(here, path.resolve(p)); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : path.resolve(p); };
  // The API key for the AI features: ANTHROPIC_API_KEY from .env in the project folder (set there by hand or from
  // Settings), else from the environment. Only whether a key exists is ever printed.
  const envFile = path.join(here, '.env'), shellKey = process.env.ANTHROPIC_API_KEY || null;
  let fileKey = null;
  try { process.loadEnvFile(envFile); fileKey = readEnvKey(envFile); } catch (err) { if (err.code !== 'ENOENT') console.error(`Could not read .env (${err.code ?? err.name}); the chat stays off.`); }
  if (fileKey) process.env.ANTHROPIC_API_KEY = fileKey;
  const key = fileKey ?? shellKey;
  let server;
  try {
    server = createServer(storePath, { demo, envFile, shellKey, keyInfo: key ? { source: fileKey ? 'file' : 'environment', hint: key.slice(-4) } : null });
  } catch (err) {
    if (/^Unknown demo patient/.test(err.message)) quit(err.message);
    // The store opened, but its body knowledge could not be brought up to date (the transaction rolled back).
    if (err.knowledge) quit(`Cannot update the body knowledge in ${storePath}: ${err.message} Your data was not changed.`);
    // Relate reports a store held by another process only as "internal error", so name every cause.
    quit(`Cannot open the store ${storePath} (${err.message}). If Synome is already running, use that window; otherwise another program has the file open or it is damaged.`);
  }
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') quit(`Port ${port} is in use: Synome is already running at ${url}, or another program uses that port.`);
    quit(`Cannot start Synome: ${err.message}`);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Synome running at ${url}${demo ? ` with the demo patient ${PATIENTS[demo].name} (synthetic data, a copy in ${shown(path.join(path.dirname(path.resolve(storePath)), 'demo'))})` : ''} (chat: ${process.env.ANTHROPIC_API_KEY ? 'on' : 'off, no ANTHROPIC_API_KEY'})`);
    openBrowser(url);
  });
}
