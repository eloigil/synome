# Gives the female body a young adult skin and refits her anatomy to it.
# Run headless (Blender 5.x), after tools/build-female.mjs has written its output to raw/female-build:
#   Blender -b --factory-startup --python tools/female_reskin.py [-- --preview <dir>]
#
# The HuBMAP "united female" skin is the scan of a 59-year-old donor. It is replaced by the MakeHuman base mesh
# (CC0) with its young adult female targets (raw/makehuman, see public/models/female/ATTRIBUTION.md). Everything
# inside is carried over from the old body to the new one by a warp built like a rig: each body segment (torso,
# head, thigh, shank, foot, upper arm, forearm, palm, each finger) has an axis between two joints in both bodies.
# A point keeps its place along the axis and its direction around it, and its distance from the axis is scaled by
# (new skin radius / old skin radius) in that direction, so what was under the old skin is under the new one at
# the same relative depth. Near a joint the segments' answers are blended. The eyeballs are placed in the new eye
# sockets as they are, and what still shows through the skin afterwards is tucked under it (as tools/male_tuck.py).
#
# Reads raw/female-build (atlas.json + body-*.bin, the build-female.mjs output) and public/models/male.
# Writes public/models/female: atlas.json, body-*.bin (her own parts, new skin included) and body-tucked.bin (the
# shared male parts' positions and normals in her body, each in its part's own frame: the part's matrix still
# applies). --preview only renders check images.
import json, math, os, sys
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
IN = os.path.join(ROOT, 'raw', 'female-build')
MALE = os.path.join(ROOT, 'public', 'models', 'male')
MH = os.path.join(ROOT, 'raw', 'makehuman', 'makehuman', 'data')
OUT = os.path.join(ROOT, 'public', 'models', 'female')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
PREVIEW = argv[argv.index('--preview') + 1] if '--preview' in argv else None

MARGIN = 0.0012    # metres under the skin, for what is tucked
unit = lambda v: np.asarray(v, float) / np.linalg.norm(v)

# ---------- the old body (build-female.mjs output), in world coordinates ----------
atlas = json.load(open(os.path.join(IN, 'atlas.json')))
chunk_file = lambda c: os.path.join(MALE, os.path.basename(c['url'])) if c.get('shared') else os.path.join(IN, c['url'])
bufs = [open(chunk_file(c), 'rb').read() for c in atlas['chunks']]
def matrix(p):
    return np.array(p['matrix'], float).reshape(4, 4).T if 'matrix' in p else np.eye(4)  # stored column-major
def world(p):
    a = np.frombuffer(bufs[p['chunk']], dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3).astype(np.float64)
    M = matrix(p)
    return a @ M[:3, :3].T + M[:3, 3]
triangles = lambda p: np.frombuffer(bufs[p['chunk']], dtype='<u4', count=p['indexCount'], offset=p['indices']).reshape(-1, 3)
by_name = {}
for p in atlas['parts']: by_name.setdefault(p['name'], p)
W = lambda name: world(by_name[name])
old_skin_part = by_name['Skin']
old_skin = world(old_skin_part)
old_bvh = BVHTree.FromPolygons([Vector(v) for v in old_skin.tolist()], triangles(old_skin_part).tolist(), epsilon=0.0)

# ---------- the new skin: MakeHuman base mesh + young adult female targets ----------
V, groups, g = [], {}, None
for line in open(os.path.join(MH, '3dobjs', 'base.obj')):
    if line.startswith('v '): V.append([float(x) for x in line.split()[1:4]])
    elif line.startswith('g '): g = line.split()[1]
    elif line.startswith('f '): groups.setdefault(g, []).append([int(t.split('/')[0]) - 1 for t in line.split()[1:]])
V = np.array(V)
def target(name, weight=1.0):
    for line in open(os.path.join(MH, 'targets', name)):
        if line.startswith('#') or not line.strip(): continue
        i, x, y, z = line.split()
        V[int(i)] += weight * np.array([float(x), float(y), float(z)])
target('macrodetails/caucasian-female-young.target')
target('macrodetails/universal-female-young-averagemuscle-averageweight.target')
target('macrodetails/proportions/female-young-averagemuscle-averageweight-idealproportions.target', 0.6)
group_verts = lambda name: V[sorted({i for f in groups[name] for i in f})]

# MakeHuman's base pose holds the arms 43 degrees out with the elbows bent and the feet apart. She is posed like the
# male body instead (so the two stand alike in the app, and so her anatomy is not carried over a wide change of pose,
# which tears it at the armpits): each limb segment is turned, with MakeHuman's own skin weights, to point the way
# the male body's bones do.
skin_weights = json.load(open(os.path.join(MH, 'rigs', 'default_weights.mhw')))['weights']
male_atlas = json.load(open(os.path.join(MALE, 'atlas.json')))
male_chunks = {}
def male_bone(name):
    p = next(x for x in male_atlas['parts'] if x['name'] == name)
    if p['chunk'] not in male_chunks: male_chunks[p['chunk']] = open(os.path.join(MALE, os.path.basename(male_atlas['chunks'][p['chunk']]['url'])), 'rb').read()
    return np.frombuffer(male_chunks[p['chunk']], dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3).astype(np.float64)
def ends(P, first):
    # the two ends of a long bone, the one nearer `first` first
    c = P.mean(axis=0); axis = np.linalg.svd(P - c, full_matrices=False)[2][0]; a = (P - c) @ axis
    e = [P[a < np.quantile(a, 0.04)].mean(axis=0), P[a > np.quantile(a, 0.96)].mean(axis=0)]
    return sorted(e, key=lambda x: np.linalg.norm(x - first))
def rotation(axis, angle):
    x, y, z = axis; c, s_, C = math.cos(angle), math.sin(angle), 1 - math.cos(angle)
    return np.array([[c + x * x * C, x * y * C - z * s_, x * z * C + y * s_], [y * x * C + z * s_, c + y * y * C, y * z * C - x * s_], [z * x * C - y * s_, z * y * C + x * s_, c + z * z * C]])
def onto(a, b):
    # the rotation that turns direction a onto direction b
    a, b = unit(a), unit(b); axis = np.cross(a, b); n = np.linalg.norm(axis)
    return np.eye(3) if n < 1e-9 else rotation(axis / n, math.atan2(n, a @ b))
def turn(R, pivot, bones, side, joints):
    w = np.zeros(len(V))
    for bone, pairs in skin_weights.items():
        if bone.endswith('.' + side) and bone.startswith(bones):
            i, x = zip(*pairs); w[list(i)] += x
    for k in groups:  # the joint markers of that part of the limb go with it entirely
        if k.startswith(f'joint-{side.lower()}-') and any(j in k for j in joints): w[sorted({i for f in groups[k] for i in f})] = 1
    V[:] = V + np.clip(w, 0, 1)[:, None] * ((V - pivot) @ R.T + pivot - V)
horizontal = lambda v: np.array([v[0], 0, v[2]])
pose = {}
for side, name, sign in (('L', 'Left', 1), ('R', 'Right', -1)):
    joint = lambda k: group_verts(f'joint-{side.lower()}-{k}').mean(axis=0)
    palm = lambda wrist, index, little: unit(np.cross(little - wrist, index - wrist)) * sign
    # his limbs, from his bones
    top = np.array([0, 9.0, 0])
    m_shoulder, m_elbow = ends(male_bone(f'{name} humerus'), top)
    m_wrist = (ends(male_bone(f'{name} radius'), top)[1] + ends(male_bone(f'{name} ulna'), top)[1]) / 2   # the middle of the wrist
    m_knuckle = {k: ends(male_bone(f'{name} {k} metacarpal bone'), m_wrist)[1] for k in ('second', 'third', 'fifth')}
    m_hip, m_knee = ends(male_bone(f'{name} femur'), top)
    m_ankle = ends(male_bone(f'{name} tibia'), top)[1]
    m_toe = ends(male_bone(f'{name} second metatarsal bone'), m_ankle)[1]
    ARM, FORE, HAND = ('upperarm', 'lowerarm', 'wrist', 'metacarpal', 'finger'), ('lowerarm', 'wrist', 'metacarpal', 'finger'), ('wrist', 'metacarpal', 'finger')
    turn(onto(joint('elbow') - joint('shoulder'), m_elbow - m_shoulder), joint('shoulder'), ARM, side, ('elbow', 'hand', 'finger'))
    turn(onto(joint('hand') - joint('elbow'), m_wrist - m_elbow), joint('elbow'), FORE, side, ('hand', 'finger'))
    turn(onto(joint('finger-3-1') - joint('hand'), m_knuckle['third'] - m_wrist), joint('hand'), HAND, side, ('hand-', 'finger'))
    # the palm faces the way his does: half of that turn is taken up along the forearm, half at the wrist
    along = unit(joint('finger-3-1') - joint('hand'))
    flat = lambda v: unit(v - (v @ along) * along)
    have, want = flat(palm(joint('hand'), joint('finger-2-1'), joint('finger-5-1'))), flat(palm(m_wrist, m_knuckle['second'], m_knuckle['fifth']))
    roll = math.atan2(np.cross(have, want) @ along, have @ want)
    turn(rotation(along, roll / 2), joint('hand'), ('lowerarm02', 'wrist', 'metacarpal', 'finger'), side, ('hand-', 'finger'))
    turn(rotation(along, roll / 2), joint('hand'), HAND, side, ('hand-', 'finger'))
    # legs, then the feet back flat on the ground, pointing the way his do
    LEG, SHANK, FOOT = ('upperleg', 'lowerleg', 'foot', 'toe'), ('lowerleg', 'foot', 'toe'), ('foot', 'toe')
    R1 = onto(joint('knee') - joint('upper-leg'), m_knee - m_hip)
    turn(R1, joint('upper-leg'), LEG, side, ('knee', 'ankle', 'foot', 'toe'))
    R2 = onto(joint('ankle') - joint('knee'), m_ankle - m_knee)
    turn(R2, joint('knee'), SHANK, side, ('ankle', 'foot', 'toe'))
    turn((R2 @ R1).T, joint('ankle'), FOOT, side, ('foot', 'toe'))
    turn(onto(horizontal(joint('toe-2-1') - joint('ankle')), horizontal(m_toe - m_ankle)), joint('ankle'), FOOT, side, ('foot', 'toe'))
    pose[name.lower()] = {'armOutDegrees': round(math.degrees(math.acos(unit(m_elbow - m_shoulder) @ [0, -1, 0])), 1), 'palmRollDegrees': round(math.degrees(roll), 1)}
print('posed like the male body:', pose)
ground = group_verts('body')[:, 1].min()
V = (V - [0, ground, 0]) * 0.1  # decimetres -> metres, feet on the ground; same axes as the atlas (Y up, +Z front, +X her left)
J = {k[6:]: group_verts(k).mean(axis=0) for k in groups if k.startswith('joint-')}
assert J['l-shoulder'][0] > 0

# One level of subdivision in Blender, then triangles.
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
used = sorted({i for f in groups['body'] for i in f})
remap = {i: k for k, i in enumerate(used)}
mesh = bpy.data.meshes.new('mh')
mesh.from_pydata(V[used].tolist(), [], [[remap[i] for i in f] for f in groups['body']])
obj = bpy.data.objects.new('mh', mesh)
scene.collection.objects.link(obj)
obj.modifiers.new('subdivide', 'SUBSURF').levels = 1
obj.modifiers.new('triangles', 'TRIANGULATE')
ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
new_skin = np.empty(len(ev.vertices) * 3); ev.vertices.foreach_get('co', new_skin); new_skin = new_skin.reshape(-1, 3)
new_tris = np.empty(len(ev.polygons) * 3, dtype=np.int32); ev.polygons.foreach_get('vertices', new_tris); new_tris = new_tris.reshape(-1, 3)
bpy.data.objects.remove(obj)
new_bvh = BVHTree.FromPolygons([Vector(v) for v in new_skin.tolist()], new_tris.tolist(), epsilon=0.0)
# The new skin has a hollow mouth and throat. Radii are measured to the outside of the head, so every face of the
# head that has more skin beyond it, looking straight out from the middle of the head, is left out of the surface
# the radii are measured on.
centres = new_skin[new_tris].mean(axis=1)
head_z = new_skin[new_skin[:, 1] > J['head'][1]][:, 2].mean()
# "Straight out" is away from the middle of the neck or head at that height (the neck sits further back than the head).
levels = np.arange(J['neck'][1], new_skin[:, 1].max() + 0.005, 0.005)
def middle_z(y):
    band = new_skin[(np.abs(new_skin[:, 1] - y) < 0.006) & (np.abs(new_skin[:, 0]) < 0.1)]
    return (band[:, 2].min() + band[:, 2].max()) / 2 if len(band) else head_z
middles = np.array([middle_z(y) for y in levels])
hollow = []
for i in np.nonzero(centres[:, 1] > J['neck'][1])[0]:
    out = Vector((centres[i][0], 0, centres[i][2] - np.interp(centres[i][1], levels, middles)))
    if out.length > 1e-6 and new_bvh.ray_cast(Vector(centres[i]) + out.normalized() * 1e-4, out.normalized())[0] is not None: hollow.append(i)
outer_bvh = BVHTree.FromPolygons([Vector(v) for v in new_skin.tolist()], np.delete(new_tris, hollow, axis=0).tolist(), epsilon=0.0)
print(f'mouth hollow: {len(hollow)} faces left out of the radii')
print(f'new skin: {len(new_skin)} vertices, {len(new_tris)} triangles, height {new_skin[:, 1].max():.3f} m (old {old_skin[:, 1].max():.3f} m)')

# ---------- segments ----------
class Frame:
    # An axis from A to B, with `front` (made square to the axis) as the direction angles are counted from; a
    # second `front1` gives the frame a twist that grows from A to B (the forearm turns the palm).
    def __init__(s, A, B, front, front1=None):
        s.A = np.asarray(A, float); B = np.asarray(B, float)
        s.L = np.linalg.norm(B - s.A); s.d = (B - s.A) / s.L
        f = np.asarray(front, float); s.e1 = unit(f - (f @ s.d) * s.d); s.e2 = np.cross(s.d, s.e1)
        s.twist = 0.0
        if front1 is not None:
            f = np.asarray(front1, float); f = unit(f - (f @ s.d) * s.d)
            s.twist = math.atan2(f @ s.e2, f @ s.e1)
    def coords(s, P):
        v = P - s.A; ax = v @ s.d; t = ax / s.L; r = v - np.outer(ax, s.d)
        return t, np.arctan2(r @ s.e2, r @ s.e1) - s.twist * np.clip(t, 0, 1), np.linalg.norm(r, axis=1)
    def point(s, t, th, rad):
        a = th + s.twist * np.clip(t, 0, 1)
        return s.A + np.outer(t * s.L, s.d) + (rad * np.cos(a))[:, None] * s.e1 + (rad * np.sin(a))[:, None] * s.e2

T0, T1, NT, NA = -0.3, 1.3, 49, 48
STATIONS = np.linspace(T0, T1, NT)
ANGLES = np.linspace(-math.pi, math.pi, NA, endpoint=False)

# The skin's distance from the axis, by station along it and angle around it.
def radii(frame, bvh, stations, round=None, tight=False):
    R = np.full((NT, NA), np.nan)
    for i, t in enumerate(stations):
        o = frame.point(np.full(NA, t), ANGLES, np.zeros(NA)); d = frame.point(np.full(NA, t), ANGLES, np.ones(NA)) - o
        for j in range(NA):
            hit = bvh.ray_cast(Vector(o[j]), Vector(d[j]), 1.0)
            if hit[0] is not None: R[i, j] = hit[3]
    med = np.array([np.nanmedian(r) if np.isfinite(r).sum() >= NA // 3 else np.nan for r in R])
    ok = np.nonzero(np.isfinite(med))[0]
    for i in range(NT):  # a station with no skin around it (past a finger tip) takes the nearest one that has
        if not np.isfinite(med[i]): k = ok[np.abs(ok - i).argmin()]; R[i] = R[k]; med[i] = med[k]
        R[i] = np.clip(np.where(np.isfinite(R[i]), R[i], med[i]), med[i] * 0.25, med[i] * 4)
        # A limb is about round: a ray that leaves it into the body it lies against (the arm into the chest) is cut short.
        if round: R[i] = np.minimum(R[i], np.percentile(R[i], 25) * round)
    if tight:
        # The least the skin is from the axis around each station and angle: nothing carried over may pass it, or it
        # shows in a hollow of the skin (an armpit) that the smoothed radii round off.
        N = [np.roll(np.roll(R, dj, axis=1), di, axis=0) for di in (-1, 0, 1) for dj in (-1, 0, 1)]
        low = np.min(N, axis=0); low[0], low[-1] = np.minimum(R[0], R[1]), np.minimum(R[-1], R[-2])
        return low
    for _ in range(2):
        R = (np.roll(R, 1, axis=1) + 2 * R + np.roll(R, -1, axis=1)) / 4
        R = (np.vstack([R[:1], R[:-1]]) + 2 * R + np.vstack([R[1:], R[-1:]])) / 4
    return R

def lookup(R, t, th):
    x = (np.clip(t, T0, T1) - T0) / (T1 - T0) * (NT - 1); i = np.minimum(x.astype(int), NT - 2); fx = x - i
    y = ((th + math.pi) % (2 * math.pi)) / (2 * math.pi) * NA; j = y.astype(int) % NA; fy = y - np.floor(y); k = (j + 1) % NA
    return (R[i, j] * (1 - fy) + R[i, k] * fy) * (1 - fx) + (R[i + 1, j] * (1 - fy) + R[i + 1, k] * fy) * fx

FILL = 0.92   # the muscles and bones reach this share of the new skin's radius; what lay between them and the old skin fills the rest
ENVELOPE = ('skeletal', 'muscular', 'digestive', 'respiratory', 'cardiac', 'urinary', 'connective')

class Segment:
    # knots: places along the axis (old, new) that must correspond, besides its two ends. ramp: the share of the
    # axis over which the segment takes over from the one it grows out of (a leg out of the torso). plain: a
    # radius; the segment (a finger, the palm) is then only resized by its change of length and kept under the
    # skin, because her old fingers do not lie where the bones in them do.
    def __init__(s, name, old, new, bvh, knots=None, ramp=None, plain=None, round=None):
        s.name, s.old, s.new, s.ramp, s.plain = name, old, new, ramp, plain
        ko, kn = zip(*([(0, 0)] + sorted(knots or []) + [(1, 1)]))
        ko, kn = np.array(ko, float), np.array(kn, float)
        def along(t):
            lo = kn[0] + (t - ko[0]) * (kn[1] - kn[0]) / (ko[1] - ko[0]); hi = kn[-1] + (t - ko[-1]) * (kn[-1] - kn[-2]) / (ko[-1] - ko[-2])
            return np.where(t < ko[0], lo, np.where(t > ko[-1], hi, np.interp(t, ko, kn)))
        s.along = along
        s.R_old = np.full((NT, NA), plain) if plain else radii(old, bvh, STATIONS, round)
        s.R_new = radii(new, outer_bvh, along(STATIONS), round)
        s.R_tight = radii(new, outer_bvh, along(STATIONS), round, tight=True)
        s.R_env = s.R_old * FILL
        s.depth = np.ones((NT, NA))   # see rig(): under 1 where her skin bulges out over the muscle (her breasts)
    # How far the muscles, bones and organs reach from the axis in her old body, by station and angle: that
    # envelope, not her old skin with its thick layer of fat, is what is fitted to the new skin.
    def measure(s, P, mine):
        if s.plain: return
        t, th, rad = s.old.coords(P)
        keep = mine & (t >= T0) & (t <= T1) & (rad <= lookup(s.R_old, t, th) * 1.02)
        i = np.rint((t[keep] - T0) / (T1 - T0) * (NT - 1)).astype(int)
        j = np.rint(((th[keep] + math.pi) % (2 * math.pi)) / (2 * math.pi) * NA).astype(int) % NA
        E = np.zeros((NT, NA)); np.maximum.at(E, (i, j), rad[keep])
        E = np.where(E > 0, E, np.nan)
        for _ in range(3):  # an empty bin takes what its neighbours have
            N = np.stack([np.roll(E, 1, 1), np.roll(E, -1, 1), np.vstack([E[:1], E[:-1]]), np.vstack([E[1:], E[-1:]])])
            with np.errstate(all='ignore'): E = np.where(np.isfinite(E), E, np.nanmean(N, axis=0))
        E = np.where(np.isfinite(E), E, s.R_old * FILL)
        for _ in range(2):
            E = (np.roll(E, 1, axis=1) + 2 * E + np.roll(E, -1, axis=1)) / 4
            E = (np.vstack([E[:1], E[:-1]]) + 2 * E + np.vstack([E[1:], E[-1:]])) / 4
        s.R_env = np.clip(E, s.R_old * 0.5, s.R_old * 0.97)
    # Where the segment would put these points, and how much say it has about each.
    def carry(s, P):
        t, th, rad = s.old.coords(P)
        Ro, Rn = lookup(s.R_old, t, th), lookup(s.R_new, t, th)
        if s.plain:
            out = np.minimum(rad * s.new.L / s.old.L, np.minimum(Rn * 0.93, np.maximum(lookup(s.R_tight, t, th) * 0.96, Rn * 0.8)))
        else:
            Re = lookup(s.R_env, t, th)
            reach = FILL * lookup(s.depth, t, th)          # the share of the skin's radius that muscle and bone reach
            inner = rad * (reach * Rn / Re)
            outer = (reach + (rad - Re) / (Ro - Re) * (0.985 - reach)) * Rn
            # (the tight radius only reins in a rounded-off hollow: it never takes more than a tenth, or a breast would be flattened)
            out = np.minimum(np.where(rad <= Re, inner, outer), np.minimum(Rn * 0.99, np.maximum(lookup(s.R_tight, t, th) * 0.97, Rn * 0.9)))
        past = np.maximum(np.maximum(-t, t - 1), 0) * s.old.L
        # Sharp sideways (an arm lying against the chest is not part of it), soft along the axis (a joint bends smoothly).
        logw = -(np.maximum(rad - Ro, 0) / 0.006) ** 2 - (past / 0.035) ** 2
        if s.ramp:
            x = np.clip((t - s.ramp[0]) / (s.ramp[1] - s.ramp[0]), 1e-6, 1)
            logw += np.log(x * x * (3 - 2 * x))
        return s.new.point(s.along(t), th, out), logw

FRONT, UP = np.array([0, 0, 1.0]), np.array([0, 1.0, 0])

def cast(bvh, o, d):
    hit = bvh.ray_cast(Vector(o), Vector(d))
    assert hit[0] is not None, (o, d)
    return np.array(hit[0])

# The two ends of a long bone: the one nearer `near` first.
def bone_ends(P, near):
    c = P.mean(axis=0); axis = np.linalg.svd(P - c, full_matrices=False)[2][0]; a = (P - c) @ axis
    ends = [P[a < np.quantile(a, 0.04)].mean(axis=0), P[a > np.quantile(a, 0.96)].mean(axis=0)]
    return sorted(ends, key=lambda e: np.linalg.norm(e - near))

def middle_of_slice(skin, y, xm, half):
    s = skin[(np.abs(skin[:, 1] - y) < 0.012) & (np.abs(skin[:, 0] - xm) < half)]
    return np.array([xm, y, (s[:, 2].min() + s[:, 2].max()) / 2])

fit = atlas['fit']
along = lambda y, a, b: (y - a[1]) / (b[1] - a[1])
FINGERS = ('thumb', 'index finger', 'middle finger', 'ring finger', 'little finger')
ORDINAL = ('first', 'second', 'third', 'fourth', 'fifth')
def foot_axis(skin, ankle_y, x_ankle):
    # from the back of the heel to the tip of the longest toe, a little above the sole
    f = skin[(skin[:, 1] < ankle_y) & (np.abs(skin[:, 0] - x_ankle) < 0.09)]
    heel, toe = f[f[:, 2].argmin()], f[f[:, 2].argmax()]
    return np.array([heel[0], 0.03, heel[2] + 0.008]), np.array([toe[0], 0.014, toe[2] - 0.004])
def trunk(skin, bvh, hip_l, hip_r, neck_y, mouth_y, top_y):
    centre = (hip_l + hip_r) / 2
    crotch = cast(bvh, centre, (0, -1, 0)) + [0, 0.005, 0]
    crown = skin[skin[:, 1] > top_y - 0.10]
    return crotch, middle_of_slice(skin, neck_y, centre[0], 0.06), middle_of_slice(skin, mouth_y, centre[0], 0.1), np.array([crown[:, 0].mean(), top_y, crown[:, 2].mean()])
n_eyes = {s: group_verts(f'helper-{s[0]}-eye') for s in ('left', 'right')}
n_mouth = np.concatenate([group_verts('helper-upper-teeth'), group_verts('helper-lower-teeth')])[:, 1].mean()
n_eye_y = np.mean([e[:, 1].mean() for e in n_eyes.values()])
n_crotch, n_neck, n_jaw, n_top = trunk(new_skin, new_bvh, J['l-upper-leg'], J['r-upper-leg'], J['neck'][1], n_mouth, new_skin[:, 1].max())

# A rig carries points from one source body to her new one. There are two: her own parts come from the HuBMAP donor
# body (build-female.mjs output), the shared male parts straight from the male body, which she now stands like. A
# source gives: its skin, bones by name, the two shoulder-elbow-wrist chains, the heights of the base of the neck,
# the mouth and the eyes, and the points that make up its muscles, bones and organs.
def rig(name, skin, bvh, bone, arms, neck_y, mouth_y, eye_y, content, plain_hands):
    segments = []
    hips = {}
    for side, mh, sign in (('left', 'l', 1), ('right', 'r', -1)):
        S = side.capitalize()
        femur, tibia = bone(f'{S} femur'), bone(f'{S} tibia')
        top = femur[femur[:, 1] > femur[:, 1].max() - 0.045]
        hip = top[(top[:, 0] - top[:, 0].mean()) * sign < 0].mean(axis=0)  # the head is the medial part of the top
        knee = (femur[femur[:, 1] < femur[:, 1].min() + 0.03].mean(axis=0) + tibia[tibia[:, 1] > tibia[:, 1].max() - 0.02].mean(axis=0)) / 2
        ankle = tibia[tibia[:, 1] < tibia[:, 1].min() + 0.02].mean(axis=0)
        shoulder, elbow, wrist = arms[side]
        hips[side] = hip
        n = {k: J[f'{mh}-{v}'] for k, v in dict(hip='upper-leg', knee='knee', ankle='ankle', shoulder='shoulder', elbow='elbow', wrist='hand').items()}
        segments.append(Segment(f'{side} thigh', Frame(hip, knee, FRONT), Frame(n['hip'], n['knee'], FRONT), bvh, ramp=(0.0, 0.3), round=1.5))
        segments.append(Segment(f'{side} shank', Frame(knee, ankle, FRONT), Frame(n['knee'], n['ankle'], FRONT), bvh, round=1.5))
        segments.append(Segment(f'{side} foot', Frame(*foot_axis(skin, ankle[1], ankle[0]), UP), Frame(*foot_axis(new_skin, n['ankle'][1], n['ankle'][0]), UP), bvh))
        # Hand landmarks. Source: from its bones. New: MakeHuman's joints (finger 1 is the thumb).
        o_base = [bone_ends(bone(f'{S} {ORDINAL[k]} metacarpal bone'), wrist)[0 if k == 0 else 1] for k in range(5)]
        o_tip = [bone_ends(bone(f'Distal phalanx of {side} {FINGERS[k]}'), wrist)[1] for k in range(5)]
        n_base = [J[f'{mh}-finger-{k + 1}-1'] for k in range(5)]
        n_tip = [J[f'{mh}-finger-{k + 1}-4'] for k in range(5)]
        palm = lambda w, base: unit(np.cross(base[4] - w, base[1] - w)) * sign  # towards the palm side
        o_palm, n_palm = palm(wrist, o_base), palm(n['wrist'], n_base)
        # Upper arm: its front is the side the elbow bends to; in the source the arm is straight, palm forward.
        n_upper, n_fore = unit(n['elbow'] - n['shoulder']), unit(n['wrist'] - n['elbow'])
        bend = n_fore - (n_fore @ n_upper) * n_upper
        n_front = bend if np.linalg.norm(bend) > 0.2 else FRONT   # a straight arm has no bend to go by
        segments.append(Segment(f'{side} upper arm', Frame(shoulder, elbow, FRONT), Frame(n['shoulder'], n['elbow'], n_front), bvh, round=1.25))
        segments.append(Segment(f'{side} forearm', Frame(elbow, wrist, FRONT, o_palm), Frame(n['elbow'], n['wrist'], n_front, n_palm), bvh, round=1.6))
        segments.append(Segment(f'{side} palm', Frame(wrist, o_base[2], o_palm), Frame(n['wrist'], n_base[2], n_palm), bvh, plain=0.045 if plain_hands else None))
        for k in range(5):
            segments.append(Segment(f'{side} {FINGERS[k]}', Frame(o_base[k], o_tip[k], o_palm), Frame(n_base[k], n_tip[k], n_palm), bvh, plain=0.012 if plain_hands else None, round=None if plain_hands else 1.5))
        print(f'{name}, {side}: palm faces {o_palm.round(2)} -> {n_palm.round(2)}; forearm twist {math.degrees(segments[-7].old.twist):.0f} -> {math.degrees(segments[-7].new.twist):.0f} deg')
    # Torso: from the crotch up to the base of the neck. Neck: on to the level of the mouth. Head: to the top, with
    # the eyes at the right height.
    o_crotch, o_neck, o_jaw, o_top = trunk(skin, bvh, hips['left'], hips['right'], neck_y, mouth_y, skin[:, 1].max())
    segments.append(Segment('torso', Frame(o_crotch, o_neck, FRONT), Frame(n_crotch, n_neck, FRONT), bvh))
    segments.append(Segment('neck', Frame(o_neck, o_jaw, FRONT), Frame(n_neck, n_jaw, FRONT), bvh, round=1.6))
    segments.append(Segment('head', Frame(o_jaw, o_top, FRONT), Frame(n_jaw, n_top, FRONT), bvh, knots=[(along(eye_y, o_jaw, o_top), along(n_eye_y, n_jaw, n_top))]))
    print(f'{name}: mouth at {mouth_y:.3f} -> {n_mouth:.3f}, eyes at {eye_y:.3f} -> {n_eye_y:.3f}; crotch {o_crotch[1]:.3f} -> {n_crotch[1]:.3f}; neck {o_neck.round(3)} -> {n_neck.round(3)}; jaw {o_jaw.round(3)} -> {n_jaw.round(3)}')
    torso = next(i for i, s in enumerate(segments) if s.name == 'torso')
    upper_arms = [i for i, s in enumerate(segments) if 'upper arm' in s.name]
    owner = np.array([s.carry(content)[1] for s in segments]).argmax(axis=0)  # each point counts for the segment it is most in
    for i, s in enumerate(segments): s.measure(content, owner == i)
    # Her breasts stand out from the muscle under them. Around the chest, muscle and bone follow her new skin with
    # that bulge taken off (a radius is lowered to the mean of its neighbours around the body until none stands above
    # them), and what lay between muscle and skin fills the bulge. Without this the male chest muscles are blown up
    # to fill her breasts. Only the chest: lower down, the width of the hips and the buttocks is bone and muscle.
    t = segments[torso]
    low = t.R_new.copy()
    for _ in range(40): low = np.minimum(low, (np.roll(low, 1, axis=1) + np.roll(low, -1, axis=1)) / 2)
    chest = np.clip((STATIONS - 0.5) / 0.08, 0, 1) * np.clip((1.0 - STATIONS) / 0.08, 0, 1)
    t.depth = 1 - (1 - np.clip(low / t.R_new, 0.6, 1.0)) * chest[:, None]
    def carry(P):
        out, logw = zip(*(s.carry(P) for s in segments))
        logw = np.array(logw)
        # What is in an arm goes with the arm alone, not half with the torso it lies against.
        logw[torso] += np.log(np.maximum(1 - np.exp(logw[upper_arms]).max(axis=0), 1e-9))
        logw -= logw.max(axis=0)  # the best segment has weight 1, however far the point is from all
        w = np.exp(logw)
        return (np.array(out) * w[:, :, None]).sum(axis=0) / w.sum(axis=0)[:, None]
    return carry

# Her own parts: from the donor body.
teeth = [by_name['Set of lower jaw teeth'], by_name['Set of upper jaw teeth']]
o_eyes = {s: np.mean(by_name[f'{s.capitalize()} sclera']['bounds'], axis=0) for s in ('left', 'right')}
carry_own = rig('donor body', old_skin, old_bvh, W,
                {side: [np.array(fit['arms'][side][k]) for k in ('pivotFemale', 'elbowFemale', 'wristFemale')] for side in ('left', 'right')},
                [h[1] for h in fit['heightLandmarks']][5], np.mean([np.mean(p['bounds'], axis=0)[1] for p in teeth]), np.mean([e[1] for e in o_eyes.values()]),
                np.concatenate([world(p) for p in atlas['parts'] if p['system'] in ENVELOPE]), plain_hands=True)

# The shared parts: straight from the male body. His skin is a shell 2 mm thick; rays from inside meet its inner face.
male_part = {p['name']: p for p in reversed(male_atlas['parts'])}
def male_points(p):
    if p['chunk'] not in male_chunks: male_chunks[p['chunk']] = open(os.path.join(MALE, os.path.basename(male_atlas['chunks'][p['chunk']]['url'])), 'rb').read()
    return np.frombuffer(male_chunks[p['chunk']], dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3).astype(np.float64)
m_skin_part = male_part['Skin']; m_skin = male_points(m_skin_part)
m_tris = np.frombuffer(male_chunks[m_skin_part['chunk']], dtype='<u4', count=m_skin_part['indexCount'], offset=m_skin_part['indices']).reshape(-1, 3)
m_bvh = BVHTree.FromPolygons([Vector(v) for v in m_skin.tolist()], m_tris.tolist(), epsilon=0.0)
m_arms = {}
for side in ('left', 'right'):
    shoulder, elbow = bone_ends(male_bone(f'{side.capitalize()} humerus'), np.array([0, 9.0, 0]))
    m_arms[side] = [shoulder, elbow, (bone_ends(male_bone(f'{side.capitalize()} radius'), np.array([0, 9.0, 0]))[1] + bone_ends(male_bone(f'{side.capitalize()} ulna'), np.array([0, 9.0, 0]))[1]) / 2]
m_teeth = [np.mean(p['bounds'], axis=0)[1] for p in male_atlas['parts'] if 'tooth' in p['name'].lower()]
m_eye_y = np.mean([np.mean(male_part[f'{s} vitreous body']['bounds'], axis=0)[1] for s in ('Left', 'Right')])
carry_shared = rig('male body', m_skin, m_bvh, male_bone, m_arms, fit['heightLandmarks'][5][0], float(np.mean(m_teeth)), m_eye_y,
                   np.concatenate([male_points(p) for p in male_atlas['parts'] if p['system'] in ENVELOPE]), plain_hands=False)

# ---------- carry every part over ----------
EYE = ('bulbar conjunctiva', 'central retinal', 'ciliary', 'cornea', 'corneo scleral', 'fovea', 'iris', 'lens', 'macula lutea', 'optic choroid',
       'optic disc', 'ora serrata', 'pupil', 'retina', 'sclera', 'vitreous humor')
def eye_of(p):
    n = p['name'].lower()
    if 'matrix' in p or not any(k in n for k in EYE): return None
    return 'left' if 'left' in n else 'right' if 'right' in n else None
moved, source = {}, {}   # where each part's points are in her new body, and where they were in the body they come from
for p in atlas['parts']:
    if p is old_skin_part: continue
    P = world(p)
    side = eye_of(p)
    if side:
        # The eyeball goes into the new socket as it is: same shape, sized to the socket's own eyeball.
        e = n_eyes[side]; c = (e.min(axis=0) + e.max(axis=0)) / 2; r = (e.max(axis=0) - e.min(axis=0)).mean() / 2
        b = np.array(by_name[f'{side.capitalize()} sclera']['bounds'])
        moved[p['id']] = c + (P - b.mean(axis=0)) * (r / ((b[1] - b[0]).mean() / 2))
    elif 'matrix' in p:
        source[p['id']] = np.frombuffer(bufs[p['chunk']], dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3).astype(np.float64)
        moved[p['id']] = carry_shared(source[p['id']])
    else:
        source[p['id']] = P
        moved[p['id']] = carry_own(P)

# ---------- bones stay bones ----------
# The carrying bends and tapers whatever it moves, which muscle and vessels can take and a bone cannot: a finger bone
# came out thin, crooked and pointed. A long bone or a small one (a wrist or ankle bone) is therefore put back as a
# whole: its own shape from the body it comes from, turned, sized and placed to match best where the carrying put
# it. If it then does not fit under her skin it is made thinner about its length (a long bone) or smaller (a small
# one), and it is left out of the tucking below, which would dent it. Large flat and curved bones (skull, ribs,
# shoulder blades, pelvis) follow her shape and are carried as before.
def as_a_whole(src, dst):
    a, b = src.mean(axis=0), dst.mean(axis=0)
    X, Y = src - a, dst - b
    Uu, Sg, Vt = np.linalg.svd(X.T @ Y)
    d = np.sign(np.linalg.det(Uu @ Vt))
    R = (Uu * [1, 1, d]) @ Vt
    scale = (Sg * [1, 1, d]).sum() / (X ** 2).sum()
    return (X @ R) * scale + b
def crossings_under(v):
    n, o, d = 0, Vector(v), Vector((0.013, 1, 0.007)).normalized()
    while n < 64:
        hit = new_bvh.ray_cast(o, d)[0]
        if hit is None: break
        n += 1; o = hit + d * 1e-5
    return n % 2 == 1
def fits(P):
    sample = P[::max(len(P) // 150, 1)]
    return np.mean([crossings_under(v) and new_bvh.find_nearest(Vector(v), 0.0008)[0] is None for v in sample])
NOT_BONE = ('tract', 'fibularis', 'gingiva', 'cartilage', 'ligament', 'membrane', 'tendon', 'teeth', 'tooth', 'disk', 'disc', 'nucleus', 'enthesis', 'surface', 'condyle', 'groove', 'fossa')  # filed under the skeleton, but not rigid bones (or only marked areas of one)
whole = set()
for p in atlas['parts']:
    if p['system'] != 'skeletal' or p['id'] not in moved or len(source[p['id']]) < 12: continue
    if any(k in p['name'].lower() for k in NOT_BONE): continue
    src = source[p['id']]
    spread = np.linalg.svd(src - src.mean(axis=0), compute_uv=False)
    long_bone, small = spread[0] > 3.5 * spread[1], np.ptp(src, axis=0).max() < 0.06
    if not (long_bone or small): continue
    P = as_a_whole(src, moved[p['id']])
    c = P.mean(axis=0); axis = np.linalg.svd(P - c, full_matrices=False)[2][0]
    # A bone that lies just under the skin on one side (the shin) is first moved in, away from where it shows.
    start, reach_ = P.mean(axis=0), (0.004 if small else 0.012)   # but not far: a finger bone stays in its finger
    for _ in range(6):
        push = []
        for v in P[::max(len(P) // 150, 1)]:
            near = new_bvh.find_nearest(Vector(v), 0.03)
            if near[0] is None: continue
            if not crossings_under(v): push.append(np.array(near[0]) - np.array(near[1]) * 0.002 - v)
            elif near[3] < 0.0008: push.append(-np.array(near[1]) * (0.002 - near[3]))
        if len(push) < 3: break
        push = np.array(push); P = P + push[np.argmax(np.linalg.norm(push, axis=1))] * 0.7
        off = P.mean(axis=0) - start
        if np.linalg.norm(off) > reach_: P = P - off * (1 - reach_ / np.linalg.norm(off)); break
    c = P.mean(axis=0)
    best, best_fit = P, fits(P)
    for k in (0.92, 0.84, 0.76, 0.68, 0.6):
        if best_fit >= 0.97: break
        along = np.outer((P - c) @ axis, axis)
        Q = c + along + (P - c - along) * k if long_bone else c + (P - c) * k
        f = fits(Q)
        if f > best_fit: best, best_fit = Q, f
    moved[p['id']] = best
    whole.add(p['id'])
print(f'{len(whole)} bones put back as a whole')
if '--bones' in argv: print('WHOLE', sorted({p['name'] for p in atlas['parts'] if p['id'] in whole}))
print(f'carried {len(moved)} parts')

# ---------- tuck what still shows ----------
# As tools/male_tuck.py, for a skin that is one closed surface: a point is under it when a ray from it crosses the
# skin an odd number of times.
REACH, MAX_MOVE, SPREAD, SWEEPS = 0.03, 0.03, 0.012, 6
CLEAR = 0.003   # the least depth under the skin
RAYS = [Vector(d).normalized() for d in ((1, .013, .007), (-1, .011, -.009), (.009, 1, .012), (-.012, -1, .008), (.011, -.007, 1), (-.008, .012, -1))]
HOLLOW = set(int(i) for i in hollow)
def under(v):
    votes = 0
    for k, d in enumerate(RAYS):
        n, o = 0, v
        while n < 64:
            hit = new_bvh.ray_cast(o, d)[0]
            if hit is None: break
            n += 1; o = hit + d * 1e-5
        votes += n % 2
        if k == 2 and votes == 3: return True
        if k == 2 and votes == 0: break
    if votes > 3: return True
    # In the hollow of the mouth and throat a point counts as under the skin too: it cannot be seen, and pressing
    # the palate, tongue and teeth into the hollow's walls would wreck them.
    near = new_bvh.find_nearest(v, 0.04)
    return near[0] is not None and near[2] in HOLLOW
if '--diagnose' in argv:
    # Which parts lie outside the new skin after being carried over, before any tucking: where the fit itself is off.
    def under_quick(v):
        n, o, d = 0, Vector(v), Vector((0.013, 1, 0.007)).normalized()
        while n < 64:
            hit = new_bvh.ray_cast(o, d)[0]
            if hit is None: break
            n += 1; o = hit + d * 1e-5
        return n % 2 == 1
    rows = []
    for p in atlas['parts']:
        if p['id'] not in moved or eye_of(p): continue
        P = moved[p['id']][::3]
        out = [(new_bvh.find_nearest(Vector(v))[3], v) for v in P if not under(Vector(v))]
        out = [(d, v) for d, v in out if d > 0.003]
        if len(out) < 4: continue
        worst = max(out, key=lambda x: x[0])
        rows.append((sum(d for d, _ in out), p['name'], 'shared' if 'matrix' in p else 'own', p['system'], len(out), len(P), worst[0], worst[1]))
    for r in sorted(rows, key=lambda r: -r[0])[:60]:
        print(f"OUT {r[1]} ({r[2]}, {r[3]}): {r[4]}/{r[5]} sampled points outside, worst {r[6] * 1000:.0f} mm at {np.round(r[7], 3)}")
    print(f'OUT total: {len(rows)} parts with points more than 3 mm outside')
    sys.exit(0)

def tuck_target(v):
    loc, nor, _, dist = new_bvh.find_nearest(v, REACH)
    for k in (1, 2, 4):
        c = loc - nor * MARGIN * k
        if under(c): return c if (c - v).length <= MAX_MOVE else None
    return None
MOUTH = ('tongue', 'teeth', 'gingiva', 'ginviva', 'palate', 'buccal', 'mouth floor', 'frenulum', 'papillae', 'tonsil')
lo, hi = new_skin.min(axis=0) - REACH, new_skin.max(axis=0) + REACH
tucked_parts = tucked_vertices = left_out = 0
for p in atlas['parts']:
    if '--notuck' in argv or '--hair' in argv or p['id'] not in moved or p['id'] in whole or eye_of(p) or any(k in p['name'].lower() for k in MOUTH): continue
    U, inverse = np.unique(moved[p['id']], axis=0, return_inverse=True)
    inverse = inverse.ravel()
    touched, left = set(), 0
    for sweep in range(SWEEPS + 1):
        want, left = {}, 0
        for i in np.nonzero(((U >= lo) & (U <= hi)).all(axis=1))[0]:
            v = Vector(U[i])
            near = new_bvh.find_nearest(v, REACH)
            if near[0] is None: continue
            if under(v):
                # Under the skin, but barely: where the skin is hollow (an armpit), the flat triangles between such
                # points cut across the curve and show. Everything keeps a few millimetres of depth.
                if near[3] < CLEAR and near[2] not in HOLLOW:
                    c = near[0] - near[1] * CLEAR
                    if under(c): want[i] = np.array(c) - U[i]
                continue
            c = tuck_target(v)
            if c is None: left += 1
            else: want[i] = np.array(c) - U[i]
        if not want: break
        touched.update(want)
        if sweep == SWEEPS:
            for i, d in want.items(): U[i] += d
            break
        kd = KDTree(len(want)); moves = list(want.items())
        for k, (i, _) in enumerate(moves): kd.insert(U[i], k)
        kd.balance()
        before = U.copy()
        for i in range(len(U)):
            near = kd.find_range(U[i], SPREAD)
            if not near: continue
            w = np.array([(1 - dist / SPREAD) ** 2 for _, _, dist in near])
            d = (w[:, None] * np.array([moves[k][1] for _, k, _ in near])).sum(axis=0) / w.sum()
            x = 1 - min(dist for _, _, dist in near) / SPREAD
            U[i] += d * (x * x * (3 - 2 * x))
        for i in np.nonzero((U != before).any(axis=1))[0]:
            if i in want: continue
            v = Vector(U[i])
            if new_bvh.find_nearest(v, 0.004)[0] is not None and not under(v) and under(Vector(before[i])): U[i] = before[i]
    if touched: moved[p['id']] = U[inverse]; tucked_parts += 1; tucked_vertices += len(touched)
    left_out += left
print(f'tucked {tucked_vertices} vertices of {tucked_parts} parts under the new skin; {left_out} left where they were')

# ---------- triangles across the open ----------
# Where her skin is cut differently from the body a part comes from, a part can have both its sides under the skin
# and still run across the open in between: what goes from his chest to his arm is under his skin, her armpit is cut
# higher; the same between the fingers and at the thumb. Pressing that into the walls leaves shards. Such triangles
# are left out instead, so the part ends cleanly at the wall on each side. `faces` is a part's triangles in her body.
faces, dropped, cut_parts = {}, 0, 0
for p in atlas['parts']:
    if p['id'] not in moved: continue
    T = triangles(p)
    faces[p['id']] = T
    if '--notuck' in argv or '--hair' in argv or eye_of(p) or any(k in p['name'].lower() for k in MOUTH): continue
    P = moved[p['id']]
    A, B, C = P[T[:, 0]], P[T[:, 1]], P[T[:, 2]]
    longest = np.maximum(np.maximum(np.linalg.norm(A - B, axis=1), np.linalg.norm(B - C, axis=1)), np.linalg.norm(C - A, axis=1))
    keep = np.ones(len(T), dtype=bool)
    def in_the_open(x):
        near = new_bvh.find_nearest(Vector(x), 0.03)
        return near[0] is not None and near[3] > 0.0003 and not under(Vector(x))
    for k in np.nonzero(longest > 0.0015)[0]:
        # its middle, and points along each side: a thin sliver across a gap can have its middle inside one wall
        steps = (0.5,) if longest[k] < 0.004 else (0.25, 0.5, 0.75) if longest[k] < 0.01 else (0.12, 0.25, 0.38, 0.5, 0.62, 0.75, 0.88)
        points = [(A[k] + B[k] + C[k]) / 3] + [u + (v - u) * t for u, v in ((A[k], B[k]), (B[k], C[k]), (C[k], A[k])) for t in steps]
        if any(in_the_open(x) for x in points): keep[k] = False
    if not keep.all(): faces[p['id']] = T[keep]; dropped += int((~keep).sum()); cut_parts += 1
print(f'{dropped} triangles of {cut_parts} parts run across the open and are left out')

if '--armpit' in argv:
    # What is in the gap between her left arm and her chest after everything?
    lo_, hi_ = np.array([0.125, 1.10, -0.06]), np.array([0.175, 1.22, 0.08])
    found = {}
    for p in atlas['parts']:
        if p['id'] not in moved: continue
        P = moved[p['id']]; inbox = P[((P >= lo_) & (P <= hi_)).all(axis=1)]
        if not len(inbox): continue
        states = [(under(Vector(v)), new_bvh.find_nearest(Vector(v))[3]) for v in inbox[::4]]
        out = [d for u, d in states if not u]
        found[p['name']] = (len(inbox), len(out), max(out) if out else 0, min(d for _, d in states))
    for k, v in sorted(found.items(), key=lambda kv: -kv[1][0])[:25]: print(f'ARMPIT {k}: {v[0]} points in the box, {v[1]} sampled outside (worst {v[2] * 1000:.1f} mm), nearest to skin {v[3] * 1000:.1f} mm')
    sk = new_skin[((new_skin >= lo_) & (new_skin <= hi_)).all(axis=1)]
    print('ARMPIT skin vertices in the box:', len(sk), 'x from', sk[:, 0].min().round(3), 'to', sk[:, 0].max().round(3))
    # is the arm's skin pushed into the chest's skin there? count, along +x at chest height, how the skin is crossed
    for y in (1.12, 1.15, 1.18, 1.21):
        o, hits = Vector((0.0, y, 0.01)), []
        while len(hits) < 10:
            h = new_bvh.ray_cast(o, Vector((1, 0, 0)))
            if h[0] is None: break
            hits.append((round(h[0].x, 3), 'out' if h[1].x > 0 else 'in')); o = h[0] + Vector((1e-5, 0, 0))
        print('ARMPIT ray at height', y, hits)
    sys.exit(0)

# ---------- hair and eyebrows ----------
# MakeHuman's base mesh is bald. Her hair and eyebrows are made here and are part of the Skin mesh (no parts of their
# own in the atlas).
def grid(P, flip=False):
    rows, cols = P.shape[:2]
    idx = np.arange(rows * cols).reshape(rows, cols)
    a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, 1:].ravel(), idx[1:, :-1].ravel()
    T = np.concatenate([np.stack([a, b, c], axis=1), np.stack([a, c, d], axis=1)])
    return P.reshape(-1, 3), (T[:, ::-1] if flip else T)

def make_hair():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from female_hair import build_hair   # tools/female_hair.py
    eye_y = float(np.mean([e[:, 1].mean() for e in n_eyes.values()]))
    V, T, count = build_hair(new_skin, new_tris, new_bvh, eye_y, float(head_z), float(n_jaw[1]), scene)
    return V, T

def make_brows():
    Vs, Ts, base = [], [], 0
    for side, sign in (('left', 1), ('right', -1)):
        eye = n_eyes[side].mean(axis=0)
        N = 14
        rows = []
        for k in range(N + 1):
            u = k / N
            x = eye[0] + sign * (-0.019 + 0.043 * u)                          # from beside the nose out to the temple
            y = eye[1] + 0.019 + 0.008 * math.sin(math.pi * min(u / 0.65, 1) / 2) - 0.007 * max(u - 0.65, 0) / 0.35
            half = 0.0034 * (1 - 0.75 * u ** 2)                               # thinner towards the temple
            ring = []
            for dy, lift in ((-half, 0.0), (0.0, 0.0022), (half, 0.0)):
                hit = outer_bvh.ray_cast(Vector((x, y + dy, eye[2] + 0.1)), Vector((0, 0, -1)))
                ring.append(np.array(hit[0]) + np.array(hit[1]) * (lift + 0.0003))
            rows.append(ring)
        V, T = grid(np.array(rows), flip=sign > 0)
        Vs.append(V); Ts.append(T + base); base += len(V)
    return np.concatenate(Vs), np.concatenate(Ts)

if '--export-skin' in argv:  # her bare skin, to work on the hair in an open Blender
    np.savez(argv[argv.index('--export-skin') + 1], V=new_skin, T=new_tris, eye_left=n_eyes['left'].mean(axis=0), eye_right=n_eyes['right'].mean(axis=0), head_z=head_z, jaw=n_jaw, neck=n_neck)
    sys.exit(0)
hair_V, hair_T = make_hair()
brow_V, brow_T = make_brows()
skin_V = np.concatenate([new_skin, hair_V, brow_V])
skin_T = np.concatenate([new_tris, hair_T + len(new_skin), brow_T + len(new_skin) + len(hair_V)])
print(f'hair: {len(hair_T)} triangles, eyebrows: {len(brow_T)} triangles')

# ---------- preview ----------
def preview(folder, skin_on, only=None):
    os.makedirs(folder, exist_ok=True)
    for o in list(scene.objects): bpy.data.objects.remove(o)
    def build(name, V, T, color):
        m = bpy.data.meshes.new(name)
        m.vertices.add(len(V)); m.vertices.foreach_set('co', np.stack([V[:, 0], -V[:, 2], V[:, 1]], axis=1).astype(np.float32).ravel())
        m.loops.add(T.size); m.loops.foreach_set('vertex_index', T.astype(np.int32).ravel())
        m.polygons.add(len(T)); m.polygons.foreach_set('loop_start', np.arange(len(T), dtype=np.int32) * 3)
        m.polygons.foreach_set('use_smooth', np.ones(len(T), dtype=bool))
        m.update(calc_edges=True)
        o = bpy.data.objects.new(name, m); o.color = color; scene.collection.objects.link(o)
    Vs, Ts, base = [], [], 0
    for p in atlas['parts']:
        if p['id'] in moved and (only is None or p['system'] == only): Vs.append(moved[p['id']]); Ts.append(faces[p['id']] + base); base += len(Vs[-1])
    if skin_on: build('skin', skin_V, skin_T, (0.93, 0.86, 0.8, 1))
    build('inner', np.concatenate(Vs), np.concatenate(Ts), (0.9, 0.05, 0.05, 1) if skin_on else (0.85, 0.82, 0.78, 1))
    scene.render.engine = 'BLENDER_WORKBENCH'
    sh = scene.display.shading; sh.light = 'STUDIO'; sh.color_type = 'OBJECT'; sh.show_cavity = True; sh.show_shadows = False
    scene.render.resolution_x = scene.render.resolution_y = 700
    if not scene.world: scene.world = bpy.data.worlds.new('w')
    scene.world.color = (0.2, 0.2, 0.22)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.type = 'ORTHO'; scene.collection.objects.link(cam); scene.camera = cam
    top = new_skin[:, 1].max()
    Fd, Bd, Ld, Rd, Ud = Vector((0, -1, 0)), Vector((0, 1, 0)), Vector((1, 0, 0)), Vector((-1, 0, 0)), Vector((0, 0, 1))
    body, head, hand = Vector((0, 0, top / 2)), Vector((0, -0.05, top - 0.12)), Vector((J['l-hand'][0] + 0.02, -J['l-hand'][2] - 0.05, J['l-hand'][1] - 0.05))
    views = [('body-front', body, Fd, 1.9), ('body-back', body, Bd, 1.9), ('body-left', body, Ld, 1.9), ('body-34', body, Fd + Ld, 1.9),
             ('face-front', head, Fd, 0.32), ('face-34', head, Fd + Ld * 0.8 + Ud * 0.1, 0.32), ('face-side', head, Ld, 0.32),
             ('torso-front', Vector((0, 0, top * 0.72)), Fd, 0.8), ('torso-back', Vector((0, 0, top * 0.72)), Bd, 0.8), ('torso-34', Vector((0, 0, top * 0.72)), Fd + Rd, 0.8),
             ('legs-front', Vector((0, 0, top * 0.3)), Fd, 1.0), ('legs-back', Vector((0, 0, top * 0.3)), Bd, 1.0), ('legs-left', Vector((0, 0, top * 0.3)), Ld, 1.0),
             ('armpit-front', Vector((0.14, 0, 1.18)), Fd, 0.16), ('armpit-back', Vector((0.14, 0, 1.18)), Bd, 0.16), ('armpit-below', Vector((0.14, 0, 1.16)), Fd - Ud * 1.2 + Ld * 0.4, 0.2),
             ('hand-top', hand, Ud + Fd * 0.3, 0.3), ('hand-front', hand, Fd, 0.3), ('hand-side', hand, Ld, 0.3), ('feet', Vector((0, -0.08, 0.05)), Ud + Fd * 0.5, 0.5)]
    for name, c, d, scale in views:
        d = Vector(d).normalized()
        cam.location = c + d * 3; cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
        cam.data.ortho_scale = scale; cam.data.clip_start = 0.01; cam.data.clip_end = 10
        scene.render.filepath = os.path.join(folder, name + '.png')
        bpy.ops.render.render(write_still=True)
        if skin_on:
            img = bpy.data.images.load(scene.render.filepath)
            px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)
            print(f'VIEW {name}: red pixels {int(((px[:, 0] > 0.35) & (px[:, 1] < px[:, 0] * 0.45) & (px[:, 2] < px[:, 0] * 0.45)).sum())}')
            bpy.data.images.remove(img)

if '--hair' in argv:  # only her head, to work on the hair
    preview(os.path.join(PREVIEW, 'skin'), True)
    sys.exit(0)
if PREVIEW:
    preview(os.path.join(PREVIEW, 'skin'), True)
    preview(os.path.join(PREVIEW, 'noskin'), False)
    preview(os.path.join(PREVIEW, 'bones'), False, only='skeletal')
    sys.exit(0)

# ---------- write ----------
def vertex_normals(P, T):
    # Smooth normals, with vertices at the same place (split for the original shading) taken as one.
    U, inverse = np.unique(P, axis=0, return_inverse=True); inverse = inverse.ravel(); t = inverse[T]
    face = np.cross(U[t[:, 1]] - U[t[:, 0]], U[t[:, 2]] - U[t[:, 0]])
    N = np.zeros_like(U)
    for k in range(3): np.add.at(N, t[:, k], face)
    length = np.linalg.norm(N, axis=1); N[length == 0] = (0, 1, 0); length[length == 0] = 1
    return (N / length[:, None])[inverse]
quantized = lambda N: np.round(N * 32767).astype('<i2').tobytes()
pad4 = lambda n: (4 - n % 4) % 4

own = [p for p in atlas['parts'] if 'matrix' not in p]
shared = [p for p in atlas['parts'] if 'matrix' in p]
old_own_chunks = sum(1 for c in atlas['chunks'] if not c.get('shared'))
chunks, current, size = [], [], 0
def close_chunk():
    global current, size
    if not current: return
    name = f'body-{len(chunks)}.bin'
    open(os.path.join(OUT, name), 'wb').write(b''.join(current))
    chunks.append({'url': name, 'bytes': size}); current, size = [], 0
for p in own:
    if p is old_skin_part: P, T = skin_V, skin_T.astype('<u4')
    else: P, T = moved[p['id']], faces[p['id']]
    N = vertex_normals(P, T)
    blobs = [P.astype('<f4').tobytes(), quantized(N)]
    blobs.append(b'\0' * pad4(len(blobs[1])))
    blobs.append(np.ascontiguousarray(T, dtype='<u4').tobytes())
    if size and size + sum(map(len, blobs)) > 4_000_000: close_chunk()
    p.update(chunk=len(chunks), positions=size, normals=size + len(blobs[0]), indices=size + len(blobs[0]) + len(blobs[1]) + len(blobs[2]),
             vertexCount=len(P), indexCount=int(T.size), bounds=[P.min(axis=0).tolist(), P.max(axis=0).tolist()])
    current += blobs; size += sum(map(len, blobs))
close_chunk()
for name in os.listdir(OUT):  # chunks of an earlier run that are no longer used
    if name.startswith('body-') and name.endswith('.bin') and name != 'body-tucked.bin' and name not in {c['url'] for c in chunks}: os.remove(os.path.join(OUT, name))

# The shared male parts: their place in her body, in each part's own frame (the viewer still applies its matrix).
out, offset = [], 0
for p in shared:
    M = matrix(p); R = M[:3, :3]
    local = (moved[p['id']] - M[:3, 3]) @ np.linalg.inv(R).T
    N = vertex_normals(moved[p['id']], triangles(p)) @ R  # a normal n in her body is R^T n in the part's frame
    N /= np.linalg.norm(N, axis=1)[:, None]
    blob = local.astype('<f4').tobytes() + quantized(N); blob += b'\0' * pad4(len(blob))
    p.update(tucked=offset, chunk=len(chunks) + p['chunk'] - old_own_chunks, bounds=[local.min(axis=0).tolist(), local.max(axis=0).tolist()])
    out.append(blob); offset += len(blob)
# A shared part with triangles left out gets its own triangle list here, after all the positions; the male chunk's is untouched.
for p in shared:
    p.pop('tuckedIndices', None); p.pop('tuckedIndexCount', None)
    if len(faces[p['id']]) == len(triangles(p)): continue
    blob = np.ascontiguousarray(faces[p['id']], dtype='<u4').tobytes()
    p.update(tuckedIndices=offset, tuckedIndexCount=int(faces[p['id']].size))
    out.append(blob); offset += len(blob)
open(os.path.join(OUT, 'body-tucked.bin'), 'wb').write(b''.join(out))

atlas['chunks'] = chunks + [c for c in atlas['chunks'] if c.get('shared')]
atlas['tucked'] = {'url': 'body-tucked.bin', 'bytes': offset, 'normals': True}
atlas['fit']['reskin'] = {
    'note': 'Skin: MakeHuman base mesh with young adult female targets (tools/female_reskin.py). Every part was carried from the HuBMAP donor body shape to this one; shared parts have their place in `tucked`, in the frame of `matrix`.',
    'height': round(float(new_skin[:, 1].max()), 4), 'previousHeight': round(float(old_skin[:, 1].max()), 4),
    'pose': pose, 'tuckedVertices': tucked_vertices,
}
atlas['stats']['triangles'] = sum(p['indexCount'] for p in atlas['parts']) // 3
json.dump(atlas, open(os.path.join(OUT, 'atlas.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print(f"wrote {len(chunks)} chunks ({sum(c['bytes'] for c in chunks)} bytes), body-tucked.bin ({offset} bytes), atlas.json")
