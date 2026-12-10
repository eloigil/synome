// Chat pane (right): asks Claude about the graph and the user's records, streamed. Sends the current selection and
// as-of date with each message; can select nodes, pin charts, save hypotheses and open the confirmation table with rows
// read from a typed sentence. Assistant and user text is only ever set with textContent (see chatformat.js).
import { selection, select } from './selection.js';
import { asOf, recordsChanged } from './time.js';
import { openConfirm } from './confirm.js';
import { el, getJson, postJson, ask, flash, apiFetch } from './util.js';
import { lineReader, formatText } from './chatformat.js';
import { markerChart, responsive, timeDomain } from './charts.js';
import { dayNum, AI_OBS_LABEL } from './shared.js';
import { badge, showRun, knowledgeChanged, iconButton } from './grow.js';

const STARTERS = ['What do my latest results say?', 'What could explain my fatigue?', 'Chart my ferritin and haemoglobin', 'I started omeprazole 20 mg on 3 March'];
const BUBBLE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M12 4C7.6 4 4 7 4 10.8c0 2 1 3.8 2.6 5L6 20l3.8-2c.7.2 1.4.3 2.2.3 4.4 0 8-3 8-6.8S16.4 4 12 4z"/><circle cx="9" cy="11" r=".6"/><circle cx="12" cy="11" r=".6"/><circle cx="15" cy="11" r=".6"/></svg>';
const ARROW_UP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
const STOP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const GO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const NOTICE = 'Your messages, and the parts of your graph and records the assistant reads to answer, are sent to Anthropic\'s API (Claude). The assistant can add missing knowledge to the graph (labelled AI-added), and with the web search switch on it runs web searches through Anthropic. Chats are not saved to your graph: New chat or restarting Synome clears them.';

export function setupChat(pane, { showTab, openConsole }) {
  let info = null, busy = false, keyless = false, pendingOutcome = null, open = false; // floating launcher, collapsed by default
  const button = (text, action, cls = 'chip') => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; };

  const toggle = button('', () => setOpen(!open), 'launcher');
  const fresh = iconButton('new', 'New chat', () => newChat());
  const head = el('div', null, 'chat-head');
  head.append(toggle, el('h2', 'Chat'), fresh);
  // What leaves the machine: one line, the whole notice a click away.
  const notice = el('details', null, 'chat-notice');
  notice.append(el('summary', 'Sent to Anthropic\'s API (Claude) · not saved'), el('p', NOTICE));
  const log = el('div', null, 'chat-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'polite');
  log.setAttribute('aria-label', 'Conversation');
  const context = el('p', null, 'chat-context');
  context.title = 'Sent with each message';
  const input = el('textarea');
  Object.assign(input, { rows: 2, maxLength: 4000, placeholder: 'Ask about your results, or type a fact ("my ferritin was 12 µg/L last Tuesday")' });
  input.setAttribute('aria-label', 'Message to the chat (Enter sends, Shift+Enter for a new line)');
  input.disabled = true; // until /api/ai has answered
  const roundBtn = (svgMarkup, label, action, cls) => { const b = button('', action, `round ${cls}`); b.innerHTML = svgMarkup; b.setAttribute('aria-label', label); b.title = label; return b; };
  const sendBtn = roundBtn(ARROW_UP, 'Send (Enter)', () => submit(), 'send');
  const stopBtn = roundBtn(STOP, 'Stop', () => postJson('/api/chat/stop', {}).catch(() => {}), 'stop');
  stopBtn.hidden = true;
  const ackBox = el('div', null, 'chat-ack');
  ackBox.hidden = true;
  const foot = el('div', null, 'chat-foot');
  const buttons = el('div', null, 'toolbar');
  // Web search when the chat adds knowledge (add_knowledge): on by default; off here means off whatever the chat asks.
  const web = el('input'); web.type = 'checkbox'; web.checked = true;
  const webLabel = el('label', null, 'web');
  webLabel.append(web, ' Web search for new knowledge');
  webLabel.title = 'The chat may add missing knowledge to the graph (labelled AI-added). Untick to have it drafted without searching the web.';
  buttons.append(webLabel, stopBtn, sendBtn);
  // The composer: what is sent along, the box, then the web search switch and the send button in one field.
  const composer = el('div', null, 'composer');
  composer.append(context, input, buttons);
  composer.addEventListener('click', (e) => { if (e.target === composer) input.focus(); });
  foot.append(ackBox, composer);
  const body = el('div', null, 'chat-body');
  body.append(notice, log, foot);
  pane.append(head, body);
  pane.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { setOpen(false); toggle.focus(); } });

  function setOpen(v) {
    open = v; // remembered for this page session only
    pane.classList.toggle('collapsed', !open);
    pane.classList.toggle('was-open', !open);
    body.hidden = !open;
    fresh.hidden = !open || keyless;
    toggle.innerHTML = (open ? '' : `${BUBBLE}<span>Ask Synome</span>`) + CHEVRON; // static markup, no user text
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Collapse the chat' : 'Open the chat');
    if (open && !input.disabled) input.focus();
  }
  setOpen(open);

  // ---------- context line ----------
  let selectedName = null, nameRequest = 0;
  const showContext = () => { context.textContent = `As of ${asOf.date} · ${selectedName ? `selected: ${selectedName}` : 'nothing selected'}`; };
  selection.addEventListener('change', async ({ detail }) => {
    const mine = ++nameRequest;
    selectedName = null;
    showContext();
    if (!detail.id) return;
    try { const n = await getJson(`/api/node?id=${encodeURIComponent(detail.id)}`); if (mine === nameRequest) { selectedName = n.node.properties.name ?? null; showContext(); } } catch {}
  });
  asOf.addEventListener('change', showContext);
  showContext();

  // ---------- messages ----------
  function starters() {
    const box = el('div', null, 'chat-starters'), ul = el('ul');
    for (const s of STARTERS) {
      const b = button(s, () => { input.value = s; submit(); }, 'starter'), li = el('li');
      b.insertAdjacentHTML('beforeend', GO);
      li.append(b);
      ul.append(li);
    }
    box.append(el('p', 'Try asking', 'label'), ul, el('p', 'Answers come from your graph and records. The biology in the graph is AI-drafted and unverified, and nothing here is medical advice.', 'disclaimer'));
    return box;
  }
  const scroll = () => { log.scrollTop = log.scrollHeight; };

  // Blocks from formatText as DOM: text nodes, <b>, and buttons for known node references.
  function renderBlocks(box, blocks) {
    const inlineDom = (parts) => parts.map((p) => {
      if (p.ref) {
        const b = button(p.label, () => { select(p.ref, 'chat'); showTab('graph'); }, 'link ref'); b.title = 'Show in the body and graph';
        if (!p.ai) return b;
        const w = el('span'); w.append(b, ' ', badge()); return w; // knowledge added by AI says so wherever it is named
      }
      return p.bold != null ? el('b', p.bold) : document.createTextNode(p.text);
    });
    box.replaceChildren(...blocks.map((b) => {
      if (b.p) { const e = el('p'); e.append(...inlineDom(b.p)); return e; }
      if (b.h) { const e = el('h4'); e.append(...inlineDom(b.h)); return e; }
      const list = el(b.ol ? 'ol' : 'ul');
      for (const item of b.ol ?? b.ul) { const li = el('li'); li.append(...inlineDom(item)); list.append(li); }
      return list;
    }));
  }

  // An inline chart: the pinned chart's series from the dashboard, one panel per marker.
  async function chartCard(box, chart) {
    const card = el('div', null, 'chat-chart');
    const note = el('p', 'Pinned to Dashboards. ', 'small muted');
    note.append(button('Unpin', async (e) => {
      e.target.disabled = true;
      try { await getJson(`/api/charts/${encodeURIComponent(chart.id)}`, { method: 'DELETE' }); note.textContent = 'Unpinned: removed from Dashboards.'; }
      catch (err) { note.append(el('span', ` ${err.message}`, 'err')); e.target.disabled = false; }
    }));
    card.append(el('b', chart.title), note);
    box.append(card);
    try {
      const d = await getJson('/api/dashboard');
      const c = d.charts.find((x) => x.id === chart.id);
      if (!c) return;
      const dates = c.series.flatMap((s) => [...s.points, ...s.texts].map((p) => p.date)).sort();
      if (!dates.length && !c.spec.from) { card.append(el('p', 'No results for these markers yet: the chart fills in as you add them.', 'muted small')); return; }
      const domain = timeDomain([c.spec.from ?? dates[0], c.spec.to ?? d.today]);
      if (c.spec.from) domain[0] = dayNum(c.spec.from);
      if (c.spec.to) domain[1] = dayNum(c.spec.to);
      for (const s of c.series) {
        card.append(el('div', `${s.name}${s.kind === 'line' ? ` (${s.unit})` : ''}`, 'small'));
        const cb = el('div', null, 'chart-box');
        card.append(cb);
        responsive(cb, (w) => markerChart(cb, s, { width: w, domain, asOf: asOf.date, today: d.today, height: 150, onPick: () => select(s.eid, 'chat') }));
      }
    } catch (err) { card.append(el('p', `Could not draw the chart (${err.message}).`, 'err small')); }
  }

  async function turn(message, retryOf = null) {
    if (busy) return;
    busy = true;
    input.disabled = true; sendBtn.hidden = true; stopBtn.hidden = false; fresh.disabled = true;
    log.querySelector('.chat-starters')?.remove();
    if (!retryOf) log.append(el('div', message, 'msg user'));
    const msg = retryOf ?? el('div', null, 'msg assistant');
    msg.replaceChildren();
    const status = el('p', 'Sending…', 'muted small status-line');
    const textBox = el('div', null, 'msg-text');
    const trail = el('details', null, 'trail small');
    const trailList = el('ul');
    const summary = el('summary', 'What I looked at (0)');
    trail.append(summary, trailList);
    trail.hidden = true;
    const extras = el('div');
    msg.append(status, textBox, extras, trail);
    log.append(msg);
    scroll();
    let text = '', refs = {}, frame = 0, proposal = null, ended = false, consentAsk = null;
    const draw = () => { frame = 0; renderBlocks(textBox, formatText(text, refs)); scroll(); };
    const failWith = (words, retry) => {
      const p = el('p', words, 'err');
      if (retry) p.append(' ', button('Retry', () => turn(message, msg)));
      extras.append(p);
    };
    const usageLine = (u) => `Tokens: ${u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens} in (${u.cache_read_input_tokens} from cache), ${u.output_tokens} out, ${u.requests} request${u.requests === 1 ? '' : 's'}.`;
    const showUsage = (u) => { if (!u?.requests) return; trailList.append(el('li', usageLine(u), 'muted')); if (trail.hidden) { trail.hidden = false; summary.textContent = 'Details'; } };
    const handle = (e) => {
      if (e.type === 'status') status.textContent = e.text;
      else if (e.type === 'text') { status.textContent = ''; text += e.text; frame ||= requestAnimationFrame(draw); }
      else if (e.type === 'tool') {
        trail.hidden = false;
        const li = el('li', e.summary, e.error ? 'err' : null);
        if (e.cypher) li.append(' ', button('Show Cypher', () => openConsole(e.cypher), 'link'));
        trailList.append(li);
        summary.textContent = `What I looked at (${trailList.children.length})`;
      } else if (e.type === 'chart') chartCard(extras, e.chart);
      else if (e.type === 'hypothesis') {
        const p = el('p', `Saved a hypothesis: "${e.hypothesis.title}" (Explore tab). AI-written, not a diagnosis. `, 'small muted');
        p.append(button('Open Explore', () => showTab('explore'), 'link'));
        extras.append(p);
        selection.dispatchEvent(new CustomEvent('hypotheses'));
      } else if (e.type === 'proposal') proposal = e.rows;
      else if (e.type === 'growth') {
        const r = e.run, n = r.nodes.length + r.links.length + r.ranges.length;
        const p = el('p', null, 'small muted');
        p.append(badge(), ` ${n ? `Added ${n} item${n === 1 ? '' : 's'} to the graph${r.nodes.length ? ` (${r.nodes.map((x) => x.name).join(', ')})` : ''}, ${r.webSearch ? 'with web search' : 'without web search'}. ` : 'Nothing new was added. '}`,
          button('What was added', () => showRun(r), 'link'));
        extras.append(p);
        if (n) knowledgeChanged();
      }
      else if (e.type === 'focus') select(e.id, 'chat');
      else if (e.type === 'image') {
        // The answer describes an image: label the whole answer, visibly.
        if (!msg.classList.contains('ai-observed')) { msg.classList.add('ai-observed'); msg.prepend(el('span', AI_OBS_LABEL, 'ai-badge')); }
      } else if (e.type === 'observation') {
        const card = el('div', null, 'chat-obs');
        const o = e.observation;
        const note = el('p', `Saved to your graph with ${o.documentName ?? 'the image'}${o.about?.length ? ` and the ${o.about.map((a) => a.name).join(', ')}` : ''}. The radiologist's report is the authority. `, 'small muted');
        note.append(button('Delete', async (ev) => {
          ev.target.disabled = true;
          try { await getJson(`/api/observations/${encodeURIComponent(o.id)}`, { method: 'DELETE' }); note.textContent = 'Deleted.'; recordsChanged(); }
          catch (err) { note.append(el('span', ` ${err.message}`, 'err')); ev.target.disabled = false; }
        }), ' ', button('Show', () => { select(o.eid, 'chat'); showTab('graph'); }));
        card.append(el('span', AI_OBS_LABEL, 'ai-badge'), el('p', o.text), note);
        extras.append(card);
        recordsChanged();
      } else if (e.type === 'consent') consentAsk = e.document;
      else if (e.type === 'notice') extras.append(el('p', e.message, 'warn small'));
      else if (e.type === 'done') {
        ended = true; refs = e.refs ?? {}; draw();
        pendingOutcome = null; // reported to the model with this completed message (kept for a retry otherwise)
        showUsage(e.usage);
      } else if (e.type === 'stopped') { ended = true; extras.append(el('p', e.message, 'muted small')); showUsage(e.usage); }
      else if (e.type === 'error') { ended = true; failWith(e.message, e.retry !== false); showUsage(e.usage); }
    };
    try {
      const res = await apiFetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, selection: selection.id, asOf: asOf.date, outcome: pendingOutcome, webSearch: web.checked }) });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        ended = true;
        if (b.code === 'ack') { msg.remove(); log.lastElementChild?.remove(); return askAck(message); }
        failWith(b.error ?? `The chat could not answer (${res.status}).`, res.status !== 503);
        return;
      }
      const reader = res.body.getReader(), decoder = new TextDecoder(), lines = lineReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const e of lines.push(decoder.decode(value, { stream: true }))) handle(e);
      }
      for (const e of lines.end()) handle(e);
      if (!ended) failWith('The answer ended unexpectedly.', true);
    } catch {
      failWith('Lost the connection to Synome. Is it still running?', true);
    } finally {
      status.remove();
      if (frame) { cancelAnimationFrame(frame); draw(); }
      busy = false;
      input.disabled = false; sendBtn.hidden = false; stopBtn.hidden = true; fresh.disabled = false;
      input.focus();
      scroll();
    }
    // The assistant asked to look at an image the person has not agreed to send: a visible button, never a silent send.
    if (consentAsk) {
      const d = consentAsk;
      const box = el('div', null, 'chat-ack');
      box.append(el('p', `Send the image "${d.name}" to Anthropic's API (Claude) so the chat can look at it? The linked radiologist's report text and the document's name, date and body part are sent with it. This is asked separately from reading a document for values. Its description will be an AI observation, not a diagnosis; the radiologist's report stays the authority.`),
        button('Send this image', async () => {
          try { await postJson(`/api/documents/${encodeURIComponent(d.id)}/consent`, { consent: true }); box.remove(); turn(`Yes, you may look at the image "${d.name}" (${d.id}).`); }
          catch (err) { box.append(el('p', err.message, 'err')); }
        }, ''), ' ', button('Not now', () => box.remove(), 'secondary'));
      extras.append(box);
      scroll();
    }
    if (proposal) {
      const saved = await openConfirm({ rows: proposal, title: 'Check what the chat read from your message',
        intro: 'The chat read these rows from what you typed. Check every value, unit and date. Nothing is saved until you press Save; only ticked rows are saved.' });
      pendingOutcome = saved ? 'saved' : 'cancelled';
      extras.append(el('p', saved ? `You saved ${saved.length} record${saved.length === 1 ? '' : 's'}.` : 'Not saved: you closed the table.', 'muted small'));
    }
  }

  // The first message of a session: say plainly what is sent, and send only after an explicit click.
  function askAck(message) {
    ackBox.replaceChildren(el('p', 'Before your first message: it will be sent to Anthropic\'s API, together with the parts of your graph and records that the assistant reads to answer (for example your results, medicines and notes). The assistant can also add missing knowledge to the graph (labelled AI-added, removable); with the web search switch on, it runs web searches through Anthropic for that, using only the topic\'s name. Nothing else leaves this computer.'),
      button('I understand, send it', async () => {
        try { await postJson('/api/chat/ack', {}); info.acknowledged = true; ackBox.hidden = true; turn(message); }
        catch (err) { ackBox.append(el('p', err.message, 'err')); }
      }, ''), ' ', button('Cancel', () => { ackBox.hidden = true; input.value = message; input.focus(); }, 'secondary'));
    ackBox.hidden = false;
    ackBox.querySelector('button').focus();
  }

  function submit() {
    const message = input.value.trim();
    if (!message || busy || !info) return;
    input.value = '';
    if (!info.acknowledged) return askAck(message); // the server checks too: it answers 403 until acknowledged
    turn(message);
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });

  async function newChat() {
    if (log.querySelector('.msg') && !(await ask('Start a new chat?', ['The current conversation is cleared. Pinned charts, saved hypotheses and records stay.'], 'New chat'))) return;
    try { await postJson('/api/chat/reset', {}); } catch {}
    log.replaceChildren(starters());
    input.focus();
  }

  // ---------- no key ----------
  function noKey() {
    const box = el('div', null, 'chat-nokey');
    box.append(el('h3', 'The chat needs an API key'),
      el('p', 'The chat answers questions about your body and your results from your own graph, charts them, saves hypotheses, and turns sentences like "I started omeprazole 20 mg on 3 March" into rows for you to confirm.'),
      el('p', 'To turn it on:'));
    const ol = el('ol');
    for (const s of ['Create a file named .env in the Synome project folder (next to package.json; .env.example shows the format).', 'Put one line in it: ANTHROPIC_API_KEY=your-key (a key from console.anthropic.com).', 'Restart Synome (stop it, then npm start).']) ol.append(el('li', s));
    box.append(ol, el('p', 'Everything else works without a key: the 3D body, the graph, your records, Explore, Dashboards and the query console.', 'muted'));
    body.replaceChildren(notice, box);
    keyless = true;
    fresh.hidden = true;
  }

  (async () => {
    try { info = await getJson('/api/ai'); } catch { info = { available: false }; }
    if (!info.available) return noKey();
    input.disabled = false;
    if (info.messages) log.append(el('p', 'An earlier conversation is still in the chat\'s memory on the server (not shown here). Press New chat to clear it.', 'muted small'));
    log.append(starters());
  })();
  // A suggested question (the demo intro): put in the box for the person to send; never sent by itself.
  return {
    prefill(text) {
      setOpen(true);
      if (keyless || !info?.available) return flash('The chat needs an Anthropic API key: see the chat pane for how to add one.');
      input.value = text;
      input.focus();
    },
  };
}
