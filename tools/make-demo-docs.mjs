// Writes the synthetic demo documents in demo/docs/ from demo/patients.js: lab reports, notes and a medication list as
// small PDFs (written by hand below, no dependency), radiology reports as text, and the drawn "X-ray" schematics and one
// photo-like lab report as images (the same PDF drawing rasterised with macOS's built-in `sips`).
// Run: node tools/make-demo-docs.mjs   (macOS; then npm run build:demo to rebuild the stores from these files)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PATIENTS, NOTICE, NOTICE_IN, IMAGE_LABEL } from '../demo/patients.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'demo', 'docs');

// ---------- a minimal PDF writer: Helvetica in WinAnsi encoding, uncompressed streams ----------

const CP1252 = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
function winAnsi(s) {
  return Buffer.from([...s].map((c) => {
    const code = c.codePointAt(0);
    if (Object.hasOwn(CP1252, c)) return CP1252[c];
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) return code;
    throw new Error(`Character ${c} is not in WinAnsi encoding.`);
  }));
}
const esc = (s) => s.replace(/[\\()]/g, (c) => '\\' + c);
const n = (x) => String(Math.round(x * 100) / 100);

// pages: [{ width, height, ops: [string] }] -> PDF bytes.
function pdf(pages) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalog = add(null), pagesId = add(null);
  const f1 = add(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  const f2 = add(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
  const kids = [];
  for (const p of pages) {
    const content = Buffer.concat(p.ops.map((o) => Buffer.concat([typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\n')])));
    const c = add(Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream')]));
    kids.push(add(Buffer.from(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`)));
  }
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  objects[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let size = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(size);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(b); size += b.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// Drawing helpers: each returns PDF operators.
const rgb = (r, g, b, stroke = false) => `${n(r)} ${n(g)} ${n(b)} ${stroke ? 'RG' : 'rg'}`;
const text = (x, y, size, s, bold = false) => Buffer.concat([Buffer.from(`BT /${bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(x)} ${n(y)} Td (`), winAnsi(esc(s)), Buffer.from(') Tj ET')]);
const rect = (x, y, w, h) => `${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`;
const line = (x1, y1, x2, y2, w = 0.6) => `${n(w)} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`;
const K = 0.5523;
const ellipse = (cx, cy, rx, ry) => `${n(cx + rx)} ${n(cy)} m ${n(cx + rx)} ${n(cy + ry * K)} ${n(cx + rx * K)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c `
  + `${n(cx - rx * K)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * K)} ${n(cx - rx)} ${n(cy)} c ${n(cx - rx)} ${n(cy - ry * K)} ${n(cx - rx * K)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c `
  + `${n(cx + rx * K)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * K)} ${n(cx + rx)} ${n(cy)} c f`;
// Helvetica is about half an em wide on average: enough to wrap paragraphs.
function wrap(s, size, width) {
  const words = s.split(' '), lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length * size * 0.5 > width && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------- documents ----------

const WORDS = {
  en: { patient: 'Patient', born: 'Date of birth', sample: 'Sample date', date: 'Date', test: 'Test', result: 'Result', unit: 'Unit', range: 'Reference range',
    flags: 'H = above, L = below the reference range of this laboratory.', page: 'Laboratory report', results: 'Results' },
  es: { patient: 'Paciente', born: 'Fecha de nacimiento', sample: 'Fecha de extracción', date: 'Fecha', test: 'Prueba', result: 'Resultado', unit: 'Unidades', range: 'Intervalo de referencia',
    flags: 'H = por encima, L = por debajo del intervalo de referencia de este laboratorio.', page: 'Informe de laboratorio', results: 'Resultados' },
  ca: { patient: 'Pacient', born: 'Data de naixement', sample: 'Data de l\'extracció', date: 'Data', test: 'Prova', result: 'Resultat', unit: 'Unitats', range: 'Interval de referència',
    flags: 'H = per sobre, L = per sota de l\'interval de referència d\'aquest laboratori.', page: 'Informe de laboratori', results: 'Resultats' },
};
// 2026-04-20 -> 20/04/2026, as the reports print dates.
export const dmy = (d) => d.split('-').reverse().join('/');
// The laboratory's flag from its printed range.
export const flag = (v, low, high) => (low != null && v < low ? 'L' : high != null && v > high ? 'H' : '');
const num = (v, lang) => (typeof v === 'number' ? (lang === 'en' ? String(v) : String(v).replace('.', ',')) : v);
export const rangeWords = (low, high, lang) => (low == null && high == null ? '' : low == null ? `< ${num(high, lang)}` : high == null ? `> ${num(low, lang)}` : `${num(low, lang)} – ${num(high, lang)}`);

// The page frame every document shares: the synthetic notice at the top and bottom, a title, the patient line.
function frame(p, d, title, W) {
  const ops = [rgb(0.75, 0.1, 0.1), text(40, 812, 10, NOTICE, true), ...(NOTICE_IN[d.lang] ? [text(40, 798, 10, NOTICE_IN[d.lang], true)] : []),
    rgb(0, 0, 0), text(40, 775, 15, d.labName ?? title, true)];
  if (d.labName) ops.push(text(40, 757, 11, title));
  ops.push(line(40, 748, 555, 748), text(40, 732, 10, `${W.patient}: ${p.name}   ·   ${W.born}: ${dmy(p.birthDate)}   ·   ${d.kind === 'lab-report' ? W.sample : W.date}: ${dmy(d.date)}`));
  ops.push(rgb(0.75, 0.1, 0.1), text(40, 30, 9, `${NOTICE}. Invented values for the Synome demo.`));
  if (NOTICE_IN[d.lang]) ops.push(text(40, 18, 9, `${NOTICE_IN[d.lang]}.`));
  ops.push(rgb(0, 0, 0));
  return ops;
}

function table(d, W, y) {
  const ops = [text(40, y, 10, W.test, true), text(300, y, 10, W.result, true), text(380, y, 10, W.unit, true), text(450, y, 10, W.range, true)];
  ops.push(line(40, y - 5, 555, y - 5, 0.4));
  y -= 20;
  for (const [, label, value, unit, low, high] of d.lines) {
    const f = typeof value === 'number' ? flag(value, low, high) : '';
    ops.push(text(40, y, 10, label.length > 48 ? label.slice(0, 47) + '…' : label), text(300, y, 10, `${num(value, d.lang)}${f ? '  ' + f : ''}`, !!f), text(380, y, 10, unit ?? ''), text(450, y, 10, rangeWords(low, high, d.lang)));
    y -= 17;
  }
  ops.push(line(40, y + 8, 555, y + 8, 0.4), text(40, y - 8, 8.5, W.flags));
  return { ops, y: y - 30 };
}

function labPage(p, d) {
  const W = WORDS[d.lang];
  return [...frame(p, d, W.page, W), ...table(d, W, 700).ops];
}

function notePage(p, d) {
  const W = WORDS[d.lang];
  const ops = frame(p, d, d.title, W);
  let y = 700;
  for (const para of d.body) {
    for (const l of wrap(para, 11, 515)) { ops.push(text(40, y, 11, l)); y -= 15; }
    y -= 8;
  }
  if (d.lines) { ops.push(text(40, y - 4, 11, W.results, true)); ops.push(...table(d, W, y - 26).ops); }
  return ops;
}


// ---------- the synthetic "X-ray": a drawn schematic of a right wrist (PA view), labelled as synthetic ----------

function xray(d) {
  const W = 600, H = 760;
  const ops = [rgb(0.03, 0.03, 0.04), rect(0, 0, W, H)];
  const grey = (g, stroke = false) => rgb(g, g, g, stroke);
  // Soft tissue of forearm and hand (wider around the wrist after the injury: swelling).
  const swell = d.drawing === 'fracture' ? 28 : 0;
  ops.push(grey(0.15), `150 0 m 450 0 l ${470 + swell} 340 l ${505 + swell} 430 l 540 640 l 520 760 l 120 760 l 95 600 l ${115 - swell} 430 l ${140 - swell} 340 l h f`);
  ops.push(grey(0.2), `178 0 m 422 0 l 440 360 l 465 440 l 495 640 l 480 760 l 160 760 l 140 600 l 155 430 l 165 360 l h f`);
  // A bone: bright cortex with a darker marrow canal.
  const bone = (outline, canal) => { ops.push(grey(0.84), outline, grey(0.6), canal); };
  // Radius (thumb side, on the left in this view): shaft flaring to the wide distal end at the wrist joint.
  bone('210 0 m 262 0 l 266 240 l 296 330 l 304 386 l 176 390 l 178 330 l 206 240 h f', '226 0 m 246 0 l 248 240 l 270 330 l 204 332 l 224 240 h f');
  // Ulna (little-finger side): narrower, ending with the styloid.
  bone('332 0 m 370 0 l 374 300 l 390 352 l 384 380 l 364 368 l 340 364 l 330 300 h f', '345 0 m 358 0 l 360 300 l 346 300 h f');
  // Carpal bones, two rows.
  for (const [cx, cy, rx, ry] of [[205, 410, 28, 17], [252, 412, 23, 16], [298, 410, 21, 15], [342, 404, 19, 14],
    [198, 450, 22, 17], [242, 455, 22, 18], [287, 455, 22, 18], [331, 448, 21, 16]]) {
    ops.push(grey(0.8), ellipse(cx, cy, rx, ry), grey(0.64), ellipse(cx, cy, rx * 0.6, ry * 0.55));
  }
  // Metacarpals and the start of the fingers (the thumb ray first).
  const rays = [[178, 470, 128, 610, 12], [226, 478, 208, 690, 12], [272, 482, 268, 700, 12], [318, 478, 330, 690, 11], [356, 470, 388, 670, 10]];
  ops.push('1 J');
  for (const [x1, y1, x2, y2, w] of rays) {
    ops.push(grey(0.82, true), `${w * 2} w ${x1} ${y1} m ${x2} ${y2} l S`, grey(0.6, true), `${w * 0.8} w ${x1} ${y1} m ${x2} ${y2} l S`);
    ops.push(grey(0.82), ellipse(x2, y2 + 6, w * 1.3, 10));
    ops.push(grey(0.78, true), `${w * 1.6} w ${x2} ${y2 + 16} m ${x2 + (x2 - x1) * 0.25} ${y2 + 70} l S`);
  }
  ops.push('0 J');
  const fy = 330; // the fracture line, about 2 cm above the joint
  const zigzag = (dy) => `174 ${fy + 6 + dy} m 194 ${fy - 2 + dy} l 214 ${fy + 6 + dy} l 236 ${fy - 1 + dy} l 258 ${fy + 7 + dy} l 280 ${fy} l 300 ${fy + 8} l S`;
  if (d.drawing === 'fracture') ops.push(rgb(0.04, 0.04, 0.04, true), '3.2 w', zigzag(0));
  else {
    ops.push(grey(0.93), ellipse(180, fy + 4, 14, 24), ellipse(296, fy + 6, 14, 24)); // bridging callus on both sides
    ops.push(grey(0.45, true), '1.2 w', zigzag(0));
  }
  // Labels: the side marker, the synthetic label inside the image, the date and the notice.
  ops.push(rgb(1, 1, 1), text(36, 700, 44, 'R', true));
  ops.push(rgb(0.95, 0.8, 0.1), rect(110, 722, 380, 26), rgb(0, 0, 0), text(122, 730, 14, IMAGE_LABEL, true));
  ops.push(rgb(0, 0, 0), rect(0, 0, W, 34), rgb(0.9, 0.9, 0.9), text(20, 13, 10, NOTICE), text(440, 13, 10, `${dmy(d.date)} · PA view`));
  return { width: W, height: H, ops };
}

// ---------- one lab report as a photo: the page slightly turned on a grey desk, drawn at 2x for a sharp image ----------

function photo(p, d) {
  const ops = ['2 0 0 2 0 0 cm', rgb(0.36, 0.34, 0.31), rect(0, 0, 660, 900), rgb(0.27, 0.25, 0.23), rect(0, 0, 660, 60)];
  ops.push('q', '0.9994 0.0349 -0.0349 0.9994 52 18 cm', rgb(0.2, 0.19, 0.18), rect(6, -6, 595, 842), rgb(0.97, 0.96, 0.93), rect(0, 0, 595, 842), rgb(0, 0, 0), ...labPage(p, d), 'Q');
  return { width: 1320, height: 1800, ops };
}

const raster = (pdfFile, out, format) => {
  execFileSync('sips', ['-s', 'format', format, ...(format === 'jpeg' ? ['-s', 'formatOptions', '70'] : []), pdfFile, '--out', out], { stdio: 'ignore' });
};

export function makeDocs(outDir = OUT) {
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(outDir, '.tmp-'));
  const written = [];
  try {
    for (const p of Object.values(PATIENTS)) {
      for (const d of p.documents) {
        const out = path.join(outDir, d.file);
        if (d.kind === 'xray-image') {
          const src = path.join(tmp, d.key + '.pdf');
          fs.writeFileSync(src, pdf([xray(d)]));
          raster(src, out, 'jpeg');
          fs.writeFileSync(path.join(outDir, d.report), reportText(d));
          written.push(d.file, d.report);
          continue;
        }
        const page = { width: 595, height: 842, ops: d.kind === 'lab-report' ? labPage(p, d) : notePage(p, d) };
        if (d.file.endsWith('.png')) {
          const src = path.join(tmp, d.key + '.pdf');
          fs.writeFileSync(src, pdf([photo(p, d)]));
          raster(src, out, 'png');
        } else fs.writeFileSync(out, pdf([page]));
        written.push(d.file);
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return written;
}
// A radiology report as plain text (stored as the X-ray report document's text, and shipped as a .txt file).
export const reportText = (d) => `${NOTICE}\n\n${d.reportText.join('\n\n')}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = makeDocs();
  for (const f of files) console.log(`${f}  ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(1)} KB`);
}
