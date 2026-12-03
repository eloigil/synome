// The private Relate store: open it, build the anatomy graph on first run, read from it.
import fs from 'node:fs';
import path from 'node:path';
import relate from '@relate/relate';
import { KNOWLEDGE_LABELS, LINKS, SEED_VERSION, loadKnowledge, LABELS as KNOWLEDGE_PREFIX } from './knowledge.js';
import { AI_ADDED } from './public/shared.js';

const { Database } = relate;
// The female atlas (tools/build-female.mjs) has the same shape; its shared parts are male meshes.
export const readAtlas = (sex) => JSON.parse(fs.readFileSync(new URL(`./public/models/${sex}/atlas.json`, import.meta.url)));

// Open (or create) the store. One writer per file: the app holds this handle for its whole life.
export function openStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return Database.open(file);
}

// Returns { sex, birthDate } or throws an Error with .status = 400.
export function validateProfile(input) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { status: 400 }); };
  if (!input || typeof input !== 'object') fail('Expected a JSON object.');
  const { sex, birthDate } = input;
  if (sex !== 'male' && sex !== 'female') fail('Sex must be "male" or "female".');
  if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) fail('Birth date must be YYYY-MM-DD.');
  const [y, m, d] = birthDate.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) fail('Birth date is not a real date.');
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (birthDate >= todayIso) fail('Birth date must be in the past.');
  if (y < 1900) fail('Birth date must be after 1900.');
  return { sex, birthDate };
}

export function getProfile(conn) {
  const row = conn.query('MATCH (p:Profile) RETURN p.sex AS sex, toString(p.birthDate) AS birthDate LIMIT 1').rows[0];
  return row ?? null;
}

// The atlas has no parent pointers: each concept lists the meshes it covers (BodyParts3D
// IS-A and PART-OF combined). A concept is WITHIN another when its mesh set is a strict
// subset; we keep only the direct links (transitive reduction). Concepts with identical
// mesh sets get the same parents and children and no link between them.
export function hierarchy(atlas) {
  const meshIndex = new Map(atlas.parts.map((p, i) => [p.id, i]));
  const words = Math.ceil(atlas.parts.length / 32);
  const concepts = atlas.concepts.map((c) => {
    if (!c.elements?.length) throw new Error(`Atlas concept ${c.id} has no elements.`);
    const bits = new Uint32Array(words);
    for (const id of c.elements) {
      const i = meshIndex.get(id);
      if (i === undefined) throw new Error(`Atlas concept ${c.id} references unknown mesh ${id}.`);
      bits[i >> 5] |= 1 << (i & 31);
    }
    return { id: c.id, size: c.elements.length, first: meshIndex.get(c.elements[0]), bits };
  });
  const subset = (a, b) => { for (let w = 0; w < words; w++) if (a.bits[w] & ~b.bits[w]) return false; return true; };
  const byMesh = atlas.parts.map(() => []);
  for (const c of concepts) for (let i = 0; i < atlas.parts.length; i++) if (c.bits[i >> 5] & (1 << (i & 31))) byMesh[i].push(c);
  const edges = [];
  for (const a of concepts) {
    const supersets = byMesh[a.first].filter((b) => b.size > a.size && subset(a, b)).sort((x, y) => x.size - y.size);
    const direct = [];
    for (const b of supersets) if (!direct.some((m) => m.size < b.size && subset(m, b))) direct.push(b);
    for (const b of direct) edges.push({ child: a.id, parent: b.id });
  }
  return edges;
}

// Build the whole graph in one transaction, so a failure leaves no half-built store.
// Structure.fma is the concept key: an FMA id, or for female-only concepts the HuBMAP crosswalk's
// UBERON/FMA id, or "HRA:<node>" for a female part the crosswalk does not cover.
// Also run at every start, so stores built before an index existed gain it.
// Search covers every named node type, by name, aliases and drug class (a list of text, which Relate's fulltext indexes
// directly). Relate cannot widen an existing fulltext index, so one built for fewer labels is dropped and recreated.
export const SEARCH_LABELS = ['Structure', 'Mesh', ...KNOWLEDGE_LABELS];
const SEARCH_PROPS = ['name', 'aliases', 'class']; // class: a medication's drug class ("statin", "PPI")
export function ensureIndexes(conn) {
  conn.query('CREATE INDEX structure_fma IF NOT EXISTS FOR (s:Structure) ON (s.fma)');
  conn.query('CREATE INDEX mesh_id IF NOT EXISTS FOR (m:Mesh) ON (m.id)');
  for (const l of [...KNOWLEDGE_LABELS, 'Range', 'Record', 'Document', 'Chart', 'Hypothesis', 'Observation']) conn.query(`CREATE INDEX ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) ON (n.id)`);
  const ft = conn.query("SHOW INDEXES YIELD name, labelsOrTypes, properties WHERE name = 'node_name' RETURN labelsOrTypes, properties").rows[0];
  const same = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort());
  if (ft && (!same(ft.labelsOrTypes, SEARCH_LABELS) || !same(ft.properties, SEARCH_PROPS))) conn.query('DROP INDEX node_name');
  conn.query(`CREATE FULLTEXT INDEX node_name IF NOT EXISTS FOR (n:${SEARCH_LABELS.join('|')}) ON EACH [${SEARCH_PROPS.map((p) => 'n.' + p).join(', ')}]`);
}

// Structures, meshes and WITHIN links from an atlas. No transaction of its own.
export function buildAnatomy(conn, atlas) {
  const edges = hierarchy(atlas);
  conn.query('UNWIND $rows AS r CREATE (:Structure {fma: r.id, name: r.name})',
    { rows: atlas.concepts.map((c) => ({ id: c.id, name: c.name })) });
  conn.query(`UNWIND $rows AS r MATCH (s:Structure {fma: r.conceptId})
    CREATE (m:Mesh {id: r.id, name: r.name, system: r.system})-[:DEPICTS]->(s)
    SET m.shared = r.shared`,
    { rows: atlas.parts.map((p) => ({ id: p.id, name: p.name, system: p.system, conceptId: p.conceptId, shared: p.shared === true })) });
  conn.query(`UNWIND $rows AS r MATCH (c:Structure {fma: r.child}), (p:Structure {fma: r.parent})
    CREATE (c)-[:WITHIN]->(p)`, { rows: edges });
}

export function buildStore(conn, profile, atlas = readAtlas(profile.sex)) {
  ensureIndexes(conn);
  conn.begin();
  try {
    if (getProfile(conn)) throw Object.assign(new Error('A profile already exists.'), { status: 409 });
    buildAnatomy(conn, atlas);
    loadKnowledge(conn, profile.sex);
    conn.query('CREATE (:Profile {sex: $sex, birthDate: date($birthDate), createdAt: datetime(), seedVersion: $seedVersion})', { ...profile, seedVersion: SEED_VERSION });
    conn.commit();
  } catch (err) {
    conn.rollback();
    throw err;
  }
  return counts(conn);
}

function counts(conn) {
  const q = (cypher) => conn.query(cypher).rows[0].n;
  return {
    structures: q('MATCH (s:Structure) RETURN count(s) AS n'),
    meshes: q('MATCH (m:Mesh) RETURN count(m) AS n'),
    depicts: q('MATCH ()-[r:DEPICTS]->() RETURN count(r) AS n'),
    within: q('MATCH ()-[r:WITHIN]->() RETURN count(r) AS n'),
  };
}

// The graph node behind one clicked mesh: its structure, and that structure's direct parents and children.
export function getPart(conn, meshId) {
  const row = conn.query(`MATCH (m:Mesh {id: $meshId})-[:DEPICTS]->(s:Structure)
    OPTIONAL MATCH (s)-[:WITHIN]->(p:Structure)
    WITH m, s, collect(DISTINCT p {.fma, .name}) AS parents
    OPTIONAL MATCH (c:Structure)-[:WITHIN]->(s)
    RETURN m {.id, .name, .system, shared: coalesce(m.shared, false)} AS mesh, s {.fma, .name, id: elementId(s)} AS structure, parents,
           collect(DISTINCT c {.fma, .name}) AS children`, { meshId }).rows[0];
  return row ?? null;
}

// ---------- graph browsing (any label: later features add node types without code changes here) ----------

// Node ids in the API are Relate element ids, e.g. "4:rl-id:n118".
export const NODE_ID = /^[\w:.-]{1,100}$/;
export const REL_TYPE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

// A node named by its Relate element id or by its stable id (knowledge 'marker:ferritin', record 'rec:…', 'doc:…',
// 'chart:…', 'hyp:…'): its element id, or null.
// The stable id's prefix names the label, so the lookup uses that label's id index (never a scan of every node).
const ID_LABEL = { ...KNOWLEDGE_PREFIX, gene: 'Gene', range: 'Range', rec: 'Record', doc: 'Document', chart: 'Chart', hyp: 'Hypothesis', obs: 'Observation' };
export function resolveId(conn, id) {
  if (typeof id !== 'string' || !NODE_ID.test(id)) return null;
  const byEid = conn.query('MATCH (n) WHERE elementId(n) = $id RETURN elementId(n) AS e', { id }).rows[0]?.e;
  if (byEid) return byEid;
  const prefix = id.split(':')[0];
  const label = Object.hasOwn(ID_LABEL, prefix) ? ID_LABEL[prefix] : null; // constant labels only, never user input
  return label ? conn.query(`MATCH (n:${label} {id: $id}) RETURN elementId(n) AS e LIMIT 1`, { id }).rows[0]?.e ?? null : null;
}

// One node with its relationships grouped by (type, direction): the first `limit` neighbours of each
// group by name, plus the group's total. With `only` = {type, out}, just that group.
// With `asOf` (YYYY-MM-DD), personal neighbours are limited to that date: results, findings and documents dated on or
// before it, takings and episodes active on it.
export const AS_OF = (m) => `(NOT (${m}:Record OR ${m}:Document) OR $asOf IS NULL OR CASE WHEN ${m}:Taking OR ${m}:Episode
  THEN ${m}.start <= date($asOf) AND (${m}.end IS NULL OR ${m}.end >= date($asOf)) ELSE ${m}.date <= date($asOf) END)`;
export function getNode(conn, id, { limit = 12, only = null, asOf = null } = {}) {
  const node = conn.query('MATCH (n) WHERE elementId(n) = $id RETURN n', { id }).rows[0]?.n;
  if (!node) return null;
  const groups = conn.query(`MATCH (n) WHERE elementId(n) = $id
    MATCH (n)-[r]-(m) WHERE ($type IS NULL OR (type(r) = $type AND (startNode(r) = n) = $out)) AND ${AS_OF('m')}
    WITH type(r) AS type, startNode(r) = n AS out, m, r.how AS how, r.loop AS loop,
      CASE WHEN ${AI_ADDED('r')} AND type(r) <> 'HAS_RANGE' THEN elementId(r) END AS aiLink ORDER BY coalesce(m.name, '')
    WITH type, out, count(m) AS total, collect({m: m, how: how, loop: loop, aiLink: aiLink})[0..$limit] AS ms
    RETURN type, out, total, [x IN ms | {id: elementId(x.m), labels: labels(x.m), name: x.m.name, how: x.how, loop: x.loop,
      aiLink: x.aiLink, ai: ${AI_ADDED('x.m')}}] AS nodes
    ORDER BY type, out DESC`, { id, limit, type: only?.type ?? null, out: only?.out ?? null, asOf }).rows;
  const meshes = coveredMeshes(conn, id);
  const shownOn = node.labels.some((l) => KNOWLEDGE_LABELS.includes(l)) ? conn.query(`${ANCHORS} RETURN [a IN anchors | a.name] AS names`, { id }).rows[0].names : [];
  return { node: plain(node), groups, meshes: { count: meshes.length, shared: meshes.filter((m) => m.shared).length, shownOn } };
}

// Every mesh that shows a node in 3D: a Mesh shows itself; a Structure is shown by the meshes depicting it or
// anything WITHIN it, at any depth. A knowledge node is shown by the Structures it is attached to (INCLUDES,
// OCCURS_IN, PRODUCED_BY, LOCATED_IN); if it has none, by those of what it measures, targets or treats (one hop
// more). ALT (marker) -> MEASURES -> ALT (enzyme) -> PRODUCED_BY -> liver. Other nodes (profile, ranges) have none.
const TO_ANATOMY = Object.keys(LINKS).filter((t) => LINKS[t].to.includes('Structure')).join('|');
const VIA = Object.keys(LINKS).filter((t) => !LINKS[t].to.includes('Structure')).join('|');
const ANCHORS = `MATCH (n) WHERE elementId(n) = $id
    OPTIONAL MATCH (n)-[:${TO_ANATOMY}]->(d:Structure)
    WITH n, collect(DISTINCT d) AS direct
    OPTIONAL MATCH (n)-[:${VIA}]->()-[:${TO_ANATOMY}]->(i:Structure)
    WITH n, direct, collect(DISTINCT i) AS indirect
    WITH n, CASE WHEN n:Structure THEN [n] WHEN size(direct) > 0 THEN direct ELSE indirect END AS anchors`;
export function coveredMeshes(conn, id) {
  // A personal record or document, or an AI observation of an image, is shown where what it is about is shown.
  const about = conn.query(`MATCH (r) WHERE elementId(r) = $id AND (r:Record OR r:Document OR r:Observation)
    MATCH (r)-[:OF|SHOWS|ABOUT]->(t) WHERE NOT r:Observation OR t:Structure RETURN elementId(t) AS t`, { id }).rows;
  if (about.length) return [...new Map(about.flatMap((a) => coveredMeshes(conn, a.t)).map((m) => [m.id, m])).values()];
  return conn.query(`${ANCHORS}
    UNWIND CASE WHEN size(anchors) = 0 THEN [null] ELSE anchors END AS a
    OPTIONAL MATCH (a)<-[:WITHIN*0..]-(:Structure)<-[:DEPICTS]-(m:Mesh)
    WITH n, collect(DISTINCT m {.id, shared: coalesce(m.shared, false)}) AS ms
    RETURN CASE WHEN n:Mesh THEN [n {.id, shared: coalesce(n.shared, false)}] ELSE ms END AS meshes`, { id }).rows[0]?.meshes ?? [];
}

// The fulltext syntax has operators (AND, ~, ^, *, field:) and no documented escape, so user input is
// reduced to the analyzer's own words (letters and digits) and each becomes a prefix term.
export function searchQuery(text) {
  const words = (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  return words.length ? words.map((w) => w + '*').join(' AND ') : null;
}

// `labels`: only nodes with one of these labels (the record pickers ask for markers, medications…).
export function search(conn, text, limit = 12, labels = null) {
  const query = searchQuery(text);
  if (!query) return [];
  // An exact name or alias ("ALT", "Hb", "stomach") comes first, then by score and shortest name.
  const exact = String(text).trim().toLowerCase();
  return conn.query(`CALL db.index.fulltext.queryNodes('node_name', $query) YIELD node, score
    WHERE $labels IS NULL OR any(l IN labels(node) WHERE l IN $labels)
    WITH node, score, toLower(node.name) = $exact OR $exact IN [a IN coalesce(node.aliases, []) | toLower(a)] AS hit
    RETURN elementId(node) AS id, node.id AS key, labels(node) AS labels, node.name AS name, ${AI_ADDED('node')} AS ai
    ORDER BY CASE WHEN hit THEN 0 ELSE 1 END, score DESC, size(node.name), CASE WHEN node:Mesh THEN 1 ELSE 0 END, CASE WHEN node:Marker THEN 0 ELSE 1 END, node.name LIMIT $limit`, { query, limit, exact, labels }).rows;
}

export function schema(conn) {
  const labels = conn.query('MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count ORDER BY label').rows;
  const relationships = conn.query('MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS count ORDER BY type').rows;
  const props = {};
  for (const r of conn.query('CALL db.schema.nodeTypeProperties() YIELD nodeLabels, propertyName RETURN nodeLabels, propertyName').rows) {
    for (const l of r.nodeLabels) if (r.propertyName) (props[l] ??= new Set()).add(r.propertyName);
  }
  return { labels: labels.map((l) => ({ ...l, properties: [...(props[l.label] ?? [])].sort() })), relationships };
}

// ---------- read-only query console ----------

export const CONSOLE_ROWS = 500;
export const CONSOLE_TIMEOUT_MS = 5000;

// Two independent guards, on the app's console connection (Relate refuses a second open of a .rl file,
// read-only or not, while this process holds it, so a read-only handle is not available here):
// 1. Relate plans the statement (EXPLAIN runs nothing) and classifies it: r, w, rw or s (schema).
//    Only "r" runs. A statement that does not plan (syntax error, two statements) is refused.
// 2. It runs inside a transaction that is always rolled back, so even a misclassified write is undone.
// A statement timeout bounds runaway reads, and queryAsync keeps the server responsive meanwhile.
export async function consoleQuery(conn, cypher, timeoutMs = CONSOLE_TIMEOUT_MS) {
  const fail = (message, code = null) => { throw Object.assign(new Error(message), { status: 400, code }); };
  if (typeof cypher !== 'string' || !cypher.trim()) fail('Type a Cypher query.');
  if (cypher.length > 10_000) fail('The query is longer than 10,000 characters.');
  // A leading EXPLAIN or PROFILE is swapped for EXPLAIN (same length, so error positions still match
  // what the user typed); otherwise EXPLAIN is prefixed and removed again from error text.
  const own = /^\s*(EXPLAIN|PROFILE)\b/i.test(cypher);
  const planned = own ? cypher.replace(/^(\s*)(EXPLAIN|PROFILE)/i, '$1EXPLAIN') : 'EXPLAIN ' + cypher;
  let plan;
  try {
    plan = conn.query(planned);
  } catch (err) { fail(echoTyped(err.message, planned, cypher), err.code); }
  if (plan.queryType !== 'r') {
    const kind = { w: 'writes data', rw: 'reads and writes data', s: 'changes the schema (indexes or constraints)' }[plan.queryType] ?? 'is not a plain read';
    fail(`The console is read-only: this statement ${kind}, so it was not run.`, 'Synome.ReadOnlyConsole');
  }
  const capped = own ? null : capRows(conn, cypher);
  conn.setStatementTimeout(timeoutMs);
  conn.begin();
  const start = performance.now();
  try {
    const r = await conn.queryAsync(capped ?? cypher);
    const columns = capped ? columnOrder(cypher, r.columns) : r.columns;
    return {
      columns, rows: r.rows.slice(0, CONSOLE_ROWS).map((row) => columns.map((c) => plain(row[c]))),
      rowCount: Math.min(r.rows.length, CONSOLE_ROWS), truncated: r.rows.length > CONSOLE_ROWS, ms: Math.round(performance.now() - start),
    };
  } catch (err) {
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    if (err.code === 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration') {
      fail(`The query was stopped after about ${seconds} s (limit ${timeoutMs / 1000} s). Add a LIMIT or narrow the pattern.`, err.code);
    }
    if (err.code === 'Neo.ClientError.General.TransactionOutOfMemoryError') {
      fail(`The result is too large for Relate to collect (it stops at its memory safety limit). Add a LIMIT or narrow the pattern.\n\nRelate: ${err.message}`, err.code);
    }
    fail(err.message, err.code);
  } finally {
    conn.rollback();
  }
}

// Rows are materialised in full before Relate returns them (there is no cursor API), so the row cap is
// applied inside the engine where possible: CALL { <query> } RETURN * LIMIT 501. The engine still
// computes the subquery, but only 501 rows cross into JavaScript. The wrapper only accepts a statement
// that already planned on its own, so it cannot change what the statement does. Statements it cannot
// wrap (no RETURN, unaliased expressions, a trailing semicolon, procedures without YIELD, the system
// database) run as typed, and their rows are cut to 500 after Relate has built them all; for those only
// the statement timeout bounds the size.
export function capRows(conn, cypher) {
  if (!/\bRETURN\b/i.test(cypher)) return null;
  const wrapped = `CALL {\n${cypher}\n} RETURN * LIMIT ${CONSOLE_ROWS + 1}`;
  try { conn.query('EXPLAIN ' + wrapped); return wrapped; } catch { return null; }
}

// RETURN * lists columns alphabetically; put them back in the order the user's last RETURN names them.
export function columnOrder(cypher, columns) {
  const ret = cypher.slice(cypher.search(/\bRETURN\b(?![\s\S]*\bRETURN\b)/i));
  const at = (c) => {
    const name = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`\\bAS\\s+\`?${name}\`?(?![\\w\`])`, 'i').exec(ret) ?? new RegExp(`(\\bRETURN|,)\\s*(DISTINCT\\s+)?\`?${name}\`?(?=\\s*(,|$)|\\s)`, 'i').exec(ret);
    return m ? m.index : Infinity;
  };
  return [...columns].sort((a, b) => at(a) - at(b));
}

// Error text from Relate echoes the line it failed on, from the statement it planned. On the first line
// that differs from what the user typed: show the typed line and shift the caret back.
function echoTyped(message, planned, typed) {
  const p0 = planned.split('\n')[0], t0 = typed.split('\n')[0];
  if (p0 === t0) return message;
  const lines = message.split('\n');
  const i = lines.findIndex((l) => l.startsWith('  ') && l.trim() === p0.trim());
  if (i < 0) return message;
  const indent = lines[i].length - lines[i].trimStart().length;
  lines[i] = ' '.repeat(indent) + t0.trim();
  const shift = (p0.length - p0.trimStart().length) - (t0.length - t0.trimStart().length) + (p0.trim().length - t0.trim().length);
  const caret = lines[i + 1] ?? '';
  if (/^\s*\^\s*$/.test(caret) && shift > 0 && caret.startsWith(' '.repeat(shift))) lines[i + 1] = caret.slice(shift);
  return lines.join('\n');
}

// Relate values as JSON: nodes and relationships keyed by element id, temporal values as ISO text,
// big integers as strings.
const pad = (n, w = 2) => String(n).padStart(w, '0');
const isoDate = (v) => `${v.year < 0 ? '-' : ''}${pad(Math.abs(Number(v.year)), 4)}-${pad(v.month)}-${pad(v.day)}`;
const isoTime = (v) => `${pad(v.hour)}:${pad(v.minute)}:${pad(v.second)}${v.nanosecond ? '.' + pad(v.nanosecond, 9).replace(/0+$/, '') : ''}`;
const isoOffset = (s) => (Number(s) === 0 ? 'Z' : `${s < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(Number(s)) / 3600))}:${pad(Math.floor(Math.abs(Number(s)) % 3600 / 60))}`);
export function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(plain);
  if (v.kind === 'node') return { kind: 'node', id: v.elementId, labels: v.labels, properties: plain(v.properties) };
  if (v.kind === 'relationship') return { kind: 'relationship', id: v.elementId, type: v.type, start: v.startElementId, end: v.endElementId, properties: plain(v.properties) };
  switch (v.constructor?.name) {
    case 'CypherDate': return isoDate(v);
    case 'CypherLocalDateTime': return `${isoDate(v)}T${isoTime(v)}`;
    case 'CypherDateTime': return `${isoDate(v)}T${isoTime(v)}${isoOffset(v.offsetSeconds)}${v.zone ? `[${v.zone}]` : ''}`;
    case 'CypherLocalTime': return isoTime(v);
    case 'CypherTime': return isoTime(v) + isoOffset(v.offsetSeconds);
    case 'CypherDuration': return `P${v.months}M${v.days}DT${v.seconds}${v.nanos ? '.' + pad(v.nanos, 9).replace(/0+$/, '') : ''}S`;
    case 'CypherPoint': return `point(${[v.x, v.y, v.z].filter((c) => c !== undefined).join(', ')}; srid ${v.srid})`;
    case 'CypherVector': return v.values.map(plain);
    case 'CypherFloat': return v.value;
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}
