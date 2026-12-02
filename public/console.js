// Query console: read-only Cypher against the store, a schema summary and ready-made examples.
import { select } from './selection.js';
import { el, getJson } from './util.js';

export const EXAMPLES = [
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
  return td;
}

export function setupConsole(dialog) {
  const editor = dialog.querySelector('textarea');
  const out = dialog.querySelector('.results');
  const status = dialog.querySelector('.status');
  const run = dialog.querySelector('.run');

  async function execute() {
    run.disabled = true;
    status.textContent = 'Running…';
    status.className = 'status muted';
    try {
      let body;
      try {
        body = await getJson('/api/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cypher: editor.value }) });
      } catch (e) {
        status.textContent = '';
        const err = el('div', null, 'error');
        err.append(el('pre', e.message));
        if (e.code) err.append(el('p', `Code: ${e.code}`, 'muted'));
        return out.replaceChildren(err);
      }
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
      out.replaceChildren(table);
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

  const examples = dialog.querySelector('.examples');
  for (const [name, cypher] of EXAMPLES) {
    const b = el('button', name, 'chip');
    b.addEventListener('click', () => { editor.value = cypher; execute(); });
    examples.append(b);
  }

  let schemaLoaded = false;
  async function loadSchema() {
    if (schemaLoaded) return;
    schemaLoaded = true;
    const box = dialog.querySelector('.schema');
    try {
      const s = await getJson('/api/schema');
      const parts = [el('h3', 'Node labels')];
      const ul = el('ul');
      for (const l of s.labels) {
        const li = el('li');
        li.append(el('b', `:${l.label}`), ` ${l.count}`);
        if (l.properties.length) li.append(el('div', l.properties.join(', '), 'muted'));
        ul.append(li);
      }
      parts.push(ul, el('h3', 'Relationship types'));
      const rl = el('ul');
      for (const t of s.relationships) {
        const li = el('li');
        li.append(el('b', `:${t.type}`), ` ${t.count}`);
        rl.append(li);
      }
      parts.push(rl);
      box.replaceChildren(...parts);
    } catch (err) {
      schemaLoaded = false;
      box.replaceChildren(el('p', err.message));
    }
  }

  return function open() {
    dialog.showModal();
    editor.focus();
    loadSchema();
  };
}
