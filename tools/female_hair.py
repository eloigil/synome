# Sculpted hair for the female body: used by tools/female_reskin.py (Blender). Everything is in atlas coordinates
# (Y up, +Z front, +X her left).
#
# About ninety wide, flat locks that taper to a point: rings of them from the crown outwards, each flowing down the
# scalp and hanging to a bob cut with its tip turned out, locks from a side parting laid over them, and a fringe
# swept across the forehead. Around the head a lock follows its curve. Blender then fuses the overlapping locks
# into one surface (voxel remesh), so their crossings become clean creases, softens it and thins it out.
import math
import bpy
import numpy as np
from mathutils import Vector

unit = lambda v: np.asarray(v, float) / np.linalg.norm(v)
RING = np.array([(math.cos(a), math.sin(a)) for a in np.linspace(0, 2 * math.pi, 10, endpoint=False)])
RINGS = 22


def grid(P, flip=False):
    rows, cols = P.shape[:2]
    idx = np.arange(rows * cols).reshape(rows, cols)
    a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, 1:].ravel(), idx[1:, :-1].ravel()
    T = np.concatenate([np.stack([a, b, c], axis=1), np.stack([a, c, d], axis=1)])
    return P.reshape(-1, 3), (T[:, ::-1] if flip else T)


def build_hair(skin, tris, bvh, eye_y, head_z, jaw_y, scene, P=None):
    p = dict(part_x=-0.030, cut=0.055, seed=3, voxel=0.0018, smooth=3, decimate=0.2, fuse=True)
    p.update(P or {})
    rng = np.random.default_rng(p['seed'])
    H = np.array([0.0, eye_y + 0.035, head_z])
    down, cut_y = np.array([0, -1.0, 0]), jaw_y - p['cut']

    def scalp(around, polar):
        # the point of the scalp in that direction from the middle of the head (around: 0 = face, + = her left)
        a, b = math.radians(around), math.radians(polar)
        d = Vector((math.sin(b) * math.sin(a), math.cos(b), math.sin(b) * math.cos(a)))
        loc, nor, _, _ = bvh.ray_cast(Vector(H), d)
        return np.array(loc), np.array(nor)

    locks = []  # (root, normal, flow, width, thick, lift, kind, length)
    def lock(around, polar, flow, width, thick, lift, kind='fall', length=0.6):
        root, n = scalp(around + rng.normal(0, 2.0), polar + rng.normal(0, 1.5))
        locks.append((root, n, np.array(flow, float), width * (0.9 + 0.2 * rng.random()), thick, lift, kind, length))

    def downhill(around, polar):
        # along the scalp, away from the crown
        a, _ = scalp(around, polar); b, _ = scalp(around, polar + 6)
        return unit(b - a)

    # Rings of locks from the crown outwards; each lock flows down the scalp, the upper ones over the lower ones.
    for polar, count, width, lift, start in ((98, 12, 0.040, 0.004, 0), (82, 22, 0.040, 0.005, 7), (64, 20, 0.042, 0.008, 0), (46, 16, 0.044, 0.011, 9), (30, 12, 0.044, 0.014, 0), (19, 9, 0.044, 0.0155, 15), (10, 7, 0.042, 0.017, 40), (3, 3, 0.040, 0.018, 50)):
        for a in np.linspace(-180, 180, count, endpoint=False) + start:
            a = (a + 180) % 360 - 180
            limit = np.interp(abs(a), [0, 35, 60, 80, 115, 150, 180], [57, 60, 74, 86, 88, 108, 114])   # the hairline
            if polar > limit - 3: continue
            if abs(a) < 50 and polar > 30: continue        # the forehead belongs to the fringe
            flow = downhill(a, polar) + np.array([0.25 * (1 if scalp(a, polar)[0][0] > p['part_x'] else -1), 0, 0])
            lock(a, polar, flow, width, 0.012, lift)
    # The crown itself: two short wide locks laid across it, so the scalp never shows between the rings.
    for a, flow in ((160, (0.3, -0.2, -1)), (-150, (-0.5, -0.2, -0.8)), (70, (0.9, -0.2, -0.5)), (-60, (-0.9, -0.2, -0.3))):
        lock(a, 7, flow, 0.075, 0.012, 0.013, 'fall', 0.085)
    # The parting: locks rooted along it, falling to each side over the rings.
    sx = p['part_x'] / 0.085
    for theta in np.linspace(48, -12, 6):
        d = Vector(unit([sx, math.cos(math.radians(90 - theta)) if False else math.sin(math.radians(90 - abs(theta))) , math.copysign(math.cos(math.radians(90 - abs(theta))), theta)]))
        loc, nor, _, _ = bvh.ray_cast(Vector(H), d)
        root, n = np.array(loc), np.array(nor)
        front = theta > 22
        for side in (1, -1):
            if front and side > 0: continue                # in front, the long side is the fringe
            back = -0.1 - 0.012 * (48 - theta)
            locks.append((root + np.array([side * 0.004, 0, 0]), n, np.array([side * 1.0, -0.3, back]), 0.046, 0.013, 0.017, 'fall', 0.6))
    # Fringe: locks sweeping across the forehead from the parting to her left temple, the front one lowest.
    for k, theta in enumerate((50, 44, 38, 32, 26)):
        d = Vector(unit([sx, math.sin(math.radians(90 - theta)), math.cos(math.radians(90 - theta))]))
        loc, nor, _, _ = bvh.ray_cast(Vector(H), d)
        locks.append((np.array(loc), np.array(nor), np.array([1.0, -0.40 + 0.05 * k, 0.28 - 0.10 * k]), 0.040, 0.012, 0.007 + 0.003 * k, 'fringe', 0.135 + 0.02 * k))

    Vs, Ts, base = [], [], 0
    for root, n, flow, width, thick, lift, kind, length in locks:
        fringe = kind == 'fringe'
        side = 1.0 if root[0] > p['part_x'] else -1.0
        flow = flow - (flow @ n) * n; heading = unit(flow)
        weight = 0.045 if fringe else 0.15 + 0.05 * rng.random()
        q0, pts, stop = root.copy(), [root + n * 0.001], cut_y + 0.022 * rng.random()
        pos = q0
        for i in range(110):
            w = weight if not fringe or abs(pos[0]) < 0.056 else 0.28
            heading = unit(heading * (1 - w) + down * w)
            pos = pos + heading * 0.006
            # the face stays clear: a lock's edge, not just its middle, keeps off it
            if not fringe and pos[2] > head_z + 0.03 and abs(pos[0]) < 0.060 + width / 2 and pos[1] < eye_y + 0.065: pos[0] = side * (0.060 + width / 2)
            if fringe and pos[1] < eye_y + 0.022 + width / 2 and abs(pos[0]) < 0.052: pos[1] = eye_y + 0.022 + width / 2
            q, qn, _, _ = bvh.find_nearest(Vector(pos), 0.08)
            if q is not None:
                qn = np.array(qn); want = lift * min((i + 1) / 5, 1); gap = (pos - np.array(q)) @ qn
                if gap < want:
                    if i > 18 and qn[1] > 0.55: break
                    pos = np.array(q) + qn * want
                    if heading @ qn < 0: heading = unit(heading - (heading @ qn) * qn)
                elif pos[1] > eye_y - 0.01 or (fringe and abs(pos[0]) < 0.056):
                    pos = pos - qn * (gap - want) * 0.3
                    heading = unit(heading - qn * 0.15)
            pts.append(pos.copy())
            if pos[1] < stop or i * 0.006 > length or (fringe and pos[1] < eye_y - 0.03): break
        if len(pts) < 8: continue
        C = np.array(pts)
        for _ in range(8): C[1:-1] = (C[:-2] + 2 * C[1:-1] + C[2:]) / 4
        t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]); u = np.linspace(0, 1, RINGS)
        C = np.stack([np.interp(u * t[-1], t, C[:, a]) for a in range(3)], axis=1)
        # Nothing lies on the face: below the brows, a lock's edge stays outside the cheeks.
        for k in range(RINGS):
            reach = 0.058 + width / 2
            if C[k][2] > head_z + 0.015 and C[k][1] < eye_y + 0.02 and abs(C[k][0]) < reach: C[k][0] = math.copysign(reach, C[k][0] if abs(C[k][0]) > 0.01 else side)
        for _ in range(3): C[1:-1] = (C[:-2] + 2 * C[1:-1] + C[2:]) / 4
        outward = unit([C[-1][0] - H[0], 0, C[-1][2] - H[2]])
        if not fringe and t[-1] > 0.13 and C[-1][1] < eye_y:   # only a lock that hangs free turns its tip out
            C += np.outer(np.clip((u - 0.68) / 0.32, 0, 1) ** 2, outward) * (0.012 + 0.012 * rng.random())
        tangent = np.gradient(C, axis=0); tangent /= np.linalg.norm(tangent, axis=1)[:, None]
        normal = []
        for k in range(RINGS):
            q, qn, _, _ = bvh.find_nearest(Vector(C[k]), 0.05)
            m = np.array(qn) if q is not None and C[k][1] > jaw_y else unit([C[k][0] - H[0], 0, C[k][2] - H[2]])
            normal.append(unit(m - (m @ tangent[k]) * tangent[k]))
        normal = np.array(normal)
        for _ in range(4):
            normal[1:-1] = normal[:-2] + 2 * normal[1:-1] + normal[2:]; normal /= np.linalg.norm(normal, axis=1)[:, None]
        across = np.cross(tangent, normal)
        shape = np.minimum(0.5 + u / 0.15 * 0.5, 1) * (1 - u ** 3.0) ** 0.75      # narrow at the root, full, then to a point
        flat = np.minimum(0.6 + u / 0.2 * 0.4, 1) * (1 - u ** 4.0) ** 0.5
        rings = C[:, None, :] + RING[None, :, 0:1] * across[:, None, :] * (width / 2 * shape)[:, None, None] + RING[None, :, 1:2] * normal[:, None, :] * (thick / 2 * flat)[:, None, None]
        # Around the head a lock follows its curve instead of standing off it like a board: every point of the
        # cross-section keeps the height above the skin that the middle of the lock has.
        for k in range(RINGS):
            if C[k][1] < eye_y + 0.03: continue   # only over the top of the head: lower down the ears would crumple it
            q, qn, _, _ = bvh.find_nearest(Vector(C[k]), 0.06)
            if q is None: continue
            mid = (C[k] - np.array(q)) @ np.array(qn)
            for j in range(len(RING)):
                flatpt = C[k] + RING[j, 0] * across[k] * (width / 2 * shape[k])
                q, qn, _, _ = bvh.find_nearest(Vector(flatpt), 0.06)
                if q is not None: rings[k, j] = np.array(q) + np.array(qn) * max(mid + RING[j, 1] * thick / 2 * flat[k], 0.001)
        Vl, Tl = grid(np.concatenate([rings, rings[:, :1]], axis=1), flip=True)
        # close both ends, so the lock is a solid for the fuse
        n0 = len(Vl); Vl = np.concatenate([Vl, C[:1], C[-1:]])
        cols = len(RING) + 1
        caps = [[n0, k + 1, k] for k in range(cols - 1)] + [[n0 + 1, (RINGS - 1) * cols + k, (RINGS - 1) * cols + k + 1] for k in range(cols - 1)]
        Tl = np.concatenate([Tl, np.array(caps)])
        Vs.append(Vl); Ts.append(Tl + base); base += len(Vl)
    V, T = np.concatenate(Vs), np.concatenate(Ts)
    if not p['fuse']: return V, T, len(locks)

    # Blender: fuse the overlapping locks into one clean surface (their crossings become creases), soften, thin out.
    me = bpy.data.meshes.new('hair locks')
    me.vertices.add(len(V)); me.vertices.foreach_set('co', V.astype(np.float32).ravel())
    me.loops.add(T.size); me.loops.foreach_set('vertex_index', T.astype(np.int32).ravel())
    me.polygons.add(len(T)); me.polygons.foreach_set('loop_start', np.arange(len(T), dtype=np.int32) * 3)
    me.update(calc_edges=True)
    ob = bpy.data.objects.new('hair locks', me); scene.collection.objects.link(ob)
    m = ob.modifiers.new('fuse', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = p['voxel']
    if p['smooth']: m = ob.modifiers.new('soften', 'SMOOTH'); m.factor = 0.5; m.iterations = p['smooth']
    ob.modifiers.new('lighten', 'DECIMATE').ratio = p['decimate']
    ob.modifiers.new('triangles', 'TRIANGULATE')
    bpy.context.view_layer.update()
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    V = np.empty(len(ev.vertices) * 3); ev.vertices.foreach_get('co', V)
    T = np.empty(len(ev.polygons) * 3, dtype=np.int32); ev.polygons.foreach_get('vertices', T)
    bpy.data.objects.remove(ob); bpy.data.meshes.remove(me)
    return V.reshape(-1, 3), T.reshape(-1, 3), len(locks)
