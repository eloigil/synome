// Local web server: static files from public/, three.js from node_modules, and a small JSON API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, validateProfile, getProfile, buildStore, getPart, ensureIndexes, getNode, coveredMeshes, search, schema, consoleQuery, NODE_ID, REL_TYPE } from './store.js';
import { ensureKnowledge, markerRanges } from './knowledge.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');
const THREE = path.join(here, 'node_modules', 'three');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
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
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': stat.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache',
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

export function createServer(storePath) {
  let db = fs.existsSync(storePath) ? openStore(storePath) : null;
  let conn = db?.connect() ?? null;
  // Stores built before an index or the knowledge layer existed, or with an older seed, are brought up to date.
  if (conn) { ensureIndexes(conn); ensureKnowledge(conn); }
  let consoleConn = null, consoleBusy = false; // the console gets its own connection (own transaction and timeout)

  // Requiring JSON forces a CORS preflight, so other websites cannot post here.
  const isJson = (req) => /^application\/json\s*(;\s*charset=[\w-]+\s*)?$/i.test(req.headers['content-type'] ?? '');

  // Known routes and their methods: anything else is 404, a wrong method 405.
  const methods = (p) => (p === '/api/profile' ? ['GET', 'POST'] : p === '/api/query' ? ['POST']
    : ['/api/node', '/api/meshes', '/api/search', '/api/schema'].includes(p) || /^\/api\/part\/[^/]+$/.test(p) ? ['GET'] : null);

  async function api(req, res, pathname, query) {
    const allowed = methods(pathname);
    if (!allowed) return send(res, 404, { error: 'Unknown API route.' });
    if (!allowed.includes(req.method)) return send(res, 405, { error: 'Method not allowed.' }, 'application/json', { Allow: allowed.join(', ') });
    if (pathname === '/api/profile' && req.method === 'GET') {
      return send(res, 200, { profile: conn ? getProfile(conn) : null });
    }
    if (pathname === '/api/profile' && req.method === 'POST') {
      if (!isJson(req)) return send(res, 415, { error: 'Send application/json.' });
      const profile = validateProfile(await readJson(req));
      if (!conn) { db = openStore(storePath); conn = db.connect(); }
      // A failed build rolls back its transaction, leaving no Profile, so the next POST simply retries.
      const counts = buildStore(conn, profile);
      return send(res, 201, { profile: getProfile(conn), counts });
    }
    if (!conn || !getProfile(conn)) return send(res, 409, { error: 'No profile yet.' });
    const part = pathname.match(/^\/api\/part\/([^/]+)$/);
    if (part && req.method === 'GET') {
      if (!/^[A-Za-z0-9_]{1,100}$/.test(part[1])) return send(res, 400, { error: 'Bad mesh id.' }); // FJ1234, FJ1234M, VH_F_uterus, Allen_…
      const row = getPart(conn, part[1]);
      return row ? send(res, 200, row) : send(res, 404, { error: 'Unknown mesh id.' });
    }
    if ((pathname === '/api/node' || pathname === '/api/meshes') && req.method === 'GET') {
      const id = query.get('id') ?? '';
      if (!NODE_ID.test(id)) return send(res, 400, { error: 'Bad node id.' });
      if (pathname === '/api/meshes') return send(res, 200, { meshes: coveredMeshes(conn, id).map((m) => m.id) });
      // ?type=WITHIN&dir=in lists one relationship group in full (up to 500) instead of the capped neighbourhood.
      let options = {};
      if (query.has('type') || query.has('dir')) {
        const type = query.get('type') ?? '', dir = query.get('dir');
        if (!REL_TYPE.test(type) || (dir !== 'in' && dir !== 'out')) return send(res, 400, { error: 'Bad relationship type or direction.' });
        options = { limit: 500, only: { type, out: dir === 'out' } };
      }
      const node = getNode(conn, id, options);
      if (!node) return send(res, 404, { error: 'Unknown node id.' });
      // A marker also gets its normal ranges: every band, and the one for this profile today.
      if (node.node.labels.includes('Marker')) node.ranges = markerRanges(conn, { eid: id }, getProfile(conn));
      return send(res, 200, node);
    }
    if (pathname === '/api/search' && req.method === 'GET') {
      const q = query.get('q') ?? '';
      if (q.length > 200) return send(res, 400, { error: 'Search text is longer than 200 characters.' });
      return send(res, 200, { results: search(conn, q) });
    }
    if (pathname === '/api/schema' && req.method === 'GET') return send(res, 200, schema(conn));
    if (pathname === '/api/query') {
      if (!isJson(req)) return send(res, 415, { error: 'Send application/json.' });
      const body = await readJson(req, 20_000);
      if (consoleBusy) return send(res, 503, { error: 'Another console query is still running.' });
      consoleBusy = true;
      try {
        consoleConn ??= db.connect();
        return send(res, 200, await consoleQuery(consoleConn, body?.cypher));
      } catch (err) {
        if (err.status) return send(res, err.status, { error: err.message, code: err.code ?? null });
        throw err;
      } finally {
        consoleBusy = false;
      }
    }
  }

  return http.createServer(async (req, res) => {
    // Only answer to local names (blocks DNS-rebinding pages from reading the API).
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, { error: 'Forbidden host.' });
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    try {
      if (pathname.startsWith('/api/')) return await api(req, res, pathname, searchParams);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const storePath = process.env.SYNOME_STORE ?? path.join(here, 'data', 'synome.rl');
  const port = Number(process.env.PORT ?? 4747);
  const url = `http://127.0.0.1:${port}`;
  // One plain line and a non-zero exit, no stack trace: the usual cause is a second start.
  const quit = (line) => { console.error(line); process.exit(1); };
  let server;
  try {
    server = createServer(storePath);
  } catch (err) {
    // The store opened, but its body knowledge could not be brought up to date (the transaction rolled back).
    if (err.knowledge) quit(`Cannot update the body knowledge in ${storePath}: ${err.message} Your data was not changed.`);
    // Relate reports a store held by another process only as "internal error", so name every cause.
    quit(`Cannot open the store ${storePath} (${err.message}). If Synome is already running, use that window; otherwise another program has the file open or it is damaged.`);
  }
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') quit(`Port ${port} is in use: Synome is already running at ${url}, or another program uses that port.`);
    quit(`Cannot start Synome: ${err.message}`);
  });
  server.listen(port, '127.0.0.1', () => console.log(`Synome running at ${url}`));
}
