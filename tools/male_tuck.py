# Tucks the male body's inner parts under its skin. In BodyParts3D some inner structures cross the skin surface
# (nasal cartilages, superficial veins and muscles of the legs, ...), so they show through it.
# Run headless (Blender 5.x):
#   Blender -b --factory-startup --python tools/male_tuck.py
#
# A vertex of an inner part that lies outside the skin, or within the skin's own thickness, is moved straight
# through the nearest skin point to MARGIN under it, and the rest of the part near it goes along by a share that
# fades with distance, so the part is pressed in smoothly instead of being creased. A vertex is left where it is when the
# way under the skin is not clear (thin places such as the rim of the ear, where "through the skin" comes out
# on the other side) or would be longer than MAX_MOVE.
#
# Writes public/models/male/body-tucked.bin (the moved parts' positions) and, in atlas.json, `tucked` (that file)
# and per moved part `tucked` (its offset there). The body-*.bin chunks and every other atlas field stay as they
# are: the female atlas reuses them. Always starts from the original positions, so it can be run again.
import json, os, sys
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'models', 'male')
TUCKED = 'body-tucked.bin'
MARGIN = 0.0010    # metres under the skin's inner surface
REACH = 0.020      # only vertices this close to the skin are looked at
DEPTH = 0.006      # how far past the nearest skin point the inner surface is looked for
MAX_MOVE = 0.016   # a longer move is not a tuck any more: the vertex is left
STEP = 0.0002
SPREAD = 0.012     # how far around a moved vertex the rest of the part goes along
SWEEPS = 3
NOSE_LEFT = 0.07   # share of the nasal cartilages that may still be at the skin after shrinking them (see below)
EYE_RADIUS = 0.022 # the skin is open at the eyes: what shows there is meant to
KEEP = ('integumentary',)  # hair, eyebrows, lips: meant to sit on the skin
KEEP_PARTS = ('External ear',)  # the skin has no outer ear of its own: this part is the ear one sees

atlas = json.load(open(os.path.join(DIR, 'atlas.json')))
bufs = [open(os.path.join(DIR, os.path.basename(c['url'])), 'rb').read() for c in atlas['chunks']]
positions = lambda p: np.frombuffer(bufs[p['chunk']], dtype='<f4', count=p['vertexCount'] * 3, offset=p['positions']).reshape(-1, 3)
triangles = lambda p: np.frombuffer(bufs[p['chunk']], dtype='<u4', count=p['indexCount'], offset=p['indices']).reshape(-1, 3)

skin = next(p for p in atlas['parts'] if p['name'] == 'Skin')
bvh = BVHTree.FromPolygons([Vector(v) for v in positions(skin).tolist()], triangles(skin).tolist(), epsilon=0.0)
eyes = [Vector(((p['bounds'][0][a] + p['bounds'][1][a]) / 2 for a in range(3))) for p in atlas['parts'] if p['name'] in ('Left vitreous body', 'Right vitreous body')]
at_eye = lambda v: any((v - e).length < EYE_RADIUS for e in eyes)

# Slightly off the axes, so a ray does not run along an edge of the mesh.
RAYS = [Vector(d).normalized() for d in ((1, .013, .007), (-1, .011, -.009), (.009, 1, .012), (-.012, -1, .008), (.011, -.007, 1), (-.008, .012, -1))]

def crossings(o, d):
    n = 0
    while n < 64:
        hit = bvh.ray_cast(o, d)[0]
        if hit is None: break
        n += 1
        o = hit + d * 1e-5
    return n

# The skin is a closed shell about 2 mm thick (an outer and an inner surface). A ray from a point crosses it an odd
# number of times from within the shell itself, and twice per wall otherwise: an odd number of walls from under the
# skin, an even number from outside the body. Rays vote, since one can still graze the mesh.
def where(v):
    votes = {'under': 0, 'shell': 0, 'out': 0}
    for k, d in enumerate(RAYS):
        c = crossings(v, d)
        votes['shell' if c % 2 else 'under' if (c // 2) % 2 else 'out'] += 1
        if k == 2 and max(votes.values()) == 3: break
    return max(votes, key=votes.get)

# Where a vertex that is not under the skin should go, or None.
def target(v, state):
    loc, nor, _, dist = bvh.find_nearest(v, REACH)
    if state == 'out':
        # Straight on through the nearest skin point.
        starts = [(loc, (loc - v).normalized() if dist > 1e-5 else -nor)]
    else:
        # Within the shell: the inner surface is one way or the other along the nearest face's normal.
        starts = [(v, -nor), (v, nor)]
    best = None
    for start, d in starts:
        t = STEP
        while t <= DEPTH:
            s = where(start + d * t)
            if s == 'out' and state == 'shell': break  # that way leads outside
            if s == 'out' and t > STEP * 2: break      # came out on the other side: too thin here
            if s == 'under':
                c = start + d * (t + MARGIN)
                if where(c) == 'under' and (c - v).length <= MAX_MOVE and (best is None or (c - v).length < (best - v).length): best = c
                break
            t += STEP
    return best

# The nasal cartilages are larger than the skin's nose: pressed against it one vertex at a time they crease. They
# are first shrunk together, as one shape, towards their deep end (where they meet the bone), by the least that
# brings them under the skin; the loop below then deals with what little is left.
shrunk = {}
nose = [p for p in atlas['parts'] if 'nasal cartilage' in p['name'].lower() or 'alar cartilage' in p['name'].lower()]
if nose:
    allv = np.concatenate([positions(p).astype(np.float64) for p in nose])
    depth = np.array([bvh.find_nearest(Vector(v))[3] if where(Vector(v)) == 'under' else 0.0 for v in allv])
    pivot = allv[depth >= np.quantile(depth, 0.85)].mean(axis=0)
    cent = np.concatenate([positions(p).astype(np.float64)[triangles(p)].mean(axis=1) for p in nose])
    pts = np.concatenate([allv, cent])
    def poking(scale):
        n = 0
        for v in pivot + (pts - pivot) * scale:
            v = Vector(v)
            if where(v) != 'under' or bvh.find_nearest(v, MARGIN)[0] is not None: n += 1
        return n
    scale = next((k / 100 for k in range(100, 59, -2) if poking(k / 100) <= len(pts) * NOSE_LEFT), 0.6)
    for p in nose: shrunk[p['id']] = pivot + (positions(p).astype(np.float64) - pivot) * scale
    print(f"nasal cartilages ({', '.join(p['name'] for p in nose)}): scaled to {scale:.2f} about their deep end")

out, report, offset = [], [], 0
total = {'moved': 0, 'tucked': 0, 'left': 0}
lo, hi = np.array(skin['bounds'][0]) - REACH, np.array(skin['bounds'][1]) + REACH
for p in atlas['parts']:
    p.pop('tucked', None)
    if p is skin or p['system'] in KEEP or p['name'] in KEEP_PARTS: continue
    P0 = positions(p).astype(np.float64)
    # Vertices at the same place (split for shading) move as one.
    U, inverse = np.unique(shrunk.get(p['id'], P0), axis=0, return_inverse=True)
    inverse = inverse.ravel()
    tucked, left = set(), 0
    for sweep in range(SWEEPS + 1):
        # Where each vertex that is not under the skin should go.
        want = {}
        left = 0
        for i in np.nonzero(((U >= lo) & (U <= hi)).all(axis=1))[0]:
            v = Vector(U[i])
            if bvh.find_nearest(v, REACH)[0] is None: continue
            state = where(v)
            if state == 'under' or at_eye(v): continue
            c = target(v, state)
            if c is None: left += 1
            else: want[i] = np.array(c) - U[i]
        if not want: break
        tucked.update(want)
        if sweep == SWEEPS:
            # Last sweep: what is still not under the skin goes there on its own.
            for i, d in want.items(): U[i] += d
            break
        # Everything near a vertex that has to move goes along with it, by a share that fades to nothing at SPREAD:
        # a part is pressed in as a whole, and a thin sheet is not pushed through its own other face. Each vertex
        # takes the mean of the moves wanted around it, so the surface stays even; the next sweep moves what that
        # left short.
        kd = KDTree(len(want))
        moves = list(want.items())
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
        # A vertex that only went along must not come out through skin on its other side.
        for i in np.nonzero((U != before).any(axis=1))[0]:
            if i in want: continue
            v = Vector(U[i])
            if bvh.find_nearest(v, 0.004)[0] is not None and where(v) != 'under' and where(Vector(before[i])) == 'under': U[i] = before[i]
    moved = U[inverse].astype('<f4')
    far = float(np.linalg.norm(moved - P0, axis=1).max())
    if far < 2e-5:
        if left: total['left'] += left; report.append((0, f"{p['id']} {p['name']}: {left} vertices left at the skin"))
        continue
    p['tucked'] = offset
    out.append(moved.tobytes())
    offset += moved.nbytes
    total['moved'] += 1; total['tucked'] += len(tucked); total['left'] += left
    report.append((far, f"{p['id']} {p['name']}: {len(tucked)} vertices tucked, up to {far * 1000:.1f} mm" + (f"; {left} left at the skin" if left else '')))

atlas['tucked'] = {'url': TUCKED, 'bytes': offset}
open(os.path.join(DIR, TUCKED), 'wb').write(b''.join(out))
json.dump(atlas, open(os.path.join(DIR, 'atlas.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
for _, line in sorted(report, key=lambda r: -r[0]): print(line)
print(f"{total['tucked']} vertices of {total['moved']} parts tucked under the skin, {total['left']} left where they were; {TUCKED}: {offset} bytes")
