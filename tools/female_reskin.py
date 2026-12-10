# Builds the female body: the male model adapted to a female body, with only the sex-specific parts replaced.
# Run headless (Blender 5.x), after tools/build-female.mjs has written its output to raw/female-build:
#   Blender -b --factory-startup --python tools/female_reskin.py [-- flags]
#
# Her skin is the MakeHuman base mesh (CC0) with its young adult female targets (raw/makehuman, see
# public/models/female/ATTRIBUTION.md), posed like the male body, with sculpted hair and eyebrows. Inside it:
#   - every part of the male model (BodyParts3D) except the male-only ones, carried from the male body into her skin;
#   - the 58 female-only parts of the HuBMAP "united female" model (uterus, ovaries, uterine tubes, vagina, their
#     ligaments and vessels, breasts), carried from the HuBMAP donor body (raw/female-build) into her skin.
# The carrying is a warp built like a rig: each body segment (torso, head, thigh, shank, foot, upper arm, forearm,
# palm, each finger) has an axis between two joints in both bodies. A point keeps its place along the axis and its
# direction around it, and its distance from the axis is scaled by (new skin radius / old skin radius) in that
# direction, so what was under the old skin is under the new one at the same relative depth. Near a joint the
# segments' answers are blended. The male eyeballs are placed in the new eye sockets as they are (what is soft around
# them comes along), the male lips are fitted just under hers, her breasts and pelvic organs are fitted to the male
# chest and pelvis, and what still shows through the skin afterwards is tucked under it (as tools/male_tuck.py).
#
# Reads raw/female-build (atlas.json + body-*.bin, the build-female.mjs output: the donor body) and
# public/models/male. Writes public/models/female: atlas.json, body-*.bin (her skin, hair, eyebrows and the
# female-only parts) and body-tucked.bin (the male parts' positions and normals in her body; their triangles stay in
# the male chunks, which are not touched).
# Flags:
#   --preview <dir>   renders check images (skin on with the eyeballs blue and everything else inside red, skin off,
#                     bones, muscles) and counts the red pixels of each skin-on view: there should be none
#   --compare <dir>   renders her next to the male model
#   --showing         lists what is still outside the skin in the end
#   --organs          says how the female-only organs sit among the male ones
#     (these four stop before anything is written, unless --write is given too: the files are then that very result)
#   --diagnose        lists what is outside the skin before the tucking; --armpit, --bones (or --tables): more tables
#   --notuck          skips the tucking; --only <regex> keeps only the parts whose name matches (never written)
#   --cache <file>    keeps the carried parts between runs, to work on what comes after (never written)
import json, math, os, re, sys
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
flag = lambda k: argv[argv.index(k) + 1] if k in argv else None
PREVIEW, COMPARE, CACHE = flag('--preview'), flag('--compare'), flag('--cache')
ONLY = re.compile(flag('--only'), re.I) if '--only' in argv else None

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
def male_buf(p):
    if p['chunk'] not in male_chunks: male_chunks[p['chunk']] = open(os.path.join(MALE, os.path.basename(male_atlas['chunks'][p['chunk']]['url'])), 'rb').read()
    return male_chunks[p['chunk']]
male_points = lambda p: np.frombuffer(male_buf(p), dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3).astype(np.float64)  # as in the male chunks: before his own tucking
male_tris = lambda p: np.frombuffer(male_buf(p), dtype='<u4', count=p['indexCount'], offset=p['indices']).reshape(-1, 3)
male_bone = lambda name: male_points(next(x for x in male_atlas['parts'] if x['name'] == name))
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
def chin_height(skin, x, neck_y):
    # under the chin: the lowest skin of the front of the face (what is within 5 cm of the tip of the nose, front to back)
    front = skin[(np.abs(skin[:, 0] - x) < 0.012) & (skin[:, 1] > neck_y) & (skin[:, 1] < neck_y + 0.17)]
    return float(front[front[:, 2] > front[:, 2].max() - 0.05][:, 1].min())
ELBOW, ANKLE = 0.012, 0.012   # likewise: the end of the humerus is below the middle of the elbow joint, the end of the tibia (the lowest 2 cm of it) above the ankle joint
KNEE = 0.03   # MakeHuman's knee joint is at the top of her kneecap; the gap between femur and tibia is this much lower (measured on her skin, from the side: kneecap and hollow of the knee at 0.445 m)
n_crotch, n_neck, n_jaw, n_top = trunk(new_skin, new_bvh, J['l-upper-leg'], J['r-upper-leg'], J['neck'][1], n_mouth, new_skin[:, 1].max())
n_chin = middle_of_slice(new_skin, chin_height(new_skin, 0.0, J['neck'][1]), 0.0, 0.1)   # (n_jaw, at the height of the mouth, is what her hair is cut by)

# A rig carries points from one source body to her new one. There are two: the female-only parts come from the HuBMAP donor
# body (build-female.mjs output), the male parts straight from the male body, which she stands like. A
# source gives: its skin, bones by name, the two shoulder-elbow-wrist chains, the heights of the base of the neck,
# the mouth and the eyes, and the points that make up its muscles, bones and organs.
def rig(name, skin, bvh, bone, arms, neck_y, mouth_y, eye_y, content, plain_hands, face=None, cage=None):
    segments, tops = [], []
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
        n = {k: J[f'{mh}-{v}'].copy() for k, v in dict(hip='upper-leg', knee='knee', ankle='ankle', shoulder='shoulder', elbow='elbow', wrist='hand').items()}
        # The source's landmarks are ends of bones: the top of the humerus, the head of the femur, the gap of the knee.
        # MakeHuman's joints are centres of rotation, which sit elsewhere (its shoulder 4 cm under the top of the
        # humerus: carried joint to joint, his humerus came out at 0.79 of its length, his clavicle crushed against
        # her neck, her tibia longer than her femur). Her landmarks are put where those bone ends are in her: as far
        # under the skin of the shoulder, as far above the crotch, as in the source (to her scale), and at her knee.
        size = new_skin[:, 1].max() / skin[:, 1].max()
        n['shoulder'][1] = cast(outer_bvh, n['shoulder'], (0, 1, 0))[1] - (cast(bvh, shoulder, (0, 1, 0))[1] - shoulder[1]) * size
        n['hip'][1] = n_crotch[1] + (hip[1] - cast(bvh, hip * [0, 1, 1], (0, -1, 0))[1] - 0.005) * size
        n['knee'][1] -= KNEE; n['ankle'][1] += ANKLE; n['elbow'] += unit(n['elbow'] - n['shoulder']) * ELBOW
        tops.append((cast(bvh, shoulder, (0, 1, 0))[1], cast(outer_bvh, n['shoulder'], (0, 1, 0))[1]))
        print(f"{name}, {side}: shoulder {shoulder.round(3)} -> {n['shoulder'].round(3)} (joint {J[f'{mh}-shoulder'].round(3)}), hip {hip.round(3)} -> {n['hip'].round(3)} (joint {J[f'{mh}-upper-leg'].round(3)}), knee {knee.round(3)} -> {n['knee'].round(3)}, ankle {ankle.round(3)} -> {n['ankle'].round(3)}, elbow {elbow.round(3)} -> {n['elbow'].round(3)}; skin over the shoulder at {cast(bvh, shoulder, (0, 1, 0))[1]:.3f} -> {cast(outer_bvh, n['shoulder'], (0, 1, 0))[1]:.3f}")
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
    # The head starts under the chin, not at the mouth: the lower jaw, its teeth and the chin are head, and what is
    # carried must not be shared out between head and neck there (the lower teeth came out tilted, the chin torn).
    o_chin = chin_height(skin, (hips['left'][0] + hips['right'][0]) / 2, neck_y)
    o_crotch, o_neck, o_jaw, o_top = trunk(skin, bvh, hips['left'], hips['right'], neck_y, o_chin, skin[:, 1].max())
    n_jaw = n_chin
    # Her shoulders are lower against the base of her neck than his (3 cm under it, his 1 cm): the tops of the
    # shoulders correspond along the torso, or his collar bones and shoulder blades are carried to where she is all neck.
    level = [(along(np.mean([a for a, _ in tops]), o_crotch, o_neck), along(np.mean([b for _, b in tops]), n_crotch, n_neck))] if face is not None else None
    segments.append(Segment('torso', Frame(o_crotch, o_neck, FRONT), Frame(n_crotch, n_neck, FRONT), bvh, knots=level))
    segments.append(Segment('neck', Frame(o_neck, o_jaw, FRONT), Frame(n_neck, n_jaw, FRONT), bvh, round=1.6))
    knots, n_crown = [(along(mouth_y, o_jaw, o_top), along(n_mouth, n_jaw, n_top)), (along(eye_y, o_jaw, o_top), along(n_eye_y, n_jaw, n_top))], n_top
    if face is not None:
        # The head's axis runs from the middle of the head at mouth height to the crown, which says nothing of how
        # the face is pitched on it: carried that way, his face came out a centimetre low at the lips, his orbits
        # under her eyes. With the two faces given (middle of the eyes, front of the lips), her axis is his turned by
        # the angle between the two faces, so his face lands on hers; the eyes correspond along the axis.
        lean = lambda eye, lip: math.atan2(eye[2] - lip[2], eye[1] - lip[1])
        a = math.atan2(o_top[2] - o_jaw[2], o_top[1] - o_jaw[1]) + lean(*n_face) - lean(*face)
        n_crown = cast(outer_bvh, n_jaw, (0, math.cos(a), math.sin(a)))
        t = lambda p, a, b: float((p - a) @ (b - a) / ((b - a) @ (b - a)))
        knots = [(t(face[k], o_jaw, o_top), t(n_face[k], n_jaw, n_crown)) for k in (1, 0)]
        print(f'{name}: face leans {math.degrees(lean(*face)):.1f} -> {math.degrees(lean(*n_face)):.1f} deg; head axis {math.degrees(math.atan2(o_top[2] - o_jaw[2], o_top[1] - o_jaw[1])):.1f} -> {math.degrees(a):.1f} deg (crown to crown would be {math.degrees(math.atan2(n_top[2] - n_jaw[2], n_top[1] - n_jaw[1])):.1f})')
    segments.append(Segment('head', Frame(o_jaw, o_top, FRONT), Frame(n_jaw, n_crown, FRONT), bvh, knots=knots))
    print(f'{name}: mouth at {mouth_y:.3f} -> {n_mouth:.3f}, eyes at {eye_y:.3f} -> {n_eye_y:.3f}; crotch {o_crotch[1]:.3f} -> {n_crotch[1]:.3f}; neck {o_neck.round(3)} -> {n_neck.round(3)}; jaw {o_jaw.round(3)} -> {n_jaw.round(3)}')
    torso = next(i for i, s in enumerate(segments) if s.name == 'torso')
    upper_arms = [i for i, s in enumerate(segments) if 'upper arm' in s.name]
    # His arms hang against his chest, and the outer ends of ribs 3 to 6, with the muscles between and on them, lie
    # within what counts as the upper arm: they went with the arm and came out as frayed blades. What is within the
    # ribcage (as far from the middle of the torso as the ribs and what is between them reach, and a little more)
    # is no arm's.
    arm_segments = [i for i, s in enumerate(segments) if s.name.startswith(('left', 'right')) and not s.name.endswith(('thigh', 'shank', 'foot'))]
    cage_R = None
    if cage is not None:
        t_, th_, rad_ = segments[torso].old.coords(cage); ok = (t_ >= T0) & (t_ <= T1)
        i = np.rint((t_[ok] - T0) / (T1 - T0) * (NT - 1)).astype(int); j = np.rint(((th_[ok] + math.pi) % (2 * math.pi)) / (2 * math.pi) * NA).astype(int) % NA
        cage_R = np.zeros((NT, NA)); np.maximum.at(cage_R, (i, j), rad_[ok])
        cage_R = np.max([np.roll(np.roll(cage_R, dj, axis=1), di, axis=0) for di in (-1, 0, 1) for dj in (-1, 0, 1)], axis=0)
        cage_R[:2] = cage_R[-2:] = 0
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
        if cage_R is not None:
            t_, th_, rad_ = segments[torso].old.coords(P)
            logw[arm_segments] += np.log(np.clip((rad_ - lookup(cage_R, t_, th_) - 0.004) / 0.012, 1e-9, 1))
        logw[torso] += np.log(np.maximum(1 - np.exp(logw[upper_arms]).max(axis=0), 1e-9))
        logw -= logw.max(axis=0)  # the best segment has weight 1, however far the point is from all
        w = np.exp(logw)
        return (np.array(out) * w[:, :, None]).sum(axis=0) / w.sum(axis=0)[:, None]
    carry.torso = segments[torso]
    return carry

# The female-only parts: from the donor body.
teeth = [by_name['Set of lower jaw teeth'], by_name['Set of upper jaw teeth']]
o_eyes = {s: np.mean(by_name[f'{s.capitalize()} sclera']['bounds'], axis=0) for s in ('left', 'right')}
carry_own = rig('donor body', old_skin, old_bvh, W,
                {side: [np.array(fit['arms'][side][k]) for k in ('pivotFemale', 'elbowFemale', 'wristFemale')] for side in ('left', 'right')},
                [h[1] for h in fit['heightLandmarks']][5], np.mean([np.mean(p['bounds'], axis=0)[1] for p in teeth]), np.mean([e[1] for e in o_eyes.values()]),
                np.concatenate([world(p) for p in atlas['parts'] if p['system'] in ENVELOPE]), plain_hands=True)

# The male parts: straight from the male body. His skin is a shell 2 mm thick; rays from inside meet its inner face.
male_part = {p['name']: p for p in reversed(male_atlas['parts'])}
m_skin_part = male_part['Skin']; m_skin = male_points(m_skin_part)
m_tris = male_tris(m_skin_part)
m_bvh = BVHTree.FromPolygons([Vector(v) for v in m_skin.tolist()], m_tris.tolist(), epsilon=0.0)
m_arms = {}
for side in ('left', 'right'):
    shoulder, elbow = bone_ends(male_bone(f'{side.capitalize()} humerus'), np.array([0, 9.0, 0]))
    m_arms[side] = [shoulder, elbow, (bone_ends(male_bone(f'{side.capitalize()} radius'), np.array([0, 9.0, 0]))[1] + bone_ends(male_bone(f'{side.capitalize()} ulna'), np.array([0, 9.0, 0]))[1]) / 2]
m_teeth = [np.mean(p['bounds'], axis=0)[1] for p in male_atlas['parts'] if 'tooth' in p['name'].lower()]
m_eye_y = np.mean([np.mean(male_part[f'{s} vitreous body']['bounds'], axis=0)[1] for s in ('Left', 'Right')])
# The two faces: the middle of the eyeballs and the front of the lips, in the middle.
box = lambda P: ((P.min(axis=0) + P.max(axis=0)) / 2, float(np.ptp(P, axis=0).mean() / 2))   # centre and radius
m_globe = {s: box(male_points(male_part[f'{s.capitalize()} sclera'])) for s in ('left', 'right')}
m_lip = male_points(male_part['Lip'])
m_face = ((m_globe['left'][0] + m_globe['right'][0]) / 2, np.array([0, box(m_lip)[0][1], m_lip[:, 2].max()]))
n_face = ((box(n_eyes['left'])[0] + box(n_eyes['right'])[0]) / 2, cast(new_bvh, (0, n_mouth, 0.5), (0, 0, -1)))
carry_shared = rig('male body', m_skin, m_bvh, male_bone, m_arms, fit['heightLandmarks'][5][0], float(np.mean(m_teeth)), m_eye_y,
                   np.concatenate([male_points(p) for p in male_atlas['parts'] if p['system'] in ENVELOPE]), plain_hands=False, face=m_face,
                   cage=np.concatenate([male_points(p) for p in male_atlas['parts'] if re.search(r' rib$|costal cartilage|^Sternum$|intercostal', p['name'], re.I)]))
for s in ('left', 'right'): print(f'FACE {s} eye: carried {carry_shared(m_globe[s][0][None])[0].round(4)}, her socket {box(n_eyes[s])[0].round(4)}')
print(f'FACE lips: carried {carry_shared(m_face[1][None])[0].round(4)}, hers {n_face[1].round(4)}')

# ---------- which parts ----------
MALE_ONLY = re.compile(r'penis|testi[sc]|scrot|prostat|deferent|epididym|seminal|^Urethra$|^Pubic hair$', re.I)
SKIN, BROW, HAIR, LIP = 'FJ2810', 'FJ2812', 'FJ2813', 'FJ2814'   # the male ids her own skin, eyebrows and hair take; his lips are laid on hers
UTERINE = ('Left uterine artery', 'Right uterine artery', 'Left uterine vein', 'Right uterine vein')
male_by_id = {p['id']: p for p in male_atlas['parts']}
assert len(male_by_id) == len(male_atlas['parts'])
male_left_out = [p for p in male_atlas['parts'] if MALE_ONLY.search(p['name'])]
male_kept = [p for p in male_atlas['parts'] if not MALE_ONLY.search(p['name']) and p['id'] not in (SKIN, BROW, HAIR)]
female_only = [p for p in atlas['parts'] if not p.get('shared') and (p['system'] == 'reproductive' or p['name'] in UTERINE)]
assert len(female_only) == 58 and not {p['id'] for p in female_only} & set(male_by_id)
MALE_IDS = {p['id'] for p in male_kept}
is_male = lambda p: p['id'] in MALE_IDS
parts = [p for p in female_only + male_kept if not ONLY or ONLY.search(p['name'])]
# In the HuBMAP model the two round ligaments of the uterus carry each other's name (the "left" one is on her right,
# unlike every other paired part): each id gets the other's geometry, so left is on her left (+X).
SWAPPED = {'Left round ligament of uterus': 'Right round ligament of uterus', 'Right round ligament of uterus': 'Left round ligament of uterus'}
assert np.mean(by_name['Left round ligament of uterus']['bounds'], axis=0)[0] < np.mean(by_name['Right round ligament of uterus']['bounds'], axis=0)[0] and np.mean(by_name['Left ovary']['bounds'], axis=0)[0] > 0
geometry = lambda p: by_name[SWAPPED[p['name']]] if p['name'] in SWAPPED else p
points = lambda p: male_points(p) if is_male(p) else world(geometry(p))
tris = lambda p: male_tris(p) if is_male(p) else triangles(geometry(p))
print(f'{len(male_kept)} male parts ({len(male_left_out)} male-only left out) + {len(female_only)} female-only parts' + (f'; --only: {len(parts)}' if ONLY else ''))

# ---------- carry every part over ----------
# The male eyeballs go into her eye sockets as they are: same shape, sized to the socket's own (MakeHuman) eyeball.
GLOBE = re.compile(r'^anterior chamber of (left|right) eyeball$|^(left|right) (choroid|cornea|corona ciliaris|iris|lens|sclera|vitreous body)$|^optic part of (left|right) retina$|^suspensory ligament of (left|right) lens$', re.I)
def eye_of(p):
    m = GLOBE.search(p['name']) if is_male(p) else None
    return next(g for g in m.groups() if g).lower() if m else None
# Around each eyeball, what is soft (its muscles, the optic nerve, the lacrimal gland, vessels and nerves) goes with the
# eyeball rather than with the skull, wholly at the eyeball's surface and less and less up to ORBIT eyeball radii
# from its middle, so the muscles still end on the eyeball and the nerve in it.
ORBIT = 2.2
ADNEXA = (0.03, 0.6)
def with_the_eye(P, carried):
    for side in ('left', 'right'):
        (c, r), (mc, mr) = box(n_eyes[side]), m_globe[side]
        w = np.clip((ORBIT * mr - np.linalg.norm(P - mc, axis=1)) / ((ORBIT - 1) * mr), 0, 1); w = w * w * (3 - 2 * w)
        carried = carried + w[:, None] * (c + (P - mc) * (r / mr) - carried)
    return carried

# Her breasts. The donor's breasts hang lower and wider on a larger chest than hers, and the carrying keeps a point's
# place along and around the torso: the gland came out beside her breast and pressed flat on the muscle. The breast
# parts are therefore carried on the torso alone, turned and raised by what brings the donor's nipple to hers (the
# point of her skin that stands out most), and keep their share of the way from the chest wall to the skin (the
# donor's nipple counting as all the way). In her, the chest wall is where the male muscles and ribs were carried to
# (looked up along the same line from the middle of the torso), and the skin is her skin on that line, so the
# breasts lie on his chest muscles and fill her breasts, with the nipple NIPPLE under her skin.
BREAST = ('areola', 'areolar', 'fat', 'lactiferous', 'mammary', 'nipple', 'suspensory ligaments')
breast = lambda p: not is_male(p) and any(k in p['name'].lower() for k in BREAST)
breast_side = lambda p: 'left' if np.mean(p['bounds'], axis=0)[0] > 0 else 'right'
torso, NIPPLE = carry_own.torso, 0.0025
def breast_share(P):
    t, th, rad = torso.old.coords(P)
    Ro, Re = lookup(torso.R_old, t, th), lookup(torso.R_env, t, th)
    return t, th, (rad - Re) / (Ro - Re)
breast_fit = {}
for side, sign in (('left', 1), ('right', -1)):
    chest = new_skin[(new_skin[:, 0] * sign > 0.03) & (new_skin[:, 0] * sign < 0.17) & (new_skin[:, 1] > n_crotch[1] + 0.3) & (new_skin[:, 1] < n_neck[1] - 0.08)]
    nipple = world(by_name[f'{side.capitalize()} nipple'])
    t0, th0, _ = torso.old.coords(nipple.mean(axis=0)[None])
    t1, th1, _ = torso.new.coords(chest[chest[:, 2].argmax()][None])
    # The donor's fat pad reaches from under the collar bone to under the breast, 17 cm; hers is no larger than
    # the bulge of her breast (where the muscle was let fall behind the skin): each way from the nipple, up, down,
    # in and out, the breast parts are drawn in by what makes the pad fit the bulge.
    ft, fth, _ = torso.old.coords(world(by_name[f'{side.capitalize()} fat']))
    i0 = int(round((t1[0] - T0) / (T1 - T0) * (NT - 1))); j0 = int(round(((th1[0] + math.pi) % (2 * math.pi)) / (2 * math.pi) * NA)) % NA
    bulge = torso.depth < 0.93   # where her skin stands more than 7% of its distance from the middle of the torso clear of the muscle
    def run(step, along_torso):
        k = 0
        while k < 12 and (bulge[min(max(i0 + step * (k + 1), 0), NT - 1), j0] if along_torso else bulge[i0, (j0 + step * (k + 1)) % NA]): k += 1
        return (k + 0.5) * ((T1 - T0) / (NT - 1) if along_torso else 2 * math.pi / NA)
    draw = [min(1.0, run(1, True) / (ft.max() - t0[0])), min(1.0, run(-1, True) / (t0[0] - ft.min())), min(1.0, run(1, False) / (fth.max() - th0[0])), min(1.0, run(-1, False) / (th0[0] - fth.min()))]
    breast_fit[side] = (float(t1[0] - t0[0]), float(th1[0] - th0[0]), float(breast_share(nipple)[2].max()), float(t0[0]), float(th0[0]), draw)
    print(f'{side} breast drawn in to {np.round(draw, 2)} (up, down, +around, -around)')
    print(f'{side} breast: her nipple at {chest[chest[:, 2].argmax()].round(3)}; moved {breast_fit[side][0] * torso.new.L * 1000:.0f} mm along the torso, {math.degrees(breast_fit[side][1]):.1f} deg around it')
def carry_breast(P, side, wall):
    dt, dth, full, t0, th0, draw = breast_fit[side]
    t, th, share = breast_share(P)
    t = t0 + (t - t0) * np.where(t > t0, draw[0], draw[1]); th = th0 + (th - th0) * np.where(th > th0, draw[2], draw[3])
    t, th, share = t + dt, th + dth, np.clip(share / full, 0, 1)
    Rn = lookup(torso.R_new, t, th); base = FILL * lookup(torso.depth, t, th) * Rn
    o, d = torso.new.point(t, th, np.zeros(len(P))), torso.new.point(t, th, np.ones(len(P)))
    d -= o
    top = Rn.copy()
    for i in range(len(P)):
        hit = outer_bvh.ray_cast(Vector(o[i]), Vector(d[i]), Rn[i] * 1.15)
        if hit[0] is not None: top[i] = hit[3]
        if wall is not None:
            hit = wall.ray_cast(Vector(o[i] + d[i] * top[i]), Vector(-d[i]), top[i])
            if hit[0] is not None: base[i] = top[i] - hit[3] + 0.001
    top -= NIPPLE
    return torso.new.point(t, th, np.minimum(base, top) + share * np.maximum(top - base, 0))

# The female pelvic organs come from the donor rig, the bladder, rectum and bowel around them from the male rig, and
# the two rigs do not put the pelvis at quite the same place: the hip bones (in both source bodies) say by how much.
# The female pelvic organs are moved as one by that much (PELVIS), so they sit in his pelvis as they sat in hers.
pelvic = lambda p: not is_male(p) and not breast(p)
PELVIS = np.mean([(carry_shared(male_bone(n)) - carry_own(W(n))).mean(axis=0) for n in ('Left hip bone', 'Right hip bone')], axis=0) * [0, 1, 1]
print(f'female pelvic organs moved by {(PELVIS * 1000).round(1)} mm (the hip bones as carried from the male body, against those carried from the donor body)')
cached = np.load(CACHE) if CACHE and os.path.exists(CACHE) else None
todo = [] if cached is not None else parts   # with a cache, nothing is carried, put back, tucked or cut again
moved, source = {}, {}   # where each part's points are in her new body, and where they were in the body they come from
for p in todo:
    P = points(p)
    side = eye_of(p)
    if side:
        c, r = box(n_eyes[side]); mc, mr = m_globe[side]
        moved[p['id']] = c + (P - mc) * (r / mr)
    else:
        source[p['id']] = P
        if is_male(p): moved[p['id']] = carry_shared(P) if p['system'] == 'skeletal' else with_the_eye(P, carry_shared(P))
        elif not breast(p):
            # (the donor's pelvis is wider than his as carried: her ovaries came out in the muscle of his pelvic wall.
            # What is more than ADNEXA[0] from the midline is drawn in to ADNEXA[1] of that distance beyond it.)
            Q = carry_own(P) + PELVIS; far = np.maximum(np.abs(Q[:, 0]) - ADNEXA[0], 0)
            Q[:, 0] = np.sign(Q[:, 0]) * (np.minimum(np.abs(Q[:, 0]), ADNEXA[0]) + far * ADNEXA[1]); moved[p['id']] = Q
if todo:  # the breasts, once the chest they lie on is there
    wall = [p for p in todo if is_male(p) and p['system'] in ('muscular', 'skeletal') and source[p['id']][:, 1].max() > fit['heightLandmarks'][4][0]]
    Vs, Ts, base = [], [], 0
    for p in wall: Vs.append(moved[p['id']]); Ts.append(male_tris(p) + base); base += len(Vs[-1])
    wall = BVHTree.FromPolygons([Vector(v) for v in np.concatenate(Vs).tolist()], np.concatenate(Ts).tolist(), epsilon=0.0) if Vs else None
    for p in todo:
        if breast(p): moved[p['id']] = carry_breast(source[p['id']], breast_side(p), wall)

# His bladder is drawn full: it reaches back to the rectum, with the seminal vesicles behind it and the prostate under
# it. In her that is where the vagina and the cervix are, in front of the rectum. The bladder is shortened from the
# back (its front wall, behind the pubic bones, stays) until it ends in front of them, and the ends of the ureters,
# within URETER of it, come along.
URETER, BLADDER, COLON, LEFT_OVARY = 0.025, 1.0, 0.0, (0, 0, 0)
if todo and not ONLY:
    B = moved[male_part['Urinary bladder']['id']]
    behind = np.concatenate([moved[by_name[n]['id']] for n in ('Vagina', 'Cervix', 'Cervicovaginal junction')])
    front, back, want = B[:, 2].max(), B[:, 2].min(), behind[:, 2].max() + 0.001
    BLADDER = float(np.clip((front - want) / (front - back), 0.5, 1))
    shorter = lambda P: np.stack([P[:, 0], P[:, 1], front - (front - P[:, 2]) * BLADDER], axis=1)
    kd = KDTree(len(B))
    for i, v in enumerate(B): kd.insert(v, i)
    kd.balance()
    for n in ('Left ureter', 'Right ureter'):
        P = moved[male_part[n]['id']]
        w = np.clip(1 - np.array([kd.find(v)[2] for v in P]) / URETER, 0, 1)[:, None]
        moved[male_part[n]['id']] = P + w * w * (3 - 2 * w) * (shorter(P) - P)
    moved[male_part['Urinary bladder']['id']] = shorter(B)
    print(f'bladder: {(front - back) * 1000:.0f} mm from front to back, shortened to {BLADDER:.2f} of that (back wall from {back * 1000:.0f} to {(front - (front - back) * BLADDER) * 1000:.0f} mm; vagina and cervix reach {behind[:, 2].max() * 1000:.0f} mm)')

    # His sigmoid colon (part of "Descending colon") loops through the space above the bladder, where her uterus,
    # left ovary and tube are. Near them (fully within COLON_NEAR[0] of them, fading out by COLON_NEAR[1]) the colon
    # and its vessels are moved up and to her left, by the least of a few distances that leaves under 2% of the
    # points of those organs inside it (or the largest of them).
    COLON_NEAR, COLON_WAY, COLON_END = (0.012, 0.07), unit([0.6, 0.8, 0.0]), 0.06   # (nothing moves where the colon joins the rectum, and less than fully within COLON_END of it: the bowel stays one tube)
    organs_ = np.concatenate([moved[p['id']] for p in female_only if re.search(r'uterus$|^Cervix$|ovary$|uterine tube|fallopian|mesovarium|ovarian ligament|Lower uterine', p['name']) and not re.search('ligament of uterus|suspensory', p['name'])])
    kd = KDTree(len(organs_))
    for i, v in enumerate(organs_): kd.insert(v, i)
    kd.balance()
    colon = [p for p in male_kept if re.search(r'^Descending colon$|^Sigmoid (artery|vein)$', p['name'])]
    before = {p['id']: moved[p['id']] for p in colon}
    weight = {}
    rectum = KDTree(len(moved[male_part['Rectum']['id']]))
    for i, v in enumerate(moved[male_part['Rectum']['id']]): rectum.insert(v, i)
    rectum.balance()
    for p in colon:
        d = np.array([kd.find(v)[2] for v in before[p['id']]])
        w = np.clip((COLON_NEAR[1] - d) / (COLON_NEAR[1] - COLON_NEAR[0]), 0, 1); e = np.clip(np.array([rectum.find(v)[2] for v in before[p['id']]]) / COLON_END, 0, 1)
        weight[p['id']] = (w * w * (3 - 2 * w) * e * e * (3 - 2 * e))[:, None]
    main = male_part['Descending colon']
    def inside_colon(P, organs_=organs_):
        b = BVHTree.FromPolygons([Vector(v) for v in P.tolist()], male_tris(main).tolist(), epsilon=0.0)
        n = 0
        for v in organs_[::4]:
            k, o, d = 0, Vector(v), Vector((0.013, 0.007, 1)).normalized()
            while k < 64:
                hit = b.ray_cast(o, d)[0]
                if hit is None: break
                k += 1; o = hit + d * 1e-5
            n += k % 2
        return n / len(organs_[::4])
    was = inside_colon(before[main['id']])
    for COLON in (0.0, 0.01, 0.02, 0.03, 0.04, 0.045):   # (no further: moved 60 mm, and falling off faster, it was creased and torn from the rectum)
        share = inside_colon(before[main['id']] + weight[main['id']] * COLON_WAY * COLON)
        if share < 0.02: break
    for p in colon: moved[p['id']] = before[p['id']] + weight[p['id']] * COLON_WAY * COLON
    print(f'colon: {was * 100:.0f}% of the points of her uterus, ovaries and tubes were inside it; moved by up to {COLON * 1000:.0f} mm, {share * 100:.0f}% are')
    # Where the colon stays (towards the rectum) her left ovary is still in it: the left ovary, with its tube and
    # ligaments, is moved by the least of a set of steps that takes it out; what is near the midline (the ends on
    # the uterus) stays, and the move is whole beyond 35 mm from it.
    left = [p for p in female_only if re.search(r'^Left .*(ovar|uterine tube|fallopian|mesosalpinx)', p['name'])]
    ovary = moved[by_name['Left ovary']['id']]
    steps = sorted(((dx, dy, dz) for dx in (-0.01, -0.005, 0, 0.005) for dy in (-0.02, -0.015, -0.01, -0.005, 0, 0.005, 0.01) for dz in (-0.02, -0.015, -0.01, -0.005, 0, 0.005, 0.01, 0.015, 0.02)), key=lambda v: np.linalg.norm(v))
    LEFT_OVARY, best = steps[0], 1.0
    for step in steps:
        share = inside_colon(moved[main['id']], ovary + step)
        if share < best: LEFT_OVARY, best = step, share
        if share == 0: break
    for p in left:
        P = moved[p['id']]; w = np.clip((P[:, 0] - 0.015) / 0.02, 0, 1)[:, None]
        moved[p['id']] = P + w * w * (3 - 2 * w) * np.array(LEFT_OVARY)
    print(f'left ovary, tube and ligaments moved by {np.round(np.array(LEFT_OVARY) * 1000)} mm: {best * 100:.0f}% of the ovary in the colon')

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
RIGID = ('clavicle', 'scapula', 'calcaneus', 'talus')   # neither long nor small, but crushed or pulled flat by the carrying: kept whole as well
NOT_BONE = ('tract', 'fibularis', 'gingiva', 'cartilage', 'ligament', 'membrane', 'tendon', 'teeth', 'tooth', 'disk', 'disc', 'nucleus', 'enthesis', 'surface', 'condyle', 'groove', 'fossa')  # filed under the skeleton, but not rigid bones (or only marked areas of one)
whole = set()
for p in todo:
    if p['system'] != 'skeletal' or p['id'] not in source or len(source[p['id']]) < 12: continue
    if 'tooth' in p['name'].lower():   # a tooth keeps its shape too, where it was carried
        moved[p['id']] = as_a_whole(source[p['id']], moved[p['id']]); whole.add(p['id']); continue
    if any(k in p['name'].lower() for k in NOT_BONE): continue
    src = source[p['id']]
    spread = np.linalg.svd(src - src.mean(axis=0), compute_uv=False)
    long_bone, small = spread[0] > 3.5 * spread[1] or 'phalanx' in p['name'].lower(), np.ptp(src, axis=0).max() < 0.06   # (a phalanx made smaller rather than thinner leaves a gap to the next one)
    if not (long_bone or small or any(k in p['name'].lower() for k in RIGID)): continue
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
if '--bones' in argv or '--tables' in argv: print('WHOLE', sorted({p['name'] for p in parts if p['id'] in whole}))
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
    for p in parts:
        if p['id'] not in moved or eye_of(p) or p['id'] == LIP: continue
        P = moved[p['id']][::3]
        out = [(new_bvh.find_nearest(Vector(v))[3], v) for v in P if not under(Vector(v))]
        out = [(d, v) for d, v in out if d > 0.003]
        if len(out) < 4: continue
        worst = max(out, key=lambda x: x[0])
        rows.append((sum(d for d, _ in out), p['name'], 'male' if is_male(p) else 'female-only', p['system'], len(out), len(P), worst[0], worst[1]))
    for r in sorted(rows, key=lambda r: -r[0])[:60]:
        print(f"OUT {r[1]} ({r[2]}, {r[3]}): {r[4]}/{r[5]} sampled points outside, worst {r[6] * 1000:.0f} mm at {np.round(r[7], 3)}")
    print(f'OUT total: {len(rows)} parts with points more than 3 mm outside')
    sys.exit(0)

# The spine. The tops of the shoulders correspond along the torso (see rig), which is right for the shoulder girdle
# and wrong for the spine beside it: the vertebrae from C7 to T2 were drawn apart and the neck above pushed together.
# Every vertebra is put back whole, all to the one size the whole spine has against his, and from the atlas to T5
# (which stay where they are) the ones between are set along the line of her spine at his spacing. The discs move
# with the vertebrae they lie between.
ORD = ('First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth')
spine = [male_part[n]['id'] for n in ['Atlas', 'Axis'] + [f'{o} cervical vertebra' for o in ORD[2:7]] + [f'{o} thoracic vertebra' for o in ORD] + [f'{o} lumbar vertebra' for o in ORD[:5]]]
if todo and all(i in source for i in spine):
    c_s, c_m = np.array([source[i].mean(axis=0) for i in spine]), np.array([moved[i].mean(axis=0) for i in spine])
    arc = lambda c: np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))])
    a_s, a_m, T5 = arc(c_s), arc(c_m), 11
    target = c_m.copy(); want = a_m[T5] * a_s[:T5 + 1] / a_s[T5]
    for k in range(3): target[:T5 + 1, k] = np.interp(want, a_m[:T5 + 1], c_m[:T5 + 1, k])
    for i, v in enumerate(spine):
        X, Y = source[v] - c_s[i], moved[v] - c_m[i]
        Uu, _, Vt = np.linalg.svd(X.T @ Y); d = np.sign(np.linalg.det(Uu @ Vt))
        moved[v] = (X @ ((Uu * [1, 1, d]) @ Vt)) * (a_m[-1] / a_s[-1]) + target[i]; whole.add(v)
    up = np.argsort(c_m[:, 1])
    for p in todo:
        if is_male(p) and p['name'].startswith('Intervertebral dis'):
            P = moved[p['id']]; moved[p['id']] = P + np.stack([np.interp(P[:, 1], c_m[up, 1], (target - c_m)[up, k]) for k in range(3)], axis=1)
    print(f'spine: every vertebra whole at {a_m[-1] / a_s[-1]:.2f} of its size; atlas to T5 respaced, by up to {np.linalg.norm(target - c_m, axis=1).max() * 1000:.0f} mm')

# The collar bone runs from the breast bone to the shoulder blade. Put back on its own it fell short of the shoulder
# blade (her shoulders are as wide as his, her neck narrower): it is laid from where its inner end was put to the
# place on her shoulder blade that its outer end has on his, keeping its shape.
for side in ('Left', 'Right'):
    c, sc = male_part[f'{side} clavicle']['id'], male_part[f'{side} scapula']['id']
    if c not in whole or sc not in whole or c not in source: continue
    S = source[c]; inner, outer = int(np.abs(S[:, 0]).argmin()), int(np.abs(S[:, 0]).argmax())
    k = int(np.linalg.norm(source[sc] - S[outer], axis=1).argmin())
    size = np.linalg.norm(np.ptp(moved[sc], axis=0)) / np.linalg.norm(np.ptp(source[sc], axis=0))
    a, b = moved[c][inner], moved[sc][k] + (S[outer] - source[sc][k]) * size
    P = a + ((S - S[inner]) @ onto(S[outer] - S[inner], b - a).T) * (np.linalg.norm(b - a) / np.linalg.norm(S[outer] - S[inner]))
    axis = unit(b - a)
    for _ in range(10):   # thinner about its length where it would show
        if all(under(Vector(v)) for v in P[::2]): break
        along_ = np.outer((P - a) @ axis, axis); P = a + along_ + (P - a - along_) * 0.93
    moved[c] = P
    print(f'{side.lower()} clavicle: {np.linalg.norm(b - a) * 1000:.0f} mm from end to end (his {np.linalg.norm(S[outer] - S[inner]) * 1000:.0f} mm)')

# A bone put back whole can still stand a millimetre or two out of her skin (a toe's phalanx in a thin toe): it is
# moved in as a whole, and if that does not help made thinner (a long bone) or smaller still.
for p in todo:
    if p['id'] not in whole: continue
    P = moved[p['id']]
    spread = np.linalg.svd(P - P.mean(axis=0), full_matrices=False)
    long_bone, axis = spread[1][0] > 3.5 * spread[1][1] or 'phalanx' in p['name'].lower(), spread[2][0]
    showing = lambda Q: [v for v in Q if not under(Vector(v))]
    out = showing(P)
    for _ in range(12):
        if not out: break
        push = [np.array(n[0]) - np.array(n[1]) * 0.0015 - v for v in out for n in [new_bvh.find_nearest(Vector(v))]]
        Q = P + push[int(np.argmax(np.linalg.norm(push, axis=1)))]
        if len(showing(Q)) >= len(out):
            c = P.mean(axis=0); along_ = np.outer((P - c) @ axis, axis)
            Q = c + along_ + (P - c - along_) * 0.93 if long_bone else c + (P - c) * 0.95
        P, out = Q, showing(Q)
    moved[p['id']] = P

def tuck_target(v):
    loc, nor, _, dist = new_bvh.find_nearest(v, REACH)
    for k in (1, 2, 4):
        c = loc - nor * MARGIN * k
        if under(c): return c if (c - v).length <= MAX_MOVE else None
    return None
MOUTH = ('tongue', 'tooth', 'gingiva')
lo, hi = new_skin.min(axis=0) - REACH, new_skin.max(axis=0) + REACH
tucked_parts = tucked_vertices = left_out = 0
free = lambda p: eye_of(p) or p['id'] == LIP or any(k in p['name'].lower() for k in MOUTH)   # not cut where it crosses the open
for p in todo:  # (the teeth too, where they are outside her face or nearer than CLEAR to it: at the corners of her mouth)
    if '--notuck' in argv or '--hair' in argv or p['id'] in whole or eye_of(p) or p['id'] == LIP: continue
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

# ---------- the brain stays in the skull ----------
# The vault of his skull was pulled in under her scalp (bone must not show through the skin) and what is in it was
# not: the brain came through the bone at the sides and on top. Whatever was inside his skull (looking out from the
# middle of his brain, nearer than the bone) is kept inside hers the same way, BRAIN from the inner face of the bone.
BRAIN = 0.001
if todo and not ONLY and '--notuck' not in argv:
    def shell(place):
        Vs, Ts, base = [], [], 0
        for p in todo:
            if is_male(p) and p['system'] == 'skeletal' and re.search('frontal bone|parietal bone|occipital bone|temporal bone|sphenoid bone', p['name'], re.I):
                Vs.append(place[p['id']]); Ts.append(male_tris(p) + base); base += len(Vs[-1])
        return BVHTree.FromPolygons([Vector(v) for v in np.concatenate(Vs).tolist()], np.concatenate(Ts).tolist(), epsilon=0.0)
    his, hers = shell(source), shell(moved)
    core = [p['id'] for p in todo if is_male(p) and p['system'] == 'nervous' and re.search('cerebr|cerebell', p['name'], re.I)]
    c_his, c_hers = np.concatenate([source[i] for i in core]).mean(axis=0), np.concatenate([moved[i] for i in core]).mean(axis=0)
    kept_in = 0
    for p in todo:
        if not is_male(p) or p['system'] == 'skeletal' or p['id'] not in source: continue
        S = source[p['id']]; r = np.linalg.norm(S - c_his, axis=1)
        if r.min() > 0.11: continue
        P = moved[p['id']].copy()
        for i in np.nonzero(r < 0.11)[0]:
            hit = his.ray_cast(Vector(c_his), Vector((S[i] - c_his) / max(r[i], 1e-9)))
            if hit[0] is None or r[i] > hit[3]: continue            # not within his skull
            e = P[i] - c_hers; q = float(np.linalg.norm(e))
            hit = hers.ray_cast(Vector(c_hers), Vector(e / max(q, 1e-9)))
            if hit[0] is not None and q > hit[3] - BRAIN: P[i] = c_hers + e * ((hit[3] - BRAIN) / q); kept_in += 1
        moved[p['id']] = P
    print(f'{kept_in} points of the brain and what is in the skull with it brought back inside the bone')

# ---------- triangles across the open ----------
# Where her skin is cut differently from the body a part comes from, a part can have both its sides under the skin
# and still run across the open in between: what goes from his chest to his arm is under his skin, her armpit is cut
# higher; the same between the fingers and at the thumb. Pressing that into the walls leaves shards. Such triangles
# are left out instead, so the part ends cleanly at the wall on each side. `faces` is a part's triangles in her body.
def leaves(a, b):
    # does the way from a to b cross the skin (other than the walls of the mouth hollow)?
    d = b - a; left = float(np.linalg.norm(d))
    if left < 1e-9: return False
    o, d = Vector(a), Vector(d / left)
    while left > 0:
        hit = new_bvh.ray_cast(o, d, left)
        if hit[0] is None: return False
        if hit[2] not in HOLLOW: return True
        left -= hit[3] + 1e-5; o = hit[0] + d * 1e-5
    return False
faces, dropped, cut_parts = {}, 0, 0
for p in todo:
    T = tris(p)
    faces[p['id']] = T
    if '--notuck' in argv or '--hair' in argv or free(p): continue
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
    # A narrow gap (the fold between her arm and her chest is a millimetre wide) slips between such points: a side
    # of a triangle that goes out through the skin and back in is looked for directly.
    for k in np.nonzero(keep)[0]:
        if leaves(A[k], B[k]) or leaves(B[k], C[k]) or leaves(C[k], A[k]): keep[k] = False
    if not keep.all(): faces[p['id']] = T[keep]; dropped += int((~keep).sum()); cut_parts += 1
print(f'{dropped} triangles of {cut_parts} parts run across the open and are left out')

counts = dict(bonesWhole=len(whole), tuckedVertices=tucked_vertices, leftShowing=left_out, trianglesLeftOut=dropped)
if cached is not None:
    for p in parts: moved[p['id']], faces[p['id']] = cached['m_' + p['id']], cached['f_' + p['id']]
    counts = dict(zip(counts, cached['counts'].tolist()))
elif CACHE:
    np.savez(CACHE, counts=list(counts.values()), **{'m_' + k: v for k, v in moved.items()}, **{'f_' + k: v for k, v in faces.items()})

# ---------- lips ----------
# His lips are an integumentary part, like the skin. They cannot be laid on hers: the part is a few hundred points
# with flat triangles up to 14 mm across, which cut under the curve of her lips whatever the points are put on. They
# are made a flat band instead, just behind the slit between her lips and inside her lips above and below it: from
# outside it is all that shows in the slit, a smooth closure, and the teeth do not show through it.
LIP_DEPTH, LIP_HALF, LIP_PAST = 0.0015, 0.004, 0.008   # behind the slit; half the height of the band; how far it runs on past each corner of the mouth (his lips taper to a point at the corners: the band must still be as high as the slit there)
if LIP in moved:
    rim = new_skin[sorted(set(new_tris[hollow].ravel()) & set(np.delete(new_tris, hollow, axis=0).ravel()))]   # where the skin turns into the mouth hollow
    rim = rim[(np.abs(rim[:, 1] - n_mouth) < 0.008) & (rim[:, 2] > n_face[1][2] - 0.03)]
    xs = np.linspace(rim[:, 0].min(), rim[:, 0].max(), 25)
    near_x = [rim[np.abs(rim[:, 0] - x) < 0.002] for x in xs]
    slit_y, slit_z = np.array([r[:, 1].mean() for r in near_x]), np.array([r[:, 2].mean() for r in near_x])
    for _ in range(2): slit_y[1:-1] = (slit_y[:-2] + 2 * slit_y[1:-1] + slit_y[2:]) / 4; slit_z[1:-1] = (slit_z[:-2] + 2 * slit_z[1:-1] + slit_z[2:]) / 4
    L = moved[LIP]; mid = (L[:, 1].min() + L[:, 1].max()) / 2
    x = L[:, 0] * np.where(L[:, 0] > 0, (xs[-1] + LIP_PAST) / L[:, 0].max(), (xs[0] - LIP_PAST) / L[:, 0].min())
    y = np.interp(x, xs, slit_y) + (L[:, 1] - mid) / (L[:, 1].max() - mid) * LIP_HALF
    z = np.interp(x, xs, slit_z) - LIP_DEPTH
    P = np.stack([x, y, z], axis=1)
    for i in range(len(P)):   # inside the lips, and past the corners of the mouth inside the cheek
        front = new_bvh.ray_cast(Vector((P[i][0], P[i][1], 1.0)), Vector((0, 0, -1)))
        if front[0] is not None and front[0].z > P[i][2] - 0.01: P[i][2] = min(P[i][2], front[0].z - 0.002)
        for _ in range(6):
            if under(Vector(P[i])): break
            P[i][2] -= 0.0007
    moved[LIP] = P
    # (the teeth and gums stay behind the band: a premolar stood in front of it in the corner of her mouth)
    for p in parts:
        if not re.search('tooth|gingiva', p['name'], re.I): continue
        Q = moved[p['id']]; band = np.interp(Q[:, 0], xs, slit_z) - LIP_DEPTH - 0.0007
        ahead = (np.abs(Q[:, 1] - np.interp(Q[:, 0], xs, slit_y)) < LIP_HALF) & (Q[:, 2] > band) & (Q[:, 0] > xs[0] - LIP_PAST) & (Q[:, 0] < xs[-1] + LIP_PAST)
        if ahead.any(): Q = Q.copy(); Q[ahead, 2] = band[ahead]; moved[p['id']] = Q
    print(f'lips: a band {LIP_HALF * 2000:.0f} mm high behind the slit between her lips, {int(sum(not under(Vector(v)) for v in P))} of its {len(P)} points not inside her lips')

def organs():
    # How the female-only organs sit among the male ones: the share of their points inside each neighbour.
    def solid(rx):
        ps = [p for p in parts if is_male(p) and re.search(rx, p['name'], re.I)]
        return [BVHTree.FromPolygons([Vector(v) for v in moved[p['id']].tolist()], faces[p['id']].tolist(), epsilon=0.0) for p in ps]
    def inside(bvhs, v):
        for b in bvhs:
            n, o, d = 0, Vector(v), Vector((0.013, 0.007, 1)).normalized()
            while n < 64:
                hit = b.ray_cast(o, d)[0]
                if hit is None: break
                n += 1; o = hit + d * 1e-5
            if n % 2: return True
        return False
    def table(groups, neighbours):
        neighbours = {k: solid(rx) for k, rx in neighbours.items()}
        for label, rx in groups.items():
            ps = [p for p in female_only if re.search(rx, p['name'], re.I)]
            P = np.concatenate([moved[p['id']] for p in ps])
            depth = [new_bvh.find_nearest(Vector(v))[3] for v in P[::5]]
            share = {k: round(100 * float(np.mean([inside(b, v) for v in P[::3]]))) for k, b in neighbours.items()}
            print(f"ORGANS {label}: x {P[:, 0].min() * 1000:.0f}..{P[:, 0].max() * 1000:.0f}, y {P[:, 1].min() * 1000:.0f}..{P[:, 1].max() * 1000:.0f}, z {P[:, 2].min() * 1000:.0f}..{P[:, 2].max() * 1000:.0f} mm; under the skin by {min(depth) * 1000:.0f}..{max(depth) * 1000:.0f} mm; % of points inside: " + ', '.join(f'{k} {v}' for k, v in share.items()))
    for n in ('Urinary bladder', 'Rectum', 'Descending colon', 'Left hip bone', 'Right hip bone', 'Sacrum'):
        P = moved[male_part[n]['id']]; print(f"ORGANS (male) {n}: x {P[:, 0].min() * 1000:.0f}..{P[:, 0].max() * 1000:.0f}, y {P[:, 1].min() * 1000:.0f}..{P[:, 1].max() * 1000:.0f}, z {P[:, 2].min() * 1000:.0f}..{P[:, 2].max() * 1000:.0f} mm")
    table({'uterus': 'wall of uterus|Body of uterus|Fundus of uterus|Lower uterine', 'cervix': '^Cervix$', 'vagina': '^Vagina$', 'left ovary': '^Left ovary$', 'right ovary': '^Right ovary$',
           'uterine tubes': 'ampulla|isthmus|infundibulum|fibria'},
          {'bladder': '^Urinary bladder$', 'rectum': '^Rectum$', 'colon': 'colon$', 'small bowel': 'ileum|jejunum', 'hip bones, sacrum': 'hip bone$|^Sacrum$', 'pelvic muscles': 'psoas|iliacus|obturator internus|piriformis|coccygeus|puborectalis'})
    table({'left breast gland': 'Left (mammary|main lact|nipple|areola)', 'right breast gland': 'Right (mammary|main lact|nipple|areola)', 'left breast fat': '^Left fat$', 'right breast fat': '^Right fat$'},
          {'pectoral muscles': 'pectoralis', 'ribs, sternum': '(rib|sternum)$|costal cartilage', 'other chest muscles': 'serratus anterior|intercostal|rectus abdominis|external oblique|deltoid'})
    for side in ('Left', 'Right'):
        c = moved[by_name[f'{side} nipple']['id']].mean(axis=0); print(f'ORGANS {side.lower()} nipple: {new_bvh.find_nearest(Vector(c))[3] * 1000:.1f} mm from the skin at {c.round(3)}')
if '--organs' in argv and not ONLY: organs()
if '--showing' in argv:
    # What is still outside the skin in the end (but for the eyeballs, which are meant to show): corners of the
    # triangles that are kept, by part.
    rows = []
    for p in parts:
        if eye_of(p) or not len(faces[p['id']]): continue
        P = moved[p['id']][np.unique(faces[p['id']])]
        out = [(new_bvh.find_nearest(Vector(v))[3], v) for v in P if not under(Vector(v))]
        if out: worst = max(out, key=lambda x: x[0]); rows.append((len(out), p['name'], p['system'], p['id'] in whole, worst[0], worst[1]))
    for r in sorted(rows, key=lambda r: -r[4]): print(f"SHOWING {r[1]} ({r[2]}{', bone put back whole' if r[3] else ''}): {r[0]} points outside, worst {r[4] * 1000:.1f} mm at {np.round(r[5], 3)}")
    print(f'SHOWING total: {len(rows)} parts, {sum(r[0] for r in rows)} points')

if '--armpit' in argv:
    # What is in the gap between her left arm and her chest after everything?
    lo_, hi_ = np.array([0.125, 1.10, -0.06]), np.array([0.175, 1.22, 0.08])
    found = {}
    for p in parts:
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
# MakeHuman's base mesh is bald. Her hair and eyebrows are made here: parts of their own, under the male ids.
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
    np.savez(argv[argv.index('--export-skin') + 1], V=new_skin, T=new_tris, eye_left=n_eyes['left'].mean(axis=0), eye_right=n_eyes['right'].mean(axis=0), head_z=head_z, jaw=n_jaw, neck=n_neck,
             hollow=np.array(sorted(HOLLOW)), mouth=n_mouth, eye_box_left=n_eyes['left'], eye_box_right=n_eyes['right'], teeth=np.concatenate([group_verts('helper-upper-teeth'), group_verts('helper-lower-teeth')]))
    sys.exit(0)
hair_V, hair_T = make_hair()
brow_V, brow_T = make_brows()
print(f'hair: {len(hair_T)} triangles, eyebrows: {len(brow_T)} triangles')

# ---------- preview ----------
# Everything is drawn from the very arrays that are written below: a clean preview is a clean file.
SKIN_C, HAIR_C, LIP_C, EYE_C, RED, PLAIN = (0.93, 0.86, 0.8, 1), (0.36, 0.27, 0.22, 1), (0.85, 0.6, 0.55, 1), (0.15, 0.35, 0.9, 1), (0.9, 0.05, 0.05, 1), (0.85, 0.82, 0.78, 1)
def build(name, V, T, color):
    m = bpy.data.meshes.new(name)
    m.vertices.add(len(V)); m.vertices.foreach_set('co', np.stack([V[:, 0], -V[:, 2], V[:, 1]], axis=1).astype(np.float32).ravel())
    m.loops.add(T.size); m.loops.foreach_set('vertex_index', T.astype(np.int32).ravel())
    m.polygons.add(len(T)); m.polygons.foreach_set('loop_start', np.arange(len(T), dtype=np.int32) * 3)
    m.polygons.foreach_set('use_smooth', np.ones(len(T), dtype=bool))
    m.update(calc_edges=True)
    o = bpy.data.objects.new(name, m); o.color = color; scene.collection.objects.link(o)
def merged(name, meshes, color):
    Vs, Ts, base = [], [], 0
    for V, T in meshes: Vs.append(V); Ts.append(T + base); base += len(V)
    if Vs: build(name, np.concatenate(Vs), np.concatenate(Ts), color)
def build_her(skin_on, only=None, prefix='her'):
    # skin on: the integumentary parts in their colours, the eyeballs (which are meant to show) blue, everything else
    # red: any red in a picture is something that shows through the skin and should not
    if skin_on:
        build(prefix + ' skin', new_skin, new_tris, SKIN_C); build(prefix + ' hair', hair_V, hair_T, HAIR_C); build(prefix + ' brows', brow_V, brow_T, HAIR_C)
        if LIP in moved: build(prefix + ' lip', moved[LIP], faces[LIP], LIP_C)
    inner = [p for p in parts if p['id'] != LIP and (only is None or p['system'] == only)]
    merged(prefix + ' eyes', [(moved[p['id']], faces[p['id']]) for p in inner if eye_of(p)], EYE_C if skin_on else PLAIN)
    merged(prefix + ' inner', [(moved[p['id']], faces[p['id']]) for p in inner if not eye_of(p)], RED if skin_on else PLAIN)
def shoot(folder, views, count_red=False, place=None):
    os.makedirs(folder, exist_ok=True)
    scene.render.engine = 'BLENDER_WORKBENCH'
    sh = scene.display.shading; sh.light = 'STUDIO'; sh.color_type = 'OBJECT'; sh.show_cavity = True; sh.show_shadows = False
    scene.render.resolution_x = scene.render.resolution_y = 700
    if not scene.world: scene.world = bpy.data.worlds.new('w')
    scene.world.color = (0.2, 0.2, 0.22)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.type = 'ORTHO'; scene.collection.objects.link(cam); scene.camera = cam
    for name, c, d, scale in views:
        if place: place(name)
        d = Vector(d).normalized()
        cam.location = Vector(c) + d * 3; cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
        cam.data.ortho_scale = scale; cam.data.clip_start = 0.01; cam.data.clip_end = 10
        scene.render.filepath = os.path.join(folder, name + '.png')
        bpy.ops.render.render(write_still=True)
        if count_red:
            img = bpy.data.images.load(scene.render.filepath)
            px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)
            print(f'VIEW {name}: red pixels {int(((px[:, 0] > 0.35) & (px[:, 1] < px[:, 0] * 0.45) & (px[:, 2] < px[:, 0] * 0.45)).sum())}')
            bpy.data.images.remove(img)
Fd, Bd, Ld, Rd, Ud = Vector((0, -1, 0)), Vector((0, 1, 0)), Vector((1, 0, 0)), Vector((-1, 0, 0)), Vector((0, 0, 1))   # where the camera stands (Blender axes: Z up, -Y her front)
def preview(folder, skin_on, only=None, close_ups=True):
    for o in list(scene.objects): bpy.data.objects.remove(o)
    build_her(skin_on, only)
    top = new_skin[:, 1].max()
    body, head, eyes, mouth = Vector((0, 0, top / 2)), Vector((0, -0.05, top - 0.12)), Vector((0, -n_face[0][2], n_eye_y)), Vector((0, -n_face[1][2], n_mouth - 0.004))
    views = [('body-front', body, Fd, 1.9), ('body-back', body, Bd, 1.9), ('body-left', body, Ld, 1.9), ('body-right', body, Rd, 1.9), ('body-34', body, Fd + Ld, 1.9), ('body-34-back', body, Bd + Rd, 1.9),
             ('face-front', head, Fd, 0.32), ('face-34', head, Fd + Ld * 0.8 + Ud * 0.1, 0.32), ('face-side', head, Ld, 0.32), ('face-below', head, Fd - Ud * 0.8, 0.32),
             ('eyes', eyes, Fd, 0.14), ('eyes-34', eyes, Fd + Ld * 0.9, 0.14), ('mouth', mouth, Fd, 0.09), ('mouth-34', mouth, Fd + Ld * 0.9, 0.09), ('mouth-below', mouth, Fd - Ud * 0.7, 0.09),
             ('torso-front', Vector((0, 0, top * 0.72)), Fd, 0.8), ('torso-back', Vector((0, 0, top * 0.72)), Bd, 0.8), ('torso-34', Vector((0, 0, top * 0.72)), Fd + Rd, 0.8), ('torso-left', Vector((0, 0, top * 0.72)), Ld, 0.8),
             ('pelvis-front', Vector((0, 0, top * 0.55)), Fd, 0.6), ('pelvis-left', Vector((0, 0, top * 0.55)), Ld, 0.6), ('pelvis-below', Vector((0, 0, top * 0.5)), Fd * 0.4 - Ud, 0.6),
             ('legs-front', Vector((0, 0, top * 0.3)), Fd, 1.0), ('legs-back', Vector((0, 0, top * 0.3)), Bd, 1.0), ('legs-left', Vector((0, 0, top * 0.3)), Ld, 1.0),
             ('feet', Vector((0, -0.08, 0.05)), Ud + Fd * 0.5, 0.5)]
    for side, mh, sign in (('left', 'l', 1), ('right', 'r', -1)):
        out = Ld * sign
        hand = Vector((J[f'{mh}-hand'][0] + 0.02 * sign, -J[f'{mh}-hand'][2] - 0.05, J[f'{mh}-hand'][1] - 0.05))
        foot = Vector((J[f'{mh}-ankle'][0], -J[f'{mh}-ankle'][2] - 0.06, 0.05))
        views += [(f'armpit-{side}-front', Vector((0.14 * sign, 0, 1.18)), Fd, 0.16), (f'armpit-{side}-back', Vector((0.14 * sign, 0, 1.18)), Bd, 0.16), (f'armpit-{side}-below', Vector((0.14 * sign, 0, 1.16)), Fd - Ud * 1.2 + out * 0.4, 0.2),
                  (f'hand-{side}-top', hand, Ud + Fd * 0.3, 0.3), (f'hand-{side}-front', hand, Fd, 0.3), (f'hand-{side}-back', hand, Bd, 0.3), (f'hand-{side}-side', hand, out, 0.3),
                  (f'foot-{side}-top', foot, Ud + Fd * 0.3, 0.3), (f'foot-{side}-front', foot, Fd + Ud * 0.3, 0.3), (f'foot-{side}-side', foot, out, 0.3), (f'foot-{side}-inside', foot, -out, 0.3)]
    shoot(folder, views if close_ups else views[:6] + [v for v in views if v[0].startswith(('torso', 'legs'))], count_red=skin_on)

# Her next to the male model (his inner parts where his own tucking put them), for pose and proportions.
def compare(folder):
    mt = open(os.path.join(MALE, male_atlas['tucked']['url']), 'rb').read()
    his = lambda p: np.frombuffer(mt, dtype='<f4', count=p['vertexCount'] * 3, offset=p['tucked']).reshape(-1, 3).astype(np.float64) if 'tucked' in p else male_points(p)
    top = max(new_skin[:, 1].max(), m_skin[:, 1].max())
    def place(name):
        side = 'left' in name
        for o in scene.objects:
            if o.name.startswith('her'): o.location = (0, -0.3, 0) if side else (-0.4, 0, 0)
            if o.name.startswith('him'): o.location = (0, 0.3, 0) if side else (0.4, 0, 0)
    views = [('front', Vector((0, 0, top / 2)), Fd, 2.0), ('back', Vector((0, 0, top / 2)), Bd, 2.0), ('left', Vector((0, 0, top / 2)), Ld, 2.0), ('34', Vector((0, 0, top / 2)), Fd + Ld * 0.6, 2.0)]
    for label, skin_on, only in (('skin', True, None), ('noskin', False, None), ('bones', False, 'skeletal'), ('muscles', False, 'muscular')):
        for o in list(scene.objects): bpy.data.objects.remove(o)
        build_her(skin_on, only)
        if skin_on: merged('him skin', [(his(p), male_tris(p)) for p in male_atlas['parts'] if p['system'] == 'integumentary'], SKIN_C)
        merged('him inner', [(his(p), male_tris(p)) for p in male_atlas['parts'] if p['system'] != 'integumentary' and (only is None or p['system'] == only)], RED if skin_on else PLAIN)
        shoot(folder, [(f'{label}-{n}', c, d, sc) for n, c, d, sc in views], place=place)

if '--hair' in argv:  # only her head, to work on the hair
    preview(os.path.join(PREVIEW, 'skin'), True)
    sys.exit(0)
if COMPARE: compare(COMPARE)
if PREVIEW:
    preview(os.path.join(PREVIEW, 'skin'), True)
    preview(os.path.join(PREVIEW, 'noskin'), False)
    preview(os.path.join(PREVIEW, 'bones'), False, only='skeletal', close_ups=False)
    preview(os.path.join(PREVIEW, 'muscles'), False, only='muscular', close_ups=False)
if (PREVIEW or COMPARE or '--showing' in argv or '--organs' in argv) and '--write' not in argv: sys.exit(0)
assert not ONLY and not CACHE and '--notuck' not in argv, 'a partial or cached result is never written'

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
bounds = lambda P: [P.astype('<f4').min(axis=0).tolist(), P.astype('<f4').max(axis=0).tolist()]

# Her own geometry: skin, hair and eyebrows (under the male ids, so everything linked to them carries over) and the
# female-only parts, in her own chunks.
integument = lambda i: {k: male_by_id[i][k] for k in ('id', 'name', 'conceptId', 'system')}
own = [(integument(SKIN), new_skin, new_tris), (integument(HAIR), hair_V, hair_T), (integument(BROW), brow_V, brow_T)]
own += [({k: p[k] for k in ('id', 'name', 'conceptId', 'system')}, moved[p['id']], faces[p['id']]) for p in female_only]
out_parts, chunks, current, size = [], [], [], 0
def close_chunk():
    global current, size
    if not current: return
    name = f'body-{len(chunks)}.bin'
    open(os.path.join(OUT, name), 'wb').write(b''.join(current))
    chunks.append({'url': name, 'bytes': size}); current, size = [], 0
for entry, P, T in own:
    N = vertex_normals(P, T)
    blobs = [P.astype('<f4').tobytes(), quantized(N)]
    blobs.append(b'\0' * pad4(len(blobs[1])))
    blobs.append(np.ascontiguousarray(T, dtype='<u4').tobytes())
    if size and size + sum(map(len, blobs)) > 4_000_000: close_chunk()
    entry.update(chunk=len(chunks), positions=size, normals=size + len(blobs[0]), indices=size + len(blobs[0]) + len(blobs[1]) + len(blobs[2]),
                 vertexCount=len(P), indexCount=int(T.size), bounds=bounds(P))
    out_parts.append(entry); current += blobs; size += sum(map(len, blobs))
close_chunk()
for name in os.listdir(OUT):  # chunks of an earlier run that are no longer used
    if name.startswith('body-') and name.endswith('.bin') and name != 'body-tucked.bin' and name not in {c['url'] for c in chunks}: os.remove(os.path.join(OUT, name))

# The male parts: their triangles (and the positions nothing reads here) stay in the male chunks; their positions and
# normals in her body go into body-tucked.bin.
out, offset = [], 0
for p in male_kept:
    P = moved[p['id']]
    blob = P.astype('<f4').tobytes() + quantized(vertex_normals(P, male_tris(p))); blob += b'\0' * pad4(len(blob))
    out_parts.append({**{k: p[k] for k in ('id', 'name', 'conceptId', 'system')}, 'shared': True, 'chunk': len(chunks) + p['chunk'],
                      **{k: p[k] for k in ('positions', 'normals', 'indices', 'vertexCount', 'indexCount')}, 'tucked': offset, 'bounds': bounds(P)})
    out.append(blob); offset += len(blob)
# A male part with triangles left out gets its own triangle list here, after all the positions; the male chunk's is untouched.
for p, entry in zip(male_kept, out_parts[len(own):]):
    if len(faces[p['id']]) == len(male_tris(p)): continue
    blob = np.ascontiguousarray(faces[p['id']], dtype='<u4').tobytes()
    entry.update(tuckedIndices=offset, tuckedIndexCount=int(faces[p['id']].size))
    out.append(blob); offset += len(blob)
open(os.path.join(OUT, 'body-tucked.bin'), 'wb').write(b''.join(out))
chunks += [{'url': '../male/' + os.path.basename(c['url']), 'bytes': c['bytes'], 'shared': True} for c in male_atlas['chunks']]

# Concepts: the male ones, without the parts left out; the female-only parts join the male concept of the same id
# (the roots, the genital, integumentary and cardiovascular systems) and bring the concepts that are theirs alone.
kept_ids, fo_ids, male_names = MALE_IDS | {SKIN, BROW, HAIR}, {p['id'] for p in female_only}, {c['id']: c['name'] for c in male_atlas['concepts']}
concepts = [{**c, 'elements': [e for e in c['elements'] if e in kept_ids]} for c in male_atlas['concepts']]
index = {c['id']: c for c in concepts}
for c in atlas['concepts']:
    mine = [e for e in c['elements'] if e in fo_ids]
    if not mine: continue
    if c['id'] in index: index[c['id']]['elements'] += mine
    elif len(mine) == len(c['elements']): concepts.append({'id': c['id'], 'name': c['name'], 'elements': mine}); index[c['id']] = concepts[-1]
concepts = [c for c in concepts if c['elements']]
ids = {p['id'] for p in out_parts}
assert all(p['conceptId'] in index and index[p['conceptId']]['elements'] for p in out_parts) and all(e in ids for c in concepts for e in c['elements'])
print('CONCEPTS only in the female atlas:', '; '.join(f"{c['id']} {c['name']}" for c in concepts if c['id'] not in male_names))
print('CONCEPTS only in the male atlas:', '; '.join(f"{i} {n}" for i, n in male_names.items() if i not in {c['id'] for c in concepts}))
print('CONCEPTS of the male atlas that gained female-only parts:', '; '.join(f"{c['id']} {c['name']}" for c in concepts if c['id'] in male_names and fo_ids & set(c['elements'])))

json.dump({
    'version': 'BodyParts3D 4.0 fitted to a female body + HuBMAP HRA united female v1.10 (female-only parts)',
    'sex': 'female',
    'source': f'BodyParts3D 4.0 (the male model: {len(male_kept)} parts fitted to a female body), HuBMAP HRA 3D reference organs, united female v1.10 ({len(female_only)} female-only parts), MakeHuman (skin)',
    'scope': f'{len(male_kept)} male-derived meshes + {len(female_only)} female-only meshes + own skin, hair and eyebrows',
    'chunks': chunks, 'parts': out_parts, 'concepts': concepts,
    'tucked': {'url': 'body-tucked.bin', 'bytes': offset, 'normals': True},
    'fit': {'reskin': {
        'note': 'The male model adapted to a female body (tools/female_reskin.py). Skin: MakeHuman base mesh with young adult female targets, posed like the male body; hair and eyebrows made for it. Every male part except the male-only ones was carried from the male body into this skin; its positions and normals in her body are at `tucked` in body-tucked.bin (no matrix), its triangles in the male chunk (or at `tuckedIndices` where some were left out). The female-only parts were carried from the HuBMAP donor body and have their own geometry.',
        'height': round(float(new_skin[:, 1].max()), 4), 'maleHeight': round(float(m_skin[:, 1].max()), 4), 'pose': pose,
        'clearUnderSkin': CLEAR, 'lipBehindSlit': LIP_DEPTH, 'pelvicOrgansMoved': PELVIS.round(4).tolist(), 'bladderShortenedTo': round(BLADDER, 3), 'colonMovedUpTo': COLON, 'leftOvaryMoved': list(LEFT_OVARY), 'adnexaDrawnIn': list(ADNEXA), 'brainInsideBone': BRAIN,
        'breastsMoved': {k: {'alongTorso': round(v[0] * torso.new.L, 4), 'aroundTorsoDegrees': round(math.degrees(v[1]), 1)} for k, v in breast_fit.items()},
    }},
    'stats': {
        'maleParts': len(male_kept), 'femaleOnlyParts': len(female_only), 'ownIntegumentParts': 3,
        'maleOnlyLeftOut': [p['name'] for p in male_left_out],
        'concepts': len(concepts), 'triangles': sum(len(faces[p['id']]) for p in parts) + len(new_tris) + len(hair_T) + len(brow_T),
        **counts,
    },
}, open(os.path.join(OUT, 'atlas.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print(f"wrote {len(out_parts)} parts, {len(concepts)} concepts, {len(chunks)} chunks ({sum(c['bytes'] for c in chunks if not c.get('shared'))} bytes of her own), body-tucked.bin ({offset} bytes), atlas.json ({os.path.getsize(os.path.join(OUT, 'atlas.json'))} bytes)")
