// Page wiring: first-run profile form, then the 3D body, the graph pane, search and the query console.
import { select } from './selection.js';
import { showBody } from './body.js';
import { showGraph } from './graph.js';
import { setupConsole } from './console.js';
import { setupRecords } from './records.js';
import { setupExplore } from './explore.js';
import { setupDashboards } from './dashboards.js';
import { setupChat } from './chat.js';
import { asOf, setAsOf, recordsChanged, today } from './time.js';
import { el, getJson as api, postJson, flash } from './util.js';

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
      if (r.ai) li.append(' ', el('span', 'AI-added', 'ai-added'));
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

// Graph | My records | Explore tabs on the right pane.
function setupTabs() {
  const tabs = { graph: $('tab-graph'), records: $('tab-records'), explore: $('tab-explore') };
  const show = (name) => {
    for (const [k, b] of Object.entries(tabs)) {
      b.setAttribute('aria-selected', String(k === name));
      $(b.getAttribute('aria-controls')).hidden = k !== name;
    }
  };
  for (const [k, b] of Object.entries(tabs)) b.addEventListener('click', () => show(k));
  return show;
}

// Body | Dashboards. Both stay in the page (the hidden one is display: none), so switching keeps the selection, the
// as-of date and the loaded 3D model. The URL hash (#dashboards) links to a view.
function setupViews() {
  const views = { body: [$('view-body'), $('body-view')], dashboards: [$('view-dash'), $('dashboards')] };
  let dash = null;
  const show = (name, push = true) => {
    if (!Object.hasOwn(views, name)) name = 'body';
    for (const [k, [tab, panel]] of Object.entries(views)) { tab.setAttribute('aria-selected', String(k === name)); panel.hidden = k !== name; }
    if (push && location.hash !== (name === 'body' ? '' : '#dashboards')) history.replaceState(null, '', name === 'body' ? location.pathname : '#dashboards');
    if (name === 'dashboards') (dash ??= setupDashboards($('dashboards'), { showView: show })).shown();
  };
  for (const [k, [tab]] of Object.entries(views)) tab.addEventListener('click', () => show(k));
  window.addEventListener('hashchange', () => show(location.hash === '#dashboards' ? 'dashboards' : 'body', false));
  return show;
}

// The "as of" slider: from the first record (or birth) to today, one step per day; a date input and Today button.
function setupTime(birthDate) {
  const range = $('asof-range'), input = $('asof-date');
  const day = (d) => Date.UTC(...d.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0))) / 864e5;
  const iso = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const sync = () => {
    const first = asOf.state?.first && asOf.state.first > birthDate ? asOf.state.first : birthDate;
    range.min = day(first); range.max = day(today());
    range.value = day(asOf.date);
    input.value = asOf.date; input.min = birthDate; input.max = today();
    range.setAttribute('aria-valuetext', asOf.date);
  };
  range.addEventListener('input', () => { asOf.date = iso(Number(range.value)); input.value = asOf.date; setAsOf(asOf.date); });
  input.addEventListener('change', () => { if (input.value) setAsOf(input.value < birthDate ? birthDate : input.value); });
  $('asof-today').addEventListener('click', () => setAsOf(today()));
  asOf.addEventListener('change', sync);
  sync();
  $('time').hidden = false;
}

// Change sex or birth date: check first (what happens to the records), then apply, then reload the page.
function setupProfileChange(me) {
  const dialog = $('profile-dialog'), form = dialog.querySelector('form');
  const apply = form.querySelector('button[type=submit]'), plan = $('plan'), error = dialog.querySelector('.err');
  const confirmBoxes = dialog.querySelectorAll('.reset-confirm');
  const input = () => ({ sex: form.sex.value, birthDate: form.birthDate.value, mode: form.mode.value, confirm: form.confirm.value, dropAdded: form.mode.value === 'reset' && form.dropAdded.checked });
  const stale = () => { apply.disabled = true; plan.replaceChildren(); error.textContent = ''; for (const b of confirmBoxes) b.hidden = form.mode.value !== 'reset'; };
  form.addEventListener('input', stale);
  $('edit-profile').addEventListener('click', () => {
    form.reset();
    form.sex.value = me.sex; form.birthDate.value = me.birthDate;
    const d = new Date();
    form.birthDate.max = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).toLocaleDateString('en-CA');
    stale();
    dialog.showModal();
  });
  dialog.querySelector('.cancel').addEventListener('click', () => dialog.close());
  dialog.querySelector('.check').addEventListener('click', async () => {
    error.textContent = '';
    try {
      const p = await postJson('/api/profile/change', { ...input(), dryRun: true });
      const list = (title, items) => { const box = el('div'); box.append(el('b', title)); const ul = el('ul'); for (const i of items.slice(0, 12)) ul.append(el('li', i)); if (items.length > 12) ul.append(el('li', `and ${items.length - 12} more`)); box.append(ul); return box; };
      const parts = [el('p', `From ${p.from.sex}, born ${p.from.birthDate} to ${p.to.sex}, born ${p.to.birthDate}. You have ${p.records} record(s), ${p.documents} document(s), ${p.charts} pinned chart(s), ${p.hypotheses} saved hypothes${p.hypotheses === 1 ? 'is' : 'es'} and ${p.observations} AI observation(s) of images.`)];
      const keep = form.mode.value === 'keep';
      if (keep && p.otherSex.length) parts.push(list('These records point at things the new body does not have. They are kept and flagged:', p.otherSex));
      if (keep && p.beforeBirth.length) parts.push(list('These are dated before the new birth date. Correct them first, or reset:', p.beforeBirth));
      parts.push(el('p', keep ? 'Results judged against the graph\'s range are re-checked for the new sex and age. Pinned charts, saved hypotheses, AI observations and knowledge added by AI are kept.' : `Reset deletes every record, document, pinned chart, saved hypothesis and AI observation. Their files are deleted from disk too, except those that one of the last 3 store backups still uses. Knowledge added by AI is ${form.dropAdded.checked ? 'deleted too' : 'kept'}.`, keep ? 'muted' : 'err'));
      plan.replaceChildren(...parts);
      apply.disabled = keep && p.beforeBirth.length > 0;
    } catch (err) { error.textContent = err.message; }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    apply.disabled = true;
    apply.textContent = 'Rebuilding…';
    try {
      const r = await postJson('/api/profile/change', input());
      if (r.unchanged) {
        plan.replaceChildren(el('p', 'Nothing to change: this is already your sex and birth date.'));
        apply.textContent = 'Apply';
        return;
      }
      const message = `Profile changed. A backup of the previous store was saved next to your store file as ${r.backup}. ${r.recomputed.changed} result status(es) changed.`;
      plan.replaceChildren(el('p', `${message} Reloading…`));
      flash(message);
      try { sessionStorage.setItem('synome-flash', message); } catch {}
      setTimeout(() => location.reload(), 2500);
    } catch (err) {
      error.textContent = `${err.message} Nothing was changed.`;
      apply.textContent = 'Apply';
      apply.disabled = false;
    }
  });
}

try {
  const { profile } = await api('/api/profile');
  const me = profile ?? await askProfile();
  $('who').textContent = `${me.sex}, born ${me.birthDate}`;
  $('note').hidden = me.sex !== 'female';
  showGraph($('graph'), $('legend'), $('details'));
  // The systems list folds into a "Systems" toggle when the 3D pane is narrow (it would cover the body).
  const systems = $('systems'), fold = el('button', 'Systems', 'chip');
  fold.type = 'button';
  fold.setAttribute('aria-expanded', 'false');
  fold.addEventListener('click', () => { const o = systems.classList.toggle('open'); fold.setAttribute('aria-expanded', String(o)); });
  systems.prepend(fold);
  new ResizeObserver(() => systems.classList.toggle('narrow', $('view').clientWidth < 380)).observe($('view'));
  const showTab = setupTabs();
  setupRecords($('records-pane'), { showTab, docDialog: $('doc-dialog') });
  setupTime(me.birthDate);
  setupProfileChange(me);
  const openConsole = setupConsole($('console'));
  setupExplore($('explore-pane'), { showTab, openConsole });
  setupChat($('chat-pane'), { showTab, openConsole });
  $('edit-profile').hidden = false;
  const showView = setupViews();
  const first = recordsChanged(); // first state of the person (today)
  try { const m = sessionStorage.getItem('synome-flash'); if (m) { sessionStorage.removeItem('synome-flash'); flash(m); } } catch {}
  setupSearch($('search'), $('search-results'));
  $('open-console').addEventListener('click', () => openConsole());
  $('open-console').hidden = false;
  $('search').disabled = false;
  // Opened at #dashboards: show it once the first state has arrived, so the dashboard is fetched once.
  if (location.hash === '#dashboards') first.then(() => showView('dashboards', false));
  await showBody($('view'), $('systems'), `/models/${me.sex}/`, $('tint'));
  $('status').remove();
} catch (err) {
  $('status').textContent = err.message;
}
