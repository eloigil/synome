# Basic underwear for the body models: briefs (both) and a bandeau bra (female). Not anatomy: it shows with the skin.
# Each garment lies on a membrane over the skin, found by rays from inside the body (see garment()), a few millimetres
# off the skin, and has a little thickness. The bra is that membrane cut to shape() by planes. The briefs are a
# MakeHuman community asset (CC BY 4.0, see the ATTRIBUTION.md of each model) pressed onto it: its .obj is read from
# raw/makehuman-clothes/<asset>/ (asset pack pants03, https://static.makehumancommunity.org/assets/assetpacks/pants03.html).
# Run headless (Blender 5.x):
#   Blender -b --factory-startup --python tools/underwear.py -- [render-dir]
# Writes public/models/<sex>/underwear.bin and the `underwear` entry of its atlas.json (positions float32,
# normals int16 normalised, indices uint32, like the chunks). With a render dir, also renders checks there.
import json, os, sys
import bpy, bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'models')
CLOTHES = os.path.join(ROOT, '..', '..', 'raw', 'makehuman-clothes')
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
RENDERS = args[0] if args else None

OFFSET = 0.0035  # fabric stands this far off the skin
THICK = 0.0015

# Where each garment is, in the atlas frame (metres, Y-up, +Z front, +X body left). Its outline is shape(), or that of
# `model`, scaled to stand between the heights `fit` (see fitted()). `crotch`: the skin's lowest point between the legs. `relax`, `envelope`: how far the fabric spans hollows and clears bumps
# (grid cells). The rest is garment().
GARMENTS = {
    'male': [
        dict(id='underwear-briefs', name='Briefs', model='mindfront_male_swimming_trunks_03/m_swimming_trunks_03.obj',
             fit=(0.76, 0.935), level=0.8, crotch=0.793, centre=(0, 0.84, 0), poles='x', elev=(-90, 90),
             pouch=dict(x=0.06, y=(0.74, 0.90), z=0.02, wide=(0.02, 0.075), high=(0.79, 0.87), close=(3, 60),
                        genitals=dict(x=0.045, y=(0.74, 0.87), z=0.03), flatten=0.4),
             relax=250, envelope=6, sides=(0.10, 0.17)),
    ],
    'female': [
        dict(id='underwear-briefs', name='Briefs', model='mindfront_male_swimming_trunks_03/m_swimming_trunks_03.obj',
             fit=(0.757, 0.915), level=0.8, gusset=(0.5, 0.07), crotch=0.764, centre=(0, 0.84, 0), poles='x', elev=(-90, 90)),
        dict(id='underwear-bra', name='Bra', back=(1.14, 1.19), front=(1.122, 1.26), strap=0.1, ceiling=1.40, hug=1.30, sides=(0.135, 0.17),
             centre=(0, 1.185, 0), elev=(-60, 86), rows=150, relax=150),
    ],
}


def load_skin(sex):
    a = json.load(open(os.path.join(ROOT, sex, 'atlas.json')))
    p = next(p for p in a['parts'] if p['name'] == 'Skin')
    url = a['chunks'][p['chunk']]['url']
    path = os.path.join(ROOT, sex, url.split('/')[-1] if url.startswith('/') else url)
    b = open(path, 'rb').read()
    v = np.frombuffer(b, np.float32, p['vertexCount'] * 3, p['positions']).reshape(-1, 3).astype(np.float64)
    i = np.frombuffer(b, np.uint32, p['indexCount'], p['indices']).reshape(-1, 3)
    return a, v, i


def shape(g, p, c):
    # The garment's outline: positive inside it, zero on its edge. `c`: the body's axis here.
    x, y = abs(p.x), p.y
    a = abs(np.arctan2(p.x, p.z - c.z))  # bearing round the body, 0 = front
    front = (1 + np.cos(a)) / 2  # 1 at the front, 0 at the back
    # Bra: a narrow band round the back that widens at the front into two cups, each rising to a point at its strap;
    # the straps go straight up over the shoulders and down to the band.
    t = min(max((np.radians(85) - a) / np.radians(30), 0), 1)
    f = t * t * (3 - 2 * t)  # 0 round the back, 1 across the front
    cup = max(1 - abs(x - g['strap']) / 0.085, 0) ** 0.8
    top = g['back'][1] + (g['front'][1] - g['back'][1]) * f * cup
    bottom = g['back'][0] + (g['front'][0] - g['back'][0]) * f
    band = min(top - y, y - bottom)
    strap = min(0.011 - abs(x - g['strap']), y - g['back'][0] - 0.02)
    return max(band, strap)


def sample(g, d, *grids):
    # Each grid of garment() (rays with their poles at the hips) read along the unit directions d, between its rays.
    NE, NA = grids[0].shape
    e = (np.degrees(np.arcsin(np.clip(d[:, 0], -1, 1))) - g['elev'][0]) / (g['elev'][1] - g['elev'][0]) * (NE - 1)
    a = np.arctan2(-d[:, 1], d[:, 2]) % (2 * np.pi) / (2 * np.pi) * NA
    e0, a0 = np.clip(np.floor(e).astype(int), 0, NE - 2), np.floor(a).astype(int) % NA
    fe, fa = e - e0, a - np.floor(a)
    return [(x[e0, a0] * (1 - fa) + x[e0, (a0 + 1) % NA] * fa) * (1 - fe) + (x[e0 + 1, a0] * (1 - fa) + x[e0 + 1, (a0 + 1) % NA] * fa) * fe for x in grids]


def pressed(g, P):
    # Under flattened briefs (pouch `flatten`) the genitals are pressed in to fit: along each ray where the skin
    # stood beyond the fabric, what lies between 2 cm under the body's surface without them (`inner`) and that skin
    # (`outer`) is squeezed in proportion to end just under that surface (`limit`: where the briefs do not reach, it
    # is then under the thigh's skin too). Points past that skin (a thigh) stay.
    c, inner, outer, limit = g['press']
    d = P - c
    r = np.linalg.norm(d, axis=1)
    i, o, l = sample(g, d / np.maximum(r, 1e-9)[:, None], inner, outer, limit)
    move = (o > l + 1e-4) & (r > i) & (r < o + 0.01) & (i > 0)
    r2 = np.where(move, np.minimum(i + (r - i) * (l - i) / np.maximum(o - i, 1e-6), l), r)
    return np.where(move[:, None], c + d * (r2 / np.maximum(r, 1e-9))[:, None], P)


def fitted(g, c, D, cur):
    # The model's widest piece (not its drawstring), subdivided, scaled to the box of the membrane `cur` between the
    # heights `fit`, then each point moved along its ray from `c` onto the membrane (the ray grid of garment(), poles
    # at the hips). So the model gives the cut and the membrane the fit.
    V, F = [], []
    for line in open(os.path.join(CLOTHES, g['model'])):
        if line.startswith('v '): V.append([float(x) for x in line.split()[1:4]])
        elif line.startswith('f '): F.append([int(t.split('/')[0]) - 1 for t in line.split()[1:]])
    piece = list(range(len(V)))
    def find(i):
        while piece[i] != i:
            piece[i] = piece[piece[i]]; i = piece[i]
        return i
    for f in F:
        for i in f[1:]: piece[find(i)] = find(f[0])
    box = {}  # the piece that reaches furthest: a drawstring has more points than the garment
    for i, p in enumerate(V):
        lo, hi = box.setdefault(find(i), (list(p), list(p)))
        lo[:], hi[:] = map(min, lo, p), map(max, hi, p)
    main = max(box, key=lambda k: sum((h - l) ** 2 for l, h in zip(*box[k])))
    F = [f for f in F if find(f[0]) == main]
    me = bpy.data.meshes.new('model')
    me.from_pydata(V, [], F)
    ob = bpy.data.objects.new('model', me)
    bpy.context.collection.objects.link(ob)
    ob.modifiers.new('subdivide', 'SUBSURF').levels = g.get('subdivide', 2)
    ob.modifiers.new('tri', 'TRIANGULATE')
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    P = np.empty(len(ev.vertices) * 3); ev.vertices.foreach_get('co', P); P = P.reshape(-1, 3)
    T = np.empty(len(ev.polygons) * 3, np.int32); ev.polygons.foreach_get('vertices', T)
    bpy.data.objects.remove(ob)
    used = np.unique(T)  # the other pieces' points are still there
    lo, hi = P[used].min(0), P[used].max(0)
    S = np.array(c) + cur[..., None] * D  # the membrane between those heights: the box the model is scaled to
    S = S[(cur > 0) & (S[..., 1] > g['fit'][0]) & (S[..., 1] < g['fit'][1])]
    lo2, hi2 = np.array([-np.abs(S[:, 0]).max(), g['fit'][0], S[:, 2].min()]), np.array([np.abs(S[:, 0]).max(), g['fit'][1], S[:, 2].max()])
    P = (P - lo) / (hi - lo) * (hi2 - lo2) + lo2
    if 'level' in g:  # a waist that dips at the front is raised there by that share of the dip, from mid height up
        n = 48
        b = np.arctan2(P[:, 0], P[:, 2] - c.z) % (2 * np.pi) / (2 * np.pi) * n
        top = np.array([P[used][b[used].astype(int) % n == k, 1].max() for k in range(n)])
        for _ in range(3):
            top = np.mean([np.roll(top, k) for k in (-1, 0, 1)], axis=0)
        top = np.interp(b, np.arange(n) + 0.5, top, period=n)
        t = np.clip((P[:, 1] - c.y) / (top - c.y), 0, 1)
        P[:, 1] += g['level'] * (g['fit'][1] - top) * t * t * (3 - 2 * t)
    if 'gusset' in g:  # the front narrowed to that share at the bottom, back to full width that far up: her thighs
        t = np.clip((P[:, 1] - g['fit'][0]) / g['gusset'][1], 0, 1)  # meet, and a man's gusset would lie on them
        f = np.clip((P[:, 2] - c.z) / 0.03, 0, 1)
        P[:, 0] *= 1 - (1 - g['gusset'][0]) * (1 - t * t * (3 - 2 * t)) * f * f * (3 - 2 * f)
    d = P - np.array(c)
    d /= np.linalg.norm(d, axis=1)[:, None]
    P = np.array(c) + d * sample(g, d, cur)[0][:, None]
    return [Vector(p) for p in P], [tuple(t) for t in T.reshape(-1, 3).tolist()]


def garment(g, v, tree):
    # Rays from a point inside the body (`centre`) on a grid of directions, like latitude and longitude. The bra's
    # poles are up and down (it is a ring round the chest); the briefs' are at the hips (`poles='x'`), so the crotch
    # is on the grid's equator, evenly sampled. Each ray lands where it leaves the skin (past both walls of the male's
    # double-walled skin) or, in the `pouch` box (|x| below x, y between, z above), on the farthest skin it meets, so
    # the genitals are covered as one bulge.
    c = Vector(g['centre'])
    mid = v[(np.abs(v[:, 0]) < 0.01) & (np.abs(v[:, 1] - c.y) < 0.01)]
    c.z = (mid[:, 2].min() + mid[:, 2].max()) / 2
    NA, NE = 240, g.get('rows', 110)
    az = np.linspace(0, 2 * np.pi, NA, endpoint=False)[None, :]
    el = np.radians(np.linspace(*g['elev'], NE))[:, None]
    if g.get('poles') == 'x':  # longitude 0 = front, a quarter turn = down
        D = np.stack([np.sin(el) + 0 * az, -np.cos(el) * np.sin(az), np.cos(el) * np.cos(az)], -1)
    else:
        D = np.stack([np.cos(el) * np.sin(az), np.sin(el) + 0 * az, np.cos(el) * np.cos(az)], -1)
    box = g.get('pouch')
    inbox = lambda q: box and abs(q.x) < box['x'] and box['y'][0] < q.y < box['y'][1] and q.z > box['z']
    r = np.full((NE, NA), np.nan)
    pouched = np.zeros((NE, NA), bool)
    for a in range(NE):
        for b in range(NA):
            d = Vector(D[a, b])
            ts, o = [], c.copy()
            while True:
                hit = tree.ray_cast(o, d, 0.35)
                if hit[0] is None:
                    break
                ts.append(((hit[0] - c).length, hit[0]))
                o = hit[0] + d * 1e-5
            if not ts:
                continue
            k = 0
            while k + 1 < len(ts) and ts[k + 1][0] - ts[k][0] < 0.005:
                k += 1
            out = ts[k][0]
            for t, q in ts:
                if inbox(q) and t > out:
                    out = t
                    pouched[a, b] = True
            if c.y + out * d.y < g.get('ceiling', 9):  # not the neck or head, seen from the chest
                r[a, b] = out
    # A ray that slips through a gap in the skin lands on a hand or an arm: drop what is far beyond its neighbours.
    near = np.nanmedian([np.roll(np.roll(r, da, 0), db, 1) for da in (-2, 0, 2) for db in (-2, 0, 2)], axis=0)
    r[r > near + 0.03] = np.nan
    ok = ~np.isnan(r)
    floor = np.where(ok, r + OFFSET, 0)
    # Between the legs the fabric is a flat gusset just under the skin at `crotch`: rays that run down a thigh (they
    # leave the skin below the crotch, or not at all) stop at it instead. It carries on inside the thighs, unseen.
    if 'crotch' in g:
        ys = c.y + np.where(ok, r, 0) * D[..., 1]
        flat = (D[..., 1] < -0.34) & (~ok | (ys < g['crotch'] - 0.006)) & ~pouched
        floor[flat] = ((c.y - g['crotch'] + OFFSET) / -np.minimum(D[..., 1], -0.1))[flat]
        ok = ok | flat
    skin = floor.copy()
    # Fabric clears small bumps (nipples, the glans) rather than tenting on them: lift the floor to a smooth envelope,
    # a max filter then a blur no wider than it, so it never drops below the skin.
    def drape(skin, k, n):
        def windows(x):  # every (2k+1)^2 shift: longitude wraps, latitude is padded with its edge rows
            p = np.pad(x, ((k, k), (0, 0)), mode='edge')
            return [np.roll(p, db, 1)[k + da:k + da + x.shape[0]] for da in range(-k, k + 1) for db in range(-k, k + 1)]
        env = np.max(windows(skin), axis=0)
        env = np.mean(windows(env), axis=0)
        floor = np.where(ok, np.maximum(skin, env), 0)
        # Fabric: a membrane resting on the skin. Relax r towards its neighbours' mean, never below the skin.
        cur = floor.copy()
        for _ in range(n):
            s = np.zeros_like(cur); w = np.zeros_like(cur)
            for sh, ax in ((1, 1), (-1, 1), (1, 0), (-1, 0)):
                nb, nok = np.roll(cur, sh, ax), np.roll(ok, sh, ax)
                if ax == 0:  # latitude does not wrap
                    (nok[0] if sh == 1 else nok[-1])[:] = False
                s += np.where(nok, nb, 0); w += nok
            cur = np.where(ok & (w > 0), np.maximum(floor, s / np.maximum(w, 1)), cur)
            for row, end in ((0, g['elev'][0]), (-1, g['elev'][1])):  # a row at a pole is one point
                if abs(end) == 90 and ok[row].any():
                    cur[row, :] = cur[row, ok[row]].mean()
        return cur
    cur = drape(skin, g.get('envelope', 4), g.get('relax', 80))
    # A drape wide enough to hide the genitals stands centimetres off the belly and the groin (a max filter of
    # distances over a wall seen at a slant). So it is kept for the pouch only (|x| within `wide`, y below `high`, each
    # a fade, rounded where they meet) and for the back; the rest of the front is a `close` drape (envelope, relax).
    if box:
        step = lambda t: np.clip(t, 0, 1) ** 2 * (3 - 2 * np.clip(t, 0, 1))
        P = cur[..., None] * D
        out = lambda v, lim: np.maximum((v - lim[0]) / (lim[1] - lim[0]), 0)
        inside = 1 - step(np.hypot(out(np.abs(P[..., 0]), box['wide']), out(c.y + P[..., 1], box['high'])))
        cur += (drape(skin, *box['close']) - cur) * (1 - inside) * step(P[..., 2] / 0.05)
    # `flatten`: the pouch stands only that share as far off the body as the genitals would have it. The body without
    # them: the skin with every ray that lands on them (the `genitals` box, or `pouched`) filled in from around.
    if box and 'flatten' in box:
        q = box['genitals']
        L = np.array(c) + (skin - OFFSET)[..., None] * D
        gen = ok & (pouched | ((np.abs(L[..., 0]) < q['x']) & (L[..., 1] > q['y'][0]) & (L[..., 1] < q['y'][1]) & (L[..., 2] > q['z'])))
        gen = np.any([np.roll(np.roll(gen, da, 0), db, 1) for da in (-2, 0, 2) for db in (-2, 0, 2)], axis=0)
        bare = skin.copy()
        for _ in range(800):
            bare[gen] = np.mean([np.roll(bare, sh, ax) for sh, ax in ((1, 1), (-1, 1), (1, 0), (-1, 0))], axis=0)[gen]
        spread = lambda x, k, f: f([np.roll(np.roll(x, da, 0), db, 1) for da in range(-k, k + 1) for db in range(-k, k + 1)], axis=0)
        cur -= (1 - box['flatten']) * (cur - drape(bare, *box['close'])) * spread(spread(gen, 8, np.any).astype(float), 4, np.mean)
    # Spanning is for the front and the back (the pouch, the cleavage, between the buttocks). At the sides, and above
    # `hug` (the straps), the fabric lies on the skin.
    x0, x1 = g.get('sides', (0.10, 0.15))  # |x| over which spanning fades out
    t = np.clip((np.abs(cur * D[..., 0]) - x0) / (x1 - x0), 0, 1)
    lie = 1 - 0.85 * t * t * (3 - 2 * t)
    if 'hug' in g:
        lie *= np.clip((g['hug'] - (c.y + cur * D[..., 1])) / 0.09, 0, 1)
    cur = skin + (cur - skin) * lie
    if box and 'flatten' in box:
        far = np.where(gen, spread(np.where(gen, skin, 0), 2, np.max), skin)  # the genitals between the rays too
        g['press'] = (np.array(c), np.where(ok, bare - OFFSET - 0.02, 0), np.where(ok, far - OFFSET, 0),
                      np.minimum(cur - OFFSET - 0.001, np.where(gen, bare - OFFSET - 0.002, 9)))
    if 'model' in g:
        pts, faces = fitted(g, c, D, cur)
        return finish(g, c, pts, faces)
    # The grid as triangles, clipped to the outline: a triangle across the edge is cut where shape() crosses zero.
    pts, phi, index = [], [], {}
    for a in range(NE):
        for b in range(NA):
            if ok[a, b]:
                index[a, b] = len(pts)
                pts.append(c + Vector(D[a, b]) * cur[a, b])
                phi.append(shape(g, pts[-1], c))
    cuts, faces = {}, []
    def cut(i, j):  # the point on edge i-j where the outline crosses it
        key = (min(i, j), max(i, j))
        if key not in cuts:
            cuts[key] = len(pts)
            pts.append(pts[i].lerp(pts[j], phi[i] / (phi[i] - phi[j])))
        return cuts[key]
    for a in range(NE - 1):
        for b in range(NA):
            q = [index.get(k) for k in ((a, b), (a, (b + 1) % NA), (a + 1, (b + 1) % NA), (a + 1, b))]
            if None in q:
                continue
            for tri in ((q[0], q[1], q[2]), (q[0], q[2], q[3])):
                poly = []
                for i, j in zip(tri, tri[1:] + tri[:1]):
                    if phi[i] >= 0:
                        poly.append(i)
                    if (phi[i] >= 0) != (phi[j] >= 0):
                        poly.append(cut(i, j))
                faces += [(poly[0], poly[k], poly[k + 1]) for k in range(1, len(poly) - 1)]
    return finish(g, c, pts, faces)


def finish(g, c, pts, faces):
    bm = bmesh.new()
    bv = [bm.verts.new(p) for p in pts]
    for f in faces:
        if len(set(f)) == 3:
            try:
                bm.faces.new([bv[k] for k in f])
            except ValueError:
                pass
    bmesh.ops.delete(bm, geom=[x for x in bm.verts if not x.link_faces], context='VERTS')
    # The cuts leave slivers where they pass close to a grid point: merge those away.
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=6e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=6e-4)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    # One piece: drop any scrap the cuts left.
    seen, best = set(), []
    for f in bm.faces:
        if f in seen:
            continue
        comp, stack = [], [f]
        seen.add(f)
        while stack:
            x = stack.pop()
            comp.append(x)
            for e in x.edges:
                for y in e.link_faces:
                    if y not in seen:
                        seen.add(y); stack.append(y)
        best = max(best, comp, key=len)
    best = set(best)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f not in best], context='FACES')
    bmesh.ops.delete(bm, geom=[x for x in bm.verts if not x.link_faces], context='VERTS')
    if 'model' in g:  # the membrane steps where the gusset meets the skin: a pressed-on model creases there
        for _ in range(4):
            bmesh.ops.smooth_vert(bm, verts=bm.verts, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.normal_update()
    if sum(f.normal.dot(f.calc_center_median() - c) for f in bm.faces) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    me = bpy.data.meshes.new(g['name'])
    bm.to_mesh(me)
    ob = bpy.data.objects.new(g['name'], me)
    bpy.context.collection.objects.link(ob)
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness, so.offset, so.use_even_offset = THICK, 1, True
    so.use_rim = False  # a rim would bend the edge normals into a dark band
    ob.modifiers.new('tri', 'TRIANGULATE')
    for m in list(ob.modifiers):
        with bpy.context.temp_override(object=ob):
            bpy.ops.object.modifier_apply(modifier=m.name)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def export(sex, atlas, obs):
    blob, parts = bytearray(), []
    pad = lambda: blob.extend(b'\0' * (-len(blob) % 4))
    for g, ob in obs:
        me = ob.data
        nv = len(me.vertices)
        pos = np.empty(nv * 3, np.float32)
        me.vertices.foreach_get('co', pos)
        nrm = np.empty(nv * 3, np.float32)
        me.vertices.foreach_get('normal', nrm)
        idx = np.empty(len(me.polygons) * 3, np.uint32)
        me.polygons.foreach_get('vertices', idx)
        pad(); po = len(blob); blob.extend(pos.tobytes())
        pad(); no = len(blob); blob.extend(np.round(nrm * 32767).astype(np.int16).tobytes())
        pad(); io = len(blob); blob.extend(idx.tobytes())
        p3 = pos.reshape(-1, 3)
        parts.append(dict(id=g['id'], name=g['name'], system='underwear', positions=po, normals=no, indices=io,
                          vertexCount=nv, indexCount=len(idx), bounds=[p3.min(0).tolist(), p3.max(0).tolist()]))
    # What is pressed in under the briefs: per part, which points (uint32) and where they go (float32), for the app to
    # use while the briefs show.
    press = []
    for g, _ in obs:
        if 'press' not in g:
            continue
        files = {}
        read = lambda name: files.setdefault(name, open(os.path.join(ROOT, sex, name), 'rb').read())
        for p in atlas['parts']:
            (x0, y0, z0), (x1, y1, z1) = p['bounds']
            if x1 < -0.1 or x0 > 0.1 or y1 < 0.68 or y0 > 0.95 or z1 < 0:
                continue
            url = atlas['chunks'][p['chunk']]['url']
            buf, at = (read(atlas['tucked']['url']), p['tucked']) if p.get('tucked') is not None else (read(url.split('/')[-1] if url.startswith('/') else url), p['positions'])
            P = np.frombuffer(buf, np.float32, p['vertexCount'] * 3, at).reshape(-1, 3).astype(np.float64)
            Q = pressed(g, P)
            moved = np.flatnonzero(np.abs(Q - P).max(axis=1) > 1e-5).astype(np.uint32)
            if len(moved):
                pad(); io = len(blob); blob.extend(moved.tobytes())
                po = len(blob); blob.extend(Q[moved].astype(np.float32).tobytes())
                press.append(dict(id=p['id'], count=len(moved), indices=io, positions=po))
        print(sex, 'pressed under the briefs:', len(press), 'parts,', sum(q['count'] for q in press), 'points')
    open(os.path.join(ROOT, sex, 'underwear.bin'), 'wb').write(blob)
    atlas['underwear'] = dict(url='underwear.bin', bytes=len(blob), parts=parts,
                              note='Not anatomy: basic underwear fitted over the skin (tools/underwear.py), shown with the skin.')
    if press:
        atlas['underwear']['pressed'] = press
    with open(os.path.join(ROOT, sex, 'atlas.json'), 'w') as f:
        json.dump(atlas, f, separators=(',', ':'))


def render(sex, skin, obs):
    sc = bpy.context.scene
    try:
        sc.render.engine = 'BLENDER_WORKBENCH'
    except TypeError:
        pass
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'OBJECT'
    sc.render.resolution_x, sc.render.resolution_y = 700, 900
    skin.color = (0.85, 0.72, 0.62, 1)
    for _, ob in obs:
        ob.color = (0.15, 0.35, 0.8, 1)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 0.5
    views = {'front': (0, 0, 1), 'back': (0, 0, -1), 'side': (1, 0, 0), 'below': (0, -1, 0.35), 'three': (0.7, 0, 0.7), 'above': (0, 0.8, -0.6), 'low': (0.5, -0.45, 0.75), 'backthree': (-0.6, 0.1, -0.8), 'down': (0, 0.45, 1)}
    shots = [('hips', (0, 0.83, 0), 0.5), ('crotch', (0, 0.80, 0.02), 0.26)]
    if sex == 'female':
        shots += [('chest', (0, 1.18, 0.03), 0.5), ('straps', (0, 1.30, -0.03), 0.34)]
    for skin_on in (True, False):
        skin.hide_render = not skin_on
        for shot, c, scale in shots:
            cam.data.ortho_scale = scale
            for vn, d in views.items():
                # Camera looks down its -Z with +Y up (the atlas is Y-up).
                z = Vector(d).normalized()
                x = Vector((0, 1, 0)).cross(z).normalized()
                cam.matrix_world = Matrix((x, z.cross(x), z)).transposed().to_4x4()
                cam.matrix_world.translation = Vector(c) + z * 3
                sc.render.filepath = os.path.join(RENDERS, f'{sex}-{shot}-{vn}-{"skin" if skin_on else "noskin"}.png')
                bpy.ops.render.render(write_still=True)


for sex, gs in GARMENTS.items():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    atlas, v, i = load_skin(sex)
    tree = BVHTree.FromPolygons([tuple(p) for p in v], i.tolist())
    obs = [(g, garment(g, v, tree)) for g in gs]
    for g, ob in obs:
        print(sex, g['name'], len(ob.data.vertices), 'verts', len(ob.data.polygons), 'tris')
    export(sex, atlas, obs)
    if RENDERS:
        me = bpy.data.meshes.new('Skin')
        for g in gs:
            if 'press' in g: v = pressed(g, v)
        me.from_pydata(v.tolist(), [], i.tolist())
        skin = bpy.data.objects.new('Skin', me)
        bpy.context.collection.objects.link(skin)
        render(sex, skin, obs)
