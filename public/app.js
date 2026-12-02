// Page wiring: first-run profile form, then the 3D body and the details panel.
import { selection } from './selection.js';
import { showBody } from './body.js';

const $ = (id) => document.getElementById(id);

async function api(url, options) {
  const r = await fetch(url, options);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status})`);
  return body;
}

function askProfile() {
  const dialog = $('first-run');
  const form = $('profile-form');
  const d = new Date();
  form.birthDate.max = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).toLocaleDateString('en-CA');
  dialog.addEventListener('cancel', (e) => e.preventDefault()); // the app needs a profile
  dialog.showModal();
  return new Promise((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      button.textContent = 'Building graph…';
      $('form-error').textContent = '';
      try {
        const { profile } = await api('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sex: form.sex.value, birthDate: form.birthDate.value }),
        });
        dialog.close();
        resolve(profile);
      } catch (err) {
        $('form-error').textContent = err.message;
        button.disabled = false;
        button.textContent = 'Build my graph';
      }
    });
  });
}

function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function list(title, items) {
  const frag = document.createDocumentFragment();
  frag.append(el('h3', `${title} (${items.length})`));
  if (!items.length) return frag.append(el('p', 'None', 'muted')), frag;
  const ul = el('ul');
  for (const s of items) {
    const li = el('li', s.name + ' ');
    li.append(el('span', s.fma, 'muted'));
    ul.append(li);
  }
  frag.append(ul);
  return frag;
}

// Details pane: shows the graph node behind the selected mesh.
let lastRequest = 0;
selection.addEventListener('change', async ({ detail: { meshId } }) => {
  const pane = $('details');
  if (!meshId) return pane.replaceChildren(el('p', 'Nothing selected.', 'muted'));
  const request = ++lastRequest;
  pane.replaceChildren(el('p', 'Loading…', 'muted'));
  try {
    const { mesh, structure, parents, children } = await api(`/api/part/${encodeURIComponent(meshId)}`);
    if (request !== lastRequest) return;
    const dl = el('dl');
    const idLabel = structure.fma.startsWith('FMA') ? 'FMA id' : structure.fma.startsWith('UBERON') ? 'UBERON id' : 'Part id';
    for (const [k, v] of [[idLabel, structure.fma], ['Concept', structure.name], ['System', mesh.system], ['Mesh id', mesh.id]]) dl.append(el('dt', k), el('dd', v));
    if (mesh.shared) dl.append(el('dt', 'Model'), el('dd', 'Shared model (male-derived part, fitted to this body)', 'shared'));
    pane.replaceChildren(el('h2', mesh.name), dl, list('Belongs to', parents), list('Contains', children));
  } catch (err) {
    if (request === lastRequest) pane.replaceChildren(el('p', err.message));
  }
});

try {
  const { profile } = await api('/api/profile');
  const me = profile ?? await askProfile();
  $('who').textContent = `${me.sex}, born ${me.birthDate}`;
  $('note').hidden = me.sex !== 'female';
  await showBody($('view'), $('systems'), `/models/${me.sex}/`);
  $('status').remove();
} catch (err) {
  $('status').textContent = err.message;
}
