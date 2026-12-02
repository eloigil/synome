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
