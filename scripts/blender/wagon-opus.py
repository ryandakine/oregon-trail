"""1840s prairie schooner, built entirely in code.

Run from the repo root:
  blender --background --python scripts/blender/wagon-opus.py -- public/assets/models/wagon-opus.glb

Blender space: X = length (tongue toward -X), Y = width, Z = up, ground at z=0.
Exports `body` plus wheel_rl / wheel_rr / wheel_fl / wheel_fr (origin at the hub, axle along Y).
"""
import os
import sys
from math import cos, exp, pi, radians, sin

import bmesh
import bpy
from mathutils import Vector as V

OUT = os.path.abspath(sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv
                      else "public/assets/models/wagon-opus.glb")

# name: (sRGB hex, roughness, metallic)
MATS = {
    "canvas": (0xEBDDB8, 0.95, 0.0),
    "plank": (0x9A6536, 0.85, 0.0),
    "iron": (0x34302E, 0.55, 0.3),
    "wood_dark": (0x57351D, 0.9, 0.0),
    "wood_light": (0xC08A4E, 0.85, 0.0),
    "wood_barrel": (0xA8682F, 0.8, 0.0),
    "paint_blue": (0x42626B, 0.8, 0.0),
    "rope": (0xCDAA6A, 0.95, 0.0),
    "blanket_red": (0x9C3B2A, 0.95, 0.0),
    "sack": (0xCBB58A, 0.95, 0.0),
    "hay": (0xD9B24C, 0.95, 0.0),
    "interior_dark": (0x2E2117, 1.0, 0.0),
}
MAT_ORDER = list(MATS)


def make_materials():
    def lin(c):
        c /= 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    for name, (hx, rough, metal) in MATS.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        rgba = (lin(hx >> 16 & 255), lin(hx >> 8 & 255), lin(hx & 255), 1)
        b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        b.inputs["Base Color"].default_value = rgba
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        m.diffuse_color = rgba
        m.use_backface_culling = name != "canvas"  # only the cloth is double-sided


def lerp(a, b, t):
    return a + (b - a) * t


class Builder:
    """Accumulates primitives into one mesh. Each primitive winds itself outward.

    `smooth` is a crease angle in degrees: 0 = flat faces, 180 = soft everywhere.
    Vertices are the file-size budget, so only `plank` and `canvas` carry real UVs
    (the game keeps every other material flat-coloured) and hidden faces are left out.
    """

    def __init__(self):
        self.v, self.f, self.m, self.s, self.uv = [], [], [], [], []

    def add(self, verts, faces, mat, smooth, uvs, facing=None, invert=False):
        c = sum(verts, V()) / len(verts)
        vol = 0.0
        for f in faces:
            a = verts[f[0]] - c
            for i in range(1, len(f) - 1):
                vol += a.dot((verts[f[i]] - c).cross(verts[f[i + 1]] - c))
        if facing:  # open sheets have no volume; orient them by the side they show
            vol = sum((verts[f[1]] - verts[f[0]]).cross(verts[f[2]] - verts[f[0]]).dot(V(facing)) for f in faces)
        if invert:  # rings whose main face looks at the axle
            vol = -vol
        if mat not in ("plank", "canvas"):
            uvs = [[(0.0, 0.0)] * len(f) for f in faces]
        base = len(self.v)
        self.v += verts
        for f, uv in zip(faces, uvs):
            if vol < 0:
                f, uv = f[::-1], uv[::-1]
            self.f.append([base + i for i in f])
            self.uv.append(uv)
            self.m.append(MAT_ORDER.index(mat))
            self.s.append(smooth)

    def loft(self, rings, mat, smooth=0, closed=True, caps=True, uvs=None, row=0, facing=None, invert=False):
        """Skin a list of equal-length point rings. Default UVs: 2 world units per repeat."""
        n = len(rings[0])
        verts = [p for r in rings for p in r]
        faces, fuv = [], []
        us = [0.0]
        for a, b in zip(rings, rings[1:]):
            us.append(us[-1] + (sum(b, V()) - sum(a, V())).length / n / 2)
        vs = [0.0]
        for j in range(n):
            vs.append(vs[-1] + (rings[0][(j + 1) % n] - rings[0][j]).length / 2)
        v0 = row * 0.25 + 0.03  # the game's plank texture holds four board rows per repeat
        for i in range(len(rings) - 1):
            for j in range(n if closed else n - 1):
                k = (j + 1) % n
                faces.append([i * n + j, i * n + k, (i + 1) * n + k, (i + 1) * n + j])
                if uvs:
                    fuv.append([uvs(i, j), uvs(i, j + 1), uvs(i + 1, j + 1), uvs(i + 1, j)])
                else:
                    # restart v at each long face so a board never straddles two texture rows
                    h = vs[j + 1] - vs[j]
                    u0 = row * 0.37
                    fuv.append([(us[i] + u0, v0), (us[i] + u0, v0 + h),
                                (us[i + 1] + u0, v0 + h), (us[i + 1] + u0, v0)])
        if caps and closed:
            for i in (0, len(rings) - 1):
                f = [i * n + j for j in range(n)]
                if i == 0:
                    f.reverse()
                faces.append(f)
                fuv.append([(verts[q].y / 2, verts[q].z / 2) for q in f])
        self.add(verts, faces, mat, smooth, fuv, facing, invert)

    def beam(self, p0, p1, w, h, mat, ch=0.0, up=(0, 0, 1), w1=None, h1=None, row=0):
        """Timber (optionally chamfered) from p0 to p1; w across, h along `up`."""
        self.sweep([p0, p1], [(w, h), (w1 or w, h1 or h)], mat, ch, up, row, smooth=0)

    def sweep(self, path, sizes, mat, ch=0.0, up=(0, 0, 1), row=0, smooth=20, caps=True):
        path = [V(p) for p in path]
        rings = []
        for i, p in enumerate(path):
            d = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            side = d.cross(V(up)).normalized()
            upv = side.cross(d)
            a, b = sizes[i][0] / 2, sizes[i][1] / 2
            if ch:
                prof = [(-a, -b + ch), (-a, b - ch), (-a + ch, b), (a - ch, b),
                        (a, b - ch), (a, -b + ch), (a - ch, -b), (-a + ch, -b)]
            else:
                prof = [(-a, -b), (-a, b), (a, b), (a, -b)]
            rings.append([p + side * x + upv * y for x, y in prof])
        self.loft(rings, mat, smooth=smooth, caps=caps, row=row)

    def tube(self, path, r, mat, seg=6, loop=False, squash=1.0):
        path = [V(p) for p in path]
        n = len(path)
        rings, side = [], None
        for i, p in enumerate(path):
            a = path[(i - 1) % n] if loop else path[max(i - 1, 0)]
            b = path[(i + 1) % n] if loop else path[min(i + 1, n - 1)]
            d = (b - a).normalized()
            if side is None:
                side = d.cross(V((0, 0, 1)) if abs(d.z) < 0.9 else V((1, 0, 0)))
            side = (side - d * side.dot(d)).normalized()
            up = side.cross(d)
            rr = r[i] if isinstance(r, (list, tuple)) else r
            rings.append([p + side * cos(2 * pi * k / seg) * rr
                          + up * sin(2 * pi * k / seg) * rr * squash for k in range(seg)])
        if loop:
            rings.append(rings[0])
        self.loft(rings, mat, smooth=60, caps=not loop)

    def lathe(self, origin, axis, prof, mat, seg=12, smooth=38, caps=True, invert=False):
        """Revolve [(radius, height)] around axis from origin."""
        axis = V(axis).normalized()
        a = axis.orthogonal().normalized() if abs(axis.y) < 0.9 else V((1, 0, 0))
        b = axis.cross(a)
        o = V(origin)
        rings = [[o + axis * h + (a * cos(2 * pi * k / seg) + b * sin(2 * pi * k / seg)) * r
                  for k in range(seg)] for r, h in prof]
        self.loft(rings, mat, smooth=smooth, caps=caps, invert=invert)

    def blob(self, c, size, mat, seg=10, rows=6, p=0.7, rough=0.0):
        """Puffy superellipsoid: sacks and hay."""
        def sp(x):
            return abs(x) ** p * (1 if x >= 0 else -1)
        rings = []
        for i in range(rows + 1):
            t = pi * lerp(0.06, 0.94, i / rows)
            rings.append([V(c) + V((sp(sin(t)) * sp(cos(2 * pi * k / seg)) * size[0],
                                    sp(sin(t)) * sp(sin(2 * pi * k / seg)) * size[1],
                                    sp(cos(t)) * size[2])) * (1 + rough * sin(i * 5.1 + k * 2.3 + size[1] * 40)) for k in range(seg)])
        self.loft(rings, mat, smooth=180)

    def build(self, name, location=(0, 0, 0)):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        used = sorted(set(self.m))
        for i in used:
            me.materials.append(bpy.data.materials[MAT_ORDER[i]])
        layer = me.uv_layers.new(name="UVMap")
        for poly, mi, sm, uv in zip(me.polygons, self.m, self.s, self.uv):
            poly.material_index = used.index(mi)
            poly.use_smooth = sm > 0
            for li, co in zip(poly.loop_indices, uv):
                layer.data[li].uv = co
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.faces.ensure_lookup_table()
        crease = {f: self.s[f.index] for f in bm.faces}
        for e in bm.edges:
            if len(e.link_faces) == 2:
                e.smooth = e.calc_face_angle(0) < radians(min(crease[f] for f in e.link_faces) + 0.01)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new(name, me)
        ob.location = location
        bpy.context.collection.objects.link(ob)
        return ob


# ── Wheels ────────────────────────────────────────────────────────────────
def build_wheel(name, x, y, r, spokes):
    b = Builder()
    out = 1 if y > 0 else -1  # outward direction along the axle
    ax = (0, out, 0)
    seg = 36
    tw, rim_in, ty = 0.058, r - 0.105, r - 0.026
    # Iron tyre (proud of the wood) and the wooden felloe ring inside it.
    b.lathe((0, 0, 0), ax, [(ty - 0.012, -tw), (r, -tw), (r, tw), (ty - 0.012, tw)], "iron", seg, caps=False)
    b.lathe((0, 0, 0), ax, [(ty, -tw + 0.012), (rim_in, -tw + 0.012), (rim_in, tw - 0.012), (ty, tw - 0.012)],
            "wood_light", seg, caps=False, invert=True)
    # Tapered spokes, dished outward toward the rim like the real thing.
    for i in range(spokes):
        a = 2 * pi * (i + 0.5) / spokes
        d = V((cos(a), 0, sin(a)))
        b.sweep([d * 0.09 + V((0, -out * 0.012, 0)), d * (rim_in + 0.01) + V((0, out * 0.008, 0))],
                [(0.062, 0.066), (0.044, 0.05)], "wood_light", up=(0, 1, 0), caps=False)
    # Turned hub with iron bands and axle cap.
    b.lathe((0, 0, 0), ax, [(0.088, -0.13), (0.105, -0.10), (0.132, -0.045), (0.132, 0.045),
                            (0.105, 0.10), (0.085, 0.165)], "wood_dark", 14)
    b.lathe((0, 0, 0), ax, [(0.10, -0.125), (0.114, -0.125), (0.122, -0.085)], "iron", 14, caps=False)
    b.lathe((0, 0, 0), ax, [(0.10, 0.085), (0.122, 0.085), (0.108, 0.13), (0.09, 0.13)], "iron", 14, caps=False)
    b.lathe((0, 0, 0), ax, [(0.056, 0.16), (0.056, 0.195), (0.036, 0.212)], "iron", 10)
    return b.build(name, (x, y, r))


# ── Body ──────────────────────────────────────────────────────────────────
def sheer(x):
    """Upsweep of the bed toward both ends."""
    return 0.10 * (x / 1.7) ** 2


BED_Z0, BED_H = 0.99, 0.77
BOWS = [-1.56, -0.78, 0.0, 0.78, 1.56]


def side_y(t):
    """Outer half-width of the flared bed at height fraction t."""
    return lerp(0.635, 0.845, t)


def bed_pt(x, t, sgn, off=0.0):
    return V((x, sgn * (side_y(t) + off), BED_Z0 + sheer(x) + BED_H * t))


def build_bed(b):
    n = 8
    edges = [0.0, 0.335, 0.67, 1.0]
    for sgn in (-1, 1):
        for k in range(3):
            t0, t1 = edges[k] + 0.012, edges[k + 1] - 0.012
            proud = (0.0, 0.007, 0.0)[k]
            rings = []
            for i in range(n + 1):
                q = lerp(-1, 1, i / n)
                r = []
                for t, off in ((t0, proud - 0.012), (t0 + 0.03, proud), (t1 - 0.03, proud),
                               (t1, proud - 0.012)):
                    r.append(bed_pt(q * (1.65 + 0.05 * t), t, sgn, off))
                rings.append(r)
            b.loft(rings, "plank", smooth=12, closed=False, row=(k + (sgn > 0)) % 4, facing=(0, sgn, 0))
        # Dark sheet behind the boards: reads as the shadow in the gaps.
        b.loft([[bed_pt(q * (1.645 + 0.05 * t), t, sgn, -0.016) for t in (0, 0.98)] for q in (-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1)],
               "interior_dark", smooth=60, closed=False, facing=(0, sgn, 0))
        # Pale cap rail along the top edge.
        b.sweep([bed_pt(q * 1.69, 1.02, sgn, -0.015) for q in (-1, -0.66, -0.33, 0, 0.33, 0.66, 1)],
                [(0.085, 0.05)] * 7, "wood_light", ch=0.012)
        # Bow ends / stakes running down the outside through iron staples.
        for x in BOWS:
            out = V((0, sgn, 0))
            b.beam(bed_pt(x, -0.09, sgn, 0.026), bed_pt(x, 0.99, sgn, 0.026), 0.085, 0.045, "wood_dark", up=out)
            for t in (0.40,):
                b.beam(bed_pt(x - 0.065, t, sgn, 0.032), bed_pt(x + 0.065, t, sgn, 0.032), 0.04, 0.05, "iron", ch=0,
                       up=out)
        # Iron corner straps wrapping the ends.
        for ex in (-1, 1):
            for t in (0.17, 0.83):
                b.beam(bed_pt(ex * 1.42, t, sgn, 0.008), bed_pt(ex * (1.655 + 0.05 * t), t, sgn, 0.008), 0.05, 0.022,
                       "iron", ch=0, up=(0, sgn, 0))
    # End gates, raked outward with the sides.
    for ex in (-1, 1):
        for k in range(3):
            t0, t1 = edges[k] + 0.012, edges[k + 1] - 0.012
            z0 = BED_Z0 + sheer(1.62)
            rings = []
            for s in (-1, 1):
                r = []
                for t, off in ((t0, 0.0), (t1, 0.0), (t1, -0.045), (t0, -0.045)):
                    r.append(V((ex * (1.60 + 0.06 * t + off), s * (side_y(t) - 0.017), z0 + BED_H * t)))
                rings.append(r)
            b.loft(rings, "plank", row=(k + 2) % 4)
        b.loft([[V((ex * (1.585 + 0.06 * t), s * (side_y(t) - 0.017), BED_Z0 + sheer(1.62) + BED_H * t)) for t in (0, 1)]
                for s in (-1, 1)], "interior_dark", closed=False, facing=(ex, 0, 0))
        for y in (-0.42, 0.42):
            z0 = BED_Z0 + sheer(1.62)
            b.beam((ex * 1.615, y, z0 - 0.03), (ex * 1.675, y * 1.12, z0 + BED_H * 0.98), 0.085, 0.045, "wood_dark",
                   up=(ex, 0, 0))
        b.beam((ex * 1.655, -0.60, z0 + BED_H * 1.0), (ex * 1.655, 0.60, z0 + BED_H * 1.0), 0.075, 0.05, "wood_light")
    # Floor and the two sills under it.
    xs = [lerp(-1.63, 1.63, i / 6) for i in range(7)]
    b.sweep([(x, 0, BED_Z0 + sheer(x) + 0.01) for x in xs], [(1.25, 0.05)] * 7, "plank", ch=0, row=1)
    for y in (-0.36, 0.36):
        b.sweep([(x, y, BED_Z0 + sheer(x) - 0.055) for x in xs], [(0.11, 0.09)] * 7, "wood_dark")


# ── Canvas bonnet ─────────────────────────────────────────────────────────
def bonnet(x0, v, inset=0.0):
    """Point on the main cloth: x0 = station at the rail, v = 0..1 over the arch."""
    s = x0 / BOWS[-1]
    phase = (s + 1) * 2 % 1.0
    sag = 4 * phase * (1 - phase)          # 0 on a bow, 1 mid-bay
    t = pi * v
    c, sn = cos(t), max(sin(t), 0.0)
    ridge = 2.87 + (0.19 if s < 0 else 0.13) * s * s
    zb = BED_Z0 + BED_H + sheer(x0) - 0.085 + 0.055 * sag
    height = ridge - zb - 0.095 * sag - inset
    zf = sn ** 0.86
    bulge = 1 + 0.055 * sin(pi * min(zf, 1)) - 0.050 * sag * zf ** 0.5
    y = -(0.905 - inset) * bulge * abs(c) ** 0.74 * (1 if c >= 0 else -1)
    # Soft tension folds fanning up from the tie-downs.
    fold = 0.016 * exp(-3.2 * zf) * cos(phase * 6 * pi)
    y += fold * (1 if y > 0 else -1)
    lean = (0.36 if s < 0 else 0.25) * abs(s) ** 3 * (1 if s > 0 else -1)
    return V((x0 + lean * zf ** 1.25, y, zb + height * zf))


def mouth(front, v):
    """Drawn-in opening at each end: a wide oval in front, a small puckered one behind."""
    ry, rz, zc = (0.60, 0.50, 2.41) if front else (0.36, 0.39, 2.31)
    a = 2 * pi * v
    return V((0, -ry * sin(a), zc - rz * cos(a)))


def cap_ring(front, k, vs):
    sgn = -1 if front else 1
    ring = []
    for v in vs:
        p = bonnet(sgn * BOWS[-1], v)
        q = mouth(front, v)
        zf = max(0.0, min(1.0, (q.z - 1.78) / 1.2))
        q.x = sgn * (1.56 + (0.36 if front else 0.25) * zf ** 1.25)
        e = 1 - cos(k * pi / 2)
        r = p.lerp(q, e)
        r.x += sgn * (0.17 if front else 0.20) * sin(k * pi / 2)
        pucker = cos(2 * pi * v * 9) * (0.026 if front else 0.04) * sin(k * pi * 0.93)
        r.x += sgn * pucker
        r.z -= 0.06 * sin(pi * k) * exp(-(min(v, 1 - v) / 0.05) ** 2)  # hem hangs over the gate
        rad = V((0, r.y, r.z - 2.36)).normalized()
        ring.append(r + rad * pucker * 0.4)
    return ring


def build_bonnet(b):
    nv, per_bay = 36, 5
    # Even arc-length spacing around the arch, measured on the middle bow.
    fine = [bonnet(0, i / 400) for i in range(401)]
    acc = [0.0]
    for p, q in zip(fine, fine[1:]):
        acc.append(acc[-1] + (q - p).length)

    def even(count):
        res, i = [], 0
        for j in range(count + 1):
            target = acc[-1] * j / count
            while i < 399 and acc[i + 1] < target:
                i += 1
            res.append((i + (target - acc[i]) / (acc[i + 1] - acc[i])) / 400)
        return res

    vs = even(nv)
    stations = [lerp(BOWS[0], BOWS[-1], i / (4 * per_bay)) for i in range(4 * per_bay + 1)]
    ks = [0.2, 0.4, 0.6, 0.8, 1.0]
    main = [[bonnet(x, v) for v in vs] for x in stations]
    front = [cap_ring(True, k, vs) for k in ks]
    rear = [cap_ring(False, k, vs) for k in ks]
    rings = front[::-1] + main + rear
    total = len(rings) - 1
    b.loft(rings, "canvas", smooth=180, closed=False, uvs=lambda i, j: (i / total, j / nv))
    # Drawstring rope around each mouth, hem rope along each side.
    b.tube(front[-1][:-1], 0.021, "rope", 5, loop=True)
    b.tube(rear[-1][:-1], 0.021, "rope", 5, loop=True)
    for j, sgn in ((0, -1), (nv, 1)):
        b.tube([r[j] + V((0, sgn * 0.006, 0)) for r in main], 0.018, "rope", 4)
        for x in BOWS:  # tie-downs to iron hooks on the side boards
            p = bonnet(x, j / nv)
            hook = bed_pt(x, 0.66, sgn, 0.062)
            b.tube([p + V((0, sgn * 0.012, 0.015)), hook], 0.018, "rope", 4)
            b.beam(hook + V((-0.045, 0, 0)), hook + V((0.045, 0, 0)), 0.04, 0.04, "iron", ch=0)
    # Dark lining so the openings read as deep shade.
    lv = even(14)
    b.loft([[bonnet(x, v, 0.06) for v in lv] for x in (-1.5, -1.17, -0.78, -0.39, 0, 0.39, 0.78, 1.17, 1.5)],
           "interior_dark", smooth=60, closed=False)
    lining_start = b.f[-14 * 8:]
    b.f[-14 * 8:] = [f[::-1] for f in lining_start]  # faces look inward
    b.uv[-14 * 8:] = [u[::-1] for u in b.uv[-14 * 8:]]
    bulk = [bonnet(0.1, v, 0.09) for v in lv]
    b.loft([[p + V((d, 0, 0)) for p in bulk] for d in (-0.02, 0.02)], "interior_dark")


def build_running_gear(b):
    for x, r in ((-1.25, 0.55), (1.25, 0.72)):
        top = BED_Z0 + sheer(x) - 0.09
        b.beam((x, -0.90, r), (x, 0.90, r), 0.15, 0.15, "wood_dark")
        for s in (-1, 1):
            b.lathe((x, s * 0.80, r), (0, s, 0), [(0.092, 0), (0.092, 0.05)], "iron", 10)
        # Bolster with upright stakes that cradle the bed.
        b.beam((x, -0.74, top - 0.06), (x, 0.74, top - 0.06), 0.17, 0.12, "wood_dark")
        for s in (-1, 1):
            b.beam((x + 0.10, s * 0.70, top - 0.10), (x + 0.10, s * 0.80, top + 0.42), 0.07, 0.06, "wood_dark",
                   up=(0, s, 0))
            b.beam((x, s * 0.42, r + 0.06), (x, s * 0.42, top - 0.10), 0.13, 0.13, "wood_dark")
        b.lathe((x, 0, r), (0, 0, 1), [(0.07, 0), (0.07, top - r - 0.05)], "iron", 8)
    # Reach pole tying the axles together, with rear hounds.
    b.beam((-1.25, 0, 0.62), (1.55, 0, 0.78), 0.11, 0.10, "wood_dark")
    for s in (-1, 1):
        b.beam((1.25, s * 0.52, 0.76), (0.25, s * 0.06, 0.71), 0.08, 0.07, "wood_dark")
        b.beam((-0.95, s * 0.44, 0.585), (-2.05, s * 0.075, 0.685), 0.085, 0.08, "wood_dark")
    b.beam((-0.95, -0.52, 0.60), (-0.95, 0.52, 0.60), 0.08, 0.08, "wood_dark")
    # Tongue.
    b.beam((-1.10, 0, 0.60), (-3.70, 0, 0.835), 0.14, 0.14, "wood_light", ch=0.028, w1=0.095, h1=0.095)
    for x in (-2.05, -2.9):
        z = 0.60 + (-1.10 - x) / 2.6 * 0.235
        b.beam((x - 0.03, 0, z), (x + 0.03, 0, z), 0.155 if x > -2.5 else 0.135, 0.155 if x > -2.5 else 0.135,
               "iron", ch=0.02)
    b.beam((-3.66, 0, 0.832), (-3.73, 0, 0.838), 0.112, 0.112, "iron", ch=0.02)
    # Brake beam, shoes and hand lever.
    b.beam((0.42, -0.98, 0.80), (0.42, 0.98, 0.80), 0.08, 0.08, "wood_dark")
    for s in (-1, 1):
        b.beam((0.475, s * 1.02, 0.68), (0.475, s * 1.02, 0.92), 0.11, 0.07, "wood_light", up=(1, 0, 0))
        b.beam((0.42, s * 0.55, 0.80), (0.42, s * 0.55, 0.95), 0.05, 0.05, "iron", ch=0)
    b.beam((0.40, 0.925, 0.74), (0.60, 1.02, 1.62), 0.05, 0.055, "wood_light")
    b.beam((0.585, 1.013, 1.55), (0.625, 1.032, 1.73), 0.06, 0.065, "iron")


def build_yoke(b):
    x = -3.55
    # Carved beam: arched over each neck, thick in the middle.
    path, sizes = [], []
    for i in range(21):
        y = lerp(-0.85, 0.85, i / 20)
        arch = exp(-((abs(y) - 0.46) / 0.15) ** 2)
        path.append((x, y, 0.925 + 0.045 * arch - 0.02 * exp(-(y / 0.16) ** 2)))
        end = 0.028 if i in (0, 20) else 0.0
        sizes.append((0.135 - end, 0.155 - 0.035 * arch - end))
    b.sweep(path, sizes, "wood_dark", ch=0.028, up=(0, 0, 1))
    for s in (-1, 1):
        cy = s * 0.46
        pts = [(x, cy - 0.15, 1.07), (x, cy - 0.15, 0.76)]
        pts += [(x, cy - 0.15 * cos(a), 0.70 - 0.17 * sin(a)) for a in [pi * k / 8 for k in range(9)]]
        pts += [(x, cy + 0.15, 0.76), (x, cy + 0.15, 1.07)]
        b.tube(pts, 0.024, "wood_light", 6)
    b.beam((x, -0.05, 0.905), (x, 0.05, 0.905), 0.155, 0.18, "iron", ch=0.02)
    b.tube([(x + 0.02, 0.075 * cos(a), 0.775 + 0.075 * sin(a)) for a in [2 * pi * k / 12 for k in range(12)]],
           0.018, "iron", 5, loop=True)


def barrel(b, c, r, h):
    prof = [(r * (0.80 + 0.20 * sin(pi * t)), h * t) for t in (0, 0.17, 0.34, 0.5, 0.66, 0.83, 1)]
    b.lathe(c, (0, 0, 1), prof + [(r * 0.70, h), (r * 0.70, h - 0.035)], "wood_barrel", 16)
    for t0, t1 in ((0.05, 0.15), (0.45, 0.55), (0.85, 0.95)):
        def rad(t):
            return r * (0.80 + 0.20 * sin(pi * t))
        b.lathe(c, (0, 0, 1), [(rad(t0) - 0.01, h * t0), (rad(t0) + 0.012, h * t0), (rad(t1) + 0.012, h * t1),
                               (rad(t1) - 0.01, h * t1)], "iron", 16, caps=False)


def build_kit(b):
    # Water barrel on a bracketed shelf (right-hand side, -Y).
    bx, by = -0.36, -1.085
    b.beam((bx - 0.30, by + 0.02, 0.945), (bx + 0.30, by + 0.02, 0.945), 0.46, 0.05, "wood_light")
    for dx in (-0.2, 0.2):
        b.beam((bx + dx, -0.62, 0.90), (bx + dx, -1.30, 0.90), 0.07, 0.06, "wood_dark")
        b.beam((bx + dx, -0.60, 0.72), (bx + dx, -1.20, 0.89), 0.05, 0.05, "wood_dark")
    b.beam((bx - 0.2, -0.60, 0.72), (bx + 0.2, -0.60, 0.72), 0.07, 0.07, "wood_dark")
    for dx in (-0.2, 0.2):
        b.beam((bx + dx, -0.60, 0.69), (bx + dx, -0.60, 0.97), 0.06, 0.06, "wood_dark", up=(0, 1, 0))
    barrel(b, (bx, by, 0.97), 0.235, 0.56)
    b.tube([(bx + 0.245 * cos(a), by + 0.245 * sin(a), 1.37) for a in [2 * pi * k / 12 for k in range(12)]],
           0.018, "rope", 5, loop=True)
    # Shovel strapped along the same side.
    p0, p1 = V((0.02, -0.905, 1.46)), V((0.98, -0.93, 1.60))
    b.tube([p0, p1], 0.021, "wood_light", 6)
    b.beam(p1 + V((-0.03, 0, 0)), p1 + V((0.08, -0.002, 0.012)), 0.07, 0.04, "iron", up=(0, 1, 0))
    b.sweep([p1 + V((0.06, 0, 0.008)), p1 + V((0.10, 0, 0.012)), p1 + V((0.28, -0.012, 0.04)), p1 + V((0.36, -0.012, 0.052))],
            [(0.09, 0.02), (0.20, 0.022), (0.19, 0.022), (0.05, 0.018)], "iron", ch=0, up=(0, 1, 0))
    b.beam(p0 + V((0, 0, -0.07)), p0 + V((0, 0, 0.07)), 0.04, 0.04, "wood_light", up=(0, 1, 0))

    # Painted tool box with a sloped lid (left-hand side, +Y).
    x0, x1, y0, y1, z0 = -0.68, 0.16, 0.80, 1.17, 0.98
    b.beam((x0, (y0 + y1) / 2, z0 + 0.15), (x1, (y0 + y1) / 2, z0 + 0.15), y1 - y0, 0.30, "paint_blue", ch=0.012)
    b.loft([[V((x, y0, z0 + 0.29)), V((x, y0, z0 + 0.41)), V((x, y1 + 0.03, z0 + 0.335)), V((x, y1 + 0.03, z0 + 0.29))]
            for x in (x0 - 0.03, x1 + 0.03)], "wood_light")
    for x in (x0 + 0.14, x1 - 0.14):
        b.beam((x, y1 + 0.012, z0 - 0.005), (x, y1 + 0.012, z0 + 0.31), 0.05, 0.03, "iron", ch=0, up=(0, 1, 0))
        b.beam((x, 0.62, z0 - 0.03), (x, y1 + 0.01, z0 - 0.03), 0.07, 0.06, "wood_dark")
    b.beam(((x0 + x1) / 2, y1 + 0.015, z0 + 0.20), ((x0 + x1) / 2, y1 + 0.015, z0 + 0.35), 0.09, 0.05, "iron", ch=0,
           up=(0, 1, 0))
    # Bedroll lashed on the lid.
    c = V((x0 + 0.07, 0.985, z0 + 0.485))
    b.lathe(c, (1, 0, 0), [(0.03, 0.035), (0.07, 0.0), (0.112, 0.012), (0.112, 0.69), (0.07, 0.70), (0.03, 0.665)],
            "blanket_red", 12)
    for dx in (0.15, 0.55):
        b.lathe(c + V((dx, 0, 0)), (1, 0, 0), [(0.10, -0.022), (0.124, -0.022), (0.124, 0.022), (0.10, 0.022)], "rope",
                12, caps=False)

    # Feed trough with hay across the tailgate.
    zt = 1.12
    for x, z, w, h in ((1.90, zt, 0.32, 0.04), (2.05, zt + 0.12, 0.04, 0.25), (1.75, zt + 0.12, 0.04, 0.25)):
        b.beam((x, -0.58, z), (x, 0.58, z), w, h, "wood_light", ch=0.0)
    for s in (-1, 1):
        b.beam((1.72, s * 0.585, zt + 0.11), (2.08, s * 0.585, zt + 0.11), 0.045, 0.28, "wood_dark", ch=0.0)
        b.beam((1.55, s * 0.36, zt - 0.05), (2.04, s * 0.36, zt - 0.05), 0.08, 0.07, "wood_dark")
    b.blob((1.90, -0.20, zt + 0.19), (0.125, 0.36, 0.14), "hay", 9, 5, 0.85, rough=0.09)
    b.blob((1.90, 0.28, zt + 0.17), (0.125, 0.28, 0.12), "hay", 9, 5, 0.85, rough=0.09)
    # Skillet hung on the tailgate.
    b.lathe((1.695, 0.0, 1.60), (1, 0, 0), [(0.125, 0.0), (0.15, 0.045), (0.135, 0.045), (0.115, 0.015)], "iron", 16)
    b.beam((1.72, 0.0, 1.73), (1.715, 0.0, 1.90), 0.035, 0.02, "iron", ch=0, up=(1, 0, 0))
    # Grease bucket swinging under the tail.
    gx, gy = 1.86, 0.36
    b.lathe((gx, gy, 0.70), (0, 0, 1), [(0.085, 0), (0.108, 0.20), (0.09, 0.20), (0.085, 0.17)], "wood_barrel", 12)
    for h, r in ((0.035, 0.093), (0.15, 0.107)):
        b.lathe((gx, gy, 0.70), (0, 0, 1), [(r - 0.01, h), (r + 0.006, h), (r + 0.008, h + 0.03), (r - 0.01, h + 0.03)],
                "iron", 12, caps=False)
    b.tube([(gx, gy - 0.10, 0.88), (gx, gy - 0.07, 0.98), (gx, gy, 1.04), (gx, gy + 0.07, 0.98), (gx, gy + 0.10, 0.88)],
           0.012, "iron", 5)

    # Cargo glimpsed through the openings, and the driver's bench.
    b.beam((-1.42, -0.72, 1.93), (-1.42, 0.72, 1.93), 0.30, 0.05, "wood_light")
    b.blob((-1.05, 0.26, 2.02), (0.20, 0.24, 0.26), "sack")
    b.blob((-1.05, -0.24, 1.96), (0.20, 0.24, 0.24), "sack")
    b.blob((1.40, 0.12, 1.98), (0.18, 0.24, 0.24), "sack")
    b.blob((1.36, -0.24, 1.92), (0.18, 0.22, 0.22), "sack")


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    make_materials()
    b = Builder()
    build_bed(b)
    build_bonnet(b)
    build_running_gear(b)
    build_yoke(b)
    build_kit(b)
    objs = [b.build("body")]
    # Travel is toward -X, so the driver's left is -Y once Z is up.
    objs += [build_wheel("wheel_rl", 1.25, -1.02, 0.72, 12), build_wheel("wheel_rr", 1.25, 1.02, 0.72, 12),
             build_wheel("wheel_fl", -1.25, -1.02, 0.55, 10), build_wheel("wheel_fr", -1.25, 1.02, 0.55, 10)]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=True, export_apply=True,
                              export_animations=False, export_draco_mesh_compression_enable=False)
    tris = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs}
    print("TRIANGLES", sum(tris.values()), tris)
    print("BYTES", os.path.getsize(OUT), OUT)


main()
