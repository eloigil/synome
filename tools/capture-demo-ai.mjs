// Captures real AI output for the demo stores, on a scratch build of a demo store, and saves it to demo/ai/<id>.json,
// where tools/build-demo.mjs replays it through the app's own validating functions. Run by the maintainer only (each
// run is a live Claude API call); needs ANTHROPIC_API_KEY (.env). Nobody needs to run it to use the demo.
//   node tools/capture-demo-ai.mjs growth                  the male "Expand coeliac disease" run (with web search)
//   node tools/capture-demo-ai.mjs hypothesis male|female  the chat's saved hypothesis, for the patient's question
//   node tools/capture-demo-ai.mjs observation             the chat's AI observation of the female's first X-ray
// The chat runs exactly as in the app (createChat, the same tools); the person's consent to send the X-ray image is
// given here as the app's "Send this image" button gives it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { anthropicClient, createChat, MODEL } from '../chat.js';
import { createGrower, returnedSources } from '../grow.js';
import { consoleQuery } from '../store.js';
import { giveConsent } from '../records.js';
import { demoId } from '../demo/patients.js';
import { buildDemo, DEMO_DIR } from './build-demo.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch {}
const real = anthropicClient();
if (!real) { console.error('No ANTHROPIC_API_KEY.'); process.exit(1); }
const [what, who = what === 'observation' ? 'female' : 'male'] = process.argv.slice(2);
const QUESTIONS = {
  male: 'What could explain my fatigue in early 2026? Please save the main idea as a hypothesis I can discuss with my doctor.',
  female: 'Using my X-ray reports and bone markers, save a short hypothesis about how my wrist is healing that I can discuss with my doctor.',
  observation: 'Please look at my wrist X-ray from 12 September 2026 and describe what you see.',
};
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const file = path.join(DEMO_DIR, 'ai', `${who}.json`);
const fixtures = JSON.parse(fs.readFileSync(file, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synome-capture-'));
try {
  const { conn, store } = buildDemo(who, path.join(tmp, who), { fixtures: null });
  if (what === 'growth') {
    const request = { mode: 'expand', id: 'condition:coeliac-disease', interest: 'blood tests for it and what it does to iron, vitamin B12 and vitamin D', webSearch: true };
    const messages = [];
    // The real client, recording every final message the grower receives.
    const client = { messages: { stream: (...args) => { const s = real.messages.stream(...args); return { finalMessage: async () => { const m = await s.finalMessage(); messages.push(m); return m; } }; } } };
    const result = await createGrower({ client, deps: { conn: () => conn } }).grow(request);
    const blocks = messages.flatMap((m) => m.content);
    const call = blocks.filter((b) => b.type === 'tool_use' && b.name === 'propose_knowledge').at(-1);
    fixtures.growth = [{ request, model: messages.at(-1).model, capturedAt: now(), proposal: call.input, sources: [...returnedSources(blocks)] }];
    console.log(`Captured: ${result.nodes.length} nodes, ${result.links.length} links, ${result.ranges.length} ranges, ${result.usage.searches} searches.`);
  } else if (what === 'hypothesis' || what === 'observation') {
    if (what === 'observation') giveConsent(conn, demoId('doc', who, 'f04'), true);
    const chat = createChat({ client: real, deps: { conn: () => conn, runCypher: (q) => consoleQuery(conn.db ?? conn, q), analyse: (fn) => fn(conn), storePath: store, grow: null } });
    chat.acknowledge();
    const events = [];
    const question = QUESTIONS[what === 'observation' ? 'observation' : who];
    await chat.send({ text: question, asOf: '2026-12-04' }, (e) => events.push(e));
    const failed = events.find((e) => e.type === 'error');
    if (failed) throw new Error(failed.message);
    if (what === 'hypothesis') {
      const h = events.find((e) => e.type === 'hypothesis')?.hypothesis;
      if (!h) throw new Error('The chat saved no hypothesis: nothing written.');
      fixtures.hypotheses = [{ question, model: MODEL, capturedAt: now(), asOf: h.asOf, title: h.title, text: h.text, about: h.about.map((a) => ({ key: a.key, name: a.name })) }];
    } else {
      const o = events.find((e) => e.type === 'observation')?.observation;
      if (!o) throw new Error('The chat saved no observation: nothing written.');
      fixtures.observations = [{ question, document: 'f04', model: o.model, capturedAt: now(), text: o.text }];
    }
    console.log(`Captured the ${what} for ${who}.`);
  } else throw new Error('Say what to capture: growth, hypothesis male|female, or observation.');
  fs.writeFileSync(file, JSON.stringify(fixtures, null, 2) + '\n');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
