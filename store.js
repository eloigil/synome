// The private Relate store: open it, build the anatomy graph on first run, read from it.
import fs from 'node:fs';
import path from 'node:path';
import relate from '@relate/relate';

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
export function buildStore(conn, profile, atlas = readAtlas(profile.sex)) {
  conn.query('CREATE INDEX structure_fma IF NOT EXISTS FOR (s:Structure) ON (s.fma)');
  conn.query('CREATE INDEX mesh_id IF NOT EXISTS FOR (m:Mesh) ON (m.id)');
  const edges = hierarchy(atlas);
  conn.begin();
  try {
    if (getProfile(conn)) throw Object.assign(new Error('A profile already exists.'), { status: 409 });
    conn.query('UNWIND $rows AS r CREATE (:Structure {fma: r.id, name: r.name})',
      { rows: atlas.concepts.map((c) => ({ id: c.id, name: c.name })) });
    conn.query(`UNWIND $rows AS r MATCH (s:Structure {fma: r.conceptId})
      CREATE (m:Mesh {id: r.id, name: r.name, system: r.system})-[:DEPICTS]->(s)
      SET m.shared = r.shared`,
      { rows: atlas.parts.map((p) => ({ id: p.id, name: p.name, system: p.system, conceptId: p.conceptId, shared: p.shared === true })) });
    conn.query(`UNWIND $rows AS r MATCH (c:Structure {fma: r.child}), (p:Structure {fma: r.parent})
      CREATE (c)-[:WITHIN]->(p)`, { rows: edges });
    conn.query('CREATE (:Profile {sex: $sex, birthDate: date($birthDate), createdAt: datetime()})', profile);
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
    RETURN m {.id, .name, .system, shared: coalesce(m.shared, false)} AS mesh, s {.fma, .name} AS structure, parents,
           collect(DISTINCT c {.fma, .name}) AS children`, { meshId }).rows[0];
  return row ?? null;
}
