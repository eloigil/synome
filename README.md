# Synome

**A private, local graph of the human body, from organs down to molecules, linked to your own lab results, medicines, symptoms and X-ray reports, so you can see how one abnormal value connects to the rest of you.**

Built for the Relate by Neo4j hackathon. Everything runs on your machine in one Node process with one embedded Relate graph file. Two synthetic demo patients are included, so you can explore it in a minute without an API key.

> The biology in Synome is AI-drafted and unverified. Nothing in it is medical advice or a diagnosis.

## Use case

**Why I built it.** I have had digestive problems for all of my adult life. Years of tests ruled out many intolerances and infections, until a biopsy found *Helicobacter pylori*. That was not the whole answer: I also have bile acid malabsorption, from one or more causes that are still not clear. With my gastroenterologist we have since found a small gallbladder problem and begun to suspect mild coeliac disease. Along the way I collected a lot of data and a lot of names, without understanding what relates to what, and no appointment is long enough to reason much beyond the latest result. Synome is the tool I wanted: all of it in one place, connected. I think it can help many people in a similar situation. (The demo patients are invented; none of my own records are in this repo.)

People with a long-running health problem collect years of lab reports, prescriptions and notes in several languages, and nobody connects them. Synome holds a graph of the body (3D anatomy, body systems, processes, molecules, about 140 lab markers with normal ranges by sex and age, conditions, symptoms, medicines) and attaches the person's own dated records to it.

The relationships that matter are the signed causal ones (`RAISES` / `LOWERS` between medicines, processes, molecules, conditions and symptoms), the ones that say what a lab marker measures and where things sit in the body, and the ones that tie each dated record to the knowledge it is about.

What you can do:

- **Body, graph and chat, linked:** a 3D body, the graph around what you selected, and a chat that opens over them. Selecting a marker, organ, document or symptom in one focuses the others, and the body tints the parts linked to your abnormal results.
- **What if:** set any node high or low and see the expected downstream changes along signed causal paths, each checked against your own results (matches / contradicts / in range / no data).
- **Trace back:** from a symptom or an abnormal result, list everything in the graph that could cause it, ranked by how many of your own abnormal results lie on the path. Worded as "possible explanations to discuss with a doctor".
- **Time:** every record is dated; an "as of" slider shows the body, the graph and the analyses on any past date. Dashboards draw a timeline per marker with its normal range shaded, plus pinned charts.
- **With an API key:** read a lab report (PDF or photo, any language) into a confirmation table, ask the chat about your data, and let the graph grow on demand (labelled "AI-added", removable).

| | |
|---|---|
| ![Synome on the male demo patient as of 23 February 2026: the 3D body on the left, the graph around the Vitamin B12 marker and its low result on the right, and the Ask Synome button that opens the chat](docs/screenshots/three-panes.jpg) | ![Explore tab: trace-back of fatigue for the male demo patient as of 1 March 2026, listing taking omeprazole and low iron as possible explanations with his results on each path](docs/screenshots/trace-back.jpg) |
| ![Dashboards for the male demo patient: pinned charts of ferritin, haemoglobin, vitamin B12 and mean cell volume over 2023 to 2026, with normal ranges shaded and medicines as bands](docs/screenshots/dashboards.jpg) | ![Female demo patient: a synthetic wrist X-ray selected, the right radius lit in the 3D arm, and the graph linking the image to the radiologist's report and an AI observation](docs/screenshots/xray-female.jpg) |

All four screenshots show the synthetic demo patients (note the "Demo patient · synthetic data" banner).

## How it uses Relate

- **Mode: single file.** Synome uses `@relate/relate` 1.5.0 in-process (`Database.open(file).connect()`). Each person's graph is **one `.rl` file**, opened by **one writer process**, the app's server. There is no database server, no account and no network hop.
- **Why this mode:**
  - Health data is private: one local file the person owns, which they can copy, back up or delete like any other file.
  - It must persist: the value is in years of dated records, so in memory would not do. One file rather than a directory keeps copies simple: a backup is a checkpoint and a file copy, and a demo patient is a copy of a committed file.
  - The questions are about connected context: "what links my low ferritin to my tiredness?" is a multi-hop path question, and the answer must combine body knowledge with the person's dated records in one query.
  - The causal links carry a sign (RAISES = +1, LOWERS = -1). A path's effect is the product of its signs, which Cypher computes with `reduce` over a quantified path pattern.
- **What the graph models:** the human body (3D anatomy, systems, processes, molecules, lab markers with normal ranges, conditions, symptoms, medicines) and one person's dated records attached to it. Labels and relationships are below.

### Labels and relationships

| Layer | Labels (male demo store counts) | Source |
|---|---|---|
| Anatomy | `Structure` 3,432, `Mesh` 2,234 | the 3D model's own part list and hierarchy (FMA ids) |
| Body knowledge | `System` 12, `Process` 36, `Molecule` 73, `Marker` 139, `Range` 176, `Condition` 89, `Symptom` 63, `Medication` 97 (`Gene` is defined but only added on demand) | AI-drafted seed in `seed/`, plus AI-added items |
| Personal | `Profile` 1, `Record` 76 (`Result` 65, `Taking` 4, `Episode` 6, `Finding` 1), `Document` 9, `Chart` 3, `Hypothesis` 1, `Observation` (female demo: 1) | the person, the document reader, the chat |

Relationships (direction → meaning):

- `(:Mesh)-[:DEPICTS]->(:Structure)`, `(:Structure)-[:WITHIN]->(:Structure)`: the 3D part shows this structure; a structure is part of / a kind of another.
- `(:System)-[:INCLUDES]->(:Structure|:Process)`, `(:Process)-[:OCCURS_IN]->(:Structure)`, `(:Molecule)-[:PRODUCED_BY]->(:Structure)`, `(:Condition|:Symptom)-[:LOCATED_IN]->(:Structure)`: where knowledge sits in the body.
- `(:Marker)-[:MEASURES]->(:Molecule|:Process)` (same direction: marker high = thing high), `(:Marker)-[:HAS_RANGE]->(:Range {sex, ageMin, ageMax, low, high, unit})`.
- `(:Medication)-[:TARGETS]->(:Molecule|:Process)`, `(:Medication)-[:TREATS]->(:Condition)`.
- `(a)-[:RAISES {how}]->(b)`, `(a)-[:LOWERS {how}]->(b)`: "when a is high / present / taken, b goes up / down". Two-node feedback loops are flagged with `loop`.
- `(:Record)-[:OF]->(:Marker|:Medication|:Symptom|:Condition|:Structure)`, `(:Record)-[:FROM]->(:Document)`, `(:Document)-[:SHOWS]->(:Structure)`, `(:Document {kind:'xray-report'})-[:DESCRIBES]->(:Document {kind:'xray-image'})`.
- `(:Chart)-[:SHOWS]->(…)`, `(:Hypothesis)-[:ABOUT]->(…)`, `(:Observation)-[:OF_IMAGE]->(:Document)`, `(:Observation)-[:ABOUT]->(:Structure)`.
- `(:Gene)-[:ENCODES]->(:Molecule)`: genes are only added on demand (Expand), never seeded.

Ids and provenance: knowledge nodes have a stable `id` `'<kind>:<slug>'` (`marker:ferritin`) and a `source` (`'seed'` or `'ai'`); AI-added nodes and links also carry `reason`, `addedBy`, `addedAt`, `model` and `sources` (web URLs). Structures are keyed by `fma`. Personal nodes have ids like `rec:<uuid>` and Cypher `date` values (`date`, or `start` / `end` for a medicine or episode).

The male demo store holds 6,441 nodes and 9,728 relationships (3.1 MB); the female one 6,467 and 9,751 (3.0 MB).

### Relate capabilities used, and where

| Capability | Where |
|---|---|
| Quantified path patterns `-[:RAISES\|LOWERS]->{1,n}` with the path's sign from `reduce(... relationships(p) ...)` | What if and trace-back (`explore.js`), the chat's examples (`chat.js`), console examples (`public/console.js`) |
| `UNWIND $rows` batch writes inside `begin` / `commit`, `rollback` on any failure | building the store (`store.js`, `knowledge.js`), saving records (`records.js`), charts (`dashboard.js`), AI-added knowledge and its removal (`grow.js`), hypotheses and observations (`chat.js`) |
| Range indexes on `id` / `fma` per label; a fulltext index over names, aliases and drug classes | `ensureIndexes` in `store.js`; search box and record pickers (`search` in `store.js`, `db.index.fulltext.queryNodes`) |
| `EXPLAIN` to classify a statement (read / write / schema) before running it; only plain reads run, inside a transaction that is always rolled back | the query console and the chat's `run_cypher` tool, i.e. user- and AI-written Cypher (`consoleQuery` in `store.js`) |
| A second connection with `setStatementTimeout` (5 s) and `queryAsync`, so the server stays responsive | console, what if and trace-back (`server.js`, `store.js`, `explore.js`) |
| `date()` values and as-of filters | every personal record; the "as of" slider, `/api/state`, what if and trace-back (`AS_OF` in `store.js`) |
| `db.schema.nodeTypeProperties()`, `SHOW INDEXES` | schema panel of the console (`schema` in `store.js`); index upgrades (`ensureIndexes`) |
| `db.checkpoint()` then a file copy | backup before a profile change (`backupStore` in `records.js`); demo build (`tools/build-demo.mjs`) |
| `Database.open(file, { readOnly: true })` in a child process | the committed demo stores are checked read-only in `test/demo.test.js` |

Three queries from the app, each run on a copy of the male demo store:

```cypher
// Everything that can raise or lower what the ferritin test measures, within 3 signed steps (chat.js)
MATCH (:Marker {id: 'marker:ferritin'})-[:MEASURES]->(t)
MATCH p = (x)-[:RAISES|LOWERS]->{1,3}(t)
WHERE all(n IN nodes(p) WHERE single(y IN nodes(p) WHERE y = n))
WITH x, length(p) AS hops, reduce(s = 1, r IN relationships(p) | s * CASE type(r) WHEN 'RAISES' THEN 1 ELSE -1 END) AS sign
RETURN labels(x)[0] AS type, x.id AS id, x.name AS cause, CASE sign WHEN 1 THEN 'raises' ELSE 'lowers' END AS effect, min(hops) AS hops
ORDER BY hops, cause LIMIT 40
```

```cypher
// One marker's results over time, with the medicines taken on each date (console example)
MATCH (r:Result)-[:OF]->(:Marker {id: 'marker:ferritin'})
OPTIONAL MATCH (t:Taking)-[:OF]->(med:Medication)
  WHERE t.start <= r.date AND (t.end IS NULL OR t.end >= r.date)
RETURN toString(r.date) AS date, r.value AS value, r.unit AS unit, r.status AS status,
       collect(med.name + coalesce(' ' + t.dose, '')) AS takingThen
ORDER BY date
```

```cypher
// Fulltext search over names and aliases (what the search box runs, simplified)
CALL db.index.fulltext.queryNodes('node_name', 'cobalamin*') YIELD node, score
RETURN labels(node)[0] AS label, node.name AS name, node.aliases AS aliases ORDER BY score DESC LIMIT 5
```

Results: the first 40 of 73 rows (69 distinct causes; the query's LIMIT); 6 ferritin results with the medicines taken then; "Vitamin B12" found by its alias "cobalamin".

**Not used:** vector indexes, APOC and GDS. Relate ships no APOC library (only two APOC-compatible procedures, which Synome does not call) and no GDS; the analyses are plain Cypher. **One writer per store:** while Synome runs, no other process can open its `.rl` file, not even read-only. That is why the app ships its own query console, and why a demo patient runs on a copy of the committed store.

## Setup and run

Requirements: **Node.js 22 or newer** and npm. Tested on **macOS 15 on Apple silicon (arm64)** with Node 22.18 only. Relate ships prebuilt native binaries per platform through npm (macOS arm64 / x64, Linux arm64 / x64, Windows x64); the other platforms are untested.

```sh
git clone <this repo> synome && cd synome
npm install
npm run demo:male    # recommended: starts on the male demo patient
npm run demo:female  # starts on the female demo patient
npm start            # clean start
```

> **Start with a demo patient.** It is the quickest way to see what Synome does: no API key, no data of your own. An intro opens with the patient's story and a short guided tour; the **Intro** button in the top bar brings it back at any time.

To use your own data instead, run `npm start` and choose **your own profile** (sex and birth date; the graph is built in a few seconds). Set `PORT=…` for another port, `SYNOME_NO_OPEN=1` to not open the browser.

Other commands:

```sh
npm test               # the test suite (node --test), no key and no network needed
npm run build:demo     # rebuild both demo stores from demo/patients.js (no key, no network)
```

**Inspecting the store:** press **Query console** in the app. It runs read-only Cypher against the live store (writes are refused, 500 rows, 5 s) and has a schema panel and ready-made examples, including the what-if and trace-back queries ("Show Cypher" in the Explore tab opens them there). An external tool cannot open the store while the app runs (one process per `.rl` file); stop Synome first if you want to open `data/synome.rl` elsewhere.

**Rebuilding the 3D assets** is not needed to run. The scripts are in `tools/` (Blender for the `.py` ones): `female_glb_export.py`, `build-female.mjs`, `female_reskin.py` and `female_hair.py` build the female body, `male_tuck.py` moves the male inner parts under the skin, `underwear.py` makes the underwear of both. They need source downloads that are not in the repo; the `ATTRIBUTION.md` next to each model says which. `tools/make-demo-docs.mjs` regenerates the demo documents (macOS only: it uses `sips`).

## Where the data lives

- **Persistent stores in this repo:** [`demo/male/synome.rl`](demo/male/synome.rl) and [`demo/female/synome.rl`](demo/female/synome.rl), each with its documents in `files/`. They are synthetic, committed, and built by `npm run build:demo` from `demo/patients.js`. To inspect one, run `npm run demo:male` and press **Query console**. The app never writes to them: it runs on a copy in `data/demo/<patient>-<n>/`.
- **Your own store:** `data/synome.rl`; uploaded files in `data/files/` (named by their hash, mode 600). Backups made before a profile change sit next to the store (`synome.rl.backup-….rl`, newest 3 kept). `data/` is gitignored and never committed.
- **Network:** the server listens on `127.0.0.1` only and answers only to `localhost` / `127.0.0.1` host names. Nothing is sent anywhere unless you use an AI feature (see below). There are no accounts and no encryption at rest beyond file permissions.

## AI features and the API key

- **Provider:** Anthropic, the Claude API through the official `@anthropic-ai/sdk`.
- **Model:** `claude-opus-5-5` only, with adaptive thinking. There is no fallback to another model.
- **Where the key goes:** paste it in Settings (the gear at the top right) → Claude API key; it takes effect at once. It is saved as `ANTHROPIC_API_KEY=…` in `.env` in the project folder (gitignored; see `.env.example` to write it by hand, then restart). A key in `.env` wins over one from the environment. Judges use their own key; none is committed, and the app only ever shows a key's last 4 characters.

**Works without a key:** everything else: the 3D body, graph and search, typed records, documents (store and view), what if, trace-back, the "as of" slider, dashboards, the query console, both demo patients.

**Needs a key:** the chat (questions about your data; it can pin charts, save hypotheses and turn a sentence like "started omeprazole 20 mg on 3 March" into rows for the confirmation table), **Read with AI** for a document, AI observations of X-ray images, **Expand with AI** (growing the graph on demand) and the lookup of a missing normal range.

**The chat cannot edit or delete your records.** Its only writes are pinning a chart, saving a hypothesis, adding knowledge (labelled AI-added) and saving an AI observation of an image; a fact you type in the chat only becomes a record through the confirmation table, when you press Save.

**Cost:** each chat answer, document reading and growth run shows its measured token counts in the app. Hard limits: 8 model requests and 48,000 output tokens per chat message; 32,000 output tokens per document reading; 4 web searches, 12 nodes, 40 links and 6 ranges per growth run.

**Web search** is on by default when knowledge is added, so added items carry their sources; each run has its own off switch.

### What is sent to Anthropic, and when

- **Chat:** your messages, today's date, the as-of date, what you selected, and whatever the assistant reads with its tools to answer: graph nodes, your records (values, dates, notes, document names and text) and normal ranges for your sex and age. Its read-only query tool can read anything in the store, your profile included. Chats are not saved.
- **Read with AI** (after you consent for that document): the document's content (the file and any pasted text), your sex and your age on the document's date (not your birth date), the document's date and kind, the body part it shows with the names of nearby body parts, and the catalogue of knowledge names (markers, medicines, symptoms, conditions). No records.
- **X-ray observation** (only after you confirm "Send this image" in the chat): the image, the linked radiologist's report text, and the document's name, date and body part.
- **Growing the graph:** the topic, a fixed description of what triggered it, the interest you typed for Expand (optional), the unit as written when a test is added from a document row, the body's sex, the names and ids of related knowledge nodes and the catalogue of knowledge names; a range lookup also sends your age. Never a record, value, note or document.
- **Web searches** run through Anthropic's server-side web search tool.

## Demo patients

Everything about them is **synthetic**: invented people, values and documents (see [`demo/README.md`](demo/README.md)).

- **Pau Serra** (male, born 1986): reflux treated with omeprazole since 2023, then three years of slowly falling iron, B12 and vitamin D, anaemia and tiredness; a positive coeliac antibody test and a biopsy in 2026, then the first improvement on supplements and a gluten-free diet.
- **Nora Castell** (female, born 1993): a trail runner with low iron from heavy periods who falls on 12 September 2026, breaking her right wrist and bruising her left thigh muscle. X-rays with reports at the injury and six weeks later; muscle and bone markers rising and settling.

Things to try (the in-app **Intro** button runs each one):

1. **Pau:** trace back his fatigue as of 1 March 2026 (up to 5 steps): each possible explanation lists his own results on its path.
2. **Pau:** what if omeprazole is taken? Each expected change is checked against his February 2026 results.
3. **Pau:** Dashboards: ferritin, B12 and vitamin D fall for three years, then recover after April 2026.
4. **Nora:** select her first X-ray: the right radius lights up in 3D, and the graph shows the radiologist's report and an AI observation of the image.
5. **Nora:** trace back her high creatine kinase two days after the fall: her recorded muscle injury and fracture come up.
6. **Either:** open the Query console and run a prepared query, such as "Low results while on a medicine" (a signed path from a medicine to a low result).

Some demo items are real model output captured once from the Claude API and replayed by the build (one growth run and one hypothesis for Pau, one X-ray observation for Nora); `demo/README.md` says exactly which and how.

## Known limits

- **The biology is AI-drafted and unverified.** The seed knowledge (links, signs, normal ranges) was written with AI assistance and not reviewed by a clinician. Nothing in Synome is medical advice.
- **The female body is the male model in a female shape:** the same 2,205 BodyParts3D parts fitted to a young adult female skin, without the male-only parts and with 58 female-only parts from HuBMAP. So her skeleton is a rescaled male one, her pelvic organs overlap their neighbours in places, and she has no urethra. Neither body has solid lungs, a whole liver, or thyroid, parathyroid or bone-marrow meshes. Details: [`public/models/female/ATTRIBUTION.md`](public/models/female/ATTRIBUTION.md).
- **Normal ranges:** 108 of the 142 seeded markers have no range below age 18, so most results of a 12 to 17 year old are not judged.
- **Simplified biology:** each link has one direction and one sign (a high ferritin is read as high iron stores, though inflammation raises it too); feedback loops are flagged, not solved.
- **Trace-back** ranks by how many of your abnormal results lie on a path. It is a list of possibilities to discuss with a doctor, not a diagnosis.
- **Units:** a value typed or read in the wrong unit is not detected automatically; units are always shown next to values.
- **One store per process:** the Relate client cannot close a store, so restoring a demo is capped at 5 times per run, then restart.
- Tested on one platform (macOS, Apple silicon). The PDF preview depends on the browser's built-in viewer. Rebuilt demo stores have the same content but not the same bytes.

## Credits and licences

- **Code:** MIT, see [`LICENSE`](LICENSE).
- **Anatomy of both bodies:** BodyParts3D, © The Database Center for Life Science, CC BY 4.0 ([licence](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html)), web-ready files taken unchanged from Human Atlas by ashemag, <https://github.com/ashemag/human-atlas>. Details: [`public/models/male/ATTRIBUTION.md`](public/models/male/ATTRIBUTION.md).
- **Female-only parts:** HuBMAP Human Reference Atlas 3D reference organ "united female" v1.10, <https://humanatlas.io>, CC BY 4.0; cite Börner K, Teichmann SA, Quardokus EM, et al., Nature Cell Biology 23, 1117–1128 (2021), <https://doi.org/10.1038/s41556-021-00788-6>. **Her skin:** MakeHuman base mesh and targets (CC0 1.0, <https://github.com/makehumancommunity/makehuman>). **Underwear of both:** from "M_Swimming_trunks_03" by Mindfront, a MakeHuman community asset (CC BY 4.0). Details and changes: [`public/models/female/ATTRIBUTION.md`](public/models/female/ATTRIBUTION.md).
- **Software:** [Relate](https://relatedb.ai) (`@relate/relate` 1.5.0, Apache-2.0), [three.js](https://threejs.org) (MIT) and Anthropic's [`@anthropic-ai/sdk`](https://github.com/anthropics/anthropic-sdk-typescript) (Apache-2.0) are the only runtime dependencies. Blender was used only to prepare the 3D models.

## AI-assisted development

Synome was built with AI assistance. The code, the medical knowledge seed and this documentation were written with Claude models through Claude Code, in an automated builder / validator loop, under the direction of a human who made and reviewed the design decisions. The medical knowledge seed is AI-drafted and unverified. Some demo items are real model output captured once (see [`demo/README.md`](demo/README.md)). [`DESIGN.md`](DESIGN.md) records the design decisions.

### Submission statement

- **Relate capabilities:** embedded single-file store per person (`@relate/relate` 1.5.0, one writer process); quantified path patterns with signed `reduce` products for what-if and trace-back; `UNWIND $rows` batch writes in explicit transactions with rollback; range and fulltext indexes (names, aliases, drug classes); `EXPLAIN` query-type classification to run user- and AI-written Cypher read-only; a second connection with statement timeouts and `queryAsync`; `date()` values and as-of queries; `db.schema.nodeTypeProperties()` and `SHOW INDEXES`; checkpoint + file copy backups; read-only opens in tests. Not used: vector indexes, APOC, GDS.
- **Third-party tools and data:** three.js; Anthropic's `@anthropic-ai/sdk`; BodyParts3D (© DBCLS, CC BY 4.0) via ashemag/human-atlas; HuBMAP HRA united female v1.10 (CC BY 4.0); MakeHuman base mesh (CC0) and Mindfront's swimming trunks (CC BY 4.0); Blender (3D model preparation only); Node.js.
- **AI tools:** Claude API (`claude-opus-5-5`) inside the app for chat, document reading, X-ray observations and graph growth with web search; Claude models via Claude Code to write the code, the knowledge seed and the documentation, with human direction and review.
