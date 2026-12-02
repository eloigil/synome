# Decimate the HuBMAP HRA united-female GLB and dump every mesh as raw arrays.
# Run headless (Blender 5.x):
#   Blender -b --factory-startup --python tools/female_glb_export.py -- <in.glb> <out-dir>
# Writes <out-dir>/glb-parts.json and <out-dir>/glb-parts.bin. Positions are in the GLB's own
# frame (metres, Y-up, +Z front, +X = body left); tools/build-female.mjs does everything else.
import json, os, sys
import bpy, bmesh
import numpy as np

glb, out = sys.argv[sys.argv.index('--') + 1:][:2]
os.makedirs(out, exist_ok=True)
SKIP = ('VH_F_placenta',)  # pregnancy organs: not part of a general female body

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb, merge_vertices=True)

def path_of(o):
    names = []
    p = o.parent
    while p:
        names.append(p.name)
        p = p.parent
    return list(reversed(names))

# The importer turns glTF Y-up into Blender Z-up: blender (x, y, z) = gltf (x, -z, y).
to_gltf = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], dtype=np.float64)

parts, blob = [], bytearray()
depsgraph = bpy.context.evaluated_depsgraph_get()
for o in sorted((o for o in bpy.context.scene.objects if o.type == 'MESH'), key=lambda o: o.name):
    path = path_of(o)
    if any(s in path or o.name == s for s in SKIP):
        continue
    tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
    if tris == 0:
        continue
    # Many source meshes are unwelded (up to 3 vertices per triangle); decimating those tears
    # holes, so weld coincident vertices first (0.01 mm).
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(o.data)
    bm.free()
    lo = np.array([min(c[i] for c in o.bound_box) for i in range(3)])
    hi = np.array([max(c[i] for c in o.bound_box) for i in range(3)])
    scale = max(o.matrix_world.to_scale())
    diag = float(np.linalg.norm(hi - lo)) * scale
    # Triangle budget grows with the part's size: small parts stay detailed enough, the
    # millions of triangles in teeth/gingiva/eye/breast meshes are cut down hard.
    target = min(tris, 150_000, max(300, round(160_000 * diag * diag)))
    if target < tris:
        m = o.modifiers.new('decimate', 'DECIMATE')
        m.ratio = target / tris
        m.use_collapse_triangulate = True
        depsgraph.update()
    ev = o.evaluated_get(depsgraph)
    mesh = ev.to_mesh()
    mesh.calc_loop_triangles()
    n = len(mesh.vertices)
    co = np.empty(n * 3, dtype=np.float32); mesh.vertices.foreach_get('co', co)
    no = np.empty(n * 3, dtype=np.float32); mesh.vertices.foreach_get('normal', no)
    idx = np.empty(len(mesh.loop_triangles) * 3, dtype=np.uint32); mesh.loop_triangles.foreach_get('vertices', idx)
    mw = np.array(o.matrix_world, dtype=np.float64)
    pos = (co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]) @ to_gltf.T
    nrm = no.reshape(-1, 3) @ np.linalg.inv(mw[:3, :3]) @ to_gltf.T  # inverse-transpose, row vectors
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    # Drop vertices no triangle uses (decimation leaves some), keeping indices valid.
    used = np.unique(idx)
    remap = np.full(n, 0, dtype=np.uint32); remap[used] = np.arange(len(used), dtype=np.uint32)
    pos, nrm, idx = pos[used], nrm[used], remap[idx]
    ev.to_mesh_clear()
    offset = len(blob)
    blob += pos.astype('<f4').tobytes() + nrm.astype('<f4').tobytes() + idx.astype('<u4').tobytes()
    parts.append({'name': o.name, 'path': path, 'offset': offset, 'vertexCount': int(len(pos)),
                  'indexCount': int(len(idx))})

with open(os.path.join(out, 'glb-parts.bin'), 'wb') as f:
    f.write(blob)
with open(os.path.join(out, 'glb-parts.json'), 'w') as f:
    json.dump({'source': os.path.basename(glb), 'parts': parts}, f)
print('exported', len(parts), 'parts,', sum(p['indexCount'] for p in parts) // 3, 'triangles')
