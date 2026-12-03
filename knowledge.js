// The body-knowledge layer (AI-drafted seed in seed/): validate it against the store's anatomy, load it,
// refresh it when the seed changes, and answer "which normal range applies to this person".
//
// Seed conventions (seed/*.js):
// - Every node: `id` = '<kind>:<slug>' (stable; kind gives the label), `name`, `description` (one plain sentence),
//   optional `aliases` (list), optional `sex: 'male' | 'female'` (then the node, and every link touching it, is loaded
//   only into that sex's store).
// - Non-causal links are written on the node, keyed by relationship type (see LINKS for what may point where).
//   A link to anatomy is '<Structure.fma> <Structure.name>', e.g. 'FMA7197 liver': both must match the store. Where the
//   male and female stores differ, write { male: '…', female: '…' }; an object with one key links in that store only.
// - Causal links (seed/causal.js): [cause, '+' | '-', effect, how] become RAISES / LOWERS {how}: "when the cause is
//   high / present / taken, the effect goes up / down". MEASURES is always same-direction (marker high = thing high).
// - Feedback loops (seed/causal.js `loops`): both links of each 2-node loop get `loop: '<plain name>'`, because read
//   forward they mislead (a high TSH usually means an underactive thyroid, not too much TSH).
// - Marker ranges: [sex, ageMin, ageMax, low, high], ages in whole years, ageMin inclusive, ageMax exclusive or null,
//   low or high null for a one-sided range, in the marker's `unit`. `alt: [unit, factor]`: value × factor = other unit.
// - Everything loaded carries source: 'seed'. Anything else in the store (anatomy, profile, personal records,
//   AI-added knowledge) is never touched by a refresh.
import { createHash } from 'node:crypto';
import systems from './seed/systems.js';
import { processes, molecules } from './seed/physiology.js';
import markers from './seed/markers.js';
import { conditions, symptoms, medications } from './seed/clinical.js';
import causal, { loops } from './seed/causal.js';
import { AI_ADDED, isAiAdded } from './public/shared.js';

export const LABELS = { system: 'System', process: 'Process', marker: 'Marker', molecule: 'Molecule', condition: 'Condition', symptom: 'Symptom', medication: 'Medication' };
// Gene is part of the model (indexed, searchable) but has no nodes in the seed.
export const KNOWLEDGE_LABELS = [...Object.values(LABELS), 'Gene'];
export const CAUSAL = new Set(['Process', 'Molecule', 'Marker', 'Condition', 'Symptom', 'Medication']);
// Non-causal link types: which labels they start from and may point to.
export const LINKS = {
  INCLUDES: { from: ['System'], to: ['Structure', 'Process'] },
  OCCURS_IN: { from: ['Process'], to: ['Structure'] },
  PRODUCED_BY: { from: ['Molecule'], to: ['Structure'] },
  LOCATED_IN: { from: ['Condition', 'Symptom'], to: ['Structure'] },
  MEASURES: { from: ['Marker'], to: ['Molecule', 'Process'] },
  TARGETS: { from: ['Medication'], to: ['Molecule', 'Process'] },
  TREATS: { from: ['Medication'], to: ['Condition'] },
  ENCODES: { from: ['Gene'], to: ['Molecule'] }, // genes are added on demand only (grow.js), never seeded
};
const NODE_KEYS = new Set(['id', 'name', 'description', 'aliases', 'sex', 'unit', 'panel', 'alt', 'ranges', 'class', ...Object.keys(LINKS)]);

export const SEED = { nodes: [...systems, ...processes, ...molecules, ...markers, ...conditions, ...symptoms, ...medications], causal, loops };
// Bump FORMAT when the loader writes a different shape; seed content changes are picked up by the hash.
const FORMAT = 1;
export const SEED_VERSION = `${FORMAT}-${createHash('sha256').update(JSON.stringify(SEED)).digest('hex').slice(0, 12)}`;

const labelOf = (id) => LABELS[String(id).split(':')[0]];
const isKnowledgeId = (ref) => typeof ref === 'string' && /^[a-z]+:[a-z0-9-]+$/.test(ref) && !!labelOf(ref);
const inStore = (node, sex) => !node.sex || node.sex === sex;

// Range text, used as the Range node's name: "female, age 18+: 15–150 µg/L".
export function rangeText(r) {
  const who = r.sex === 'any' ? 'everyone' : r.sex;
  const ages = r.ageMax == null ? `age ${r.ageMin}+` : `age ${r.ageMin} to under ${r.ageMax}`;
  const value = r.low != null && r.high != null ? `${r.low}–${r.high}` : r.low != null ? `at least ${r.low}` : `up to ${r.high}`;
  return `${who}, ${ages}: ${value} ${r.unit}`;
}

// Whole years between a YYYY-MM-DD birth date and a YYYY-MM-DD date.
export function ageOn(birthDate, date) {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// The one band that applies to this sex and age, or null. Seed bands never overlap (checked at load). A band added by
// an AI lookup (source 'ai') applies only where no seed band does: the seed always outranks it.
export function pickRange(ranges, sex, age) {
  const fits = ranges.filter((r) => (r.sex === sex || r.sex === 'any') && age >= r.ageMin && (r.ageMax == null || age < r.ageMax));
  const pick = (list) => list.find((r) => r.sex === sex) ?? list[0] ?? null;
  return pick(fits.filter((r) => !isAiAdded(r))) ?? pick(fits.filter(isAiAdded));
}

export const overlaps = (a, b) => (a.sex === b.sex || a.sex === 'any' || b.sex === 'any')
  && a.ageMin < (b.ageMax ?? Infinity) && b.ageMin < (a.ageMax ?? Infinity);

// Check the seed against one store's anatomy and turn it into rows. `structures` maps Structure.fma to
// { name, eid }. Returns { nodes, ranges, links, problems }; nothing is dropped silently: every problem is listed.
// `keep`: ids of other-sex nodes that personal data still points at (after a sex change); they are loaded with their
// ranges but no links, flagged otherSex, so nothing personal is dropped.
export function compileSeed(sex, structures, seed = SEED, keep = new Set()) {
  const problems = [];
  const bad = (msg) => problems.push(msg);
  const byId = new Map();
  for (const n of seed.nodes) {
    if (!isKnowledgeId(n.id)) { bad(`Bad id ${JSON.stringify(n.id)}.`); continue; }
    if (byId.has(n.id)) bad(`Duplicate id ${n.id}.`);
    byId.set(n.id, n);
    for (const k of Object.keys(n)) if (!NODE_KEYS.has(k)) bad(`${n.id}: unknown key "${k}".`);
    if (typeof n.name !== 'string' || !n.name.trim()) bad(`${n.id}: missing name.`);
    if (typeof n.description !== 'string' || n.description.length < 10) bad(`${n.id}: missing description.`);
    if (n.aliases !== undefined && (!Array.isArray(n.aliases) || !n.aliases.every((a) => typeof a === 'string' && a.trim()))) bad(`${n.id}: aliases must be a list of text.`);
    if (n.sex !== undefined && n.sex !== 'male' && n.sex !== 'female') bad(`${n.id}: sex must be "male" or "female".`);
  }
  const label = (id) => labelOf(id);
  const nodes = seed.nodes.filter((n) => isKnowledgeId(n.id) && inStore(n, sex));
  const here = new Set(nodes.map((n) => n.id));
  const extra = seed.nodes.filter((n) => isKnowledgeId(n.id) && !inStore(n, sex) && keep.has(n.id));

  // A structure reference for this store: '<fma> <name>' (or a per-sex object); null when it does not apply here.
  const structure = (from, ref) => {
    const r = ref !== null && typeof ref === 'object' ? ref[sex] : ref;
    if (ref !== null && typeof ref === 'object' && (Object.keys(ref).some((k) => k !== 'male' && k !== 'female') || !Object.keys(ref).length)) {
      bad(`${from}: per-sex reference ${JSON.stringify(ref)} must have "male" and/or "female" keys.`);
      return null;
    }
    if (r === undefined) return null; // explicitly another sex's structure
    const m = typeof r === 'string' && /^(\S+) (.+)$/.exec(r);
    const s = m && structures.get(m[1]);
    if (!s) { bad(`${from}: anatomy ${JSON.stringify(r)} not found in the ${sex} store.`); return null; }
    if (s.name.toLowerCase() !== m[2].toLowerCase()) { bad(`${from}: anatomy ${m[1]} is "${s.name}" in the ${sex} store, not "${m[2]}".`); return null; }
    return s.eid;
  };

  const links = [];
  const ranges = [];
  for (const n of [...nodes, ...extra]) {
    const from = label(n.id);
    for (const [type, rule] of Object.entries(LINKS)) {
      if (n[type] === undefined || !here.has(n.id)) continue;
      if (!rule.from.includes(from)) { bad(`${n.id}: a ${from} cannot have ${type} links.`); continue; }
      if (!Array.isArray(n[type])) { bad(`${n.id}: ${type} must be a list.`); continue; }
      for (const ref of n[type]) {
        if (isKnowledgeId(ref)) {
          const target = byId.get(ref);
          if (!target) { bad(`${n.id}: ${type} points to unknown ${ref}.`); continue; }
          if (!rule.to.includes(label(ref))) { bad(`${n.id}: ${type} cannot point to a ${label(ref)} (${ref}).`); continue; }
          if (n.sex && target.sex && n.sex !== target.sex) { bad(`${n.id} (${n.sex}) links to ${ref} (${target.sex}).`); continue; }
          if (here.has(ref)) links.push({ type, from: n.id, to: ref });
        } else {
          if (!rule.to.includes('Structure')) { bad(`${n.id}: ${type} cannot point to anatomy (${JSON.stringify(ref)}).`); continue; }
          const eid = structure(n.id, ref);
          if (eid) links.push({ type, from: n.id, toStructure: eid });
        }
      }
    }
    if (from === 'Marker') {
      if (typeof n.unit !== 'string' || !n.unit.trim()) bad(`${n.id}: missing unit.`);
      if (n.alt !== undefined && !(Array.isArray(n.alt) && n.alt.length === 2 && typeof n.alt[0] === 'string' && n.alt[1] > 0)) bad(`${n.id}: alt must be [unit, factor > 0].`);
      if (!Array.isArray(n.ranges) || !n.ranges.length) { bad(`${n.id}: no normal range.`); continue; }
      const mine = [];
      for (const [i, t] of n.ranges.entries()) {
        const [rsex, ageMin, ageMax, low, high] = Array.isArray(t) && t.length === 5 ? t : [];
        const where = `${n.id} range ${i + 1}`;
        const num = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
        if (!['any', 'male', 'female'].includes(rsex)) { bad(`${where}: sex must be any, male or female.`); continue; }
        if (n.sex && rsex !== 'any' && rsex !== n.sex) bad(`${where}: a ${n.sex}-only marker has a ${rsex} range.`);
        if (!Number.isInteger(ageMin) || ageMin < 0 || ageMin > 120) bad(`${where}: ageMin must be whole years 0–120.`);
        if (ageMax !== null && (!Number.isInteger(ageMax) || ageMax <= ageMin || ageMax > 130)) bad(`${where}: ageMax must be null or whole years above ageMin.`);
        if (!num(low) || !num(high) || (low === null && high === null)) bad(`${where}: low and high must be numbers or null, not both null.`);
        else if (low !== null && high !== null && !(low < high)) bad(`${where}: low ${low} is not below high ${high}.`);
        const r = { sex: rsex, ageMin, ageMax, low, high, unit: n.unit };
        for (const o of mine) if (overlaps(o, r)) bad(`${n.id}: ranges "${rangeText(o)}" and "${rangeText(r)}" overlap.`);
        mine.push(r);
        // Ranges of the other sex are kept too: the details pane shows every band.
        ranges.push({ marker: n.id, ...r, id: `range:${n.id.split(':')[1]}:${rsex}:${ageMin}`, name: rangeText(r) });
      }
    }
  }

  const seenPairs = new Map();
  for (const [i, c] of seed.causal.entries()) {
    const [a, sign, b, how] = Array.isArray(c) ? c : [];
    const where = `causal link ${i + 1} (${a} ${sign} ${b})`;
    if (sign !== '+' && sign !== '-') { bad(`${where}: sign must be "+" or "-".`); continue; }
    if (typeof how !== 'string' || how.length < 5) bad(`${where}: missing "how".`);
    const na = byId.get(a), nb = byId.get(b);
    if (!na || !nb) { bad(`${where}: unknown ${!na ? a : b}.`); continue; }
    if (!CAUSAL.has(label(a)) || !CAUSAL.has(label(b))) { bad(`${where}: ${!CAUSAL.has(label(a)) ? a : b} cannot take part in causal links.`); continue; }
    if (a === b) { bad(`${where}: links a node to itself.`); continue; }
    if (na.sex && nb.sex && na.sex !== nb.sex) { bad(`${where}: links a ${na.sex}-only and a ${nb.sex}-only node.`); continue; }
    const key = `${a}>${b}`;
    if (seenPairs.has(key)) bad(`${where}: duplicates causal link ${seenPairs.get(key)}.`);
    seenPairs.set(key, i + 1);
    if (here.has(a) && here.has(b)) links.push({ type: sign === '+' ? 'RAISES' : 'LOWERS', from: a, to: b, how });
  }
  for (const [name, a, b] of seed.loops ?? []) {
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!seenPairs.has(`${x}>${y}`)) { bad(`Feedback loop "${name}": no causal link ${x} -> ${y}.`); continue; }
      const l = links.find((k) => k.how && k.from === x && k.to === y);
      if (l) l.loop = name;
    }
  }

  // Every node is linked; everything that can be high or low takes part in the causal network
  // (a marker directly, or through what it measures).
  const degree = new Map(), causalDegree = new Map();
  const bump = (m, id) => m.set(id, (m.get(id) ?? 0) + 1);
  for (const l of links) {
    bump(degree, l.from); if (l.to) bump(degree, l.to);
    if (l.how) { bump(causalDegree, l.from); bump(causalDegree, l.to); }
  }
  for (const n of nodes) {
    const lab = label(n.id);
    if (!degree.get(n.id) && !(lab === 'Marker' && n.ranges?.length)) bad(`${n.id}: no links in the ${sex} store.`);
    if (lab === 'Marker') {
      const measured = links.filter((l) => l.type === 'MEASURES' && l.from === n.id);
      if (!causalDegree.get(n.id) && !measured.some((l) => causalDegree.get(l.to))) bad(`${n.id}: not connected to the causal network in the ${sex} store.`);
    } else if (CAUSAL.has(lab) && !causalDegree.get(n.id)) bad(`${n.id}: no RAISES or LOWERS link in the ${sex} store.`);
  }
  return { nodes: [...nodes, ...extra.map((n) => ({ ...n, otherSex: true }))], ranges, links, problems };
}

function nodeRow(n) {
  const row = { id: n.id, name: n.name, description: n.description, source: 'seed' };
  if (n.aliases?.length) row.aliases = n.aliases;
  if (n.sex) row.sex = n.sex;
  if (n.unit) row.unit = n.unit;
  if (n.panel) row.panel = n.panel;
  if (n.alt) { row.altUnit = n.alt[0]; row.altFactor = n.alt[1]; }
  if (n.class) row.class = n.class;
  if (n.otherSex) row.otherSex = true;
  return row;
}

// Write the seed into the store. No transaction of its own: callers (buildStore, refreshKnowledge) hold one.
export function loadKnowledge(conn, sex, keep = new Set()) {
  const structures = new Map(conn.query('MATCH (s:Structure) RETURN s.fma AS fma, s.name AS name, elementId(s) AS eid').rows.map((r) => [r.fma, r]));
  const { nodes, ranges, links, problems } = compileSeed(sex, structures, SEED, keep);
  if (problems.length) throw new Error(`The knowledge seed does not fit the ${sex} store (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n- ${problems.join('\n- ')}`);
  const eid = new Map();
  for (const lab of Object.values(LABELS)) {
    const rows = nodes.filter((n) => labelOf(n.id) === lab).map(nodeRow);
    for (const r of conn.query(`UNWIND $rows AS r CREATE (n:${lab}) SET n = r RETURN n.id AS id, elementId(n) AS eid`, { rows }).rows) eid.set(r.id, r.eid);
  }
  conn.query(`UNWIND $rows AS r MATCH (m) WHERE elementId(m) = r.m
    CREATE (m)-[:HAS_RANGE {source: 'seed'}]->(x:Range) SET x = r.props`,
  { rows: ranges.map(({ marker, ...props }) => ({ m: eid.get(marker), props: { ...props, source: 'seed' } })) });
  createLinks(conn, links.map((l) => ({ a: eid.get(l.from), b: l.toStructure ?? eid.get(l.to), type: l.type,
    props: { source: 'seed', ...(l.how && { how: l.how }), ...(l.loop && { loop: l.loop }) } })));
}

// rows: { a, b (element ids), type, props }.
function createLinks(conn, rows) {
  conn.query(`UNWIND $rows AS r MATCH (a) WHERE elementId(a) = r.a MATCH (b) WHERE elementId(b) = r.b
    CREATE (a)-[x:$(r.type)]->(b) SET x = r.props`, { rows });
}

// Replace the seed in one transaction: delete every source: 'seed' node, reload, and re-attach relationships that
// other nodes (personal records, AI-added knowledge) had to seed nodes, by the seed nodes' stable ids. Run at startup
// by ensureKnowledge; a profile change runs replaceKnowledge inside its own transaction. Seed nodes of the other sex
// that personal data points at are kept (flagged otherSex). Refuses (and rolls back) if a re-attachment would lose
// its seed node.
// `after(conn)` runs inside the same transaction (the server re-judges results against the new ranges there).
export function refreshKnowledge(conn, sex, after = null) {
  conn.begin();
  try {
    replaceKnowledge(conn, sex);
    after?.(conn);
    conn.commit();
  } catch (err) {
    conn.rollback();
    throw err;
  }
}

// The refresh without a transaction of its own (the caller holds one).
export function replaceKnowledge(conn, sex) {
  const kept = conn.query(`MATCH (s) WHERE s.source = 'seed' MATCH (s)-[r]-() WHERE coalesce(r.source, '') <> 'seed'
    WITH DISTINCT r, startNode(r) AS a, endNode(r) AS b
    RETURN type(r) AS type, properties(r) AS props,
           CASE WHEN a.source = 'seed' THEN a.id END AS aSeed, elementId(a) AS aEid,
           CASE WHEN b.source = 'seed' THEN b.id END AS bSeed, elementId(b) AS bEid`).rows;
  const ids = [...new Set(kept.flatMap((k) => [k.aSeed, k.bSeed]).filter(Boolean))];
  conn.query("MATCH (n) WHERE n.source = 'seed' DETACH DELETE n");
  loadKnowledge(conn, sex, new Set(ids));
  const now = new Map(conn.query("MATCH (n) WHERE n.id IN $ids AND n.source = 'seed' RETURN n.id AS id, elementId(n) AS eid", { ids }).rows.map((r) => [r.id, r.eid]));
  const lost = ids.filter((id) => !now.has(id));
  if (lost.length) throw new Error(`Refreshing the knowledge seed would orphan links to: ${lost.join(', ')}. Keep these ids in the seed.`);
  createLinks(conn, kept.map((k) => ({ type: k.type, props: k.props, a: k.aSeed ? now.get(k.aSeed) : k.aEid, b: k.bSeed ? now.get(k.bSeed) : k.bEid })));
  mergeIntoSeed(conn);
  dropShadowedRanges(conn);
  // AI-added nodes for one sex are flagged like seed items when the body is the other sex (after a sex change).
  conn.query(`MATCH (n) WHERE ${AI_ADDED('n')} AND n.sex IS NOT NULL SET n.otherSex = CASE WHEN n.sex <> $sex THEN true ELSE null END`, { sex });
  conn.query('MATCH (p:Profile) SET p.seedVersion = $v', { v: SEED_VERSION });
}

// A name compared loosely, for spotting the same thing twice: case, accents, spaces, hyphens and punctuation, a plural
// "s", and British / American spellings (haemoglobin / hemoglobin, oesophagus, tumour, centre, -ise / -ize, sulph-).
export const nameKey = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ae|oe/g, 'e').replace(/our\b/g, 'or').replace(/([bt])re\b/g, '$1er').replace(/is(e|ed|es|ation|ing)\b/g, 'iz$1').replace(/ph/g, 'f')
  .replace(/[^a-z0-9]/g, '').replace(/(.{3,})s$/, '$1');

// The seed wins: an AI-added band on a seed marker that overlaps one of the marker's seed bands (same sex scope or
// 'any') is dropped. Callers re-judge results afterwards. No transaction.
function dropShadowedRanges(conn) {
  const rows = conn.query(`MATCH (m:Marker)-[:HAS_RANGE]->(x:Range) WHERE ${AI_ADDED('x')}
    MATCH (m)-[:HAS_RANGE]->(s:Range) WHERE s.source = 'seed'
    RETURN elementId(x) AS x, x {.sex, .ageMin, .ageMax} AS a, collect(s {.sex, .ageMin, .ageMax}) AS seed`).rows;
  const gone = rows.filter((r) => r.seed.some((b) => overlaps(r.a, b))).map((r) => r.x);
  if (gone.length) conn.query('UNWIND $g AS g MATCH (x:Range) WHERE elementId(x) = g DETACH DELETE x', { g: gone });
}

// The seed wins: an AI-added node (grow.js) whose id, or name / alias of the same kind, now exists in the seed is merged
// into the seed node: its links (records, charts, other AI-added links) move over, unless the seed node already has the
// same link or one of the opposite sign; its AI-added ranges are dropped (the seed's ranges apply). No transaction.
function mergeIntoSeed(conn) {
  const ai = conn.query(`MATCH (a) WHERE ${AI_ADDED('a')} AND NOT a:Range RETURN elementId(a) AS eid, a.id AS id, labels(a)[0] AS label, a.name AS name, a.aliases AS aliases`).rows;
  if (!ai.length) return;
  const group = (l) => (l === 'Symptom' || l === 'Condition' ? 'Symptom|Condition' : l); // one name space, as in grow.js
  const seed = conn.query("MATCH (s) WHERE s.source = 'seed' AND s.id IS NOT NULL AND NOT s:Range RETURN elementId(s) AS eid, s.id AS id, labels(s)[0] AS label, s.name AS name, s.aliases AS aliases").rows;
  const byId = new Map(seed.map((s) => [s.id, s])), byKey = new Map();
  for (const s of seed) for (const n of [s.name, ...(s.aliases ?? [])]) byKey.set(`${group(s.label)}|${nameKey(n)}`, s);
  for (const a of ai) {
    const s = (byId.get(a.id)?.label === a.label ? byId.get(a.id) : null) ?? [a.name, ...(a.aliases ?? [])].map((n) => byKey.get(`${group(a.label)}|${nameKey(n)}`)).find(Boolean);
    if (!s) continue;
    const rels = conn.query(`MATCH (a)-[r]-(o) WHERE elementId(a) = $a RETURN type(r) AS type, properties(r) AS props, startNode(r) = a AS out, elementId(o) AS o, o:Range AS range`, { a: a.eid }).rows;
    for (const r of rels) {
      if (r.range) { conn.query('MATCH (x:Range) WHERE elementId(x) = $x DETACH DELETE x', { x: r.o }); continue; }
      if (r.o === s.eid) continue;
      const [from, to] = r.out ? [s.eid, r.o] : [r.o, s.eid];
      const have = conn.query('MATCH (x)-[y]->(z) WHERE elementId(x) = $f AND elementId(z) = $t RETURN collect(type(y)) AS t', { f: from, t: to }).rows[0].t;
      const opposite = { RAISES: 'LOWERS', LOWERS: 'RAISES' }[r.type];
      if (have.includes(r.type) || (opposite && have.includes(opposite))) continue;
      createLinks(conn, [{ a: from, b: to, type: r.type, props: r.props }]);
    }
    conn.query('MATCH (a) WHERE elementId(a) = $a DETACH DELETE a', { a: a.eid });
  }
}

// A seed item of the other sex that a document names (PSA in a female store): loaded like the seed loads such items for
// earlier records (flagged otherSex, with its ranges, no links), so the row can be saved and is flagged. No transaction.
// Returns the element id, or null when `id` is not such an item.
export function loadOtherSex(conn, sex, id) {
  const structures = new Map(conn.query('MATCH (s:Structure) RETURN s.fma AS fma, s.name AS name, elementId(s) AS eid').rows.map((r) => [r.fma, r]));
  const { nodes, ranges } = compileSeed(sex, structures, SEED, new Set([id]));
  const n = nodes.find((x) => x.id === id && x.otherSex);
  if (!n) return null;
  const have = conn.query("MATCH (x {id: $id}) WHERE x.source = 'seed' RETURN elementId(x) AS e", { id }).rows[0]?.e;
  if (have) return have;
  const eid = conn.query(`CREATE (n:${labelOf(id)}) SET n = $row RETURN elementId(n) AS e`, { row: nodeRow(n) }).rows[0].e;
  conn.query(`UNWIND $rows AS r MATCH (m) WHERE elementId(m) = $m CREATE (m)-[:HAS_RANGE {source: 'seed'}]->(x:Range) SET x = r`,
    { m: eid, rows: ranges.filter((r) => r.marker === id).map(({ marker, ...props }) => ({ ...props, source: 'seed' })) });
  return eid;
}

// At startup: stores built before this layer, or with an older seed, get the current one. `after`: see refreshKnowledge.
export function ensureKnowledge(conn, after = null) {
  const p = conn.query('MATCH (p:Profile) RETURN p.sex AS sex, p.seedVersion AS v LIMIT 1').rows[0];
  if (!p || p.v === SEED_VERSION) return false;
  try {
    refreshKnowledge(conn, p.sex, after);
  } catch (err) {
    throw Object.assign(new Error(err.message.replace(/\s*\n-\s*/g, '; ')), { knowledge: true });
  }
  return true;
}

// Every band of a marker (by stable id or element id) and the one that applies to this profile on `date`.
export function markerRanges(conn, { id, eid }, profile, date = new Date().toLocaleDateString('en-CA')) {
  const ranges = conn.query(`MATCH (m:Marker)-[:HAS_RANGE]->(r:Range) WHERE m.id = $id OR elementId(m) = $eid
    RETURN r {.id, .name, .sex, .ageMin, .ageMax, .low, .high, .unit, .source, .run, .withNewTest, .sources, .sourceTitles, .reason} AS r ORDER BY r.sex, r.ageMin`, { id: id ?? null, eid: eid ?? null }).rows.map((x) => x.r);
  const age = profile ? ageOn(profile.birthDate, date) : null;
  return { age, applicable: profile ? pickRange(ranges, profile.sex, age) : null, all: ranges };
}
