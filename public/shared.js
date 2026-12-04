// Constants shared by the server (records.js imports this file) and the page, so both sides agree.
// The one label on everything the AI says about an image (chat, graph, records, Explore).
export const AI_OBS_LABEL = 'AI observation, not a diagnosis';
export const SEVERITIES = ['mild', 'moderate', 'severe'];
export const DOC_KINDS = { 'lab-report': 'Lab report', 'medication-list': 'Medication list', note: "Doctor's note", 'xray-image': 'X-ray image', 'xray-report': 'X-ray report', other: 'Other document' };
export const MAX_FILE = 25 * 1024 * 1024;
export const MAX_FILE_TEXT = '25 MB';
// Own keys only: user input such as "__proto__" or "constructor" must never match an inherited property.
export const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
// A typed number: plain decimals with "." or "," as the decimal mark. A single separator followed by exactly three
// digits ("6,500", "1.200"), or several separators ("1,234.5"), could be a thousands separator: ambiguous, never guessed.
// Returns { value } | { ambiguous: [readings] } | { invalid: true } | {} (empty).
export function parseNumber(v) {
  if (v === undefined || v === null || v === '') return {};
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= 1e9 ? { value: v } : { invalid: true };
  if (typeof v !== 'string') return { invalid: true };
  const t = v.trim();
  if (!t) return {};
  let m = /^([-+]?)(\d*)([.,])(\d+)$/.exec(t);
  if (m) {
    const [, sign, int, , frac] = m;
    const dec = Number(`${sign}${int || '0'}.${frac}`);
    if (frac.length === 3 && /^[1-9]\d{0,2}$/.test(int)) return { ambiguous: [dec, Number(`${sign}${int}${frac}`)] };
    return Math.abs(dec) <= 1e9 ? { value: dec } : { invalid: true };
  }
  if (/^[-+]?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(t)) {
    const n = Number(t);
    return Number.isFinite(n) && Math.abs(n) <= 1e9 ? { value: n } : { invalid: true };
  }
  // Digits split by spaces (any Unicode space), zero-width or format characters, tabs, apostrophes or underscores
  // ("1 200", "1'200", "1_200"): never read as one number silently.
  if (/^[-+]?\d+([\p{Zs}\p{Cf}'’_\t]+\d+)+([.,]\d+)?$/u.test(t)) return { ambiguous: [Number(t.replace(/[\p{Zs}\p{Cf}'’_\t]/gu, '').replace(',', '.'))] };
  m = /^([-+]?)\d{1,3}([.,]\d{3})+([.,]\d+)?$/.exec(t);
  if (m && /[.,]/.test(t)) {
    // Several separators: mixed ones (1,234.5 / 1.234,5) most likely end in a decimal mark, repeated ones
    // (1,234,567) are most likely thousands — but neither is guessed: the user retypes the number.
    const last = t.search(/[.,]\d+$/);
    const mixed = t.includes('.') && t.includes(',');
    return { ambiguous: [mixed ? Number(t.slice(0, last).replace(/[.,]/g, '') + '.' + t.slice(last + 1)) : Number(t.replace(/[.,]/g, ''))] };
  }
  return { invalid: true };
}

// Text made only of digits and separators is a number, not a qualitative result ("negative", "trace", "<5").
export const looksNumeric = (v) => typeof v === 'string' && /^\s*[-+]?[\d.,'’_\t\p{Zs}\p{Cf}]*\d[\d.,'’_\t\p{Zs}\p{Cf}]*(e[-+]?\d+)?\s*$/iu.test(v);

// One wording for a result's status everywhere: "High (normal 30–400 µg/L)", "Low (normal at least 15 µg/L)",
// "High (normal up to 5 IU/L)", "In range (normal …)", "No range".
export const STATUS_WORDS = { low: 'Low', high: 'High', normal: 'In range', unknown: 'No range' };
const WORDS = STATUS_WORDS;
// A number for display: a value converted from another unit (more than 2 decimals, e.g. 145.387) is shown to 3
// significant figures, or whole when larger ("145"); anything as typed stays as it is. Stored values stay exact.
export const shown = (n) => (typeof n === 'number' && !Number.isInteger(n) && String(n).split('.')[1]?.length > 2
  ? Number(n.toPrecision(Math.max(3, Math.floor(Math.log10(Math.abs(n))) + 1))) : n);
export const normalText = (low, high, unit) => (low == null && high == null ? ''
  : `${low != null && high != null ? `${shown(low)}–${shown(high)}` : low != null ? `at least ${shown(low)}` : `up to ${shown(high)}`}${unit ? ' ' + unit : ''}`);
export function statusText(status, low, high, unit) {
  const words = own(WORDS, status) ? WORDS[status] : 'No range';
  const n = status === 'unknown' ? '' : normalText(low, high, unit);
  return n ? `${words} (normal ${n})` : words;
}
// A value with its unit; a converted value also as entered: "14 g/dL = 140 g/L".
export const valueWithUnit = (r) => (r.value == null ? r.valueText ?? ''
  : isYesNo(r.unit) && (r.value === 0 || r.value === 1) ? (r.value ? 'positive' : 'negative')
  : `${r.originalUnit ? `${shown(r.originalValue)} ${r.originalUnit} = ` : ''}${shown(r.value)}${r.unit ? ' ' + r.unit : ''}`);

// Yes/no tests (unit "result (0 negative, 1 positive)"): the words "negative" / "positive" mean 0 / 1.
export const isYesNo = (unit) => typeof unit === 'string' && unit.startsWith('result (0 negative, 1 positive)');
export const yesNoValue = (text) => { const w = String(text).trim().toLowerCase(); return w === 'negative' ? 0 : w === 'positive' ? 1 : undefined; };

// The state of a graph node in words, for what if and trace-back: a medicine is taken or not, a symptom or condition
// present or absent, anything else high or low (d > 0: the first).
export const PRESENCE_TYPES = ['Medication', 'Condition', 'Symptom'];
export const stateWord = (type, d) => (type === 'Medication' ? (d > 0 ? 'taken' : 'not taken')
  : PRESENCE_TYPES.includes(type) ? (d > 0 ? 'present' : 'absent') : d > 0 ? 'high' : 'low');
// Labels that take part in the causal network (what if and trace-back start only from these).
export const CAUSAL_TYPES = ['Process', 'Molecule', 'Marker', 'Condition', 'Symptom', 'Medication'];
// "Part of the thyroid feedback loop: …" for one or more loop names.
export const loopNote = (names) => `Part of the ${names.join(' and the ')} loop: the body adjusts this, so a high or low value can be a reaction rather than a cause.`;

// Days as numbers (UTC, no time zone drift): charts, range bands and the as-of line all use these.
export const DAY = 864e5;
export const dayNum = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY;
export const isoDay = (n) => new Date(Math.round(n) * DAY).toISOString().slice(0, 10);

// ---------- knowledge added by AI on demand (grow.js) ----------
// One test for "AI-added": source 'ai' with a run id (AI observations of images are source 'ai' too, but have no run).
export const isAiAdded = (p) => !!p && p.source === 'ai' && !!p.run;
// The same test inside Cypher, for a variable: `${AI_ADDED('n')}`.
export const AI_ADDED = (v) => `(${v}.source = 'ai' AND ${v}.run IS NOT NULL)`;
// A source link as stored and shown: http(s) only, no user name or password in it, no hidden characters; else null.
export function safeUrl(s) {
  if (typeof s !== 'string' || s.length > 500 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(s)) return null;
  try {
    const u = new URL(s.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
// The one wording of what adding knowledge sends (shown next to every action; the chat's notice says it too).
export const GROW_NOTICE = 'Sends the topic, the interest you typed (if any), the unit as written (when adding a test), the body\'s sex and the names of related graph nodes to Anthropic (Claude), no personal values; with web search on, the searches go through Anthropic to its search provider.';
export const RANGE_NOTICE = 'Sends the test\'s name, your age and your sex to Anthropic (Claude), no values; with web search on, the searches go through Anthropic to its search provider.';
