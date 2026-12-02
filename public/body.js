// 3D body pane: loads the atlas chunks into three.js, orbit, click to select, show/hide by system.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { selection, select } from './selection.js';

const COLORS = {
  skeletal: 0xe9e2cf, muscular: 0xb4544c, arterial: 0xd23a32, venous: 0x3d66b0, cardiac: 0xa3263a,
  nervous: 0xf0c94a, sensory: 0xd9a36b, connective: 0xcdbfa8, digestive: 0xd98a6c, respiratory: 0xe3a7a7,
  endocrine: 0x8fbf6a, lymphatic: 0x7bc4b8, urinary: 0xc9b34d, reproductive: 0xc77fb0, integumentary: 0xe8bfa0,
};

export async function showBody(container, systemsList, base = '/models/male/') {
  const atlas = await fetchOk(base + 'atlas.json').then((r) => r.json());
  // The male atlas has chunk URLs absolute to its original site (we take the file name); the female
  // atlas has URLs relative to its folder, including the male chunks its shared parts reuse.
  const chunkUrl = (u) => (u.startsWith('/') ? base + u.split('/').pop() : new URL(u, new URL(base, location.href)).pathname);
  const buffers = await Promise.all(atlas.chunks.map((c) => fetchOk(chunkUrl(c.url)).then((r) => r.arrayBuffer())));

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x15181d);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1, 2, 3);
  scene.add(sun);

  const materials = {};
  for (const [system, color] of Object.entries(COLORS)) materials[system] = new THREE.MeshLambertMaterial({ color });
  const fallback = new THREE.MeshLambertMaterial({ color: 0x999999 });
  const highlight = new THREE.MeshLambertMaterial({ color: 0xffe14d, emissive: 0x806000 });

  // The atlas is already metres and Y-up (converted from BodyParts3D's millimetres, Z-up).
  // ponytail: one draw call per part (~2,234); fine with render-on-demand, use BatchedMesh if frame times suffer.
  const meshes = new Map();
  const box = new THREE.Box3();
  for (const p of atlas.parts) {
    const buf = buffers[p.chunk];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, p.positions, p.vertexCount * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Int16Array(buf, p.normals, p.vertexCount * 3), 3, true));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, p.indices, p.indexCount), 1));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(...p.bounds[0]), new THREE.Vector3(...p.bounds[1]));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, materials[p.system] ?? fallback);
    mesh.matrixAutoUpdate = false;
    // Shared parts of the female body are male geometry placed by a fitted matrix.
    if (p.matrix) mesh.matrix.fromArray(p.matrix);
    mesh.userData.part = p;
    scene.add(mesh);
    meshes.set(p.id, mesh);
    box.union(g.boundingBox.clone().applyMatrix4(mesh.matrix));
  }

  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
  const center = box.getCenter(new THREE.Vector3());
  const height = box.max.y - box.min.y;
  camera.position.set(center.x, center.y, center.z + (height / 2) / Math.tan(THREE.MathUtils.degToRad(17.5)) * 1.15);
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
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  }).observe(container);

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
    select(hit ? hit.object.userData.part.id : null);
  });

  let selected = null;
  selection.addEventListener('change', ({ detail }) => {
    if (selected) selected.material = materials[selected.userData.part.system] ?? fallback;
    selected = meshes.get(detail.meshId) ?? null;
    if (selected) selected.material = highlight;
    render();
  });

  // Show/hide by system, so inner parts can be reached (e.g. turn skin and muscles off).
  const counts = {};
  for (const p of atlas.parts) counts[p.system] = (counts[p.system] ?? 0) + 1;
  for (const system of Object.keys(counts).sort()) {
    const label = document.createElement('label');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = true;
    toggle.addEventListener('change', () => {
      for (const m of meshes.values()) if (m.userData.part.system === system) m.visible = toggle.checked;
      render();
    });
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = '#' + (COLORS[system] ?? 0x999999).toString(16).padStart(6, '0');
    label.append(toggle, swatch, `${system} (${counts[system]})`);
    systemsList.append(label);
  }
  render();
}

async function fetchOk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
  return r;
}
