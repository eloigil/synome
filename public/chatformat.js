// Pure helpers shared by the chat pane and the server (no DOM): the stream framing (one JSON object per line), the
// node-reference markers the assistant writes ([[marker:ferritin]] or [[marker:ferritin|my ferritin]]), and a tiny
// safe formatter that turns assistant text into blocks of plain data. The page builds DOM from these with textContent
// only: nothing here is ever HTML.

export const REF = /\[\[([\w:.-]{1,100})(?:\|([^\]\n]{1,80}))?\]\]/g;

// Every distinct id the text refers to.
export const refIds = (text) => [...new Set([...String(text).matchAll(REF)].map((m) => m[1]))];

// A reader for newline-delimited JSON arriving in chunks: push(text) returns the complete objects so far. A line that
// is not JSON is reported as { type: 'error' } instead of throwing.
export function lineReader() {
  let rest = '';
  return {
    push(chunk) {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop();
      return lines.filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return { type: 'error', message: 'The server sent a line that could not be read.' }; } });
    },
    end() { const l = rest.trim(); rest = ''; return l ? this.push(l + '\n') : []; },
  };
}

// Inline pieces of one line: { text }, { bold }, { ref: id, label } (only for ids in `refs`, a map id -> { eid, name });
// an unknown id becomes plain text (its label, or the id).
export function inline(line, refs = {}) {
  const out = [];
  const pushText = (t, bold) => { if (t) out.push(bold ? { bold: t } : { text: t }); };
  const parts = String(line).split(/(\*\*[^*\n]+\*\*)/);
  for (const part of parts) {
    const bold = /^\*\*[^*\n]+\*\*$/.test(part);
    const body = bold ? part.slice(2, -2) : part;
    let at = 0;
    for (const m of body.matchAll(REF)) {
      pushText(body.slice(at, m.index), bold);
      const known = Object.hasOwn(refs, m[1]) ? refs[m[1]] : null;
      if (known) out.push({ ref: known.eid, label: m[2] ?? known.name ?? m[1], ...(known.ai && { ai: true }) }); // ai: knowledge added by AI
      else pushText(m[2] ?? m[1], bold);
      at = m.index + m[0].length;
    }
    pushText(body.slice(at), bold);
  }
  return out;
}

// Blocks: { p: [inline] }, { ol: [[inline]] }, { ul: [[inline]] }, { h: [inline] } (a line starting with "#").
export function formatText(text, refs = {}) {
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) blocks.push({ p: inline(para.join(' '), refs) }); para = []; };
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const ol = /^\d{1,3}[.)]\s+(.*)$/.exec(line), ul = /^[-*•]\s+(.*)$/.exec(line), h = /^#{1,4}\s+(.*)$/.exec(line);
    if (!line) { flush(); continue; }
    if (ol || ul) {
      flush();
      const kind = ol ? 'ol' : 'ul';
      const last = blocks.at(-1);
      const item = inline((ol ?? ul)[1], refs);
      if (last && last[kind]) last[kind].push(item); else blocks.push({ [kind]: [item] });
      continue;
    }
    if (h) { flush(); blocks.push({ h: inline(h[1], refs) }); continue; }
    para.push(line);
  }
  flush();
  return blocks;
}
