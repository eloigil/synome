// Small helpers shared by the panes.

export function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (className) e.className = className;
  return e;
}

// The store this page was loaded for: the server's store generation, from the first API answer. Every request sends it
// back, so after a switch to another store (or a restore) this page can never read or write the new one by mistake: the
// server answers 409 "stale-page" and the page asks to be reloaded.
let storeToken = null;
export async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers);
  if (storeToken) headers.set('X-Synome-Store', storeToken);
  const r = await fetch(url, { ...options, headers });
  storeToken ??= r.headers.get('X-Synome-Store');
  if (r.status === 409) r.clone().json().then((b) => { if (b?.code === 'stale-page') showStale(); }, () => {});
  return r;
}
function showStale() {
  if (document.getElementById('stale-page')) return;
  const d = el('dialog');
  d.id = 'stale-page';
  const reload = el('button', 'Reload');
  reload.type = 'button';
  reload.addEventListener('click', () => location.reload());
  d.append(el('h2', 'This page is out of date'), el('p', 'This page is out of date (the store was switched). Reload.'), reload);
  d.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(d);
  d.showModal();
}

export async function fetchOk(url, options) {
  const r = await apiFetch(url, options);
  if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
  return r;
}

// JSON from the API, or an Error carrying the server's message, code and status.
export async function getJson(url, options) {
  const r = await apiFetch(url, options);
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
