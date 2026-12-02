// Page wiring: first-run profile form, then the 3D body, the graph pane, search and the query console.
import { select } from './selection.js';
import { showBody } from './body.js';
import { showGraph } from './graph.js';
import { setupConsole } from './console.js';
import { el, getJson as api } from './util.js';

const $ = (id) => document.getElementById(id);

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

// Search: top matches from the fulltext index as you type; Enter or a click selects one.
function setupSearch(input, list) {
  let results = [], active = -1, timer = 0, request = 0;
  const show = () => {
    list.replaceChildren(...results.map((r, i) => {
      const li = el('li', r.name + ' ');
      li.id = `search-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      li.append(el('span', r.labels.join(', '), 'muted'));
      li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
      li.addEventListener('click', () => pick(i));
      return li;
    }));
    list.hidden = !results.length && !input.value.trim();
    if (!results.length && input.value.trim()) list.replaceChildren(el('li', 'No matches', 'muted'));
    input.setAttribute('aria-expanded', String(!list.hidden));
    if (active >= 0) input.setAttribute('aria-activedescendant', `search-${active}`); else input.removeAttribute('aria-activedescendant');
  };
  const pick = (i) => {
    if (!results[i]) return;
    select(results[i].id, 'search');
    input.value = results[i].name;
    results = []; active = -1; list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++request;
      const q = input.value.trim();
      if (!q) { results = []; active = -1; return show(); }
      try {
        const body = await api(`/api/search?q=${encodeURIComponent(q.slice(0, 200))}`);
        if (mine !== request) return;
        results = body.results; active = results.length ? 0 : -1;
        show();
      } catch (err) { console.warn(err.message); }
    }, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) active = (active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      show();
    } else if (e.key === 'Enter') { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape') { results = []; list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
  });
  input.addEventListener('blur', () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); });
}

try {
  const { profile } = await api('/api/profile');
  const me = profile ?? await askProfile();
  $('who').textContent = `${me.sex}, born ${me.birthDate}`;
  $('note').hidden = me.sex !== 'female';
  showGraph($('graph'), $('legend'), $('details'));
  setupSearch($('search'), $('search-results'));
  const openConsole = setupConsole($('console'));
  $('open-console').addEventListener('click', openConsole);
  $('open-console').hidden = false;
  $('search').disabled = false;
  await showBody($('view'), $('systems'), `/models/${me.sex}/`);
  $('status').remove();
} catch (err) {
  $('status').textContent = err.message;
}
