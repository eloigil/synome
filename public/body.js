// 3D body pane: loads the atlas chunks into three.js, orbit, click to select, show/hide by system,
// and highlights every mesh that shows the selected graph node.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { selection, select } from './selection.js';
import { asOf, clearAsOf, today } from './time.js';
import { el, fetchOk, getJson } from './util.js';

const COLORS = {
  skeletal: 0xe9e2cf, muscular: 0xb4544c, arterial: 0xd23a32, venous: 0x3d66b0, cardiac: 0xa3263a,
  nervous: 0xf0c94a, sensory: 0xd9a36b, connective: 0xcdbfa8, digestive: 0xd98a6c, respiratory: 0xe3a7a7,
  endocrine: 0x8fbf6a, lymphatic: 0x7bc4b8, urinary: 0xc9b34d, reproductive: 0xc77fb0, integumentary: 0xe8bfa0,
};

// Porcelain: each system colour is pulled this far towards off-white (0 = saturated, 1 = plain white).
const PORCELAIN = 0.95;
const porcelain = (c) => new THREE.Color(c).lerp(new THREE.Color(0xf8f7f4), PORCELAIN);

export async function showBody(container, systemsList, base = '/models/male/', tintBox = null) {
  const atlas = await fetchOk(base + 'atlas.json').then((r) => r.json());
  // The male atlas has chunk URLs absolute to its original site (we take the file name); the female
  // atlas has URLs relative to its folder, including the male chunks its shared parts reuse.
  const chunkUrl = (u) => (u.startsWith('/') ? base + u.split('/').pop() : new URL(u, new URL(base, location.href)).pathname);
  const buffers = await Promise.all(atlas.chunks.map((c) => fetchOk(chunkUrl(c.url)).then((r) => r.arrayBuffer())));
  // A part's own place in this body, where it differs from the chunk's: `tucked` is the offset of its positions in this
  // file (followed by its normals, if atlas.tucked.normals). Male: inner parts that poked out through the skin, moved
  // under it (tools/male_tuck.py). Female: every male part, fitted to her body (tools/female_reskin.py). The
  // chunks keep the original male positions, which both read.
  const tucked = atlas.tucked && await fetchOk(base + atlas.tucked.url).then((r) => r.arrayBuffer());

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  // Transparent canvas: the page's --bg shows through, so the model sits on the page with no visible viewport.
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b9bd, 2.4));
  const sun = new THREE.DirectionalLight(0xfff6ea, 1.2);
  sun.position.set(1.5, 2, 3);
  scene.add(sun);

  const materials = {};
  for (const [system, color] of Object.entries(COLORS)) materials[system] = new THREE.MeshLambertMaterial({ color: porcelain(color) });
  const fallback = new THREE.MeshLambertMaterial({ color: porcelain(0x999999) });
  const highlight = new THREE.MeshLambertMaterial({ color: 0xf6cf9c, emissive: 0xc77a1c, emissiveIntensity: 0.55 });
  // Drawn over everything, so a selected organ shows through the skin and muscles in front of it.
  const xray = new THREE.MeshBasicMaterial({ color: 0xf0a640, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false });
  // Parts linked to the user's abnormal results, active symptoms and conditions, and findings as of the slider's date.
  const tint = new THREE.MeshLambertMaterial({ color: 0xf8e9dc, emissive: 0xe8a070, emissiveIntensity: 0.06 });
  const tintXray = new THREE.MeshBasicMaterial({ color: 0xeba27a, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false });
  const tinted = new Set();
  let tintOverlays = [];
  const restMaterial = (m) => (tinted.has(m) ? tint : materials[m.userData.part.system] ?? fallback);

  // The atlas is already metres and Y-up (converted from BodyParts3D's millimetres, Z-up).
  // ponytail: one draw call per part (~2,234); fine with render-on-demand, use BatchedMesh if frame times suffer.
  const meshes = new Map();
  const box = new THREE.Box3();
  for (const p of atlas.parts) {
    const buf = buffers[p.chunk];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p.tucked == null ? new Float32Array(buf, p.positions, p.vertexCount * 3) : new Float32Array(tucked, p.tucked, p.vertexCount * 3), 3));
    const ownNormals = p.tucked != null && atlas.tucked.normals;
    g.setAttribute('normal', new THREE.BufferAttribute(ownNormals ? new Int16Array(tucked, p.tucked + p.vertexCount * 12, p.vertexCount * 3) : new Int16Array(buf, p.normals, p.vertexCount * 3), 3, true));
    // A part that would run across the open in this body (a muscle across her armpit) has its own, shorter triangle list.
    g.setIndex(new THREE.BufferAttribute(p.tuckedIndices == null ? new Uint32Array(buf, p.indices, p.indexCount) : new Uint32Array(tucked, p.tuckedIndices, p.tuckedIndexCount), 1));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(...p.bounds[0]), new THREE.Vector3(...p.bounds[1]));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, materials[p.system] ?? fallback);
    mesh.matrixAutoUpdate = false;
    mesh.userData.part = p;
    scene.add(mesh);
    meshes.set(p.id, mesh);
    box.union(g.boundingBox.clone().applyMatrix4(mesh.matrix));
  }

  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
  // Start framed from the top of the head to the hips (the upper 54% of the body, where most organs are), with a
  // little room around it.
  const height = (box.max.y - box.min.y) * 0.54;
  const center = box.getCenter(new THREE.Vector3()).setY(box.max.y - height / 2);
  camera.position.set(center.x, center.y, center.z + (height / 2) / Math.tan(THREE.MathUtils.degToRad(17.5)) * 1.12);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.update();

  let queued = false;
  const render = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; renderer.render(scene, camera); });
  };
  controls.addEventListener('change', render);
  // On a wide screen the canvas covers the whole window, behind the other panes (frosted glass, body.css), so the
  // model is never cut at the pane's edge. The camera still treats the pane as its view: the view offset renders the
  // window around it. On a phone (one column, the page scrolls) the canvas is just the pane.
  const wide = matchMedia('(min-width: 721px)');
  const resize = () => {
    const r = container.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const W = wide.matches ? document.documentElement.clientWidth : r.width, H = wide.matches ? innerHeight : r.height;
    renderer.setSize(W, H);
    camera.aspect = r.width / r.height;
    if (wide.matches) camera.setViewOffset(r.width, r.height, -r.left, -r.top, W, H); else camera.clearViewOffset();
    // Where the glass leaves its hole (body.css).
    for (const [k, v] of [['--vr', r.right], ['--vt', r.top], ['--vb', r.bottom]]) document.documentElement.style.setProperty(k, `${v}px`);
    camera.updateProjectionMatrix();
    render();
  };
  new ResizeObserver(resize).observe(container);
  addEventListener('resize', resize);

  // A click (not a drag) picks the nearest visible part.
  const raycaster = new THREE.Raycaster();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    const start = down;
    down = null;
    if (!start || Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = raycaster.intersectObjects([...meshes.values()].filter((m) => m.visible), false)[0];
    if (!hit) return select(null, 'body');
    // A mesh stands for its Structure node in the graph.
    getJson(`/api/part/${encodeURIComponent(hit.object.userData.part.id)}`)
      .then((part) => select(part.structure.id, 'body'), (err) => console.warn(err.message));
  });

  let selected = [], overlays = [], request = 0;
  // Glide the camera to a new framing (ease-out), so the eye follows from the whole body to the organ. A newer
  // flight or the user grabbing the model replaces it; with reduced motion it jumps.
  let flight = 0;
  renderer.domElement.addEventListener('pointerdown', () => { flight++; });
  function flyTo(target, position) {
    const id = ++flight, t0 = performance.now(), fromT = controls.target.clone(), fromP = camera.position.clone();
    const ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
    const step = (now) => {
      if (id !== flight) return;
      const k = ms ? Math.min(Math.max((now - t0) / ms, 0), 1) : 1, e = 1 - (1 - k) ** 3;
      controls.target.lerpVectors(fromT, target, e);
      camera.position.lerpVectors(fromP, position, e);
      controls.update();
      render();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  const clear = () => {
    for (const m of selected) m.material = restMaterial(m);
    for (const o of overlays) scene.remove(o);
    selected = []; overlays = [];
  };
  // Also run once the body has loaded, for a selection made (by search or graph) while it was loading.
  async function show(nodes, source) {
    const mine = ++request;
    let ids = [];
    try { ids = (await Promise.all(nodes.map((id) => getJson(`/api/meshes?id=${encodeURIComponent(id)}`)))).flatMap((r) => r.meshes); }
    catch (err) { console.warn(err.message); }
    if (mine !== request) return;
    // The demo's first selection and one made while the body loaded keep the starting view.
    paint(ids, !['body', 'start', 'load'].includes(source));
  }
  // Highlight these meshes; `frame`: also move the camera to them.
  function paint(ids, frame) {
    clear();
    selected = [...new Set(ids)].map((i) => meshes.get(i)).filter(Boolean);
    applyTint(); // the date's tint steps aside while something is selected
    if (!selected.length) return render();
    const focus = new THREE.Box3();
    for (const m of selected) {
      m.material = highlight;
      // Un-hide the systems of selected parts, otherwise the selection would be invisible.
      if (!m.visible) toggles.get(m.userData.part.system)?.click();
      const o = new THREE.Mesh(m.geometry, xray);
      o.matrixAutoUpdate = false;
      o.matrix.copy(m.matrix);
      o.renderOrder = 10;
      o.userData.of = m;
      scene.add(o);
      overlays.push(o);
      focus.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrix));
    }
    // Frame what was picked elsewhere (graph, search); a click in 3D and a path from Explore keep the user's view.
    if (frame) {
      const sphere = focus.getBoundingSphere(new THREE.Sphere());
      const dist = Math.max(sphere.radius, 0.04) / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.8;
      const dir = camera.position.clone().sub(controls.target).normalize();
      flyTo(sphere.center, sphere.center.clone().addScaledVector(dir, dist));
    }
    render();
  }
  // A selection the person made hides the date's tint (also when it has no place in the body); the demo's own
  // selections (the first one on load, 'start', and the intro's steps) keep it.
  let quiet = false;
  selection.addEventListener('change', ({ detail: { id, source } }) => { quiet = !!id && source !== 'intro' && source !== 'start'; show(id ? [id] : [], source); });
  selection.addEventListener('path', ({ detail: { meshes } }) => { request++; paint(meshes, false); });

  // Tint as of the slider's date. A selection replaces it: only the selected parts are lit, and the tint comes back
  // when the selection is cleared.
  function applyTint() {
    const items = asOf.state?.tint ?? [], on = !quiet && !asOf.none;
    for (const m of tinted) if (!selected.includes(m)) m.material = materials[m.userData.part.system] ?? fallback;
    for (const o of tintOverlays) scene.remove(o);
    tinted.clear(); tintOverlays = [];
    if (on) for (const t of items) for (const id of t.meshes) { const m = meshes.get(id); if (m) tinted.add(m); }
    for (const m of tinted) {
      if (!selected.includes(m)) m.material = tint;
      // Skin wraps the whole body: an overlay on it would wash everything peach, so it is tinted on its surface only.
      if (m.userData.part.system === 'integumentary') continue;
      const o = new THREE.Mesh(m.geometry, tintXray);
      o.matrixAutoUpdate = false;
      o.matrix.copy(m.matrix);
      o.renderOrder = 5;
      o.userData.of = m;
      o.visible = m.visible;
      scene.add(o);
      tintOverlays.push(o);
    }
    if (tintBox) {
      // Each reason is a link to its item in the graph; items with no place in the body are named separately, not as
      // if they were tinted.
      const links = (list) => list.flatMap((t) => t.reasons.map((reason) => {
        const b = el('button', reason, 'link');
        b.type = 'button';
        b.title = 'Show in the graph';
        b.addEventListener('click', () => { select(t.id, 'tint'); document.getElementById('tab-graph')?.click(); });
        return b;
      })).flatMap((b, i) => (i ? [', ', b] : [b]));
      const shown = links(items.filter((t) => t.meshes.some((id) => meshes.has(id))));
      const nowhere = links(items.filter((t) => !t.meshes.some((id) => meshes.has(id))));
      tintBox.hidden = asOf.none || (!items.length && asOf.date === today());
      tintBox.classList.toggle('off', !on);
      const parts = [];
      if (shown.length) { const b = el('b'); b.append(...shown); parts.push(el('span', null, 'swatch'), ` As of ${asOf.state?.date}, ${on ? 'tinted: parts' : 'parts'} linked to `, b); }
      else parts.push(`As of ${asOf.state?.date}: nothing to tint.`);
      if (nowhere.length) { const d = el('div', 'No body location: '); d.append(...nowhere); parts.push(d); }
      if (on) parts.push(el('div', 'Linked through the graph: a result outside its range, an active symptom or condition, or a finding. Not a diagnosis.', 'muted'));
      else {
        const back = el('button', 'Clear the selection', 'link');
        back.type = 'button';
        back.addEventListener('click', () => select(null, 'tint'));
        const d = el('div', 'The tint is hidden while something is selected. ', 'muted');
        d.append(back, ' to show it again.');
        parts.push(d);
      }
      // An X clears the date: no date chosen, nothing tinted, until a date is picked on the timeline again.
      const x = el('button', '×', 'chip clear');
      x.type = 'button';
      x.title = 'Clear the date';
      x.setAttribute('aria-label', 'Clear the date: nothing is tinted');
      x.addEventListener('click', clearAsOf);
      parts.unshift(x);
      tintBox.replaceChildren(...parts);
    }
    render();
  }
  asOf.addEventListener('change', applyTint);

  // Show/hide by system, so inner parts can be reached (e.g. turn skin and muscles off).
  const counts = {}, toggles = new Map();
  const rail = el('button', null, 'rail');
  rail.type = 'button';
  rail.setAttribute('aria-expanded', 'false');
  rail.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/></svg><span>Systems</span>';
  const setSystemsOpen = (o) => { systemsList.classList.toggle('open', o); rail.setAttribute('aria-expanded', String(o)); };
  rail.addEventListener('click', () => setSystemsOpen(!systemsList.classList.contains('open')));
  // The list is a popover: a click elsewhere or Escape closes it.
  document.addEventListener('pointerdown', (e) => { if (!systemsList.contains(e.target)) setSystemsOpen(false); });
  systemsList.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setSystemsOpen(false); rail.focus(); } });
  const list = el('div', null, 'list');
  systemsList.append(rail, list);
  for (const p of atlas.parts) counts[p.system] = (counts[p.system] ?? 0) + 1;
  for (const system of Object.keys(counts).sort()) {
    const label = el('label');
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.checked = true;
    toggle.setAttribute('aria-label', `Show ${system} system (${counts[system]} parts)`);
    toggles.set(system, toggle);
    toggle.dataset.system = system; // the demo intro shows / hides systems by name
    toggle.addEventListener('change', () => {
      for (const m of meshes.values()) if (m.userData.part.system === system) m.visible = toggle.checked;
      // A hidden layer is fully gone: its see-through tint and selection overlays go with it.
      for (const o of [...overlays, ...tintOverlays]) o.visible = o.userData.of.visible;
      render();
    });
    // A row: the name, how many parts, and a switch (the checkbox, drawn as one in body.css).
    toggle.setAttribute('role', 'switch');
    label.append(el('span', system, 'name'), el('span', String(counts[system]), 'count'), toggle);
    list.append(label);
  }
  applyTint();
  if (selection.id) show([selection.id], 'load');
}
