// "Explore" tab: what if (expected changes downstream, checked against the user's results) and trace-back (possible
// causes upstream, ranked by the user's abnormal results on the path). Picking a row draws its path as a chain,
// highlights it in 3D, and every result can open its exact Cypher in the console. Recomputed when the as-of date or the
// records change.
import { selection, select, showPath } from './selection.js';
import { asOf } from './time.js';
import { drawChain } from './graph.js';
import { el, getJson, ask } from './util.js';
import { STATUS_WORDS, AI_OBS_LABEL, stateWord, loopNote, shown } from './shared.js';
import { badge, removeItem, removeButton, iconButton, row as listRow, sourceLinks } from './grow.js';

const OUTCOME = {
  matches: ['Matches', 'ok'], mixed: ['Mixed', 'warn'], contradicts: ['Contradicts', 'bad'], 'in-range': ['In range', 'neutral'],
  'no-data': ['No data', 'none'], 'not-checked': ['Not checked', 'none'],
};
const EXPECTED = { up: '↑ up', down: '↓ down', mixed: '↕ mixed' };
const VERDICT = { supports: ['lies on the path in the needed direction', 'ok'], against: ['points the other way', 'bad'],
  'in-range': ['in range', 'neutral'], 'no-range': ['no range', 'none'], context: ['shown, not counted', 'none'] };
const GROUPS = [['supported', 'At least one of your results lies on the path', true], ['recorded', 'Linked to something you recorded (no results on the path)', true],
  ['in-range', 'Your results on the path are in range', true], ['against', 'Your results on the path point the other way', true],
  ['no-data', 'Other possible causes in the graph, no data from you', false]];
const WHOLE_BODY = 40; // a node shown by more parts than this is not highlighted for a path (it would light up everything)
const statusWord = (s) => (Object.hasOwn(STATUS_WORDS, s) ? STATUS_WORDS[s] : STATUS_WORDS.unknown).toLowerCase();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function setupExplore(pane, { showTab, openConsole }) {
  let current = null, data = null, request = 0, picked = null, pickRequest = 0;
  let withObs = false; // "Include AI observations": off by default, for this page session only
  const head = el('div', null, 'explore-head');
  const chain = el('div', null, 'chain');
  const steps = el('div', null, 'chain-steps');
  const list = el('div', null, 'explore-list');
  const hyps = el('section', null, 'hyps');
  const added = el('section', null, 'hyps');
  // The picked row's path (chain, then its steps in words) opens inside that row, not somewhere else on the page.
  const detail = el('div', null, 'path-detail');
  detail.append(chain, steps);
  for (const t of ['click', 'keydown']) detail.addEventListener(t, (e) => e.stopPropagation()); // its own controls do not toggle the row
  pane.append(head, list, hyps, added);
  const button = (text, action, cls = 'chip') => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; };
  const chip = ([text, cls]) => el('span', text, `outcome ${cls}`);
  // An AI observation beside a row: never counted, labelled.
  const obsChip = (o) => { const c = chip([`${AI_OBS_LABEL} (${o.part}, ${o.date}): ${o.text.length > 90 ? o.text.slice(0, 89) + '…' : o.text}`, 'ai']); c.title = o.text; return c; };
  const clearPath = () => {
    picked = null; chain.replaceChildren(); steps.replaceChildren(); detail.remove();
    for (const x of list.querySelectorAll('.row[aria-expanded=true]')) { x.setAttribute('aria-expanded', 'false'); x.removeAttribute('aria-current'); }
  };

  head.replaceChildren(el('p', 'Select something in the graph or the body, then choose "What if…" or "Trace back" in its details. Rows in My records offer them too.', 'muted'));
  // Hypotheses saved by the chat: AI-written, linked to the nodes they are about; the user can delete them.
  async function loadHypotheses() {
    try {
      const { hypotheses } = await getJson('/api/hypotheses');
      if (!hypotheses.length) return hyps.replaceChildren();
      hyps.replaceChildren(el('h3', `Saved hypotheses (${hypotheses.length})`), el('p', 'Saved by the chat. AI-written, not a diagnosis: ideas to discuss with a doctor.', 'muted small'),
        ...hypotheses.map((h) => {
          // Title, then the text (a long one folded to a few lines, with Read more), what it is about as chips that
          // open each in the graph, and when it was saved; delete is the icon on the right, like Remove elsewhere.
          const box = el('article', null, 'hyp'), main = el('div');
          const text = el('p', h.text, 'hyp-text');
          main.append(el('h4', h.title), text);
          if (h.text.length > 320) {
            text.classList.add('folded');
            const more = button('Read more', () => { const f = text.classList.toggle('folded'); more.textContent = f ? 'Read more' : 'Show less'; more.setAttribute('aria-expanded', String(!f)); }, 'link more');
            more.setAttribute('aria-expanded', 'false');
            main.append(more);
          }
          if (h.about.length) {
            const about = el('ul', null, 'about');
            about.setAttribute('aria-label', 'About');
            for (const n of h.about) { const li = el('li'); li.append(button(n.name ?? n.key ?? n.id, () => { select(n.id, 'explore'); showTab('graph'); }, 'about-chip')); about.append(li); }
            main.append(about);
          }
          main.append(el('p', `Saved by the chat on ${h.createdAt.slice(0, 10)}, as of ${h.asOf} · AI-written, not a diagnosis`, 'meta'));
          const side = el('div', null, 'row-actions');
          side.append(iconButton('remove', 'Delete this hypothesis', async () => {
            if (!(await ask('Delete this hypothesis?', [h.title]))) return;
            try { await getJson(`/api/hypotheses/${encodeURIComponent(h.id)}`, { method: 'DELETE' }); loadHypotheses(); } catch (err) { main.append(el('p', err.message, 'err')); }
          }));
          box.append(main, side);
          return box;
        }));
    } catch (err) { hyps.replaceChildren(el('p', err.message, 'err small')); }
  }
  loadHypotheses();
  // Everything added by AI on demand: each with its reason and sources, removable one by one or by run.
  async function loadAdded() {
    try {
      const a = await getJson('/api/knowledge/added');
      const total = a.nodes.length + a.links.length + a.ranges.length;
      if (!total) return added.replaceChildren();
      const item = (main, reason, sources, kind, id, words) => {
        const title = el('div', null, 'row-title'), src = el('p', 'Sources: ', 'how');
        title.append(...main);
        src.append(sourceLinks(sources.sources, sources.sourceTitles));
        return listRow([title, el('p', reason ?? '', 'how'), src], removeButton(kind, id, words));
      };
      const go = (name, eid) => button(name, () => { select(eid, 'explore'); showTab('graph'); }, 'link');
      const box = el('details');
      box.append(el('summary', `Added knowledge (${total})`), el('p', 'Added by AI on demand, labelled AI-added, grouped by the run that added them. Removing one takes its AI-added links with it; seed knowledge and your records are never touched.', 'muted small'));
      // One group per run (newest first): when, why, about what, and Undo for the whole run.
      const runs = new Map();
      const into = (x, li) => { const g = runs.get(x.run) ?? runs.set(x.run, { at: x.addedAt, by: x.addedBy, topic: x.runTopic, items: [] }).get(x.run); g.items.push(li); if (x.addedAt < g.at) g.at = x.addedAt; };
      for (const x of a.nodes) into(x, item([badge(), ' ', go(x.name, x.eid), el('span', ` ${x.label}`, 'muted')], x.reason, x, 'node', x.id, x.name));
      for (const x of a.links) into(x, item([badge(), ' ', go(x.from.name, x.from.eid), ` ${x.type.toLowerCase().replace('_', ' ')} `, go(x.to.name, x.to.eid)], x.reason, x, 'link', x.eid, `${x.from.name} ${x.type.toLowerCase()} ${x.to.name}`));
      for (const x of a.ranges) into(x, item([badge(), ' ', go(x.marker.name, x.marker.eid), `: ${x.name}`], x.reason, x, 'range', x.id, `the range ${x.name}`));
      const WHY = { document: 'named in a document or entry', expand: 'expanded', chat: 'asked in the chat', range: 'range lookup' };
      for (const [run, g] of [...runs.entries()].sort((p, q) => (q[1].at ?? '').localeCompare(p[1].at ?? ''))) {
        const words = `${(g.at ?? '').slice(0, 10)} · ${WHY[g.by] ?? g.by ?? ''}${g.topic ? ` · ${g.topic}` : ''}`;
        const head = el('div', null, 'run-head'), what = el('p');
        what.append(el('b', words), el('span', `${g.items.length} item${g.items.length === 1 ? '' : 's'}`, 'type'));
        head.append(what, iconButton('undo', 'Undo this run: remove everything it added', () => removeItem('run', run, `everything from this run (${words})`)));
        const ul = el('ul', null, 'item-rows');
        ul.append(...g.items);
        box.append(head, ul);
      }
      added.replaceChildren(el('h3', 'Added knowledge'), box);
    } catch (err) { added.replaceChildren(el('p', err.message, 'err small')); }
  }
  loadAdded();
  selection.addEventListener('knowledge', () => { loadAdded(); if (current) load(true); });
  selection.addEventListener('hypotheses', loadHypotheses);
  selection.addEventListener('explore', ({ detail }) => { current = { hops: 3, ...detail }; showTab('explore'); load(); });
  asOf.addEventListener('change', () => { if (current) load(true); });

  // A new question clears the pane while it loads. A refinement of the one on show (steps, direction, AI observations,
  // the date, knowledge added) keeps everything in place and only dims the results until the new ones arrive.
  async function load(refine = false) {
    const mine = ++request;
    const { mode, id, dir, hops } = current;
    if (refine && data) pane.classList.add('busy');
    else head.replaceChildren(el('p', 'Following the paths…', 'muted waiting'));
    try {
      const r = await getJson(`/api/${mode}?id=${encodeURIComponent(id)}&dir=${dir}&hops=${hops}&date=${asOf.date}${withObs ? '&obs=1' : ''}`);
      if (mine !== request) return;
      data = { mode, ...r };
      render();
    } catch (err) {
      if (mine !== request) return;
      data = null;
      clearPath();
      head.replaceChildren(el('p', err.message, 'err'));
      list.replaceChildren();
    } finally { if (mine === request) pane.classList.remove('busy'); }
  }

  function controls() {
    const box = el('div', null, 'explore-controls');
    // How far to follow the graph: one choice out of a few, so a row of steps to pick from, not a menu.
    const seg = el('div', null, 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'How many steps to follow');
    seg.append(el('span', 'Steps', 'muted'));
    for (let i = 1; i <= data.maxHops; i++) {
      const b = button(String(i), () => { current.hops = i; load(true); });
      b.title = `Follow up to ${plural(i, 'step')}`;
      b.setAttribute('aria-pressed', String(i === data.hops));
      seg.append(b);
    }
    box.append(seg);
    if (data.mode === 'whatif') box.append(button(`Switch to ${stateWord(data.start.type, current.dir === 'high' ? -1 : 1)}`, () => { current.dir = current.dir === 'high' ? 'low' : 'high'; load(true); }));
    const sw = el('label');
    const cb = el('input');
    cb.type = 'checkbox'; cb.checked = withObs;
    cb.addEventListener('change', () => { withObs = cb.checked; load(true); });
    sw.append(cb, ' AI observations');
    sw.title = 'Include AI observations beside the rows. They are never counted and are not a diagnosis.';
    box.append(sw, button('Show the query', () => openConsole(data.cypher), 'link'));
    if (withObs) box.append(el('p', `${data.observations?.rule ?? ''} ${data.observations ? `${plural(data.observations.count, 'observation')} shown.` : ''}`, 'muted small'));
    if (withObs && data.observations?.start.length) { const p = el('div'); p.append(el('span', `About ${data.start.name} itself: `, 'small'), ...data.observations.start.map(obsChip)); box.append(p); }
    return box;
  }

  // Compact: title, (heading and notice), summary, the person's recorded state, controls; the rest behind a <details>.
  function render() {
    // Redrawn in place: the notes stay open if they were, and the control in use keeps the focus.
    const wasOpen = head.querySelector('details.notes')?.open ?? false;
    const focused = head.contains(document.activeElement) ? (document.activeElement.getAttribute('aria-label') ?? document.activeElement.title ?? document.activeElement.textContent) : null;
    const s = data.start;
    const presence = ['Medication', 'Condition', 'Symptom'].includes(s.type);
    const title = data.mode === 'whatif' ? `What if ${s.name} ${presence ? 'is' : 'were'} ${s.state}` : `Trace back: ${s.name}${presence ? '' : ` (${s.state})`}`;
    // Order: where you came from, the question, the answer in one sentence, what you recorded, the caveat, the controls.
    const back = button(`← ${s.name} in the graph`, () => { select(current.id, 'explore'); showTab('graph'); }, 'link back');
    const parts = [back, el('h2', title), el('p', data.summary, 'summary')];
    if (s.via) parts.push(el('p', s.via, 'recorded'));
    if (data.recorded) parts.push(el('p', data.recorded, 'recorded'));
    if (data.mode === 'traceback') parts.push(el('p', `${data.heading}. ${data.notice}`, 'caveat'));
    parts.push(controls());
    const notes = [`As of ${data.date}.`];
    if (data.capped) notes.push(data.completeTo ? `Too many paths at ${plural(data.hops, 'step')}: the answer is complete up to ${plural(data.completeTo, 'step')}.`
      : 'Too many paths even at 1 step: only some are shown.');
    else if (data.rows.length && data.hops < data.maxHops) notes.push(`Chains longer than ${plural(data.hops, 'step')} are left out; raise the step limit to include them.`);
    if (!data.rows.length && data.hops < data.maxHops && !/measurement/.test(data.summary)) notes.push('Try more steps.');
    if (!asOf.state?.results?.length) notes.push(`No results as of ${data.date}, so nothing can be checked yet.`);
    const more = el('details', null, 'notes muted small');
    more.append(el('summary', data.mode === 'traceback' ? 'How is this ranked?' : 'Notes'));
    if (data.mode === 'traceback') more.append(el('p', data.order));
    more.append(el('p', notes.join(' ')));
    more.open = wasOpen;
    parts.push(more);
    head.replaceChildren(...parts);
    if (focused) [...head.querySelectorAll('button, input')].find((x) => (x.getAttribute('aria-label') ?? x.title ?? x.textContent) === focused)?.focus({ preventScroll: true });
    clearPath();
    list.replaceChildren(...(data.mode === 'whatif' ? whatIfRows() : traceRows()));
  }

  // ---------- rows ----------
  function row(r, main, extra) {
    const li = el('li', null, 'row');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.setAttribute('aria-expanded', 'false');
    li.append(...main);
    if (extra) li.append(extra);
    const go = () => pick(r, 0, li);
    li.addEventListener('click', go);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    return li;
  }
  const meta = (r, more = '') => el('span', `${r.type} · ${plural(r.hops, 'step')}${more}`, 'meta');

  function whatIfRows() {
    const ul = el('ul', null, 'rows');
    // Asking the opposite of what the person recorded: their records describe the other case, so they are shown neutrally.
    const other = data.opposite ? `Your records (with ${data.start.name.toLowerCase()} ${stateWord(data.start.type, current.dir === 'high' ? -1 : 1)})` : null;
    for (const r of data.rows) {
      const line = el('div', null, 'line');
      // Name and expected direction first, where it stands against the records beside it, the small print at the end.
      line.append(el('b', r.name), ' ', el('span', EXPECTED[r.expected], `dir ${r.expected}`), ' ', other ? chip([r.evidence.length ? other : 'No data', 'none']) : chip(OUTCOME[r.outcome]),
        r.ai ? ' ' : '', r.ai ? el('span', 'uses an AI-added link', 'ai-added') : '', meta(r, r.pathCount > 1 ? ` · ${r.pathCount} paths` : ''));
      const sub = el('div', null, 'sub');
      for (const x of r.evidence) {
        const what = x.kind === 'Result' ? `Your ${x.of}: ${shown(x.value) ?? x.valueText ?? '?'}${x.unit ? ' ' + x.unit : ''} on ${x.date} (${statusWord(x.status)})`
          : `You recorded ${x.of} since ${x.date}`;
        // e.g. "your records (with ibuprofen taken): bone pain recorded"
        const plain = x.kind === 'Result' ? what.replace(/^Your /, '') : `${x.of.toLowerCase()} recorded`;
        sub.append(el('div', other ? `${other.toLowerCase()}: ${plain}` : `${what}: ${OUTCOME[x.outcome][0].toLowerCase()}`));
      }
      if (r.note && !(other && r.outcome === 'not-checked')) sub.append(el('div', r.note));
      for (const o of r.observations ?? []) sub.append(obsChip(o));
      if (r.loops.length) sub.append(el('div', loopNote(r.loops), 'loop'));
      ul.append(row(r, [line], sub));
    }
    return [ul];
  }

  function traceRows() {
    return GROUPS.map(([g, title, open]) => {
      const rows = data.rows.filter((r) => r.group === g);
      if (!rows.length) return '';
      const box = el('details', null, 'group');
      box.open = open;
      const sum = el('summary', title);
      sum.append(' ', el('span', String(rows.length), 'count'));
      box.append(sum);
      const ul = el('ul', null, 'rows');
      for (const r of rows) {
        const line = el('div', null, 'line');
        line.append(el('b', r.words), meta(r, r.otherPaths ? ` · ${plural(r.otherPaths, 'other path')}` : ''));
        const chips = el('div', null, 'chips');
        if (r.ai) chips.append(el('span', 'uses an AI-added link', 'ai-added'), ' ');
        if (r.support) chips.append(chip([`${r.support} of your results lie${r.support === 1 ? 's' : ''} on this path`, 'ok']), ' ');
        // Shown beside the count, never added to it.
        for (const a of r.alsoFits ?? []) { const c = chip([`also fits this cause: ${a.of} ${shown(a.value) ?? a.valueText ?? ''}${a.unit ? ' ' + a.unit : ''} ${statusWord(a.status)}`, 'neutral']); c.title = a.text; chips.append(c, ' '); }
        if (r.counter) chips.append(chip([`${r.counter} of your results point${r.counter === 1 ? 's' : ''} the other way`, 'bad']), ' ');
        if (r.inRange) chips.append(chip([`${r.inRange} in range`, 'neutral']), ' ');
        for (const c of r.context) chips.append(chip([c, 'none']), ' ');
        for (const o of r.observations ?? []) chips.append(obsChip(o), ' ');
        const sub = el('div', r.best.text, 'sub');
        if (r.best.loops.length) sub.append(el('div', loopNote(r.best.loops), 'loop'));
        ul.append(row(r, chips.childNodes.length ? [line, chips] : [line], sub));
      }
      box.append(ul);
      return box;
    });
  }

  // ---------- the picked row: chain, steps with how, 3D ----------
  function pathOf(r, k) { return data.mode === 'whatif' ? r.paths[k] : r.best; }
  function chainNodes(r, path) {
    const st = path.steps;
    // A possible cause: "if present", "if taken", "low".
    const first = data.mode === 'whatif' ? stateWord(st[0].from.type, current.dir === 'high' ? 1 : -1)
      : ['Medication', 'Condition', 'Symptom'].includes(r.type) ? `if ${stateWord(r.type, 1)}` : stateWord(r.type, r.need === 'up' ? 1 : -1);
    const nodes = [{ ...st[0].from, note: first }, ...st.map((t) => ({ ...t.to, note: t.effect === 'up' ? '↑' : '↓' }))];
    if (data.mode === 'traceback') {
      path.nodes.forEach((n, i) => { const v = n.records.find((x) => x.kind === 'Result'); if (v) nodes[i].note = `${nodes[i].note} · your ${v.of.toLowerCase() === n.name.toLowerCase() ? '' : `${v.of} `}${shown(v.value) ?? v.valueText} ${v.unit ?? ''}`.trimEnd(); });
    }
    return nodes;
  }
  const verdictLine = (x) => el('div', `${x.text}: ${VERDICT[x.verdict][0]}`, `verdict ${VERDICT[x.verdict][1]}`);

  function draw() {
    const { r, k, wholeBody } = picked;
    const path = pathOf(r, k);
    drawChain(chain, chainNodes(r, path), path.steps.map((t) => t.sign), (id) => { select(id, 'explore'); showTab('graph'); }, path.steps.map((t) => !!t.ai));
    const parts = [];
    if (data.mode === 'traceback' && path.nodes[0].records.length) {
      const first = el('div');
      first.append(el('b', `${path.steps[0].from.name}: `), ...path.nodes[0].records.map(verdictLine));
      parts.push(first);
    }
    const ol = el('ol');
    path.steps.forEach((t, i) => {
      const li = el('li');
      li.append(el('b', `${t.from.name} ${t.sign} ${t.to.name}`, t.sign), `: ${t.how ?? ''}`);
      if (t.ai) li.append(' ', el('span', 'AI-added link', 'ai-added'));
      if (t.loop) li.append(el('div', loopNote([t.loop]), 'loop'));
      if (data.mode === 'traceback') for (const x of path.nodes[i + 1]?.records ?? []) li.append(verdictLine(x));
      ol.append(li);
    });
    parts.push(ol);
    if (wholeBody?.length) parts.push(el('p', `Whole-body, not highlighted in 3D: ${wholeBody.join(', ')}.`, 'muted small'));
    if (data.mode === 'whatif' && r.paths.length > 1) {
      const other = el('div', null, 'toolbar');
      r.paths.forEach((p, j) => { const b = button(`Path ${j + 1}: ${EXPECTED[p.dir]}, ${plural(p.hops, 'step')}`, () => pick(r, j, list.querySelector('.row[aria-current]'))); if (j === k) b.setAttribute('aria-pressed', 'true'); other.append(b); });
      if (r.pathCount > r.paths.length) other.append(el('span', `${r.pathCount - r.paths.length} longer path${r.pathCount - r.paths.length === 1 ? '' : 's'} not shown`, 'muted small'));
      parts.push(other);
    }
    steps.replaceChildren(...parts);
  }

  // Picking a row: draw its path, then highlight in 3D only the nodes with a specific place (hubs such as haemoglobin
  // are shown by hundreds of parts and would light up the whole body).
  async function pick(r, k, li) {
    // The open row again: close it (and clear its path in 3D).
    if (picked?.r === r && picked.k === k) { clearPath(); showPath([]); return; }
    clearPath();
    picked = { r, k, wholeBody: [] };
    li?.setAttribute('aria-current', 'true');
    li?.setAttribute('aria-expanded', 'true');
    li?.append(detail);
    draw();
    const mine = ++pickRequest;
    const nodes = chainNodes(r, pathOf(r, k));
    try {
      const sets = await Promise.all(nodes.map((n) => getJson(`/api/meshes?id=${encodeURIComponent(n.id)}`)));
      if (mine !== pickRequest || picked?.r !== r) return;
      const wide = nodes.filter((n, i) => sets[i].meshes.length > WHOLE_BODY).map((n) => n.name);
      showPath(sets.filter((x) => x.meshes.length <= WHOLE_BODY).flatMap((x) => x.meshes));
      if (wide.length) { picked.wholeBody = wide; draw(); }
    } catch (err) { console.warn(err.message); }
  }

  // Redraw the chain when the pane changes size (it is drawn at the pane's pixel width).
  let width = 0;
  new ResizeObserver(() => {
    if (!picked || !chain.clientWidth || chain.clientWidth === width) return;
    width = chain.clientWidth;
    draw();
  }).observe(chain);
}
