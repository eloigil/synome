// Query console: read-only Cypher against the store, a schema summary and ready-made examples.
import { select } from './selection.js';
import { el, getJson } from './util.js';

// Personal context on the body graph, written for the demo patients (they run on any store; test/demo.test.js).
export const DEMO_EXAMPLES = [
  ['Low results while on a medicine', `// Every low result taken while a medicine was being taken whose signed causal path (up to 4 steps) lowers what the
// result measures: a quantified path pattern over the body graph, joined to dated personal records.
// Possible links to discuss with a doctor, not a diagnosis.
MATCH (t:Taking)-[:OF]->(med:Medication)
MATCH (r:Result)-[:OF]->(m:Marker)-[:MEASURES]->(x)
WHERE r.status = 'low' AND r.date >= t.start AND (t.end IS NULL OR r.date <= t.end)
MATCH p = (med)-[:RAISES|LOWERS]->{1,4}(x)
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
  AND reduce(s = 1, l IN relationships(p) | s * CASE type(l) WHEN 'RAISES' THEN 1 ELSE -1 END) = -1
WITH med, m, r, p ORDER BY length(p)
WITH med, m, r, collect([n IN nodes(p) | n.name])[0] AS shortestPath
RETURN med.name AS medicine, m.name AS marker, toString(r.date) AS date, r.value AS value, r.unit AS unit, shortestPath
ORDER BY medicine, marker, date`],
  ['Ferritin over time, with medicines', `// One marker's results over time, with the medicines being taken on each result's date (change the marker id,
// e.g. 'marker:vitamin-b12' or 'marker:ck')
MATCH (r:Result)-[:OF]->(:Marker {id: 'marker:ferritin'})
OPTIONAL MATCH (t:Taking)-[:OF]->(med:Medication)
  WHERE t.start <= r.date AND (t.end IS NULL OR t.end >= r.date)
RETURN toString(r.date) AS date, r.value AS value, r.unit AS unit, r.status AS status,
       collect(med.name + coalesce(' ' + t.dose, '')) AS takingThen
ORDER BY date`],
  ['Documents → findings → body parts', `// Each document, the findings read from it, the body part each finding is about and what that part belongs to;
// for an X-ray report, the image it describes
MATCH (f:Finding)-[:FROM]->(d:Document)
OPTIONAL MATCH (f)-[:OF]->(s:Structure)
OPTIONAL MATCH (d)-[:DESCRIBES]->(img:Document)
RETURN toString(d.date) AS date, d.name AS document, img.name AS image, f.text AS finding, s.name AS bodyPart,
       [(s)-[:WITHIN]->(up:Structure) | up.name] AS partOf
ORDER BY date`],
  ['Abnormal results → recorded symptoms', `// For each symptom or condition you recorded, the abnormal results taken while it lasted whose direction a signed
// causal path (up to 4 steps) carries to it: high × raising path or low × lowering path. Not a diagnosis.
MATCH (e:Episode)-[:OF]->(s)
MATCH (r:Result)-[:OF]->(m:Marker)-[:MEASURES]->(x)
WHERE r.status IN ['low', 'high'] AND r.date >= e.start AND (e.end IS NULL OR r.date <= e.end)
MATCH p = (x)-[:RAISES|LOWERS]->{1,4}(s)
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
WITH s, m, r, p, CASE r.status WHEN 'high' THEN 1 ELSE -1 END
  * reduce(d = 1, l IN relationships(p) | d * CASE type(l) WHEN 'RAISES' THEN 1 ELSE -1 END) AS effect
WHERE effect = 1
WITH s, m, min(length(p)) AS hops, collect(DISTINCT toString(r.date)) AS abnormalOn
RETURN s.name AS recorded, m.name AS marker, hops, abnormalOn
ORDER BY recorded, hops, marker`],
  ['What each document produced', `// Every document with the records saved from it (results, medicines, episodes, findings)
MATCH (d:Document)
OPTIONAL MATCH (r:Record)-[:FROM]->(d)
RETURN toString(d.date) AS date, d.kind AS kind, d.originalName AS file, count(r) AS records, collect(r.name)[0..4] AS firstRecords
ORDER BY date`],
  ['AI-made items, labelled', `// Everything an AI made in this store, as labelled in the app: knowledge added on demand (reason, model, web sources),
// AI observations of images (not a diagnosis) and hypotheses saved by the chat. (The seed biology is AI-drafted too:
// source 'seed'.)
MATCH (n) WHERE n.source = 'ai' OR n:Hypothesis
RETURN labels(n)[0] AS kind, n.name AS name, coalesce(n.reason, n.text) AS what, n.model AS model,
       toString(coalesce(n.addedAt, n.createdAt)) AS added, n.sources AS sources
ORDER BY kind, name`],
];

export const EXAMPLES = [
  ...DEMO_EXAMPLES,
  ['Path up to the root', `// Every chain of "belongs to" links from the stomach up to a root (quantified path pattern)
MATCH p = (:Structure {name: 'stomach'})-[:WITHIN]->{1,20}(root:Structure)
WHERE NOT (root)-[:WITHIN]->()
RETURN [n IN nodes(p) | n.name] AS path, length(p) AS hops
ORDER BY hops LIMIT 10`],
  ['Parts per body system', `MATCH (m:Mesh)
RETURN m.system AS system, count(*) AS parts
ORDER BY parts DESC`],
  ['Shared model parts', `// In a female store, which 3D parts are the shared (male-derived) model, per system
MATCH (m:Mesh)
RETURN m.system AS system, count(*) AS parts,
       sum(CASE WHEN m.shared THEN 1 ELSE 0 END) AS sharedParts
ORDER BY sharedParts DESC`],
  ['Children of an organ', `MATCH (c:Structure)-[:WITHIN]->(:Structure {name: 'heart'})
RETURN c AS part, c.fma AS id
ORDER BY c.name`],
  ['3D parts behind a concept', `// Everything WITHIN "left lung", at any depth, that has a 3D part
MATCH (:Structure {name: 'left lung'})<-[:WITHIN*0..]-(s:Structure)<-[:DEPICTS]-(m:Mesh)
RETURN DISTINCT m.name AS part, m.system AS system, s AS structure
ORDER BY part LIMIT 50`],
  ['Biggest hubs', `MATCH (s:Structure)<-[:WITHIN]-(c)
RETURN s AS structure, count(c) AS directChildren
ORDER BY directChildren DESC LIMIT 10`],
  ['Fulltext search', `CALL db.index.fulltext.queryNodes('node_name', 'valve*') YIELD node, score
RETURN node, labels(node) AS labels, score
ORDER BY score DESC LIMIT 20`],
  ['Profile', `MATCH (p:Profile) RETURN p, p.birthDate AS birthDate`],
  ['Omeprazole → haemoglobin', `// Signed causal paths (no node visited twice): the sign is the product of RAISES (+1) and LOWERS (-1).
// Lowering paths first: less acid means less iron and B12 absorbed. (Raising paths: fewer bleeding ulcers.)
MATCH p = (:Medication {id: 'medication:omeprazole'})-[:RAISES|LOWERS]->{1,6}(:Molecule {id: 'molecule:haemoglobin'})
WHERE all(x IN nodes(p) WHERE single(y IN nodes(p) WHERE y = x))
WITH p, reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS sign
RETURN CASE sign WHEN 1 THEN 'raises' ELSE 'lowers' END AS effect,
       reduce(t = nodes(p)[0].name, i IN range(0, length(p) - 1) |
         t + CASE type(relationships(p)[i]) WHEN 'RAISES' THEN ' ↑ ' ELSE ' ↓ ' END + nodes(p)[i + 1].name) AS path
ORDER BY sign, length(p) LIMIT 20`],
  ['My normal ranges', `// The normal range of every marker for the profile's sex and age today
MATCH (p:Profile)
WITH p, duration.between(p.birthDate, date()).years AS age
MATCH (m:Marker)-[:HAS_RANGE]->(r:Range)
WHERE r.sex IN [p.sex, 'any'] AND r.ageMin <= age AND (r.ageMax IS NULL OR age < r.ageMax)
RETURN m.panel AS panel, m.name AS marker, r.low AS low, r.high AS high, r.unit AS unit
ORDER BY panel, marker`],
  ['What moves ferritin', `// Everything that can raise or lower what the ferritin test measures, within 3 causal steps
MATCH (:Marker {id: 'marker:ferritin'})-[:MEASURES]->(t)
MATCH p = (x)-[:RAISES|LOWERS]->{1,3}(t)
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
WITH x, length(p) AS hops,
     reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS sign
RETURN labels(x)[0] AS type, x.name AS cause, CASE sign WHEN 1 THEN 'raises' ELSE 'lowers' END AS effect, min(hops) AS hops
ORDER BY hops, type, cause`],
  ['My records', `// Your own records (source: 'user'), newest first, with what each is about
MATCH (r:Record)
OPTIONAL MATCH (r)-[:OF]->(t)
RETURN labels(r)[0] AS kind, coalesce(r.date, r.start) AS date, r.name AS record, t.name AS about
ORDER BY date DESC LIMIT 100`],
  ['My abnormal results → my symptoms', `// Results outside their range, and causal paths (up to 4 steps) from what they measure to symptoms or
// conditions you have recorded. Possible links to discuss with a doctor, not a diagnosis.
MATCH (r:Result)-[:OF]->(m:Marker) WHERE r.status IN ['low', 'high']
MATCH (m)-[:MEASURES]->(x)
MATCH (e:Episode)-[:OF]->(s)
MATCH p = (x)-[:RAISES|LOWERS]->{1,4}(s)
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
RETURN r.name AS result, s.name AS recorded, [n IN nodes(p) | n.name] AS path
ORDER BY length(p) LIMIT 30`],
  ['Latest result per marker', `// Your latest result for each marker on or before a date (change the date)
WITH date('2026-12-31') AS asOf
MATCH (r:Result)-[:OF]->(m:Marker) WHERE r.date <= asOf
WITH m, r ORDER BY r.date DESC
WITH m, collect(r)[0] AS latest
RETURN m.name AS marker, latest.value AS value, latest.unit AS unit, latest.date AS date, latest.status AS status
ORDER BY marker`],
  ['What if: omeprazole taken', `// Expected changes downstream of omeprazole (taken), up to 4 steps, each with your latest result of any date
// (directly, or through a marker that MEASURES it). "mixed" when paths disagree. The app's Explore tab runs the full
// version (latest result per marker as of a date, recorded symptoms, shortest paths).
MATCH p = (:Medication {id: 'medication:omeprazole'})-[:RAISES|LOWERS]->{1,4}(t)
WHERE all(x IN nodes(p) WHERE single(y IN nodes(p) WHERE y = x))
WITH t, collect(reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END)) AS signs, min(length(p)) AS hops
OPTIONAL MATCH (t)<-[:MEASURES*0..1]-(:Marker)<-[:OF]-(r:Result)
WITH t, signs, hops, r ORDER BY r.date DESC
WITH t, signs, hops, collect(r)[0] AS latest
RETURN t.name AS reached, CASE WHEN all(s IN signs WHERE s = 1) THEN 'up' WHEN all(s IN signs WHERE s = -1) THEN 'down' ELSE 'mixed' END AS expected,
       hops, latest.value AS yourValue, latest.unit AS unit, latest.status AS status
ORDER BY status IS NULL, hops, reached`],
  ['Trace back: fatigue', `// What could lead to fatigue, up to 4 steps upstream, and how many of your abnormal results lie on each path in the
// direction the path needs (low where it needs low, high where it needs high), using each marker's latest result.
// Possible explanations to discuss with a doctor, not a diagnosis. The app's Explore tab runs the full version
// (results as of a date, with your recorded medicines and symptoms shown as context).
MATCH p = (c)-[:RAISES|LOWERS]->{1,4}(:Symptom {id: 'symptom:fatigue'})
WHERE all(x IN nodes(p) WHERE single(y IN nodes(p) WHERE y = x))
WITH p, c, reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS need
WHERE need = 1 OR NOT (c:Condition OR c:Symptom OR c:Medication)
UNWIND range(0, length(p) - 1) AS i
WITH p, c, need, nodes(p)[i] AS n, reduce(s = 1, r IN relationships(p)[i..] | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS needs
OPTIONAL MATCH (n)<-[:MEASURES*0..1]-(m:Marker)<-[:OF]-(r:Result)
WHERE NOT EXISTS { MATCH (m)<-[:OF]-(newer:Result) WHERE newer.date > r.date }
  AND ((needs = 1 AND r.status = 'high') OR (needs = -1 AND r.status = 'low'))
WITH p, c, need, collect(DISTINCT r) AS support
RETURN c.name AS cause, CASE need WHEN 1 THEN 'high / present / taken' ELSE 'low' END AS needs,
       max(size(support)) AS yourResultsOnPath, min(length(p)) AS hops, count(DISTINCT p) AS paths
ORDER BY yourResultsOnPath DESC, hops, cause LIMIT 40`],
  ['Causes of fatigue', `// Trace back: conditions whose causal paths (up to 4 steps) raise fatigue
MATCH p = (c:Condition)-[:RAISES|LOWERS]->{1,4}(:Symptom {id: 'symptom:fatigue'})
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
WITH c, p, reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS sign
WHERE sign = 1
RETURN c AS condition, min(length(p)) AS hops, count(p) AS paths
ORDER BY hops, paths DESC LIMIT 40`],
];

// One result cell. Nodes, wherever they sit in lists or maps, are buttons that select them in the app,
// followed by their properties; everything else prints as Cypher-like text.
function cell(v, dialog) {
  const td = el('td');
  const text = (x) => td.append(x);
  const add = (x) => {
    if (x === null || typeof x !== 'object') return text(typeof x === 'string' ? x : String(x));
    if (x.kind === 'node') {
      const b = el('button', `(:${x.labels.join(':')}${x.properties.name != null ? ' ' + x.properties.name : ''})`, 'link');
      b.title = 'Show in the app';
      b.addEventListener('click', () => { dialog.close(); select(x.id, 'console'); });
      const props = Object.entries(x.properties).filter(([k]) => k !== 'name').map(([k, p]) => `${k}: ${typeof p === 'object' ? JSON.stringify(p) : p}`).join(', ');
      td.append(b);
      if (props) td.append(' ', el('span', `{${props}}`, 'muted'));
      return;
    }
    if (x.kind === 'relationship') return text(`[:${x.type}]`);
    const list = Array.isArray(x);
    const entries = list ? x.map((i) => [null, i]) : Object.entries(x);
    text(list ? '[' : '{');
    entries.forEach(([k, i], n) => { if (n) text(', '); if (k !== null) text(`${k}: `); add(i); });
    text(list ? ']' : '}');
  };
  add(v);
  // A long value (a list of paths, a long text) shows its first lines with "See more".
  if (td.textContent.length > 140) {
    const box = el('div', null, 'clamp'), more = el('button', 'See more', 'link more');
    more.type = 'button';
    more.setAttribute('aria-expanded', 'false');
    box.append(...td.childNodes);
    more.addEventListener('click', () => {
      const open = box.classList.toggle('open');
      more.textContent = open ? 'See less' : 'See more';
      more.setAttribute('aria-expanded', String(open));
    });
    td.append(box, more);
  }
  return td;
}

// The examples in the side list, grouped by what they are about (by name; one not listed here goes under "More").
const EXAMPLE_GROUPS = [
  ['Your records', ['My records', 'Latest result per marker', 'My normal ranges', 'Ferritin over time, with medicines', 'Low results while on a medicine',
    'Abnormal results → recorded symptoms', 'Documents → findings → body parts', 'What each document produced', 'AI-made items, labelled', 'Profile']],
  ['Cause and effect', ['What moves ferritin', 'Omeprazole → haemoglobin', 'My abnormal results → my symptoms', 'What if: omeprazole taken', 'Trace back: fatigue', 'Causes of fatigue']],
  ['Body and anatomy', ['Children of an organ', 'Path up to the root', '3D parts behind a concept', 'Parts per body system', 'Shared model parts', 'Biggest hubs', 'Fulltext search']],
];

export function setupConsole(dialog) {
  const editor = dialog.querySelector('textarea');
  const out = dialog.querySelector('.results');
  const status = dialog.querySelector('.status');
  const run = dialog.querySelector('.run');

  async function execute() {
    run.disabled = true;
    status.textContent = 'Running…';
    status.className = 'status muted running';
    try {
      let body;
      try {
        body = await getJson('/api/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cypher: editor.value }) });
      } catch (e) {
        status.textContent = 'Not run';
        status.className = 'status muted';
        const err = el('div', null, 'error');
        err.append(el('pre', e.message));
        if (e.code) err.append(el('p', `Code: ${e.code}`, 'muted'));
        return out.replaceChildren(err);
      }
      status.className = 'status muted';
      status.textContent = body.truncated ? `More than ${body.rowCount} rows in ${body.ms} ms, showing the first ${body.rowCount}`
        : `${body.rowCount} row${body.rowCount === 1 ? '' : 's'} in ${body.ms} ms`;
      const table = el('table');
      const head = el('tr');
      for (const c of body.columns) head.append(el('th', c));
      table.append(head);
      for (const row of body.rows) {
        const tr = el('tr');
        for (const v of row) tr.append(cell(v, dialog));
        table.append(tr);
      }
      out.replaceChildren(body.rows.length ? table : el('p', 'The query ran and returned no rows.', 'empty muted'));
      // "See more" only where the three lines really cut something off (it depends on the column's width).
      for (const box of out.querySelectorAll('.clamp')) box.nextElementSibling.hidden = box.scrollHeight <= box.clientHeight + 1;
    } catch (err) {
      status.textContent = err.message;
    } finally {
      run.disabled = false;
    }
  }

  run.addEventListener('click', execute);
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); execute(); }
  });

  // Side panel: Examples | Schema.
  const tabs = [...dialog.querySelectorAll('.side [role=tab]')];
  for (const t of tabs) t.addEventListener('click', () => {
    for (const x of tabs) { x.setAttribute('aria-selected', String(x === t)); dialog.querySelector(`#${x.getAttribute('aria-controls')}`).hidden = x !== t; }
  });
  // Put a query in the editor and run it; `from` is the example it came from (marked in the list until the text changes).
  const examples = dialog.querySelector('.examples');
  const use = (cypher, from = null) => {
    for (const x of examples.querySelectorAll('[aria-current]')) x.removeAttribute('aria-current');
    from?.setAttribute('aria-current', 'true');
    editor.value = cypher; editor.scrollTop = 0;
    execute();
  };
  editor.addEventListener('input', () => { for (const x of examples.querySelectorAll('[aria-current]')) x.removeAttribute('aria-current'); });
  const grouped = new Set(EXAMPLE_GROUPS.flatMap(([, names]) => names));
  for (const [title, names] of [...EXAMPLE_GROUPS, ['More', EXAMPLES.map(([n]) => n).filter((n) => !grouped.has(n))]]) {
    const items = names.map((n) => EXAMPLES.find(([x]) => x === n)).filter(Boolean);
    if (!items.length) continue;
    examples.append(el('h3', title));
    const ul = el('ul');
    for (const [name, cypher] of items) {
      const b = el('button', name, 'link');
      b.type = 'button';
      // Its leading comment says what it does.
      b.title = (cypher.match(/^(?:\/\/.*\n?)+/)?.[0] ?? '').replace(/^\/\/ ?/gm, '').replace(/\n/g, ' ').trim();
      b.addEventListener('click', () => use(cypher, b));
      const li = el('li');
      li.append(b);
      ul.append(li);
    }
    examples.append(ul);
  }

  let schemaLoaded = false;
  async function loadSchema() {
    if (schemaLoaded) return;
    schemaLoaded = true;
    const box = dialog.querySelector('.schema');
    try {
      const s = await getJson('/api/schema');
      // Each label opens to its properties and a starter query; each relationship type runs one too.
      const start = (text, cypher) => { const b = el('button', text, 'link'); b.type = 'button'; b.addEventListener('click', () => use(cypher)); return b; };
      const parts = [el('h3', 'Node labels')];
      const ul = el('ul');
      for (const l of s.labels) {
        const li = el('li'), d = el('details'), sum = el('summary');
        sum.append(el('b', `:${l.label}`), el('span', String(l.count), 'count'));
        d.append(sum);
        if (l.properties.length) d.append(el('div', l.properties.join(', '), 'props muted'));
        d.append(start('Show 25 of these', `MATCH (n:${l.label})\nRETURN n LIMIT 25`));
        li.append(d);
        ul.append(li);
      }
      parts.push(ul, el('h3', 'Relationship types'));
      const rl = el('ul');
      for (const t of s.relationships) {
        const li = el('li', null, 'rel');
        li.append(start(`:${t.type}`, `MATCH (a)-[r:${t.type}]->(b)\nRETURN a, b LIMIT 25`), el('span', String(t.count), 'count'));
        rl.append(li);
      }
      parts.push(rl);
      box.replaceChildren(...parts);
    } catch (err) {
      schemaLoaded = false;
      box.replaceChildren(el('p', err.message));
    }
  }

  // With a query (e.g. "Show Cypher" from Explore): put it in the editor and run it.
  return function open(cypher) {
    if (!dialog.open) dialog.showModal();
    editor.focus();
    loadSchema();
    if (typeof cypher === 'string') use(cypher);
  };
}
