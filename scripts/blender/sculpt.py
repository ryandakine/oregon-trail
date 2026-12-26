# Shared sculpting kit for the code-built hero models (ox.py, pioneer.py).
#
# A shape is a signed distance function on an (N, 3) array of points: smooth
# unions of ellipsoids and tapered capsules give muscle and cloth without any
# hand modelling. mesh_sdf() turns one into triangles (naive surface nets), and
# sweeps/lathes cover the thin parts a voxel grid cannot hold (horns, brims).
#
# Colour is painted per vertex, so every object in a model shares ONE material:
# one draw call per moving part, and no texture files.
#
# Everything is deterministic: the same script writes the same model.

import math

import bpy
import numpy as np
from mathutils import Vector

V = lambda *a: np.array(a, dtype=float)


def srgb(r, g, b):
    c = np.array([r, g, b], dtype=float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


# ── Distance functions ──
def ellipsoid(c, r, rot=None):
    c, r = V(*c), V(*r)

    def f(p):
        q = p - c
        if rot is not None:
            q = q @ rot
        k0 = np.linalg.norm(q / r, axis=1)
        k1 = np.linalg.norm(q / (r * r), axis=1)
        return np.where(k1 > 1e-9, k0 * (k0 - 1) / np.maximum(k1, 1e-9), -r.min())

    return f


def cone(a, b, ra, rb, squash=(1, 1, 1)):
    """Tapered capsule from a to b. squash > 1 on an axis makes it thinner there."""
    a, b, s = V(*a), V(*b), V(*squash)

    def f(p):
        ab = (b - a) * s
        ap = (p - a) * s
        t = np.clip((ap @ ab) / (ab @ ab), 0, 1)
        return (np.linalg.norm(ap - t[:, None] * ab, axis=1) - (ra + (rb - ra) * t)) / s.max()

    return f


def union(k, *fs):
    def f(p):
        d = fs[0](p)
        for g in fs[1:]:
            e = g(p)
            h = np.maximum(k - np.abs(d - e), 0) / k
            d = np.minimum(d, e) - h * h * k * 0.25
        return d

    return f


def cut(f, region):
    """Keep f only where region(p) < 0."""
    return lambda p: np.maximum(f(p), region(p))


def grow(f, r):
    return lambda p: f(p) - r


def mirror_y(f):
    return lambda p: f(p * V(1, -1, 1))


def mirror_x(f):
    return lambda p: f(p * V(-1, 1, 1))


def rot(axis, deg):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return {
        "x": np.array([[1, 0, 0], [0, c, -s], [0, s, c]]),
        "y": np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
        "z": np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]]),
    }[axis]


# ── Value noise: lattice hash, no random module ──
def noise(p, freq, seed=0):
    q = p * freq + 100
    i = np.floor(q).astype(np.int64)
    f = q - i
    f = f * f * (3 - 2 * f)

    def h(dx, dy, dz):
        n = (i[:, 0] + dx) * 374761393 + (i[:, 1] + dy) * 668265263 + (i[:, 2] + dz) * 2147483647 + seed * 144269
        n = (n ^ (n >> 13)) * 1274126177
        n = n ^ (n >> 16)
        return (n & 0xFFFF) / 65535.0

    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out = out + w * h(dx, dy, dz)
    return out * 2 - 1


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return (t * t * (3 - 2 * t))[:, None]


def mix(a, b, t):
    return a * (1 - t) + b * t


# ── Triangles from a distance function ──
def gradient(f, p, e=0.004):
    g = np.stack([f(p + V(e, 0, 0)) - f(p - V(e, 0, 0)), f(p + V(0, e, 0)) - f(p - V(0, e, 0)), f(p + V(0, 0, e)) - f(p - V(0, 0, e))], 1)
    n = np.linalg.norm(g, axis=1, keepdims=True)
    return g / np.maximum(n, 1e-9), n[:, 0] / (2 * e)


def surface_nets(f, lo, hi, h):
    lo, hi = V(*lo), V(*hi)
    n = np.ceil((hi - lo) / h).astype(int) + 1
    axes = [lo[i] + h * np.arange(n[i]) for i in range(3)]
    grid = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    d = f(grid.reshape(-1, 3)).reshape(n)
    assert d[0].min() > 0 and d[-1].min() > 0 and d[:, 0].min() > 0 and d[:, -1].min() > 0 and d[:, :, 0].min() > 0 and d[:, :, -1].min() > 0, "shape leaves its box"
    cells = n - 1
    acc = np.zeros((*cells, 3))
    cnt = np.zeros(cells)
    corner = lambda o: tuple(slice(o[a], o[a] + cells[a]) for a in range(3))
    for ax in range(3):
        for u in (0, 1):
            for w in (0, 1):
                o0 = [0, 0, 0]
                o0[(ax + 1) % 3], o0[(ax + 2) % 3] = u, w
                o1 = list(o0)
                o1[ax] = 1
                a, b = d[corner(o0)], d[corner(o1)]
                hit = (a < 0) != (b < 0)
                t = np.where(hit, a / np.where(hit, a - b, 1), 0)
                pt = np.broadcast_to(np.array(o0, float), (*cells, 3)).copy()
                pt[..., ax] = t
                acc += pt * hit[..., None]
                cnt += hit
    live = cnt > 0
    index = -np.ones(cells, dtype=int)
    index[live] = np.arange(live.sum())
    base = np.stack(np.nonzero(live), 1)
    verts = lo + h * (base + acc[live] / cnt[live][:, None])
    faces = []
    for ax in range(3):
        u, w = (ax + 1) % 3, (ax + 2) % 3
        s0, s1 = [slice(None)] * 3, [slice(None)] * 3
        s0[ax], s1[ax] = slice(0, -1), slice(1, None)
        a, b = d[tuple(s0)], d[tuple(s1)]
        at = np.stack(np.nonzero((a < 0) != (b < 0)), 1)
        inside = a[tuple(at.T)] < 0
        eu, ew = np.eye(3, dtype=int)[u], np.eye(3, dtype=int)[w]
        q = np.stack([index[tuple((at - x).T)] for x in (eu + ew, ew, 0 * eu, eu)], 1)
        q[~inside] = q[~inside][:, ::-1]
        faces.append(q)
    return verts, np.concatenate(faces)


class Part:
    """verts, faces (lists of indices), normals and colours for one closed piece."""

    def __init__(self, verts, faces, normals, colors):
        self.verts, self.faces, self.normals, self.colors = verts, faces, normals, colors
        self.ink = 1.0

    def bare(self):
        """No ink outline round this piece."""
        self.ink = 0.0
        return self


def paint(color, p, n):
    c = color(p, n) if callable(color) else color
    return np.broadcast_to(c, p.shape).copy()


def mesh_sdf(f, lo, hi, h, tris, color, occ=None):
    """occ: distance function that darkens folds (defaults to the shape itself)."""
    verts, faces = surface_nets(f, lo, hi, h)
    me = bpy.data.meshes.new("tmp")
    me.from_pydata(verts.tolist(), [], faces.tolist())
    ob = bpy.data.objects.new("tmp", me)
    bpy.context.collection.objects.link(ob)
    have = len(faces) * 2
    if have > tris:
        m = ob.modifiers.new("d", "DECIMATE")
        m.ratio = tris / have
        m.use_collapse_triangulate = True
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    p = np.array([v.co[:] for v in ev.vertices])
    faces = [list(q.vertices) for q in ev.polygons]
    bpy.data.objects.remove(ob)
    for _ in range(2):  # pull the vertices back onto the true surface
        g, s = gradient(f, p)
        p = p - g * np.clip(f(p) / np.maximum(s, 0.3), -h / 2, h / 2)[:, None]
    n, _ = gradient(f, p)
    c = paint(color, p, n)
    o = occ or f
    shade = np.clip(np.minimum(o(p + n * 0.05) / 0.05, o(p + n * 0.12) / 0.12), 0, 1)
    c *= (0.55 + 0.45 * shade)[:, None]
    return Part(p, faces, n, c)


def _part_from_grid(verts, faces, color):
    p = np.array(verts, dtype=float)
    n = np.zeros_like(p)
    for q in faces:
        a = np.cross(p[q[1]] - p[q[0]], p[q[2]] - p[q[0]]) + (np.cross(p[q[2]] - p[q[0]], p[q[3]] - p[q[0]]) if len(q) == 4 else 0)
        for i in q:
            n[i] += a
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    return Part(p, faces, n, paint(color, p, n))


def sweep(pts, radii, color, seg=8, flat=1.0, sub=4):
    """Tube along a smooth curve through pts; flat < 1 squashes the section."""
    pts = [V(*p) for p in pts]
    line, rad = [], []
    for i in range(len(pts) - 1):
        a, b = pts[max(i - 1, 0)], pts[min(i + 2, len(pts) - 1)]
        for k in range(sub):
            t = k / sub
            p, q = pts[i], pts[i + 1]
            line.append(0.5 * (2 * p + (q - a) * t + (2 * a - 5 * p + 4 * q - b) * t * t + (3 * p - a - 3 * q + b) * t ** 3))
            rad.append(radii[i] + (radii[i + 1] - radii[i]) * t)
    line.append(pts[-1])
    rad.append(radii[-1])
    verts, faces, side = [], [], None
    for i, p in enumerate(line):
        d = line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)]
        d /= np.linalg.norm(d)
        if side is None:
            side = np.cross(d, V(0, 0, 1) if abs(d[2]) < 0.9 else V(1, 0, 0))
        side = side - d * (side @ d)
        side /= np.linalg.norm(side)
        up = np.cross(d, side)
        for k in range(seg):
            t = 2 * math.pi * k / seg
            verts.append(p + (side * math.cos(t) + up * math.sin(t) * flat) * rad[i])
    for i in range(len(line) - 1):
        for k in range(seg):
            j = (k + 1) % seg
            faces.append([i * seg + k, i * seg + j, (i + 1) * seg + j, (i + 1) * seg + k])
    verts += [line[0], line[-1]]
    last = (len(line) - 1) * seg
    for k in range(seg):
        j = (k + 1) % seg
        faces.append([len(verts) - 2, j, k])
        faces.append([len(verts) - 1, last + k, last + j])
    return _part_from_grid(verts, faces, color)


def lathe(profile, color, seg=20, shape=None, arc=(0, 2 * math.pi), at=(0, 0, 0)):
    """Spin (radius, z) pairs about Z. shape(t, r, z) -> (x, y, z) bends the ring;
    a partial arc gives an open panel. Profiles run bottom to top, outside face out."""
    closed = abs(arc[1] - arc[0] - 2 * math.pi) < 1e-6
    cols = seg if closed else seg + 1
    shape = shape or (lambda t, r, z: (r * math.cos(t), r * math.sin(t), z))
    verts, faces = [], []
    for r, z in profile:
        for k in range(cols):
            t = arc[0] + (arc[1] - arc[0]) * k / seg
            verts.append(V(*shape(t, r, z)) + V(*at))
    for i in range(len(profile) - 1):
        for k in range(seg):
            j = (k + 1) % cols
            faces.append([i * cols + k, i * cols + j, (i + 1) * cols + j, (i + 1) * cols + k])
    return _part_from_grid(verts, faces, color)


def box(c, s, color, r=None):
    c, s = V(*c), V(*s) / 2
    verts, faces = [], []
    for ax in range(3):
        for sg in (-1, 1):
            u, w = (ax + 1) % 3, (ax + 2) % 3
            base = len(verts)
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                v = np.zeros(3)
                v[ax], v[u], v[w] = sg * s[ax], a * s[u], b * s[w]
                verts.append(c + (r @ v if r is not None else v))
            q = [base, base + 1, base + 2, base + 3]
            faces.append(q if sg > 0 else q[::-1])
    return _part_from_grid(verts, faces, color)


def flip(part, axis):
    """Mirror image of a part across axis 0 (x) or 1 (y)."""
    s = np.ones(3)
    s[axis] = -1
    return Part(part.verts * s, [list(q)[::-1] for q in part.faces], part.normals * s, part.colors.copy())


def build(name, parts, material, origin=(0, 0, 0), parent=None):
    """Join parts into one object whose origin sits on its joint."""
    o = V(*origin)
    p0 = V(*parent["origin"]) if parent else V(0, 0, 0)
    if parts:
        verts, faces, base = [], [], 0
        for q in parts:
            verts.append(q.verts - o)
            faces += [[i + base for i in f] for f in q.faces]
            base += len(q.verts)
        verts = np.concatenate(verts)
        me = bpy.data.meshes.new(name)
        me.from_pydata(verts.tolist(), [], faces)
        me.materials.append(material)
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
        col = me.color_attributes.new(name="Color", type="FLOAT_COLOR", domain="POINT")
        ink = np.concatenate([np.full((len(q.verts), 1), q.ink) for q in parts])
        rgba = np.concatenate([np.clip(np.concatenate([q.colors for q in parts]), 0, 1), ink], 1)
        col.data.foreach_set("color", rgba.ravel())
        me.color_attributes.active_color = col
        me.update()
        me.normals_split_custom_set_from_vertices(np.concatenate([q.normals for q in parts]).tolist())
        ob = bpy.data.objects.new(name, me)
    else:
        ob = bpy.data.objects.new(name, None)
    ob.location = Vector((o - p0).tolist())
    if parent:
        ob.parent = parent["ob"]
    bpy.context.collection.objects.link(ob)
    return {"ob": ob, "origin": origin}


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, both_sides=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not both_sides
    return m


def export(path, budget=12000):
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.data for p in o.data.polygons)
    assert tris <= budget, f"{path} is {tris} triangles; the budget is {budget}"
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_animations=False,
        export_materials="EXPORT", export_texcoords=False, export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_active_vertex_color_when_no_material=True)
    import os
    size = os.path.getsize(path)
    assert size <= 300 * 1024, f"{path} is {size} bytes; the budget is 300 KB"
    print(f"MODEL_OK {path} tris={tris} bytes={size}")
