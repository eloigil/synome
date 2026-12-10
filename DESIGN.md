# Synome: settled design

This file is the source of truth for what to build. It records decisions the project owner made in a design interview on 2026-12-01/02. Do not re-open a decision here without asking the owner.

## 1. Hackathon constraints (Relate by Neo4j, relate.devpost.com)

- **Deadline:** Friday 2026-12-11 18:00 PST (2026-12-12 03:00 CET). Project must be new (started on or after 2026-11-11).
- **Must use Relate** (relatedb.ai), an embedded Cypher graph database, in a meaningful way.
- **Submission:** public GitHub repo with topic `relate` (recommended also `relate-neo4j-hackathon`); README following their template; a persistent Relate store committed in the repo; demo video up to 2 minutes; a statement of Relate capabilities, third-party tools and AI tools used.
- **API keys:** judges supply their own. README must name provider and model and where the key goes. Never commit a key.
- **Judging (100):** Relate and connected context 30 (includes how easily judges can run and explore it); functionality and completeness 25; usefulness 20; documentation and reproducibility 15; creativity 10.
- **README template sections:** Project name + one-line pitch; Use case; How it uses Relate (mode: single file, why, what the graph models); Setup and run; Where the data lives.
- Third-party data is allowed with licence compliance. AI-assisted development must be disclosed.

## 2. What Synome is

A local web app that holds a graph of the human body (anatomy down to molecules) and links a person's own health data to it, so they can track their body over time, see how an abnormal value affects other parts, and test hypotheses.

- Starts with `npm install` and `npm start`, opens in the browser. No accounts, no cloud.
- MIT licence for code. 3D model data keeps its own CC BY 4.0 attribution.
- Interface in English.
- Files and graph stay on the machine. Document reading, chat and web search send content to Anthropic's API; the app and README show a clear notice of this.
- The app must state that the biology is AI-drafted and unverified, and that nothing is medical advice.

## 3. Relate usage (verified on this machine, macOS, Node 22, `@relate/relate` 1.5.0)

- One graph in a single `.rl` file. `Database.open(path).connect()`, `conn.query(cypher, params)` is synchronous and returns `{rows, columns, stats}`; `queryAsync` exists. `begin/commit/rollback` for transactions. Open read-only with `{ readOnly: true }`. Errors are `RelateError` with `gqlStatus`, `code`, `retryable`.
- One writer process per store. A `.rl` file cannot be opened by another process while the app holds it, so the app ships a built-in query console for judges.
- Verified working: quantified path patterns (`-[:REL]->{1,4}`), `reduce` over `relationships(p)`, `date()`, `UNWIND $rows` batch writes, `CREATE INDEX`, `CREATE VECTOR INDEX`, `CREATE FULLTEXT INDEX`, `db.schema.nodeTypeProperties()`, `EXPLAIN` (returns notifications for unknown labels/types; use it to check AI-written Cypher before running).
- Not supported: APOC, GDS, `CREATE DATABASE`, colon commands. Docs index: https://relatedb.ai/docs/llms.txt (every page is markdown at URL + `.md`). Differences from Neo4j: https://relatedb.ai/docs/reference/cypher/differences-from-neo4j.md
- Benchmark (random graph, single file): 10,000 nodes / 60,000 links builds in 1.0 s, 3-hop forward traversal 1 ms, 3-hop backward 126 ms, file 8 MB. 50,000 / 300,000: 5 s build, 2 ms forward, 1.2 s backward, 41 MB, reopen 1.1 s, 209 MB RAM. Performance is not a constraint at the expected 4,000 to 5,000 nodes.

## 4. The graph

- **Built at first run**, after the user picks sex and birth date. Not shipped as a prebuilt default. A later profile change asks the user whether to keep their records or reset, then rebuilds body knowledge and normal ranges.
- **Anatomy layer** comes from the 3D model's own part list and hierarchy (a real source), keyed by the model's anatomy ids (FMA for BodyParts3D). Every fixed structure in the model is a node linked to its mesh.
- **On top (AI-drafted seed):** body systems, physiology, about 150 common lab markers with normal ranges by sex and age, common conditions, symptoms, medications.
- **Molecules** (hormones, enzymes, proteins, vitamins, minerals) are included at the start only where they are measured by a lab test, targeted by a medication, or act as a signal between organs. More are added on demand.
- **Genes** are a node type but are not in the starting graph; they appear only on demand (expanding a protein/enzyme, or a document mentioning one).
- **Links carry direction** where meaningful (raises / lowers), because "what if" and trace-back depend on signed paths.
- **Growth, no cap,** on three triggers: a document mentions something missing; the user presses "expand" on a node; the user asks the chat about something not in the graph.
- **AI-added knowledge** is saved immediately, labelled as AI-added with the reason it was added, and has a remove button. Web search is on by default for these additions, with a per-query off switch.
- Expected size 4,000 to 5,000 nodes at start.

## 5. Personal data

- **Inputs:** blood tests (PDF or photo), medication lists, doctor's notes, in any language. X-rays are stored as the image plus the radiologist's written report. Storing involves no AI diagnosis.
- **Extraction:** facts are stored in English; the original file and wording are kept alongside. Original files stay on disk; the graph stores the path and extracted facts.
- **Confirmation table:** every extracted value is shown for the user to confirm or correct before anything is saved. Outlier values are marked in red.
- **Typed entry:** a sentence in chat ("started omeprazole 20 mg on March 3") goes through the same confirmation table.
- **Normal ranges:** the range printed on the lab report wins for that result. Fallback is the graph's range for the user's sex and age. If neither exists, the app offers to run a web lookup agent to find the range.
- **Time:** every personal item is dated. A result has one date; medications, symptoms and conditions have a start and optional end. A time slider shows the body and graph as of any date.
- **X-ray images in chat:** the AI may describe what it sees, labelled "AI observation, not a diagnosis". The observation is saved to the graph as its own kind of node linked to the image and body part, and is left out of "what if" comparisons and symptom ranking unless the user switches it on. Findings proper come only from the radiologist's report.

## 6. Features

- **Layout:** three linked panes, 3D body left, graph middle, chat right. Selecting something in one focuses the other two. Timelines and dashboards on a second tab. (Owner may change the layout later; keep panes loosely coupled.)
- **Graph view** shows the neighbourhood of the selection, not the whole graph.
- **What if:** pick any node, set it high or low, see expected downstream changes with direction, each checked against the user's real results (matches / contradicts / no data).
- **Symptom trace-back:** from a symptom, trace backwards to everything that could cause it. Rank causes by how many of the user's own abnormal results lie on the path. Word it as "possible explanations to discuss with a doctor".
- **Dashboards:** each marker gets an automatic timeline with its normal range shaded. The chat can build extra charts on request, which the user can pin.
- **Chat permissions:** reads everything; may add knowledge, pinned charts and saved hypotheses; never edits or deletes the user's recorded values.
- **Query console** built into the app for inspecting the store with Cypher.

## 7. AI

- Claude API via the official `@anthropic-ai/sdk`. Default model `claude-opus-5-5`, adaptive thinking, streaming for long outputs. Key comes from `ANTHROPIC_API_KEY` in a local `.env` (gitignored); the owner enters it himself. No key is set on this machine yet.
- Everything that does not need the AI (graph, 3D body, timelines, what-if, trace-back, console, demo data) must work without a key.
- AI-written Cypher is checked with `EXPLAIN` on a read-only connection before it runs.

## 8. 3D bodies

- **Male:** BodyParts3D release 4.0, CC BY 4.0, 2,234 named parts with FMA ids. Use the web-ready copy in https://github.com/ashemag/human-atlas (code MIT, data CC BY 4.0): `public/models/atlas.json` (per part: id, English name, FMA concept id, system, byte offsets, bounds, plus a 3,432-concept hierarchy) and 15 `.bin` chunks (about 60 MB raw: float32 positions, int16 normals, uint32 indices) that load straight into three.js `BufferGeometry`. Source OBJs are millimetres, Z-up. **These facts come from reading the repo, not from loading the data: verify on first load.**
- **Female:** no open female model matches the male one. Decision: combine. Use real female skin, pelvis, reproductive organs, breasts and internal organs from the HuBMAP HRA "united female" atlas v1.10, CC BY 4.0, 374 MB: https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb with its crosswalk CSV (about 874 named nodes mapped to UBERON/FMA ids): https://raw.githubusercontent.com/hubmapconsortium/hra-kg/main/digital-objects/ref-organ/united-female/v1.10/raw/crosswalk.csv . Single organs are also available under `https://cdn.humanatlas.io/digital-objects/ref-organ/` (uterus, ovaries, fallopian tubes, mammary glands, skin, pelvis). Fill in the missing skeleton, muscles and nerves from the male model, scaled to fit, hide male-specific organs, and mark filled-in parts in the app as "shared model".
- **Female fit is the main technical risk:** the two models use different coordinate frames and heights (female box 962 x 1658 x 327 mm, male 1824 mm tall; GLB vertex units unconfirmed). Test this early. The female option must work: the owner develops mainly on the male body, but judges may pick female.
- The owner has approved downloading the human-atlas data and the HuBMAP female atlas. Blender 5.2.3 is installed at `/Applications/Blender.app` for headless conversion and decimation if needed. Keep committed model assets small enough for GitHub (100 MB per file limit).

## 9. Demo data and privacy

- The public repo ships **synthetic** patients only: a male digestive case (poor gut absorption, low iron, B12 and vitamin D, anemia and fatigue, plus omeprazole lowering B12 absorption) and a female trauma case (to be designed; should exercise bones, muscles, an X-ray with a report).
- The owner's real data lives in a separate private store that is gitignored and never committed.
- Since the graph is built at first run, the committed store for judges is a demo store produced by a reproducible script.

## 10. Known limits to be honest about in the README

- Biology is AI-drafted and unverified.
- The female body is the male model fitted to a female shape; only the sex-specific parts are her own.
- Document content leaves the machine when the AI features are used.
