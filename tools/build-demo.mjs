// Builds the two committed demo stores (demo/male/, demo/female/: synome.rl and its files/) from scratch with the app's
// own functions, so every validation runs: buildStore, previewRecords + saveRecords, createDocument, createChart, and
// for the AI-made items (captured once, demo/ai/*.json) applyProposal, saveHypothesis and saveObservation. No key, no
// network. Ids and timestamps are then set to stable values (same shapes as the app's own), so a rebuild gives the same
// content: see fingerprint().
// Run: npm run build:demo
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore, buildStore, plain } from '../store.js';
import { previewRecords, saveRecords, createDocument, giveConsent } from '../records.js';
import { createChart } from '../dashboard.js';
import { saveHypothesis, saveObservation } from '../chat.js';
import { prepare, applyProposal } from '../grow.js';
import { PATIENTS, demoId } from '../demo/patients.js';
import { reportText } from './make-demo-docs.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_DIR = path.join(root, 'demo');
export const DOCS_DIR = path.join(DEMO_DIR, 'docs');
// When the profile was "created": a fixed moment, the end of the stories (the stores never depend on the build date).
export const BUILT_AT = '2026-11-30T12:00:00Z';
const at = (date, seconds = 0) => new Date(Date.parse(`${date}T12:00:00Z`) + seconds * 1000).toISOString().replace('.000Z', 'Z');

// One lab line -> one result row, with the report's own wording kept as originalText.
export function labRecords(d) {
  return (d.lines ?? []).map(([target, label, value, unit, low, high]) => ({
    key: `${target}@${d.date}`, doc: d.key,
    row: { kind: 'result', targetId: target, date: d.date, ...(typeof value === 'number' ? { value } : { valueText: value }), ...(unit && { unit }),
      ...(low != null && { rangeLow: low }), ...(high != null && { rangeHigh: high }),
      originalText: `${label}: ${value}${unit ? ' ' + unit : ''}${low != null || high != null ? ` (${low ?? ''}–${high ?? ''})` : ''}` },
  }));
}
// Every record row of a patient, each with a stable key (what it is about and when) and its document key.
export function recordRows(p, structureId) {
  const rows = p.documents.flatMap(labRecords);
  for (const r of p.records) {
    const { kind, target, doc, ...rest } = r;
    const when = r.date ?? r.start;
    const targetId = kind === 'finding' ? structureId(target) : target;
    rows.push({ key: `${kind}:${target}@${when}`, doc, row: { kind, targetId, ...rest } });
  }
  return rows;
}

const fixturesOf = (id, dir = DEMO_DIR) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'ai', `${id}.json`), 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
};

// Build one patient's store into `outDir` (created; must not exist yet). Returns { store, counts, warnings }.
export function buildDemo(id, outDir, { docsDir = DOCS_DIR, fixtures = fixturesOf(id) } = {}) {
  const p = PATIENTS[id];
  if (fs.existsSync(outDir)) throw new Error(`${outDir} already exists.`);
  fs.mkdirSync(outDir, { recursive: true });
  const store = path.join(outDir, 'synome.rl');
  const db = openStore(store), conn = db.connect();
  const q = (cypher, params) => conn.query(cypher, params).rows;
  buildStore(conn, { sex: p.sex, birthDate: p.birthDate });
  q('MATCH (p:Profile) SET p.createdAt = datetime($t)', { t: BUILT_AT });
  const structureId = (fma) => q('MATCH (s:Structure {fma: $fma}) RETURN elementId(s) AS e', { fma })[0]?.e ?? fail(`No body part ${fma} in the ${p.sex} store.`);
  const fail = (m) => { throw new Error(`${p.name}: ${m}`); };

  // Documents, with their files, through the same checks as an upload.
  const docIds = {};
  p.documents.forEach((d, i) => {
    const file = fs.readFileSync(path.join(docsDir, d.file));
    const body = { kind: d.kind, date: d.date, name: d.file, file: file.toString('base64') };
    if (d.structure) body.structureId = structureId(d.structure);
    if (d.kind === 'xray-image') body.text = reportText(d);
    const { documents } = createDocument(conn, store, body);
    for (const x of documents) {
      const key = x.kind === 'xray-report' ? `${d.key}:report` : d.key;
      docIds[key] = demoId('doc', id, key);
      q('MATCH (d:Document {id: $old}) SET d.id = $id, d.createdAt = datetime($t)', { old: x.id, id: docIds[key], t: at(d.date, i) });
    }
  });

  // Records: previewed (as the confirmation table does), then saved; every row must pass.
  const rows = recordRows(p, structureId);
  // A finding read from an X-ray comes from its report (the image's text), never from the image itself.
  const fromDoc = (key) => docIds[docIds[`${key}:report`] ? `${key}:report` : key];
  const input = rows.map((r) => ({ ...r.row, ...(r.doc && { documentId: fromDoc(r.doc) }) }));
  const preview = previewRecords(conn, { rows: input });
  const bad = preview.rows.map((r, i) => r.errors.length && `${rows[i].key}: ${r.errors.join(' ')}`).filter(Boolean);
  if (bad.length) fail(`rows with errors:\n${bad.join('\n')}`);
  const dup = preview.rows.filter((r) => r.duplicate || r.batchDuplicate);
  if (dup.length) fail(`duplicate rows: ${dup.map((r) => r.title).join('; ')}`);
  const saved = saveRecords(conn, { rows: input });
  if (!saved.saved) fail('records were not saved.');
  saved.saved.forEach((old, i) => q('MATCH (r:Record {id: $old}) SET r.id = $id, r.createdAt = datetime($t)',
    { old, id: demoId('rec', id, rows[i].key), t: at(input[i].date ?? input[i].start, i) }));

  // Pinned charts, as the page pins them (source 'user').
  p.charts.forEach((c, i) => {
    const chart = createChart(conn, c, 'user');
    q('MATCH (c:Chart {id: $old}) SET c.id = $id, c.createdAt = datetime($t)', { old: chart.id, id: demoId('chart', id, c.title), t: at(BUILT_AT.slice(0, 10), i) });
  });

  // AI output captured once from the real API (demo/ai/<id>.json), written through the same validating functions.
  const ai = [];
  if (fixtures) {
    for (const g of fixtures.growth ?? []) {
      const job = prepare(conn, g.request);
      const run = demoId('run', id, g.capturedAt);
      const r = applyProposal(conn, g.proposal, { ...job, model: g.model, returned: new Map(g.sources), run });
      for (const label of ['n', 'x']) q(`MATCH (${label}) WHERE ${label}.run = $run SET ${label}.addedAt = datetime($t)`, { run, t: g.capturedAt });
      q('MATCH ()-[r]->() WHERE r.run = $run AND r.source = \'ai\' AND r.addedAt IS NOT NULL SET r.addedAt = datetime($t)', { run, t: g.capturedAt });
      ai.push(`growth: ${r.nodes.length} nodes, ${r.links.length} links, ${r.ranges.length} ranges${r.report.length ? ` (left out: ${r.report.length})` : ''}`);
    }
    for (const o of fixtures.observations ?? []) {
      const documentId = docIds[o.document];
      giveConsent(conn, documentId, true);
      const saved1 = saveObservation(conn, { documentId, text: o.text }, o.model);
      q('MATCH (o:Observation {id: $old}) SET o.id = $id, o.createdAt = datetime($t)', { old: saved1.id, id: demoId('obs', id, o.capturedAt), t: o.capturedAt });
      q('MATCH (d:Document {id: $d}) SET d.aiChatConsentAt = datetime($t)', { d: documentId, t: o.capturedAt });
      ai.push('observation');
    }
    for (const h of fixtures.hypotheses ?? []) {
      const about = h.about.map((a) => (a.key ? a.key : q('MATCH (s:Structure) WHERE s.name = $n RETURN elementId(s) AS e', { n: a.name })[0]?.e ?? fail(`hypothesis link ${a.name}`)));
      const saved1 = saveHypothesis(conn, { title: h.title, text: h.text, about }, h.asOf);
      q('MATCH (h:Hypothesis {id: $old}) SET h.id = $id, h.createdAt = datetime($t)', { old: saved1.id, id: demoId('hyp', id, h.capturedAt), t: h.capturedAt });
      ai.push('hypothesis');
    }
  }
  db.checkpoint();
  return { store, warnings: preview.rows.flatMap((r) => r.warnings), ai, conn };
}

// ---------- "same content" ----------

// A fingerprint of a store's whole content, independent of Relate's internal element ids: every node (labels and all
// properties) and every relationship (type, properties, and its two ends by their stable keys), hashed; plus the counts
// and every personal or AI-made node with its properties in full, so a difference is easy to read in a test diff.
const PERSONAL = ['Profile', 'Record', 'Document', 'Chart', 'Hypothesis', 'Observation'];
export function fingerprint(conn) {
  const sortKeys = (o) => Object.fromEntries(Object.entries(plain(o)).sort(([a], [b]) => (a < b ? -1 : 1)));
  const nodes = conn.query('MATCH (n) RETURN elementId(n) AS e, labels(n) AS l, properties(n) AS p').rows.map((r) => ({ e: r.e, labels: [...r.l].sort(), props: sortKeys(r.p) }));
  const keyOf = new Map(nodes.map((n) => [n.e, `${n.labels.join(':')}|${n.props.id ?? n.props.fma ?? (n.labels.includes('Profile') ? 'profile' : JSON.stringify(n.props))}`]));
  const rels = conn.query('MATCH (a)-[r]->(b) RETURN elementId(a) AS a, type(r) AS t, properties(r) AS p, elementId(b) AS b').rows
    .map((r) => ({ from: keyOf.get(r.a), type: r.t, props: sortKeys(r.p), to: keyOf.get(r.b) }));
  const lines = [...nodes.map((n) => JSON.stringify([n.labels, n.props])), ...rels.map((r) => JSON.stringify([r.from, r.type, r.props, r.to]))].sort();
  const count = (list, f) => Object.fromEntries([...list.reduce((m, x) => m.set(f(x), (m.get(f(x)) ?? 0) + 1), new Map())].sort());
  const mine = (n) => n.labels.some((l) => PERSONAL.includes(l)) || n.props.source === 'ai';
  const mineKeys = new Set(nodes.filter(mine).map((n) => keyOf.get(n.e)));
  return {
    labels: count(nodes, (n) => n.labels.join(':')), relationships: count(rels, (r) => r.type),
    personal: nodes.filter(mine).map((n) => ({ labels: n.labels, ...n.props })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    personalLinks: rels.filter((r) => mineKeys.has(r.from) || mineKeys.has(r.to) || r.props.source === 'ai').map((r) => `${r.from} -${r.type}${r.props.source ? `(${r.props.source})` : ''}-> ${r.to}`).sort(),
    hash: createHash('sha256').update(lines.join('\n')).digest('hex'),
  };
}

// Rebuild both committed stores: built side by side first, then swapped in, so a failure leaves the old ones.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tmp = fs.mkdtempSync(path.join(DEMO_DIR, '.build-'));
  try {
    for (const id of Object.keys(PATIENTS)) {
      const out = path.join(tmp, id);
      const r = buildDemo(id, out);
      const fp = fingerprint(r.conn);
      const records = Object.entries(fp.labels).filter(([l]) => l.split(':').includes('Record')).reduce((n, [, c]) => n + c, 0);
      console.log(`${PATIENTS[id].name}: ${records} records, ${fp.labels.Document ?? 0} documents, ${fp.labels.Chart ?? 0} charts${r.ai.length ? `, AI: ${r.ai.join('; ')}` : ', no AI fixtures'}`);
      for (const w of [...new Set(r.warnings)]) console.log(`  note: ${w}`);
    }
    for (const id of Object.keys(PATIENTS)) {
      fs.rmSync(path.join(DEMO_DIR, id), { recursive: true, force: true });
      fs.renameSync(path.join(tmp, id), path.join(DEMO_DIR, id));
      const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, f) => s + (f.isDirectory() ? size(path.join(d, f.name)) : fs.statSync(path.join(d, f.name)).size), 0);
      console.log(`demo/${id}: ${(size(path.join(DEMO_DIR, id)) / 1048576).toFixed(1)} MB`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
