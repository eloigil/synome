// Page wiring: first-run profile form, then the 3D body, the graph pane, search and the query console.
import { select, explore } from './selection.js';
import { showBody } from './body.js';
import { showGraph, typeIcon } from './graph.js';
import { setupConsole, EXAMPLES } from './console.js';
import { setupRecords } from './records.js';
import { setupExplore } from './explore.js';
import { setupDashboards } from './dashboards.js';
import { setupChat } from './chat.js';
import { asOf, setAsOf, clearAsOf, recordsChanged, today } from './time.js';
import { el, getJson as api, postJson, flash, ask } from './util.js';

const $ = (id) => document.getElementById(id);

// First run: explore a demo patient (the server copies that demo store and opens the copy), or build your own.
function askProfile(demos) {
  const dialog = $('first-run');
  const form = $('profile-form');
  $('demo-choices').replaceChildren(...demos.map((d) => {
    const b = el('button', `Explore demo patient: ${d.name} (${d.label})`);
    b.type = 'button';
    b.append(el('span', `${d.blurb} Synthetic data.`));
    b.addEventListener('click', () => openDemo(d.id, b));
    return b;
  }));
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

// Switch the server to a demo patient (or back to the own store), then start the page again on it.
async function openDemo(patient, button) {
  if (button) { button.disabled = true; button.firstChild.textContent = 'Opening…'; }
  try {
    await postJson('/api/demo', { patient });
    location.hash = '';
    location.reload();
  } catch (err) {
    if (button) button.disabled = false;
    const box = $('form-error');
    if (box && $('first-run').open) box.textContent = err.message; else flash(err.message);
    throw err;
  }
}

// A demo patient: the banner that always says so, the intro with clickable steps, Switch… and Restore demo.
function setupDemo(demo, demos, { showView, showTab, openConsole, chat }) {
  const banner = $('demo-banner'), intro = $('demo-intro'), switcher = $('demo-switch');
  const button = (text, action, cls = 'secondary') => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; };
  const nodeId = async (id) => (await api(`/api/node?id=${encodeURIComponent(id)}`)).node.id; // a stable id -> element id
  // Every step sets its own as-of date and visible body systems (all shown unless it hides some), so steps work in any order.
  async function run(a) {
    if (a.asOf) setAsOf(a.asOf);
    for (const box of document.querySelectorAll('#systems input[data-system]')) {
      const want = !(a.hide ?? []).includes(box.dataset.system);
      if (box.checked !== want) { box.checked = want; box.dispatchEvent(new Event('change')); }
    }
    if (a.type !== 'dashboards') showView('body');
    if (a.type === 'traceback' || a.type === 'whatif') {
      const id = await nodeId(a.id);
      select(id, 'intro');
      explore({ mode: a.type, id, dir: a.dir, ...(a.hops && { hops: a.hops }) });
    } else if (a.type === 'select') { select(await nodeId(a.id), 'intro'); showTab('graph'); }
    else if (a.type === 'dashboards') showView('dashboards');
    else if (a.type === 'console') openConsole(EXAMPLES.find(([name]) => name === a.example)?.[1]);
    else if (a.type === 'chat') chat.prefill(a.text);
  }
  const key = `synome-intro-closed-${demo.id}`;
  const close = () => { intro.close(); try { localStorage.setItem(key, '1'); } catch {} };
  // The intro: a dark sheet like the demo strip (shell.css .demo-sheet), the patient's story, then the tour as
  // numbered steps; each step closes the intro so its result is in view, and "Intro" in the strip brings it back.
  const X = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const GO = '<svg class="go" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ol = el('ol', null, 'tour');
  for (const step of demo.intro) {
    const li = el('li'), b = button(step.text, () => { intro.close(); run(step.action).catch((err) => flash(err.message)); }, 'step');
    b.insertAdjacentHTML('beforeend', GO);
    li.append(b);
    if (step.action.file) { const a = el('a', 'Open the file', 'file'); a.href = step.action.file; a.target = '_blank'; a.rel = 'noopener'; li.append(a); }
    ol.append(li);
  }
  const shut = button('', close, 'sheet-close');
  shut.innerHTML = X;
  shut.setAttribute('aria-label', 'Close the intro');
  const title = el('h2', demo.name);
  title.id = 'demo-intro-title';
  intro.replaceChildren(shut, el('p', `Demo patient · ${demo.label}`, 'eyebrow'), title, el('p', demo.blurb, 'blurb'),
    el('p', 'Try', 'label'), ol,
    el('p', 'Everything here is invented. Changes stay in a copy: Restore demo starts again. Reopen this with Intro at the top.', 'foot'));
  intro.addEventListener('cancel', () => { try { localStorage.setItem(key, '1'); } catch {} });

  // Switch…: the other demo patient, or the person's own profile; the commands that do the same from a terminal.
  const where = switcher.querySelector('.demo-where'), choices = switcher.querySelector('.buttons'), error = switcher.querySelector('.err');
  where.textContent = `Now on ${demo.name}. Switching keeps this demo copy as it is; your own data is never touched by a demo.`;
  // One row per place to go: the other demo patients, then the person's own profile.
  const choice = (name, sub, go) => { const b = button('', () => go().catch((err) => { error.textContent = err.message; }), 'choice'); b.append(el('b', name), el('span', sub)); b.insertAdjacentHTML('beforeend', GO); return b; };
  choices.replaceChildren(...demos.filter((d) => d.id !== demo.id).map((d) => choice(d.name, `Demo patient · ${d.label}`, () => openDemo(d.id))),
    choice('Your own profile', 'Opens it, or starts one if there is none', () => openDemo('own')));
  switcher.querySelector('.cancel').addEventListener('click', () => switcher.close());

  // A thin dark strip above the app (shell.css): what this is, who, and three small text-and-icon actions.
  const ICO = (d) => `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const act = (text, icon, fn) => { const b = button(text, fn, 'demo-act'); b.insertAdjacentHTML('afterbegin', ICO(icon)); return b; };
  const acts = el('span', null, 'demo-acts');
  acts.append(
    act('Intro', '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>', () => (intro.open ? intro.close() : intro.show())),
    act('Switch…', '<path d="M7 7h13l-4-4M17 17H4l4 4"/>', () => { error.textContent = ''; switcher.showModal(); }),
    act('Restore demo', '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', async () => {
      if (!(await ask('Restore the demo patient?', [`${demo.name} starts again from the original demo data: what you added or changed in this demo copy is discarded.`, 'Your own data is not affected.'], 'Restore demo'))) return;
      try { await postJson('/api/demo/restore', { confirm: true }); location.hash = ''; location.reload(); } catch (err) { flash(err.message); }
    }));
  banner.replaceChildren(el('b', 'Demo patient'), el('span', `${demo.name} (${demo.label}), born ${demo.birthDate} · synthetic data, not a real person`), acts);
  banner.hidden = false;
  let closed = false;
  try { closed = localStorage.getItem(key) === '1'; } catch {}
  if (!closed) intro.show();
  // The starting point: the patient's main symptom, selected.
  nodeId(demo.start).then((id) => select(id, 'start')).catch(() => {});
}

// Search: top matches from the fulltext index as you type; Enter or a click selects one.
function setupSearch(input, list) {
  let results = [], active = -1, timer = 0, request = 0;
  const show = () => {
    list.replaceChildren(...results.map((r, i) => {
      // Its type's icon, the name, then the type ("Calcium · Molecule"), and AI-added at the end when it is.
      const li = el('li'), well = el('span', null, 'type-ico'), text = el('span', null, 'result-text');
      li.id = `search-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      const ico = r.labels.map((l) => typeIcon(l)).find(Boolean);
      if (ico) well.append(ico);
      text.append(el('span', r.name, 'result-name'), el('span', ` · ${r.labels.join(', ')}`, 'result-type'));
      li.append(well, text);
      if (r.ai) li.append(el('span', 'AI-added', 'ai-added'));
      li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
      li.addEventListener('click', () => pick(i));
      return li;
    }));
    list.hidden = !results.length && !input.value.trim();
    if (!results.length && input.value.trim()) list.replaceChildren(el('li', `Nothing named “${input.value.trim()}” in the graph`, 'empty'));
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

// The "as of" timeline: one stop per day with a record, plus today. It shows the stops around the chosen day; the
// arrows step through them, and the chosen stop opens a date picker for any other day.
function setupTime(birthDate) {
  const input = $('asof-date'), stops = $('asof-stops'), prev = $('asof-prev'), next = $('asof-next');
  const fmt = (d) => new Date(`${d}T00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const view = $('asof-view');
  let all = [], at = 0;
  // A mouse wheel scrolls the strip sideways too.
  view.addEventListener('wheel', (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); view.scrollLeft += e.deltaY; } }, { passive: false });
  // The strip holds every stop and scrolls sideways; choosing a stop scrolls it to the middle. It is rebuilt
  // only when the set of days changes, so moving along it animates.
  const sync = () => {
    const days = [...new Set([...(asOf.state?.dates ?? []).filter((d) => d >= birthDate && d <= today()), today(), asOf.date])].sort();
    const rebuilt = days.join() !== all.join();
    if (rebuilt) {
      all = days;
      stops.replaceChildren(...all.map((d) => {
        const li = el('li'), b = el('button');
        b.type = 'button';
        b.append(el('span', d === today() ? 'Today' : fmt(d)));
        b.addEventListener('click', () => (d === asOf.date && !asOf.none ? input.showPicker() : go(d)));
        li.append(b);
        return li;
      }));
    }
    at = asOf.none ? -1 : all.indexOf(asOf.date); // -1: no date chosen, no stop lit
    // Scroll the chosen stop to the middle: the strip's side padding makes stop i sit centred at i stop-widths.
    view.scrollTo({ left: (at < 0 ? all.length - 1 : at) * stops.firstChild.offsetWidth, behavior: !rebuilt && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
    [...stops.children].forEach((li, i) => {
      const b = li.firstChild, on = i === at;
      b.toggleAttribute('aria-current', on); if (on) b.setAttribute('aria-current', 'date');
      b.title = on ? 'Pick another date' : '';
      b.tabIndex = Math.abs(i - at) > 2 ? -1 : 0; // stops off the visible strip stay out of the tab order
    });
    prev.disabled = at === 0; next.disabled = at < 0 || at === all.length - 1;
    input.value = asOf.none ? '' : asOf.date; input.min = birthDate; input.max = today();
  };
  const go = (d) => { setAsOf(d); sync(); };
  prev.addEventListener('click', () => go(all[(at < 0 ? all.length : at) - 1]));
  next.addEventListener('click', () => go(all[at + 1]));
  // Clearing the date in the picker leaves no date chosen.
  input.addEventListener('change', () => { if (!input.value) { clearAsOf(); sync(); } else go(input.value < birthDate ? birthDate : input.value); });
  asOf.addEventListener('change', sync);
  $('time').hidden = false;
  sync();
}

// Settings: one dialog with tabs for the profile, the theme and the Claude API key. open(tab) shows it on that tab.
function setupSettings(me) {
  const dialog = $('settings');
  const tabs = { profile: $('set-tab-profile'), look: $('set-tab-look'), ai: $('set-tab-ai') };
  const show = (name) => {
    for (const [k, b] of Object.entries(tabs)) { b.setAttribute('aria-selected', String(k === name)); $(b.getAttribute('aria-controls')).hidden = k !== name; }
    if (name === 'ai') showKey();
    if (name === 'profile') resetProfile();
  };
  for (const [k, b] of Object.entries(tabs)) b.addEventListener('click', () => show(k));
  const resetProfile = setupProfileChange(me);
  const open = (tab = 'profile') => { show(tab); if (!dialog.open) dialog.showModal(); };
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());
  $('settings-open').addEventListener('click', () => open());
  addEventListener('open-settings', (e) => open(e.detail));
  $('who').textContent = `${me.sex[0].toUpperCase()}${me.sex.slice(1)}, born ${me.birthDate}`;

  // Theme: light, dark, or the computer's (no saved choice; follows it while the page is open).
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch {}
  const apply = () => { document.documentElement.dataset.theme = saved ?? (dark.matches ? 'dark' : 'light'); };
  dark.addEventListener('change', apply);
  const choice = $('set-look');
  choice.querySelector(`input[value=${saved ?? 'system'}]`).checked = true;
  choice.addEventListener('change', (e) => {
    saved = e.target.value === 'system' ? null : e.target.value;
    try { saved ? localStorage.setItem('theme', saved) : localStorage.removeItem('theme'); } catch {}
    apply();
  });

  // The Claude API key: where the one in use comes from (never the key itself), and a field to save a new one. Saving or
  // removing reloads the page, so every AI feature starts again with the new key.
  const keyForm = $('key-form'), status = $('key-status'), err = keyForm.querySelector('.err'), remove = keyForm.querySelector('.remove-key');
  async function showKey() {
    err.textContent = '';
    try {
      const k = await api('/api/settings/key');
      const end = k.hint ? ` ending in …${k.hint}` : '';
      status.textContent = !k.set ? 'No key: the chat, Read with AI, Expand and range lookups are off. Everything else works without one.'
        : k.source === 'file' ? `In use: the key${end} saved in .env in the project folder.`
        : `In use: ANTHROPIC_API_KEY${end} from the environment. A key saved here replaces it.`;
      status.dataset.state = k.set ? 'on' : 'off';
      remove.hidden = k.source !== 'file';
      remove.textContent = k.fromEnvironment ? 'Remove saved key (use the environment\'s)' : 'Remove saved key';
      for (const x of keyForm.elements) x.disabled = !k.editable;
      if (!k.editable) err.textContent = 'This Synome cannot save a key: set ANTHROPIC_API_KEY before starting it.';
    } catch (e) { status.textContent = e.message; }
  }
  const done = (message) => { try { sessionStorage.setItem('synome-flash', message); } catch {} location.reload(); };
  keyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    try { const k = await postJson('/api/settings/key', { key: keyForm.key.value }); keyForm.reset(); done(`Claude API key saved (ending in …${k.hint}).`); }
    catch (e2) { err.textContent = e2.message; }
  });
  remove.addEventListener('click', async () => {
    if (!(await ask('Remove the saved key?', ['It is deleted from .env in the project folder.'], 'Remove'))) return;
    try { const k = await api('/api/settings/key', { method: 'DELETE' }); done(k.set ? 'Saved key removed: using ANTHROPIC_API_KEY from the environment.' : 'Saved key removed: the AI features are off.'); }
    catch (e2) { err.textContent = e2.message; }
  });
  $('settings-open').hidden = false;
}

// Change sex or birth date: check first (what happens to the records), then apply, then reload the page. Returns a
// function that puts the form back to the current profile.
function setupProfileChange(me) {
  const form = $('profile-change');
  const apply = form.querySelector('button[type=submit]'), plan = $('plan'), error = form.querySelector('.err');
  const confirmBoxes = form.querySelectorAll('.reset-confirm');
  const input = () => ({ sex: form.sex.value, birthDate: form.birthDate.value, mode: form.mode.value, confirm: form.confirm.value, dropAdded: form.mode.value === 'reset' && form.dropAdded.checked });
  const stale = () => { apply.disabled = true; plan.replaceChildren(); error.textContent = ''; for (const b of confirmBoxes) b.hidden = form.mode.value !== 'reset'; };
  form.addEventListener('input', stale);
  const check = form.querySelector('.check');
  check.addEventListener('click', async () => {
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
  return () => {
    form.reset();
    form.sex.value = me.sex; form.birthDate.value = me.birthDate;
    const d = new Date();
    form.birthDate.max = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).toLocaleDateString('en-CA');
    stale();
  };
}

try {
  const { profile, demo, demos } = await api('/api/profile');
  const me = profile ?? await askProfile(demos);
  showGraph($('graph'), $('legend'), $('details'));
  // Cmd+K (Ctrl+K off a Mac) jumps to the search box from anywhere, with what is in it selected; the hint in the box
  // shows the right key for this computer.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  document.querySelector('.search-key').textContent = mac ? '⌘K' : 'Ctrl K';
  $('search').title = `Search (${mac ? '⌘K' : 'Ctrl+K'})`;
  addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'k' || !(mac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey || $('search').disabled) return;
    e.preventDefault();
    $('search').focus();
    $('search').select();
  });
  const showTab = setupTabs();
  setupRecords($('records-pane'), { showTab, docDialog: $('doc-dialog') });
  setupTime(me.birthDate);
  setupSettings(me);
  const openConsole = setupConsole($('console'));
  setupExplore($('explore-pane'), { showTab, openConsole });
  const chat = setupChat($('chat-pane'), { showTab, openConsole });
  const showView = setupViews();
  if (demo) setupDemo(demo, demos, { showView, showTab, openConsole, chat });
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
