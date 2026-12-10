# Synome

**A private, local graph of the human body, from organs down to molecules, linked to your own lab results, medicines, symptoms and X-ray reports, so you can see how one abnormal value connects to the rest of you.**

Built for the Relate by Neo4j hackathon. Everything runs on your machine in one Node process with one embedded Relate graph file. Two synthetic demo patients are included, so you can explore it in a minute without an API key.

> The biology in Synome is AI-drafted and unverified. Nothing in it is medical advice or a diagnosis.

## Use case

People with a long-running health problem collect years of lab reports, prescriptions and notes in several languages, and nobody connects them. Synome holds a graph of the body (3D anatomy, body systems, processes, molecules, about 140 lab markers with normal ranges by sex and age, conditions, symptoms, medicines) and attaches the person's own dated records to it.

What you can do:

- **Three linked panes:** a 3D body, the graph around what you selected, and a chat. Selecting a marker, organ, document or symptom in one focuses the other two, and the body tints the parts linked to your abnormal results.
- **What if:** set any node high or low and see the expected downstream changes along signed causal paths, each checked against your own results (matches / contradicts / in range / no data).
- **Trace back:** from a symptom or an abnormal result, list everything in the graph that could cause it, ranked by how many of your own abnormal results lie on the path. Worded as "possible explanations to discuss with a doctor".
- **Time:** every record is dated; an "as of" slider shows the body, the graph and the analyses on any past date. Dashboards draw a timeline per marker with its normal range shaded, plus pinned charts.
- **With an API key:** read a lab report (PDF or photo, any language) into a confirmation table, ask the chat about your data, and let the graph grow on demand (labelled "AI-added", removable).

| | |
|---|---|
| ![Synome's three panes on the male demo patient: 3D body with digestive organs tinted, the graph around the Vitamin B12 marker, and the chat pane showing how to add an API key](docs/screenshots/three-panes.jpg) | ![Explore tab: trace-back of fatigue for the male demo patient as of 1 March 2026, listing taking omeprazole and low iron as possible explanations with his results on each path](docs/screenshots/trace-back.jpg) |
| ![Dashboards for the male demo patient: pinned charts of ferritin, haemoglobin, vitamin B12 and mean cell volume over 2023 to 2026, with normal ranges shaded and medicines as bands](docs/screenshots/dashboards.jpg) | ![Female demo patient: a synthetic wrist X-ray selected, the right radius lit in the 3D arm, and the graph linking the image to the radiologist's report and an AI observation](docs/screenshots/xray-female.jpg) |

All four screenshots show the synthetic demo patients (note the "Demo patient · synthetic data" banner).

## How it uses Relate

**Mode: embedded.** Synome uses `@relate/relate` 1.5.0 in-process (`Database.open(file).connect()`). Each person has **one `.rl` file** (`data/synome.rl`), opened by **one writer process**, the app's server. There is no database server, no account and no network hop.

**Why an embedded graph fits:**

- Health data is private: a single local file the person owns, that never needs a server.
- The questions are about connected context: "what links my low ferritin to my tiredness?" is a multi-hop path question, and the answer must combine body knowledge with the person's dated records in one query.
- The causal links carry a sign (RAISES = +1, LOWERS = -1). A path's effect is the product of its signs, which Cypher computes with `reduce` over a quantified path pattern.

### What the graph models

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

Key properties and ids: knowledge nodes have a stable `id` `'<kind>:<slug>'` (`marker:ferritin`, `medication:omeprazole`), `name`, `aliases`, `description` and `source` (`'seed'` or `'ai'`). AI-added nodes and links carry their provenance: `source: 'ai'`, `reason`, `run`, `addedBy` (document / expand / chat / range), `addedAt`, `model` and `sources` (web URLs). Structures are keyed by `fma` (an FMA id, or a HuBMAP crosswalk id for female-only parts). Records have ids `rec:<uuid>` (also `doc:`, `chart:`, `hyp:`, `obs:`) and Cypher `date` values: `date` for a result or finding, `start` / `end` for a medicine or episode.

The male demo store holds 6,441 nodes and 9,728 relationships (3.1 MB); the female one 6,467 nodes and 9,751 relationships (3.0 MB). Counted with a read-only open of a copy of each committed store.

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
npm start            # serves http://127.0.0.1:4747 and opens it in your browser
```

On first run, choose **a demo patient** (two synthetic people, ready to explore) or **your own profile** (sex and birth date; the graph is built in a few seconds). Set `PORT=…` for another port, `SYNOME_NO_OPEN=1` to not open the browser.

Other commands:

```sh
npm run demo:male      # start directly on a copy of the male demo patient
npm run demo:female    # ... or the female one
npm test               # the test suite (node --test), no key and no network needed
npm run build:demo     # rebuild both demo stores from demo/patients.js (no key, no network)
```

**Inspecting the store:** press **Query console** in the app. It runs read-only Cypher against the live store (writes are refused, 500 rows, 5 s) and has a schema panel and ready-made examples, including the what-if and trace-back queries ("Show Cypher" in the Explore tab opens them there). An external tool cannot open the store while the app runs (one process per `.rl` file); stop Synome first if you want to open `data/synome.rl` elsewhere.

**Rebuilding the 3D assets** is not needed to run. `tools/female_reskin.py` (Blender, with `tools/female_hair.py` for her hair) builds the female body: it fits every male part into the MakeHuman skin and adds the female-only parts, which `tools/female_glb_export.py` (Blender) and `tools/build-female.mjs` first convert from the raw HuBMAP download into an intermediate build; neither download is in the repo (see `public/models/female/ATTRIBUTION.md`). `tools/male_tuck.py` (Blender) moves the male inner parts that crossed the skin under it. `tools/make-demo-docs.mjs` regenerates the demo documents (macOS only: it uses `sips`).

## AI features and the API key

- **Provider:** Anthropic, the Claude API through the official `@anthropic-ai/sdk`.
- **Model:** `claude-opus-5-5` only, with adaptive thinking. There is no fallback to another model.
- **Where the key goes:** paste it in Settings (the gear at the top right) → Claude API key; it takes effect at once. It is saved as `ANTHROPIC_API_KEY=…` in `.env` in the project folder, which you can also write by hand (see `.env.example`, then restart Synome). A key in `.env` wins over `ANTHROPIC_API_KEY` from the environment; removing the saved key in Settings falls back to the environment's. Judges use their own key; no key is committed, and `.env` is gitignored. The app only ever reports whether a key exists, where it came from and its last 4 characters.

**Works without a key:** the 3D body, graph browsing and search, typed records through the confirmation table, documents (store and view), what if, trace-back, the "as of" time slider, dashboards and pinned charts, the query console, both demo patients, profile change with backup. The chat pane then shows how to add a key.

**Needs a key:** the chat (questions about your data; it can pin charts, save hypotheses and turn a sentence like "started omeprazole 20 mg on 3 March" into rows for the confirmation table), **Read with AI** for a document, AI observations of X-ray images (in the chat), **Expand** (growing the graph on demand) and the lookup of a missing normal range.

**The chat cannot edit or delete your records.** Its only writes are pinning a chart, saving a hypothesis, adding knowledge (labelled AI-added) and saving an AI observation of an image; a fact you type in the chat only becomes a record through the confirmation table, when you press Save.

**Cost:** each chat answer, document reading and growth run shows its measured token counts in the app (input, cached input, output, web searches). Limits in the code: a chat message uses at most 8 model requests, 16,000 output tokens per request and 48,000 per message; a document reading at most 32,000 output tokens; a growth run at most 4 web searches, 12 nodes, 40 links and 6 ranges.

**Web search** is on by default when knowledge is added (Expand, the chat's add-knowledge step, range lookups), so added items carry their sources. Each query has its own off switch; with it off, the item is labelled as drafted without a web source.

## Where the data lives and what leaves the machine

- **Your own store:** `data/synome.rl`; uploaded files in `data/files/` (named by their hash, mode 600). Backups made before a profile change sit next to the store (`synome.rl.backup-….rl`, newest 3 kept). `data/` is gitignored and never committed.
- **Demo stores:** `demo/male/` and `demo/female/` (`synome.rl` + `files/`), committed, synthetic, built by `npm run build:demo` from `demo/patients.js`. The app never writes to them: it runs on a copy in `data/demo/<patient>-<n>/`.
- **Network:** the server listens on `127.0.0.1` only and answers only to `localhost` / `127.0.0.1` host names. Nothing is sent anywhere unless you use an AI feature.

What is sent to Anthropic, and when:

- **Chat:** your messages; with each one, today's date, the app's as-of date and the name and id of what you selected; and whatever the assistant reads with its tools to answer: graph nodes, your records (values, units, dates, notes, document names and text), and normal ranges chosen for your sex and age. It can also read your profile (sex and birth date) with its read-only query tool, as it can read anything in the store; nothing sends the birth date by default. Chats are not saved.
- **Read with AI** (after you consent for that document): the document's content (the file and any pasted text), your sex and your age on the document's date (not your birth date), the document's date and kind, the body part it shows with the names of nearby body parts, and the catalogue of knowledge names (markers, medicines, symptoms, conditions). No records.
- **X-ray observation** (only after you confirm "Send this image" in the chat): the image, the linked radiologist's report text, and the document's name, date and body part.
- **Growing the graph:** the topic, a fixed description of what triggered it, the interest you typed for Expand (optional), the unit as written when a test is added from a document row, the body's sex, the names and ids of related knowledge nodes and the catalogue of knowledge names; a range lookup also sends your age. Never a record, value, note or document.
- **Web searches** run through Anthropic's server-side web search tool.

There are no accounts and no encryption at rest beyond file permissions.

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
- **The female body is the male model in a female shape.** She has the same parts as the male body (2,205 BodyParts3D parts, same ids and structures), rescaled and reshaped to fit a young adult female skin; only the male-only parts are left out and 58 female-only parts (uterus, ovaries, uterine tubes, vagina, their ligaments and vessels, breast parts) are added from HuBMAP. So her skeleton, pelvis included, is a rescaled male one, her female pelvic organs are fitted among male ones and overlap them in places, and she has no urethra; `public/models/female/ATTRIBUTION.md` lists the limits. Neither body has solid lungs, a whole liver, or thyroid, parathyroid or bone-marrow meshes.
- **Document content leaves the machine** when you use the AI features (see above).
- **Normal ranges:** 108 of the 142 seeded markers have no range below age 18, so most results of a 12 to 17 year old are not judged.
- **Simplified biology:** a high ferritin is read as high iron stores, though inflammation raises it too. Each link has one direction (U-shaped effects are simplified); feedback loops are flagged, not solved.
- **Trace-back** ranks by how many of your abnormal results lie on a path. It is a list of possibilities to discuss with a doctor, not a diagnosis.
- **Units:** a value typed or read in the wrong unit is not detected automatically; units are always shown next to values.
- **Chats are not saved** (only what the chat pins or saves on purpose).
- **One store per process:** the Relate client cannot close a store, so switching to your own store or restoring a demo keeps the old one open; restoring a demo is capped at 5 times per run, then restart.
- The PDF preview depends on the browser's built-in viewer. Regenerating the demo documents needs macOS (`sips`). Rebuilt demo stores have the same content but not the same bytes.
- Tested on one platform (macOS, Apple silicon).

## Credits and licences

- **Code:** MIT, see [`LICENSE`](LICENSE).
- **Male body, and the female body's anatomy (all but her female-only parts and her skin):** BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution 4.0 International ([licence](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The web-ready files are taken unchanged from Human Atlas by ashemag, <https://github.com/ashemag/human-atlas> (data CC BY 4.0). Details and changes: [`public/models/male/ATTRIBUTION.md`](public/models/male/ATTRIBUTION.md).
- **Female-only parts (uterus, ovaries, uterine tubes, vagina, breasts):** HuBMAP Human Reference Atlas (HRA) 3D reference organ "united female", version 1.10, <https://humanatlas.io>, CC BY 4.0. Please cite Börner K, Teichmann SA, Quardokus EM, et al., *Anatomical structures, cell types and biomarkers of the Human Reference Atlas*, Nature Cell Biology 23, 1117–1128 (2021), <https://doi.org/10.1038/s41556-021-00788-6>. Her skin is the MakeHuman base mesh with its young adult female targets (MakeHuman assets, CC0 1.0, <https://github.com/makehumancommunity/makehuman>), and the male anatomy is fitted to it. Conversion, decimation, the parts left out and how the parts were fitted: [`public/models/female/ATTRIBUTION.md`](public/models/female/ATTRIBUTION.md).
- **Third-party software:** [Relate](https://relatedb.ai) (`@relate/relate` 1.5.0, Apache-2.0), [three.js](https://threejs.org) (`three`, MIT), Anthropic's [`@anthropic-ai/sdk`](https://github.com/anthropics/anthropic-sdk-typescript) (Apache-2.0), and Node.js built-ins. These three are the only runtime dependencies. Blender was used only to convert the female 3D model.

## AI-assisted development

Synome was built with AI assistance. The code, the medical knowledge seed and this documentation were written with Claude models through Claude Code, in an automated builder / validator loop, under the direction of a human who made and reviewed the design decisions. The medical knowledge seed is AI-drafted and unverified. Some demo items are real model output captured once (see [`demo/README.md`](demo/README.md)). [`DESIGN.md`](DESIGN.md) records the design decisions.

### Submission statement

- **Relate capabilities:** embedded single-file store per person (`@relate/relate` 1.5.0, one writer process); quantified path patterns with signed `reduce` products for what-if and trace-back; `UNWIND $rows` batch writes in explicit transactions with rollback; range and fulltext indexes (names, aliases, drug classes); `EXPLAIN` query-type classification to run user- and AI-written Cypher read-only; a second connection with statement timeouts and `queryAsync`; `date()` values and as-of queries; `db.schema.nodeTypeProperties()` and `SHOW INDEXES`; checkpoint + file copy backups; read-only opens in tests. Not used: vector indexes, APOC, GDS.
- **Third-party tools and data:** three.js; Anthropic's `@anthropic-ai/sdk`; BodyParts3D (© DBCLS, CC BY 4.0) via ashemag/human-atlas; HuBMAP HRA united female v1.10 (CC BY 4.0); Blender (asset conversion only); Node.js.
- **AI tools:** Claude API (`claude-opus-5-5`) inside the app for chat, document reading, X-ray observations and graph growth with web search; Claude models via Claude Code to write the code, the knowledge seed and the documentation, with human direction and review.
