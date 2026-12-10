// Intermediate build of the HuBMAP female body (decimated HuBMAP parts plus BodyParts3D parts placed in the donor's
// body). tools/female_reskin.py reads it from raw/female-build and makes the body the app shows: the male model fitted
// to her skin, with only the female-only parts taken from here. Pass raw/female-build as the out dir.
//   node tools/build-female.mjs <dir with glb-parts.json + glb-parts.bin> <crosswalk.csv> [out dir]
// The out dir defaults to public/models/female; pass a scratch dir to check a rebuild is identical.
// Step 1 (Blender, tools/female_glb_export.py) makes the glb-parts files from the raw GLB.
// Output: atlas.json in the male atlas format, plus body-N.bin chunks holding only female geometry.
// Shared parts point at the male chunks and carry a 4x4 matrix that fits them into the female body.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const MALE = path.join(ROOT, 'public/models/male');
const [inDir, crosswalkFile, outArg] = process.argv.slice(2);
if (!inDir || !crosswalkFile) throw new Error('Usage: node tools/build-female.mjs <glb-parts dir> <crosswalk.csv> [out dir]');
const OUT = path.resolve(outArg ?? path.join(ROOT, 'public/models/female'));

// ---------- inputs ----------
const male = JSON.parse(fs.readFileSync(path.join(MALE, 'atlas.json')));
const maleChunks = male.chunks.map((c) => fs.readFileSync(path.join(MALE, path.basename(c.url))));
const view = (buf, off, n, T) => new T(buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + off + n * T.BYTES_PER_ELEMENT));
const maleByName = new Map(male.parts.map((p) => [p.name, p]));
const maleGeom = (p) => ({ v: view(maleChunks[p.chunk], p.positions, p.vertexCount * 3, Float32Array), i: view(maleChunks[p.chunk], p.indices, p.indexCount, Uint32Array) });

const glb = JSON.parse(fs.readFileSync(path.join(inDir, 'glb-parts.json')));
const glbBin = fs.readFileSync(path.join(inDir, 'glb-parts.bin'));
// The female atlas has only the ilium of each hip bone (no pubis, ischium or acetabulum); the
// complete male hip bones are fitted in instead (see HIP below), so the ilium meshes are left out.
const DROPPED_FEMALE = /^VH_F_ilium_/;
const allFem = glb.parts.map((p) => {
  if (!/^[A-Za-z0-9_]{1,100}$/.test(p.name)) throw new Error(`Unexpected node name ${JSON.stringify(p.name)}`);
  const end = p.offset + p.vertexCount * 24 + p.indexCount * 4;
  if (!(p.offset >= 0 && end <= glbBin.length && p.indexCount % 3 === 0)) throw new Error(`Bad offsets for ${p.name}`);
  const v = view(glbBin, p.offset, p.vertexCount * 3, Float32Array);
  const n = view(glbBin, p.offset + p.vertexCount * 12, p.vertexCount * 3, Float32Array);
  const i = view(glbBin, p.offset + p.vertexCount * 24, p.indexCount, Uint32Array);
  if (i.some((x) => x >= p.vertexCount) || v.some((x) => !Number.isFinite(x))) throw new Error(`Bad geometry in ${p.name}`);
  return { id: p.name, path: p.path, v, n, i };
});
if (new Set(allFem.map((p) => p.id)).size !== allFem.length) throw new Error('Duplicate female node names.');
const fem = allFem.filter((p) => !DROPPED_FEMALE.test(p.id));
const femById = new Map(allFem.map((p) => [p.id, p]));

// crosswalk.csv: node_name,OntologyID,label (no quoting in v1.10; refuse anything else).
const crossRows = fs.readFileSync(crosswalkFile, 'utf8').trim().split(/\r?\n/);
if (crossRows[0] !== 'node_name,OntologyID,label') throw new Error('Unexpected crosswalk header.');
const crosswalk = new Map();
for (const row of crossRows.slice(1)) {
  const cols = row.split(',');
  if (cols.length !== 3 || row.includes('"')) throw new Error(`Unexpected crosswalk row: ${row}`);
  const [node, id, label] = cols;
  if (!id) continue; // one grouping node (VH_F_vertebra) has no id
  if (!/^(FMA|UBERON):\d+$/.test(id)) throw new Error(`Unexpected ontology id: ${id}`);
  crosswalk.set(node, { id: id.replace('FMA:', 'FMA'), label: label.trim().toLowerCase() }); // FMA concept names are lower case
}

// ---------- female frame: same as male (metres, Y-up, +Z front, +X = body left), feet on the ground ----------
const skinF = femById.get('VH_F_skin');
let minY = Infinity;
for (let k = 1; k < skinF.v.length; k += 3) minY = Math.min(minY, skinF.v[k]);
for (const p of allFem) for (let k = 1; k < p.v.length; k += 3) p.v[k] -= minY;

function boxOf(vs) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of vs) for (let k = 0; k < v.length; k++) { const a = k % 3; if (v[k] < lo[a]) lo[a] = v[k]; if (v[k] > hi[a]) hi[a] = v[k]; }
  return { lo, hi, c: lo.map((x, a) => (x + hi[a]) / 2) };
}
// Small 3-vector helpers.
const sub = (p, q) => p.map((x, a) => x - q[a]), add = (p, q) => p.map((x, a) => x + q[a]);
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2], len = (p) => Math.sqrt(dot(p, p));
const scale = (p, s) => p.map((x) => x * s), cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
// Mean of the points (flat x,y,z array) that pass `keep`.
function centroid(v, keep = () => true) {
  const s = [0, 0, 0]; let n = 0;
  for (let k = 0; k < v.length; k += 3) if (keep(v[k], v[k + 1], v[k + 2])) { s[0] += v[k]; s[1] += v[k + 1]; s[2] += v[k + 2]; n++; }
  if (!n) throw new Error('centroid(): no points selected (a landmark region is empty; check the input model).');
  return scale(s, 1 / n);
}
const femBox = (re) => boxOf(allFem.filter((p) => re.test(p.id)).map((p) => p.v));
const maleBox = (test) => {
  const ps = male.parts.filter((p) => (typeof test === 'string' ? p.name === test : test.test(p.name)));
  if (!ps.length) throw new Error(`No male part ${test}`);
  return { lo: [0, 1, 2].map((a) => Math.min(...ps.map((p) => p.bounds[0][a]))), hi: [0, 1, 2].map((a) => Math.max(...ps.map((p) => p.bounds[1][a]))),
    get c() { return this.lo.map((x, a) => (x + this.hi[a]) / 2); } };
};

// ---------- which male parts the female body borrows ----------
// Male-only anatomy is left out; so is anything the female atlas has its own version of. Organ
// vessels and sheets (mesentery, taeniae) of organs the female atlas models itself are left out
// too: they follow the male organs' layout and would float beside hers. The male urethra runs
// through the penis, so it is male-only; the female body has no urethra (a known gap).
const MALE_ONLY = /penis|testi[sc]|scrot|prostat|deferent|epididym|seminal|^Urethra$|^Pubic hair$/i;
const FEMALE_VESSELS = /aort|vena cava|coronary|cardiac vein|coronary sinus|ventricular branch|pulmonary|renal (artery|vein)|of (left|right) renal|mesenteric|colic|sigmoid|rectal|hepatic|portal|splenic|celiac|cystic|pancrea|ileocolic|ileal branch|ophthalmic|ciliary|retinal|^Brachiocephalic artery$|common iliac vein|internal iliac vein|internal pudendal vein|median sacral vein|bronchial branch of arch/i;
const FEMALE_HAS = {
  integumentary: () => true, urinary: () => true, cardiac: () => true, lymphatic: () => true, reproductive: () => true,
  digestive: (n) => !/^(Esophagus|Stomach)$/.test(n),
  respiratory: (n) => /bronch|^Trachea$|^Epiglottis$/.test(n),
  nervous: (n) => (!/nerve|ganglion|Tentorium/.test(n)) || /optic/i.test(n), // the female atlas has a full (Allen) brain, but no tentorium
  sensory: (n) => /eyeball|choroid|corona ciliaris|cornea|iris|lens|retina|sclera|vitreous/i.test(n),
  arterial: (n) => FEMALE_VESSELS.test(n), venous: (n) => FEMALE_VESSELS.test(n),
  skeletal: (n) => /tooth|^Gingiva of lower jaw$|vertebra|^Atlas$|^Axis$|Intervertebral disk|^Sacrum$|^Coccyx$|sternum|^Manubrium$|femur$|tibia$|fibula$|patella$|^Cricoid cartilage$|^Thyroid cartilage$|arytenoid cartilage|corniculate cartilage/.test(n),
  muscular: (n) => /rectus femoris|^(Left|Right) (inferior|superior|lateral|medial) (rectus|oblique)$/.test(n),
  connective: () => false, endocrine: (n) => /Pineal/.test(n),
};
// Candidates only: a candidate whose concept the female atlas also depicts is dropped later (see concepts).
const candidateShared = male.parts.filter((p) => !MALE_ONLY.test(p.name) && !FEMALE_HAS[p.system](p.name));

// ---------- fit: map male coordinates into the female body ----------
// Heights come from bones present in both models (ankle, knee, hip, T12, T1, C1). Widths and depths
// come from cross-sections of the two skins at matching heights: the torso as one column, each
// leg as its own column. The head uses eyes, teeth and head skin. Each arm is three rigid
// segments (upper arm, forearm, hand), because her arms are held further from the body and her
// hands are turned differently. The hip bones get their own landmark map (HIP). Every other shared
// part gets the affine map that best matches this warp over its own vertices.
const skinM = maleGeom(maleByName.get('Skin'));
const skinFG = { v: skinF.v, i: skinF.i };

// Points where a mesh crosses the plane Y=y, grouped into x-intervals (gap > 2 cm splits).
function slice({ v, i }, y) {
  const pts = [];
  for (let t = 0; t < i.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = i[t + e] * 3, b = i[t + (e + 1) % 3] * 3, ya = v[a + 1], yb = v[b + 1];
    if ((ya - y) * (yb - y) < 0) { const s = (y - ya) / (yb - ya); pts.push([v[a] + s * (v[b] - v[a]), v[a + 2] + s * (v[b + 2] - v[a + 2])]); }
  }
  pts.sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [x, z] of pts) {
    const l = out[out.length - 1];
    if (l && x - l.x1 < 0.02) { l.x1 = x; l.pts.push([x, z]); } else out.push({ x0: x, x1: x, pts: [[x, z]] });
  }
  for (const s of out) { s.c = (s.x0 + s.x1) / 2; s.w = s.x1 - s.x0; s.z0 = Math.min(...s.pts.map((p) => p[1])); s.z1 = Math.max(...s.pts.map((p) => p[1])); }
  return out;
}

const avg = (a, b) => (a + b) / 2;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const fb = (re) => femBox(re), mbx = (n) => maleBox(n);
// Height landmarks, male y -> female y.
const Y_PAIRS = [
  [0, 0],
  [avg(mbx('Left tibia').lo[1], mbx('Right tibia').lo[1]), avg(fb(/^VH_F_tibia_L$/).lo[1], fb(/^VH_F_tibia_R$/).lo[1])],
  [avg(mbx('Left femur').lo[1], mbx('Right femur').lo[1]), avg(fb(/^VH_F_femur_L$/).lo[1], fb(/^VH_F_femur_R$/).lo[1])],
  [avg(mbx('Left femur').hi[1], mbx('Right femur').hi[1]), avg(fb(/^VH_F_femur_L$/).hi[1], fb(/^VH_F_femur_R$/).hi[1])],
  [mbx('Twelfth thoracic vertebra').c[1], fb(/^VH_F_thoracic_vertebra_12$/).c[1]],
  [mbx('First thoracic vertebra').c[1], fb(/^VH_F_thoracic_vertebra_1$/).c[1]],
  [mbx('Atlas').c[1], fb(/^VH_F_cervical_vertebra_1$/).c[1]],
];
function piecewise(pairs, x) {
  let k = 1;
  while (k < pairs.length - 1 && x > pairs[k][0]) k++;
  const [x0, y0] = pairs[k - 1], [x1, y1] = pairs[k];
  return y0 + (x - x0) * (y1 - y0) / (x1 - x0);
}
const Ymap = (y) => piecewise(Y_PAIRS, y);

// Head: least-squares line per axis through matching landmarks (eyes, teeth, head skin).
function fitLine(pairs) {
  const n = pairs.length, mx = pairs.reduce((s, p) => s + p[0], 0) / n, my = pairs.reduce((s, p) => s + p[1], 0) / n;
  const sxx = pairs.reduce((s, p) => s + (p[0] - mx) ** 2, 0), sxy = pairs.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0);
  const a = sxx > 1e-12 ? sxy / sxx : 1;
  return { a, b: my - a * mx };
}
const lensM = [mbx('Left lens').c, mbx('Right lens').c], lensF = [fb(/^VH_F_lens_L$/).c, fb(/^VH_F_lens_R$/).c];
const teethM = mbx(/tooth$/), teethF = fb(/teeth$/);
// Head skin from 3 cm above the eyes up (above the ears, which differ a lot); the female box is
// shrunk by the scalp thickness so the skull stays under her scalp. Her own brain comes within
// 4 mm of her scalp at the back and 8 mm at the top, so there the skull cannot cover it fully.
const SCALP = 0.007;
const headSkin = (v, above) => boxOf([v.filter((_, k) => v[k - (k % 3) + 1] > above)]);
const skinHeadM = headSkin(skinM.v, lensM[0][1] + 0.03), skinHeadF = headSkin(skinF.v, lensF[0][1] + 0.03);
const HEAD = [0, 1, 2].map((a) => fitLine([
  [lensM[0][a], lensF[0][a]], [lensM[1][a], lensF[1][a]], [teethM.lo[a], teethF.lo[a]], [teethM.hi[a], teethF.hi[a]],
  ...(a === 1 ? [[skinHeadM.hi[1], skinHeadF.hi[1] - SCALP]] : [[skinHeadM.hi[a], skinHeadF.hi[a] - SCALP], [skinHeadM.lo[a], skinHeadF.lo[a] + SCALP]]),
]));
const headMap = (p) => p.map((x, a) => HEAD[a].a * x + HEAD[a].b);
// Cranial vault (the bones around the brain) gets its own map: her brain sits only 4 mm under her
// scalp at the back and 8 mm at the top, too little for bone, so the outer surface of the vault is
// put 30% of the way from her brain to her skin on every side. The brain
// then stays inside the vault's outer surface and the vault inside the skin; the bone's thickness
// overlaps the outer brain, which cannot be seen from outside either way.
const VAULT_OUT = 0.3;
// Share of the pitch difference applied: the full turn covers her occipital lobes best but lifts
// the frontal bone off her orbits; half keeps both acceptable (tuned visually).
const VAULT_PITCH = 0.5;
const VAULT_BONES = /^(Frontal bone|(Left|Right) parietal bone|Occipital bone|(Left|Right) temporal bone)$/;
// Her brain is also pitched about 14 degrees further than his (principal axis in the side view),
// so the vault is first turned by that difference about his brain's centre.
function pitch(pts) { // angle of the long axis from +Z towards +Y, and the centre
  const c = centroid(pts.flat());
  let yy = 0, yz = 0, zz = 0;
  for (const p of pts) { yy += (p[1] - c[1]) ** 2; yz += (p[1] - c[1]) * (p[2] - c[2]); zz += (p[2] - c[2]) ** 2; }
  return { angle: 0.5 * Math.atan2(2 * yz, zz - yy), c };
}
const points = (geoms) => geoms.flatMap(({ v }) => Array.from({ length: v.length / 3 }, (_, k) => [v[3 * k], v[3 * k + 1], v[3 * k + 2]]));
const VAULT = (() => {
  const brainPartsM = male.parts.filter((p) => p.system === 'nervous' && !/nerve|ganglion|optic|Tentorium|Central canal/i.test(p.name));
  const brainM = pitch(points(brainPartsM.map(maleGeom))), brainFP = pitch(points(fem.filter((p) => /^Allen_/.test(p.id))));
  const d = VAULT_PITCH * (brainFP.angle - brainM.angle), cs = Math.cos(d), sn = Math.sin(d);
  // Rotation about X through his brain centre: (y, z) turned by d in the z->y sense.
  const R = [[1, 0, 0], [0, cs, sn], [0, -sn, cs]];
  const turn = (p) => add(brainM.c, R.map((row) => dot(row, sub(p, brainM.c))));
  const vaultM = boxOf([points(male.parts.filter((p) => VAULT_BONES.test(p.name)).map(maleGeom)).map(turn).flat()]);
  const brainMLo = Math.min(...points(brainPartsM.map(maleGeom)).map((p) => turn(p)[1]));
  const brainF = fb(/^Allen_/), mid = (a, b) => a + (b - a) * VAULT_OUT;
  const lines = [
    fitLine([[vaultM.lo[0], mid(brainF.lo[0], skinHeadF.lo[0])], [vaultM.hi[0], mid(brainF.hi[0], skinHeadF.hi[0])]]),
    // Height: the bottom of his brain onto the bottom of hers (so the vault reaches down around her
    // cerebellum and occipital lobes), the top of the vault between her brain and her scalp.
    fitLine([[brainMLo, brainF.lo[1]], [vaultM.hi[1], mid(brainF.hi[1], skinHeadF.hi[1])]]),
    fitLine([[vaultM.lo[2], mid(brainF.lo[2], skinHeadF.lo[2])], [vaultM.hi[2], mid(brainF.hi[2], skinHeadF.hi[2])]]),
  ];
  // Final map: scale/offset per axis after the turn.
  const T = { A: R, t: sub(brainM.c, R.map((row) => dot(row, brainM.c))) };
  const A = R.map((row, i) => row.map((x) => x * lines[i].a));
  const t = T.t.map((x, i) => x * lines[i].a + lines[i].b);
  return { A, t, pitchDegrees: d * 180 / Math.PI, lines };
})();

// Torso column: at each male height, skin width (x) and midline depth (z) in both bodies.
// Levels where the slice runs through the shoulders (arms merged in) or the male genitals are
// filled by interpolation from the levels around them.
// Extra subcutaneous fat on the female body: her cross-sections are shrunk by this much per side
// before matching, so the male muscle layer sits a little deeper under her skin. Tuned visually.
const FAT = 0.010;
// The skin folds in under the breasts; push the male chest wall a little deeper there (tuned visually).
const CHEST_FOLD = 0.025;
// Male heights sampled every 1 cm up to 1.62 m; above the neck the head map takes over.
const LEVELS = Array.from({ length: 163 }, (_, k) => k / 100);
const hipM = Y_PAIRS[3][0];
function columnRow(sl) {
  const c = sl.find((s) => s.x0 <= 0 && s.x1 >= 0);
  // Wider than 22.5 cm from the midline means the slice runs through the shoulders with the arms
  // merged in (torso max is ~17 cm male, ~22 cm female at the hips).
  if (!c || Math.max(-c.x0, c.x1) > 0.225) return null;
  const mid = c.pts.filter((p) => Math.abs(p[0]) < 0.03).map((p) => p[1]);
  return { cx: c.c, w: c.w, cz: mid.length ? (Math.min(...mid) + Math.max(...mid)) / 2 : null, d: mid.length > 1 ? Math.max(...mid) - Math.min(...mid) : null };
}
function fillAndSmooth(rows, keys) {
  for (const key of keys) {
    const ok = rows.map((r, k) => (r[key] != null ? k : -1)).filter((k) => k >= 0);
    if (!ok.length) throw new Error(`No valid ${key} levels.`);
    rows.forEach((r, k) => {
      if (r[key] != null) return;
      const lo = ok.filter((j) => j < k).pop(), hi = ok.find((j) => j > k);
      r[key] = lo == null ? rows[hi][key] : hi == null ? rows[lo][key] : rows[lo][key] + (rows[hi][key] - rows[lo][key]) * (k - lo) / (hi - lo);
    });
    const raw = rows.map((r) => r[key]);
    rows.forEach((r, k) => { const win = raw.slice(Math.max(0, k - 3), k + 4); r[key] = win.reduce((s, x) => s + x, 0) / win.length; });
  }
  return rows;
}
const torso = fillAndSmooth(LEVELS.map((y) => {
  const m = columnRow(slice(skinM, y)), f = columnRow(slice(skinFG, Ymap(y)));
  const row = { y, cxM: null, cxF: null, sx: null, czM: null, czF: null, sz: null };
  if (m && f) { row.cxM = m.cx; row.cxF = f.cx; row.sx = (f.w - 2 * FAT) / m.w; }
  if (m && f && y >= hipM && m.d && f.d) { row.czM = m.cz; row.czF = f.cz; row.sz = (f.d - 2 * (FAT + CHEST_FOLD * smooth(1.05, 1.15, y) * (1 - smooth(1.3, 1.38, y)))) / m.d; }
  return row;
}), ['cxM', 'cxF', 'sx', 'czM', 'czF', 'sz']);

// Leg columns: each leg's own cross-section, up to the highest level where both bodies have
// two separate legs.
let legTopM = 0;
const legs = { 1: [], [-1]: [] };
for (const y of LEVELS.filter((y) => y > 0)) {
  // A leg: an interval entirely on one side, centred 2-25 cm from the midline (inside 2 cm is the
  // crotch, beyond 25 cm a hanging hand); the widest one if several.
  const pick = (sl, side) => sl.filter((s) => s.c * side > 0.02 && s.x0 * s.x1 > 0 && Math.abs(s.c) < 0.25).sort((a, b) => b.w - a.w)[0];
  const sm = slice(skinM, y), sf = slice(skinFG, Ymap(y));
  const rows = [1, -1].map((side) => [pick(sm, side), pick(sf, side)]);
  if (y > 0.9 || rows.some(([m, f]) => !m || !f)) break; // the legs always merge below the male hip joint (0.91 m)
  legTopM = y;
  for (const [k, side] of [[0, 1], [1, -1]]) {
    const [m, f] = rows[k];
    legs[side].push({ y, cxM: m.c, cxF: f.c, sx: (f.w - 2 * FAT) / m.w, czM: (m.z0 + m.z1) / 2, czF: (f.z0 + f.z1) / 2, sz: (f.z1 - f.z0 - 2 * FAT) / (m.z1 - m.z0) });
  }
}
for (const side of [1, -1]) fillAndSmooth(legs[side], ['cxM', 'cxF', 'sx', 'czM', 'czF', 'sz']);

const rowAt = (rows, y) => {
  const k = Math.max(0, Math.min(rows.length - 1, Math.round((y - rows[0].y) * 100)));
  return rows[k];
};
const columnMap = (rows, [x, y, z]) => {
  const r = rowAt(rows, y);
  return [r.cxF + (x - r.cxM) * r.sx, Ymap(y), r.czF + (z - r.czM) * r.sz];
};
const C1M = Y_PAIRS[6][0];
const lerp3 = (p, q, t) => p.map((x, a) => x + (q[a] - x) * t);
function bodyWarp(p) {
  const y = p[1];
  let out = columnMap(torso, p);
  if (y < hipM) out = lerp3(columnMap(legs[p[0] >= 0 ? 1 : -1], p), out, smooth(legTopM, hipM, y));
  const h = smooth(C1M - 0.03, C1M + 0.03, y);
  return h > 0 ? lerp3(out, headMap(p), h) : out;
}

// Arms: the shoulder joint (top of the humeral head) maps through the torso warp; elbow, wrist and
// fingertip are placed on her arm (see below), and each segment is rotated and stretched onto hers.
// Row-major 3x3 rotation taking unit vector a onto unit vector b (Rodrigues).
function rotateOnto(a, b) {
  const v = cross(a, b), c = dot(a, b), k = 1 / (1 + c);
  return [[v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1]],
    [v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0]],
    [v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c]];
}
// Female arms and hands are slimmer than the male ones (tuned visually).
const ARM_THICKNESS = 0.9, FOREARM_THICKNESS = 0.82, HAND_THICKNESS = 0.7;
// Least-squares line (mean + unit direction pointing down the arm) through the arm's slice centres.
function armLine(geom, side, y0, y1) {
  const pts = [];
  for (let y = y0; y <= y1 + 1e-9; y += 0.02) {
    // Arm intervals start more than 17 cm from the midline (the torso is narrower at these heights).
    const a = slice(geom, y).filter((s) => s.x0 * side > 0.17 && s.x1 * side > 0.17).sort((p, q) => q.w - p.w)[0];
    if (a) pts.push([a.c, y, (a.z0 + a.z1) / 2]);
  }
  if (pts.length < 8) throw new Error('Arm centreline not found.');
  const mean = centroid(pts.flat());
  const C = [0, 1, 2].map((i) => [0, 1, 2].map((j) => pts.reduce((s, p) => s + (p[i] - mean[i]) * (p[j] - mean[j]), 0)));
  let d = [0, -1, 0];
  for (let k = 0; k < 50; k++) { d = C.map((row) => dot(row, d)); d = scale(d, 1 / len(d)); } // power iteration
  return { mean, dir: d[1] > 0 ? scale(d, -1) : d };
}
const apply = ({ A, t }, p) => add(A.map((row) => dot(row, p)), t);
const ARMS = {};
for (const [side, word] of [[1, 'left'], [-1, 'right']]) {
  const hum = maleGeom(maleByName.get(`${word[0].toUpperCase()}${word.slice(1)} humerus`));
  const top = maleByName.get(`${word[0].toUpperCase()}${word.slice(1)} humerus`).bounds[1][1];
  const pivotM = centroid(hum.v, (x, y) => y > top - 0.04); // top 4 cm of the humerus: the humeral head
  const tipM = centroid(maleGeom(maleByName.get(`Distal phalanx of ${word} middle finger`)).v);
  // Female fingertip: lowest skin point more than 30 cm out from the midline (only the hands are there).
  let tipF = null;
  for (let k = 0; k < skinF.v.length; k += 3) if (skinF.v[k] * side > 0.3 && (!tipF || skinF.v[k + 1] < tipF[1])) tipF = [skinF.v[k], skinF.v[k + 1], skinF.v[k + 2]];
  // Bottom 3 cm of the humerus: its condyles at the elbow.
  const elbowM = centroid(hum.v, (x, y) => y < maleByName.get(`${word[0].toUpperCase()}${word.slice(1)} humerus`).bounds[0][1] + 0.03);
  const pivotF = bodyWarp(pivotM);
  // Female arm centreline from the skin cross-sections where the arm hangs free of the torso; the
  // female elbow is the point on it at the (scaled) male upper-arm length from the shoulder joint.
  // 0.84-1.14 m: from just above the female wrist to just below her armpit, where the arm is separate.
  const lineF = armLine(skinFG, side, 0.84, 1.14);
  const s = len(sub(tipF, pivotF)) / len(sub(tipM, pivotM));
  const foot = add(lineF.mean, scale(lineF.dir, dot(sub(pivotF, lineF.mean), lineF.dir)));
  const L = s * len(sub(elbowM, pivotM)), h = len(sub(pivotF, foot));
  const elbowF = add(foot, scale(lineF.dir, Math.sqrt(Math.max(0, L * L - h * h))));
  // Wrist: centre of the male capitate; on her forearm line at the scaled male forearm length.
  const wristM = centroid(maleGeom(maleByName.get(`${word[0].toUpperCase()}${word.slice(1)} capitate`)).v);
  const wristF = add(elbowF, scale(lineF.dir, s * len(sub(wristM, elbowM))));
  const upper = segment(pivotM, elbowM, pivotF, elbowF), fore = segment(elbowM, wristM, elbowF, wristF, FOREARM_THICKNESS);
  const hand = twistHand(segment(wristM, tipM, wristF, tipF, HAND_THICKNESS), side, wristF, tipF);
  const axis = scale(sub(tipM, pivotM), 1 / len(sub(tipM, pivotM))), armLength = len(sub(tipM, pivotM));
  ARMS[side] = { pivotM, elbowM, wristM, tipM, pivotF, elbowF, wristF, tipF, upper, fore, hand, axis, armLength,
    elbowFraction: dot(sub(elbowM, pivotM), axis) / armLength, wristFraction: dot(sub(wristM, pivotM), axis) / armLength };
}
// Smallest-variance direction of a point cloud: the normal of a flat hand.
function flatNormal(pts) {
  const mean = centroid(pts.flat());
  const C = [0, 1, 2].map((i) => [0, 1, 2].map((j) => pts.reduce((s, p) => s + (p[i] - mean[i]) * (p[j] - mean[j]), 0)));
  const tr = C[0][0] + C[1][1] + C[2][2], B = C.map((row, i) => row.map((x, j) => (i === j ? tr : 0) - x));
  // Power iteration on (trace*I - C): converges to C's smallest axis. Any start vector not
  // orthogonal to the answer works; 100 steps is far more than a 3x3 needs.
  let d = [0.3, 0.2, 1];
  for (let k = 0; k < 100; k++) { d = B.map((row) => dot(row, d)); d = scale(d, 1 / len(d)); }
  return d;
}
// The male hand is turned differently than hers: twist it about her hand axis (wrist -> fingertip)
// so the two palm planes match. Hand points: skin beyond the
// wrist (female: > 36 cm out and below 0.82 m; male: > 20 cm out and below 0.86 m).
function twistHand(seg, side, baseF, tipF) {
  const pick = (v, xMin, yMax) => { const out = []; for (let k = 0; k < v.length; k += 3) if (v[k] * side > xMin && v[k + 1] < yMax) out.push([v[k], v[k + 1], v[k + 2]]); return out; };
  const female = pick(skinF.v, 0.36, 0.82), male = pick(skinM.v, 0.2, 0.86);
  const nF = flatNormal(female), nM = flatNormal(male.map((p) => apply(seg, p)));
  const d = scale(sub(tipF, baseF), 1 / len(sub(tipF, baseF)));
  const flat = (n) => { const q = sub(n, scale(d, dot(n, d))); return scale(q, 1 / len(q)); };
  const a = flat(nM), b = flat(nF);
  let angle = Math.atan2(dot(cross(a, b), d), dot(a, b));
  if (angle > Math.PI / 2) angle -= Math.PI; else if (angle < -Math.PI / 2) angle += Math.PI; // normals have no sign
  const c = Math.cos(angle), sn = Math.sin(angle);
  const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => c * (i === j ? 1 : 0) + (1 - c) * d[i] * d[j] + sn * [[0, -d[2], d[1]], [d[2], 0, -d[0]], [-d[1], d[0], 0]][i][j]));
  const A = R.map((row) => [0, 1, 2].map((j) => row[0] * seg.A[0][j] + row[1] * seg.A[1][j] + row[2] * seg.A[2][j]));
  let t = add(baseF, R.map((row) => dot(row, sub(seg.t, baseF))));
  // Then centre the male hand on hers across the hand axis (the male hand sits off to one side).
  const cM = centroid(male.map((p) => apply({ A, t }, p)).flat()), cF = centroid(female.flat()), off = sub(cF, cM);
  t = add(t, sub(off, scale(d, dot(off, d))));
  return { ...seg, A, t, twistDegrees: angle * 180 / Math.PI };
}
// Rotate + stretch the male segment a->b onto the female segment a->b (thinner across it).
function segment(aM, bM, aF, bF, thickness = ARM_THICKNESS) {
  const dM = sub(bM, aM), dF = sub(bF, aF), u = scale(dM, 1 / len(dM));
  const R = rotateOnto(u, scale(dF, 1 / len(dF))), s = len(dF) / len(dM);
  const S = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (r === c ? thickness : 0) + (s - thickness) * u[r] * u[c]));
  const A = [0, 1, 2].map((r) => [0, 1, 2].map((c) => R[r][0] * S[0][c] + R[r][1] * S[1][c] + R[r][2] * S[2][c]));
  return { A, t: sub(aF, A.map((row) => dot(row, aM))), stretch: s, degrees: Math.acos(Math.min(1, dot(u, scale(dF, 1 / len(dF))))) * 180 / Math.PI };
}
// How much a point belongs to an arm (0 = torso, 1 = arm) and the arm's own map: points along the
// arm past the shoulder joint (6-14% of the arm length, ramped), within 6 cm of the bent arm axis
// (fading out by 9 cm); upper arm, forearm and hand blend over +-3% / +-2% of the arm length at the
// elbow / wrist.
function distToSegment(p, a, b) {
  const d = sub(b, a), t = Math.min(1, Math.max(0, dot(sub(p, a), d) / dot(d, d)));
  return len(sub(p, add(a, scale(d, t))));
}
function warp(p) {
  const arm = ARMS[p[0] >= 0 ? 1 : -1];
  const rel = sub(p, arm.pivotM), along = dot(rel, arm.axis) / arm.armLength;
  const perp = Math.min(distToSegment(p, arm.pivotM, arm.elbowM), distToSegment(p, arm.elbowM, arm.wristM), distToSegment(p, arm.wristM, arm.tipM));
  const w = smooth(0.06, 0.14, along) * (1 - smooth(0.06, 0.09, perp)) * (1 - smooth(1.05, 1.15, along));
  const body = w < 1 ? bodyWarp(p) : null;
  if (w === 0) return body;
  let armP = lerp3(apply(arm.upper, p), apply(arm.fore, p), smooth(arm.elbowFraction - 0.03, arm.elbowFraction + 0.03, along));
  armP = lerp3(armP, apply(arm.hand, p), smooth(arm.wristFraction - 0.02, arm.wristFraction + 0.02, along));
  return w === 1 ? armP : lerp3(body, armP, w);
}

// Column-major 4x4, as three.js Matrix4.elements.
const matrix = (A, t) => [A[0][0], A[1][0], A[2][0], 0, A[0][1], A[1][1], A[2][1], 0, A[0][2], A[1][2], A[2][2], 0, t[0], t[1], t[2], 1];
// Thin parts lying right under the male skin that still showed through hers; pulled in by 10%.
const SUPERFICIAL = /iliotibial tract|tibialis anterior|platysma|serratus anterior|intercostal|extensor digitorum longus|fibularis/i;
const SUPERFICIAL_PULL = 0.1;
function solve3(M, r) { // Cramer's rule
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(M);
  return [0, 1, 2].map((c) => det(M.map((row, i) => row.map((x, j) => (j === c ? r[i] : x)))) / d);
}
function fitPart(p) {
  const { v } = maleGeom(p);
  const c = centroid(v);
  // Affine fit to the warp over (a sample of) the part's vertices. Ridge-regularised towards the
  // warp's local Jacobian at the centroid, so flat or thin parts stay well defined.
  // Jacobian by central differences over +-5 mm; the fit uses at most ~1,500 vertices per part.
  const h = 0.005, J = [0, 1, 2].map((k) => [0, 1, 2].map((j) => { const e = [0, 0, 0]; e[j] = h; return (warp(add(c, e))[k] - warp(sub(c, e))[k]) / (2 * h); }));
  const step = Math.max(1, Math.floor(v.length / 3 / 1500)) * 3;
  const P = [], W = [];
  for (let k = 0; k < v.length; k += step) { const q = [v[k], v[k + 1], v[k + 2]]; P.push(q); W.push(warp(q)); }
  // lambda = n * 2e-4 m^2: negligible against a part's spread along any axis longer than ~1.5 cm,
  // dominant for flat directions, where the result falls back to the local Jacobian.
  const pm = centroid(P.flat()), wm = centroid(W.flat()), lambda = P.length * 2e-4;
  const C = [0, 1, 2].map((i) => [0, 1, 2].map((j) => P.reduce((s, q) => s + (q[i] - pm[i]) * (q[j] - pm[j]), 0) + (i === j ? lambda : 0)));
  const A = [0, 1, 2].map((k) => solve3(C, [0, 1, 2].map((i) => P.reduce((s, q, n) => s + (q[i] - pm[i]) * (W[n][k] - wm[k]), 0) + lambda * J[k][i])));
  let t = sub(wm, A.map((row) => dot(row, pm)));
  const arm = len(sub(warp(c), bodyWarp(c))) > 1e-6;
  if (SUPERFICIAL.test(p.name) && !arm) {
    // Pull the part in towards the middle of its column (torso, or its leg below the hips).
    const r = rowAt(c[1] < legTopM ? legs[c[0] >= 0 ? 1 : -1] : torso, c[1]), k = 1 - SUPERFICIAL_PULL;
    const S = [k, 1, k], o = [r.cxF, 0, r.czF];
    for (let a = 0; a < 3; a++) { A[a] = A[a].map((x) => x * S[a]); t[a] = o[a] + (t[a] - o[a]) * S[a]; }
  }
  return { m: matrix(A, t), arm };
}

// Hip bones: one per-axis linear map per side, from landmarks the male hip bone shares with the
// female ilium and femur: the femoral head (acetabulum centre) and the extent of the ilium (the
// part of the hip bone above the femoral head). Pubis and ischium follow from the same map.
function femoralHead(v, side) {
  const top = Math.max(...v.filter((_, k) => k % 3 === 1));
  const near = (x, y) => y > top - 0.04; // top 4 cm of the femur: head and greater trochanter
  const mid = centroid(v, near)[0];
  return centroid(v, (x, y) => near(x, y) && x * side < mid * side); // medial half of the top: the head
}
const MIDLINE_F = fb(/^VH_F_sacrum$/).c[0];
const HIP = {};
for (const [side, word, s] of [[1, 'Left', 'L'], [-1, 'Right', 'R']]) {
  const bone = maleByName.get(`${word} hip bone`), bv = maleGeom(bone).v;
  const headM = femoralHead(maleGeom(maleByName.get(`${word} femur`)).v, side), headF = femoralHead(femById.get(`VH_F_femur_${s}`).v, side);
  // His ilium: the hip bone more than 2 cm above the femoral head centre (above the acetabulum).
  const iliumM = boxOf([bv.filter((_, k) => bv[k - (k % 3) + 1] > headM[1] + 0.02)]), iliumF = femBox(new RegExp(`^VH_F_ilium_compact_bone_${s}$`));
  // Across (x): femoral head (so the acetabulum holds her femoral head), pubic symphysis on her
  // midline (so the pubic bones meet) and the outer iliac crest.
  // Least squares with the head and symphysis counted twice: one exact line through both widens
  // the iliac crests out through her waist skin; this leaves a few millimetres at the symphysis.
  const sym = [side > 0 ? bone.bounds[0][0] : bone.bounds[1][0], MIDLINE_F], head = [headM[0], headF[0]];
  const xLine = fitLine([head, head, sym, sym, [side > 0 ? iliumM.hi[0] : iliumM.lo[0], side > 0 ? iliumF.hi[0] : iliumF.lo[0]]]);
  const lines = [xLine, ...[1, 2].map((a) => fitLine([[headM[a], headF[a]], [iliumM.lo[a], iliumF.lo[a]], [iliumM.hi[a], iliumF.hi[a]]]))];
  HIP[bone.id] = matrix([[lines[0].a, 0, 0], [0, lines[1].a, 0], [0, 0, lines[2].a]], lines.map((l) => l.b));
}

// ---------- systems and names for female parts ----------
function femSystem({ id, path: p }) {
  const where = [...p, id].join('/');
  if (/mammary_gland/.test(where)) return 'reproductive';
  if (/integumentary/.test(where)) return 'integumentary';
  if (/muscular_system/.test(where)) return 'muscular';
  if (/VH_F_eyes/.test(where)) return 'sensory';
  if (/nervous_system/.test(where)) return 'nervous';
  if (/reproductive_system/.test(where)) return 'reproductive';
  if (/VH_F_heart/.test(where)) return 'cardiac';
  if (/circulatory_system/.test(where)) return /vein|vena|sinus/.test(id) ? 'venous' : 'arterial';
  if (/digestive_system/.test(where)) return 'digestive';
  if (/urinary_system/.test(where)) return 'urinary';
  if (/respiratory_system/.test(where)) return 'respiratory';
  if (/lymphatic_system/.test(where)) return 'lymphatic';
  if (/ligament|meniscus/.test(id)) return 'connective';
  if (/skeletal_system|lower_limb/.test(where)) return 'skeletal';
  throw new Error(`No system for ${where}`);
}
// "VH_F_ilium_compact_bone_L" -> "Left ilium compact bone"
function displayName(id) {
  let n = id.replace(/^(VH_F_|Allen_|Yao_)/, '').replace(/_/g, ' ').trim();
  const side = n.match(/ ([LR])$/);
  if (side) n = `${side[1] === 'L' ? 'left' : 'right'} ${n.slice(0, -2)}`;
  return n[0].toUpperCase() + n.slice(1);
}

// ---------- concepts (graph structures) ----------
// Every GLB node with a crosswalk id becomes a concept. It reuses the male concept with the same
// FMA id, or else the male concept with exactly the same name, so the female parts hang in the
// same hierarchy; otherwise it is a new concept keyed by its UBERON/FMA id. A mesh node without a
// crosswalk id gets a local concept "HRA:<node name>". Concept membership (the mesh ids a concept
// covers) drives the WITHIN links exactly as for the male atlas: a female mesh counts toward its
// own concept, the concepts of its GLB ancestors and, for reused male concepts, their male ancestors.
const maleConcept = new Map(male.concepts.map((c) => [c.id, c]));
const maleByConceptName = new Map();
for (const c of male.concepts) { const k = c.name.toLowerCase(); maleByConceptName.set(k, maleByConceptName.has(k) ? null : c.id); }
// Male concepts covering a strict superset of a concept's meshes: its ancestors. (Not same-set
// twins: "genital system" has the same single mesh as "prostate" in the male atlas.)
const maleSets = new Map(male.concepts.map((c) => [c.id, new Set(c.elements)]));
const ancestorCache = new Map();
function maleAncestors(id) {
  if (!ancestorCache.has(id)) {
    const mine = maleSets.get(id), first = male.concepts.find((c) => c.id === id).elements[0];
    ancestorCache.set(id, male.concepts.filter((c) => c.id !== id && maleSets.get(c.id).size > mine.size && maleSets.get(c.id).has(first) && [...mine].every((e) => maleSets.get(c.id).has(e))).map((c) => c.id));
  }
  return ancestorCache.get(id);
}

const stats = { crosswalkNodes: 0, fmaMatches: 0, nameMatches: 0, newConcepts: 0, localConcepts: 0 };
const concepts = new Map(); // id -> { id, name, elements: Set of mesh ids }
const nodeConcept = new Map(); // GLB node name -> concept id
const glbNodes = new Set(fem.flatMap((p) => [...p.path, p.id]));
for (const node of glbNodes) {
  const row = crosswalk.get(node);
  if (!row) continue;
  stats.crosswalkNodes++;
  let id = maleConcept.has(row.id) ? row.id : maleByConceptName.get(row.label);
  if (id && maleConcept.has(row.id)) stats.fmaMatches++;
  else if (id) stats.nameMatches++;
  else id = row.id;
  if (!concepts.has(id)) {
    const m = maleConcept.get(id);
    concepts.set(id, { id, name: m ? m.name : row.label, elements: new Set() });
    if (!m) stats.newConcepts++;
  }
  nodeConcept.set(node, id);
}
for (const p of fem) {
  if (nodeConcept.has(p.id)) continue;
  const id = `HRA:${p.id}`;
  concepts.set(id, { id, name: displayName(p.id).toLowerCase(), elements: new Set() });
  nodeConcept.set(p.id, id);
  stats.localConcepts++;
}
const addTo = (id, meshId) => {
  if (!concepts.has(id)) concepts.set(id, { id, name: maleConcept.get(id).name, elements: new Set() });
  concepts.get(id).elements.add(meshId);
};
// 1. Each female mesh belongs to its own concept and the concepts of its GLB ancestors.
for (const p of fem) for (const node of [p.id, ...p.path]) if (nodeConcept.has(node)) addTo(nodeConcept.get(node), p.id);
// 2. A candidate male part is dropped when its concept already holds a female mesh (the female atlas
//    depicts that structure itself), so no structure is shown twice.
const femaleDepicted = new Set([...concepts.values()].filter((c) => c.elements.size).map((c) => c.id));
const sharedParts = candidateShared.filter((p) => !femaleDepicted.has(p.conceptId));
stats.sharedDroppedAsDepicted = candidateShared.length - sharedParts.length;
const sharedIds = new Set(sharedParts.map((p) => p.id));
// 3. Shared parts keep their male concepts and those concepts' male ancestors.
for (const p of sharedParts) for (const id of [p.conceptId, ...maleAncestors(p.conceptId)]) addTo(id, p.id);
// 4. Female meshes are NOT added to the male ancestors of the male concepts they reuse: the male
//    atlas infers ancestors from mesh sets, and for a female structure that inference is often a
//    wrong class (her liver ended up "within portal venous system", her uterus within "lobular
//    organ"). Above her parts the hierarchy comes from the HRA tree and the anchors in step 5.
//    A female group concept also covers the shared parts inside the reused concepts below it, so
//    "larynx" (and "respiratory system" above it) sits above "laryngeal cartilage", which also
//    holds shared male cartilages.
const glbDescendants = new Map(); // concept id of a GLB group -> concept ids below it in the GLB tree
for (const p of fem) {
  const chain = [p.id, ...[...p.path].reverse()].map((n) => nodeConcept.get(n)).filter(Boolean);
  chain.forEach((id, k) => { if (!glbDescendants.has(id)) glbDescendants.set(id, new Set()); for (const below of chain.slice(0, k)) glbDescendants.get(id).add(below); });
}
for (const [id, below] of glbDescendants) {
  for (const b of below) if (maleConcept.has(b)) for (const m of maleSets.get(b)) if (sharedIds.has(m)) addTo(id, m);
}
// 5. Top-level HRA groups whose concepts have no FMA match are placed explicitly. Their meshes count
//    toward the listed male concepts only, not those concepts' male ancestors: the male atlas's
//    "genital system" covers male-only meshes, so its inferred ancestors are classes like "lobular
//    organ". Every female mesh also counts toward the two roots.
const NODE_PARENT = {
  VH_F: ['FMA62955', 'FMA61775'], // anatomical entity, physical anatomical entity
  VH_F_circulatory_system: ['FMA7161'], // cardiovascular system
  VH_F_digestive_system: ['FMA7152'], // alimentary system
  VH_F_urinary_system: ['FMA7159'], // urinary system
  VH_F_reproductive_system: ['FMA7160'], // genital system
  VH_F_integumentary_system: ['FMA72979'], // integumentary system
  VH_F_nervous_system: ['FMA7157'], // nervous system
  VH_F_lymphatic_system: [], // FMA here has no lymphoid system concept: only under the roots
  VH_F_lower_limb_L: ['FMA7188', 'FMA7184'], // left lower limb, lower limb
  VH_F_lower_limb_R: ['FMA7187', 'FMA7184'], // right lower limb, lower limb
};
for (const [node, ids] of Object.entries(NODE_PARENT)) {
  if (!glbNodes.has(node)) throw new Error(`NODE_PARENT: no GLB node ${node}`);
  for (const id of ids) if (!maleConcept.has(id)) throw new Error(`NODE_PARENT: no male concept ${id}`);
}
for (const p of fem) for (const node of [p.id, ...p.path]) for (const id of NODE_PARENT[node] ?? []) addTo(id, p.id);

// ---------- write chunks + atlas ----------
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/^body-\d+\.bin$/.test(f)) fs.rmSync(path.join(OUT, f));
const chunks = [], parts = [];
let cur = [], curBytes = 0;
const flush = () => {
  if (!cur.length) return;
  const name = `body-${chunks.length}.bin`, buf = Buffer.concat(cur);
  fs.writeFileSync(path.join(OUT, name), buf);
  chunks.push({ url: name, bytes: buf.length });
  cur = []; curBytes = 0;
};
const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
for (const p of fem) {
  const pos = Buffer.from(p.v.buffer, p.v.byteOffset, p.v.byteLength);
  const q = new Int16Array(p.n.length);
  for (let k = 0; k < q.length; k++) q[k] = Math.round(Math.max(-1, Math.min(1, p.n[k])) * 32767);
  const nrm = pad4(Buffer.from(q.buffer));
  const idx = Buffer.from(p.i.buffer, p.i.byteOffset, p.i.byteLength);
  if (curBytes && curBytes + pos.length + nrm.length + idx.length > 4_000_000) flush();
  const b = boxOf([p.v]);
  parts.push({ id: p.id, name: displayName(p.id), conceptId: nodeConcept.get(p.id), system: femSystem(p), chunk: chunks.length,
    positions: curBytes, normals: curBytes + pos.length, indices: curBytes + pos.length + nrm.length,
    vertexCount: p.v.length / 3, indexCount: p.i.length, bounds: [b.lo, b.hi] });
  cur.push(pos, nrm, idx); curBytes += pos.length + nrm.length + idx.length;
}
flush();
const femaleChunkCount = chunks.length;
male.chunks.forEach((c) => chunks.push({ url: `../male/${path.basename(c.url)}`, bytes: c.bytes, shared: true }));
let armParts = 0;
for (const p of sharedParts) {
  const { m, arm } = HIP[p.id] ? { m: HIP[p.id], arm: false }
    : VAULT_BONES.test(p.name) ? { m: matrix(VAULT.A, VAULT.t), arm: false }
      : fitPart(p);
  if (arm) armParts++;
  parts.push({ id: p.id, name: p.name, conceptId: p.conceptId, system: p.system, shared: true, matrix: m.map((x) => +x.toFixed(6)),
    chunk: femaleChunkCount + p.chunk, positions: p.positions, normals: p.normals, indices: p.indices,
    vertexCount: p.vertexCount, indexCount: p.indexCount, bounds: p.bounds });
}

const conceptList = [...concepts.values()].filter((c) => c.elements.size).map((c) => ({ id: c.id, name: c.name, elements: [...c.elements] }));
const r3 = (p) => p.map((x) => +x.toFixed(4));
const atlas = {
  version: 'HuBMAP HRA united female v1.10 + BodyParts3D 4.0',
  sex: 'female',
  source: 'HuBMAP HRA 3D reference organs (united female, v1.10) with shared BodyParts3D 4.0 parts',
  scope: `${fem.length} female meshes + ${sharedParts.length} shared (male-derived) meshes`,
  chunks, parts, concepts: conceptList,
  fit: {
    note: 'Female parts: GLB frame shifted so the feet touch y=0. Shared parts: male geometry times `matrix` (see tools/build-female.mjs).',
    femaleOffsetY: +(-minY).toFixed(5), heightLandmarks: Y_PAIRS.map(r3), legColumnTop: legTopM,
    head: HEAD.map((l) => ({ scale: +l.a.toFixed(4), offset: +l.b.toFixed(4) })),
    cranialVault: { pitchDegrees: +VAULT.pitchDegrees.toFixed(1), axes: VAULT.lines.map((l) => ({ scale: +l.a.toFixed(4), offset: +l.b.toFixed(4) })) },
    arms: Object.fromEntries(Object.entries(ARMS).map(([k, a]) => [k === '1' ? 'left' : 'right', { pivotMale: r3(a.pivotM), pivotFemale: r3(a.pivotF), fingertipFemale: r3(a.tipF), elbowFemale: r3(a.elbowF), upperArm: { degrees: +a.upper.degrees.toFixed(1), stretch: +a.upper.stretch.toFixed(3) }, wristFemale: r3(a.wristF), forearm: { degrees: +a.fore.degrees.toFixed(1), stretch: +a.fore.stretch.toFixed(3) }, hand: { degrees: +a.hand.degrees.toFixed(1), stretch: +a.hand.stretch.toFixed(3), twistDegrees: +a.hand.twistDegrees.toFixed(1) } }])),
  },
  stats: { ...stats, droppedFemaleMeshes: allFem.length - fem.length, femaleMeshes: fem.length, sharedMeshes: sharedParts.length, sharedArmMeshes: armParts, concepts: conceptList.length,
    triangles: fem.reduce((s, p) => s + p.i.length / 3, 0) },
};
fs.writeFileSync(path.join(OUT, 'atlas.json'), JSON.stringify(atlas));
console.log('Shared candidates dropped because the female atlas depicts their structure:', candidateShared.filter((p) => !sharedIds.has(p.id)).map((p) => p.name).join('; '));
console.log(JSON.stringify({ stats: atlas.stats, fit: atlas.fit, chunks: femaleChunkCount, bytes: chunks.slice(0, femaleChunkCount).reduce((s, c) => s + c.bytes, 0) }, null, 1));
