// Small helpers shared by the panes.

export function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (className) e.className = className;
  return e;
}

export async function fetchOk(url, options) {
  const r = await fetch(url, options);
  if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
  return r;
}

// JSON from the API, or an Error carrying the server's message, code and status.
export async function getJson(url, options) {
  const r = await fetch(url, options);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error ?? `Request failed (${r.status})`), { code: body.code ?? null, status: r.status });
  return body;
}

export const postJson = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// A yes/no question in a <dialog> (lines are plain text). Resolves true for the OK button.
export function ask(title, lines, ok = 'Delete') {
  const d = el('dialog', null, 'ask');
  const form = el('form');
  form.method = 'dialog';
  const yes = el('button', ok);
  yes.value = 'ok';
  const no = el('button', 'Cancel', 'secondary');
  no.value = 'cancel';
  const buttons = el('div', null, 'buttons');
  buttons.append(no, yes);
  form.append(el('h2', title), ...lines.filter(Boolean).map((l) => el('p', l)), buttons);
  d.append(form);
  document.body.append(d);
  d.showModal();
  no.focus();
  return new Promise((resolve) => d.addEventListener('close', () => { resolve(d.returnValue === 'ok'); d.remove(); }));
}


// A short confirmation in the page's status line (aria-live), e.g. "Saved 3 records".
let flashTimer = 0;
export function flash(message) {
  const box = document.getElementById('flash');
  if (!box) return;
  box.textContent = message;
  box.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { box.hidden = true; }, 8000);
}
