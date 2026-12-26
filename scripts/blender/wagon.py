# Covered wagon (prairie schooner) for the 3D layer, built entirely in code so
# it can be rebuilt and tweaked without opening Blender's UI.
#
#   blender --background --python scripts/blender/wagon.py -- public/assets/models/wagon.glb
#
# Contract with public/three/models.mjs adoptModel():
#   - Blender X = wagon length, tongue toward -X. Blender Z = up, ground at 0.
#     (glTF export turns Z-up into Y-up; Blender Y becomes glTF -Z.)
#   - Rear wheels at x=+1.25 (radius 0.72), front at x=-1.25 (radius 0.55),
#     track +-1.02. Bed top near z=1.8. The ox team's pole hitches on
#     at x=-1.95, z=0.6; the yoke is the team's too.
#   - Objects: `body` (everything that rocks) and wheel_rl / wheel_rr /
#     wheel_fl / wheel_fr, each with its origin on the hub, axle along Y.
#   - Material names choose the game's own toon materials: canvas*, plank*
#     (needs UVs), iron*; anything else keeps its flat base colour.
#   - No animation, no textures, no compression. Only canvas* and plank* keep
#     their UVs: slim() drops the rest and the vertices they had split in two.

import json
import math
import os
import struct
import sys

import bpy
from mathutils import Matrix, Vector

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "wagon.glb"

COLORS = {
    "plank": (0.42, 0.26, 0.13),
    "wood_dark": (0.20, 0.12, 0.06),
    "wood_light": (0.62, 0.44, 0.24),
    "canvas": (0.90, 0.85, 0.72),
    "iron": (0.07, 0.06, 0.05),
    "shade": (0.03, 0.025, 0.02),
    "rope": (0.66, 0.55, 0.34),
    "tin": (0.45, 0.46, 0.46),
}


class Part:
    """Accumulates one mesh object: vertices, faces, per-face material, UVs."""

    def __init__(self, name):
        self.name = name
        self.verts = []
        self.faces = []
        self.mats = []
        self.smooth = []
        self.uvs = []  # one list of (u, v) per face, in face-corner order

    def face(self, idx, mat, smooth=False, uv=None):
        self.faces.append(idx)
        self.mats.append(mat)
        self.smooth.append(smooth)
        if uv is None:  # cube projection, 2 world units per texture repeat
            pts = [self.verts[i] for i in idx]
            n = (pts[1] - pts[0]).cross(pts[2] - pts[0])
            ax = max(range(3), key=lambda a: abs(n[a]))
            u_ax, v_ax = [(1, 2), (0, 2), (0, 1)][ax]
            uv = [(p[u_ax] * 0.5, p[v_ax] * 0.5) for p in pts]
        self.uvs.append(uv)

    def box(self, c, s, mat, rot=None):
        m = rot if rot is not None else Matrix.Identity(3)
        base = len(self.verts)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    self.verts.append(Vector(c) + m @ Vector((sx * s[0] / 2, sy * s[1] / 2, sz * s[2] / 2)))
        for q in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
            self.face([base + i for i in q], mat)

    def cyl(self, p0, p1, r0, r1, mat, seg=12, caps=True, smooth=True):
        p0, p1 = Vector(p0), Vector(p1)
        axis = (p1 - p0).normalized()
        ref = Vector((0, 0, 1)) if abs(axis.z) < 0.9 else Vector((1, 0, 0))
        a = axis.cross(ref).normalized()
        b = axis.cross(a)
        base = len(self.verts)
        for p, r in ((p0, r0), (p1, r1)):
            for i in range(seg):
                t = 2 * math.pi * i / seg
                self.verts.append(p + (a * math.cos(t) + b * math.sin(t)) * r)
        for i in range(seg):
            j = (i + 1) % seg
            self.face([base + i, base + j, base + seg + j, base + seg + i], mat, smooth)
        if caps:
            self.face([base + i for i in reversed(range(seg))], mat)
            self.face([base + seg + i for i in range(seg)], mat)

    def torus(self, c, R, r, mat, axis="y", seg=32, tube=8, squash=1.0):
        """Ring centred on c around `axis`; squash<1 flattens the tube along the axis."""
        c = Vector(c)
        base = len(self.verts)
        for i in range(seg):
            t = 2 * math.pi * i / seg
            for j in range(tube):
                u = 2 * math.pi * j / tube
                rad = R + r * math.cos(u)
                off = r * math.sin(u) * squash
                if axis == "y":
                    self.verts.append(c + Vector((rad * math.cos(t), off, rad * math.sin(t))))
                else:  # z: flat hoop (barrel band)
                    self.verts.append(c + Vector((rad * math.cos(t), rad * math.sin(t), off)))
        for i in range(seg):
            for j in range(tube):
                a = base + i * tube + j
                b = base + i * tube + (j + 1) % tube
                d = base + ((i + 1) % seg) * tube + j
                e = base + ((i + 1) % seg) * tube + (j + 1) % tube
                self.face([a, d, e, b], mat, True)

    def tube(self, pts, r, mat, seg=6):
        for p, q in zip(pts, pts[1:]):
            self.cyl(p, q, r, r, mat, seg=seg, caps=False)

    def build(self, materials, origin=(0, 0, 0)):
        o = Vector(origin)
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata([v - o for v in self.verts], [], self.faces)
        used = []
        for m in self.mats:
            if m not in used:
                used.append(m)
        for m in used:
            mesh.materials.append(materials[m])
        uv_layer = mesh.uv_layers.new(name="UVMap")
        for poly, m, sm, uv in zip(mesh.polygons, self.mats, self.smooth, self.uvs):
            poly.material_index = used.index(m)
            poly.use_smooth = sm
            for k, li in enumerate(poly.loop_indices):
                uv_layer.data[li].uv = uv[k]
        mesh.update()
        mesh.validate()
        obj = bpy.data.objects.new(self.name, mesh)
        obj.location = o
        bpy.context.collection.objects.link(obj)
        return obj


def rot_y(a):
    return Matrix.Rotation(a, 3, "Y")


def rot_x(a):
    return Matrix.Rotation(a, 3, "X")


def rot_z(a):
    return Matrix.Rotation(a, 3, "Z")


# ── Wheel: iron tyre, wooden felloe ring, turned hub with iron bands, dished
# tapered spokes. Built around the origin with the axle along Y. ──
def wheel(name, radius, spokes):
    p = Part(name)
    p.torus((0, 0, 0), radius - 0.022, 0.03, "iron", seg=36, tube=8, squash=1.5)
    p.torus((0, 0, 0), radius - 0.095, 0.052, "wood_light", seg=36, tube=6, squash=0.8)
    hub_r = radius * 0.17
    p.cyl((0, -0.17, 0), (0, -0.05, 0), hub_r * 0.62, hub_r, "wood_dark", seg=14)
    p.cyl((0, -0.05, 0), (0, 0.07, 0), hub_r, hub_r, "wood_dark", seg=14)
    p.cyl((0, 0.07, 0), (0, 0.15, 0), hub_r, hub_r * 0.7, "wood_dark", seg=14)
    p.cyl((0, -0.06, 0), (0, -0.035, 0), hub_r * 1.06, hub_r * 1.06, "iron", seg=14)
    p.cyl((0, 0.055, 0), (0, 0.08, 0), hub_r * 1.06, hub_r * 1.06, "iron", seg=14)
    p.cyl((0, -0.2, 0), (0, -0.17, 0), hub_r * 0.34, hub_r * 0.34, "iron", seg=10)  # linch cap
    for i in range(spokes):
        t = 2 * math.pi * i / spokes + 0.13
        d = Vector((math.cos(t), 0, math.sin(t)))
        inner = d * hub_r * 0.9 + Vector((0, 0.02, 0))
        outer = d * (radius - 0.13) + Vector((0, -0.035, 0))  # dish: rim sits outboard
        p.cyl(inner, outer, radius * 0.036, radius * 0.026, "wood_light", seg=6, caps=False)
    return p


# ── Body: everything that rocks with the bed. ──
def body():
    p = Part("body")
    FLOOR = 0.98
    L = 3.4

    # Running gear: axles, bolsters, reach, hounds, tongue socket.
    for x, r in ((1.25, 0.72), (-1.25, 0.55)):
        p.box((x, 0, r), (0.13, 2.02, 0.13), "wood_dark")
        p.box((x, 0, (r + 0.07 + FLOOR - 0.05) / 2), (0.2, 1.5, FLOOR - 0.05 - (r + 0.07)), "plank")
        for sy in (-1, 1):  # bolster stakes that pinch the bed
            p.box((x, sy * 0.86, FLOOR + 0.1), (0.07, 0.06, 0.34), "wood_dark")
            p.cyl((x, sy * 0.99, r), (x, sy * 1.0, r), 0.085, 0.085, "iron", seg=10)  # axle collar
    slope = math.atan2(0.72 - 0.55, 2.5)
    p.box((0, 0, 0.635), (2.56, 0.11, 0.09), "wood_dark", rot_y(-slope))  # reach
    for sy in (-1, 1):  # hounds: brace the front axle to the tongue
        p.box((-1.62, sy * 0.24, 0.57), (0.86, 0.06, 0.07), "wood_dark", rot_z(sy * 0.42))
    # The tongue itself is hinged, so it belongs to the ox team (`pole` in ox.glb).
    p.box((-1.62, 0, 0.6), (0.72, 0.12, 0.1), "wood_dark")  # tongue socket, hitch at x=-1.95
    p.box((-1.9, 0, 0.6), (0.1, 1.3, 0.08), "wood_dark")  # doubletree
    for sy in (-1, 1):
        p.box((-2.02, sy * 0.36, 0.6), (0.07, 0.56, 0.06), "wood_light")  # singletrees

    # Bed: plank floor, three flared side boards per side, end gates, ribs.
    p.box((0, 0, FLOOR), (L, 1.58, 0.06), "plank")
    flare = 0.11
    for sy in (-1, 1):
        for k in range(3):
            z = FLOOR + 0.16 + k * 0.27
            y = sy * (0.79 + k * 0.035)
            p.box((0, y, z), (L + 0.04, 0.045, 0.25), "plank", rot_x(-sy * flare))
        for x in (-1.45, -0.5, 0.5, 1.45):  # outside ribs
            p.box((x, sy * 0.875, FLOOR + 0.42), (0.07, 0.035, 0.86), "wood_dark", rot_x(-sy * flare))
        p.box((0, sy * 0.905, FLOOR + 0.86), (L + 0.1, 0.07, 0.05), "wood_dark")  # top rail
        for x in (-1.2, -0.4, 0.4, 1.2):  # iron staples that hold the bows
            p.box((x, sy * 0.93, FLOOR + 0.74), (0.05, 0.025, 0.12), "iron")
    for sx in (-1, 1):  # end gates, two boards, chained
        for k in range(2):
            p.box((sx * (L / 2 - 0.01), 0, FLOOR + 0.2 + k * 0.33), (0.045, 1.62 + k * 0.06, 0.31), "plank")
        p.box((sx * (L / 2 + 0.02), 0, FLOOR + 0.36), (0.03, 0.06, 0.66), "wood_dark")

    # Bonnet: canvas stretched over five bows — taller than a half round, sagging
    # between the bows, raked forward and aft, drawn in at both ends.
    ZB, W, H = FLOOR + 0.84, 0.97, 1.2
    NU, NV = 40, 22
    grid = []
    for iu in range(NU + 1):
        f = iu / NU  # 0 front (-X) → 1 rear (+X)
        s = f * 2 - 1
        hoop = 0.5 - 0.5 * math.cos(2 * math.pi * f * 4)  # 0 on a bow, 1 mid-span
        sag = 1 - 0.035 * hoop
        end = max(0.0, (abs(s) - 0.86) / 0.14)  # 0 along the run, 1 at the lip
        pucker = 1 - 0.2 * end * end
        row = []
        for iv in range(NV + 1):
            t = math.pi * iv / NV
            rake = 0.26 * math.sin(t)  # the top overhangs the bed, the hem does not
            x = s * (L / 2 + 0.03 + rake)
            y = W * math.cos(t) * sag * pucker * (1 + 0.04 * math.sin(t) * (1 - abs(s)))
            z = ZB - 0.1 * (1 - math.sin(t)) + H * math.sin(t) * sag * pucker
            row.append(len(p.verts))
            p.verts.append(Vector((x, y, z)))
        grid.append(row)
    for iu in range(NU):
        for iv in range(NV):
            # Wound so the normals face out of the wagon.
            idx = [grid[iu][iv], grid[iu][iv + 1], grid[iu + 1][iv + 1], grid[iu + 1][iv]]
            uv = [(iu / NU * 3, iv / NV), (iu / NU * 3, (iv + 1) / NV), ((iu + 1) / NU * 3, (iv + 1) / NV), ((iu + 1) / NU * 3, iv / NV)]
            p.face(idx, "canvas", True, uv)
    for f in (0.0, 0.25, 0.5, 0.75, 1.0):  # the bows themselves, just inside the cloth
        s = f * 2 - 1
        bow = []
        for k in range(15):
            t = math.pi * k / 14
            bow.append(Vector((s * (L / 2 - 0.02 + 0.24 * math.sin(t)), (W - 0.05) * math.cos(t), ZB - 0.12 + (H - 0.05) * math.sin(t))))
        p.tube(bow, 0.022, "wood_light")
    for sx in (-1, 1):  # dark interior so the openings read as depth, not see-through
        c = Vector((sx * (L / 2 - 0.25), 0, ZB))
        fan = [c + Vector((sx * 0.2 * math.sin(math.pi * k / 16), 0.84 * math.cos(math.pi * k / 16), 1.04 * math.sin(math.pi * k / 16))) for k in range(17)]
        base = len(p.verts)
        p.verts.append(c)
        p.verts.extend(fan)
        for k in range(16):
            tri = [base, base + 1 + k, base + 2 + k]
            p.face(tri if sx > 0 else tri[::-1], "shade")
    for sx in (-1, 1):  # drawstring rope around each lip
        lip = [Vector((sx * (L / 2 + 0.035 + 0.26 * math.sin(math.pi * k / 18)), W * 0.8 * math.cos(math.pi * k / 18), ZB - 0.1 * (1 - math.sin(math.pi * k / 18)) + H * 0.8 * math.sin(math.pi * k / 18))) for k in range(19)]
        p.tube(lip, 0.016, "rope", seg=5)

    # Trail kit: water barrel, jockey box, brake, tar bucket, bedroll, tools.
    by = -1.0  # barrel side (glTF +Z, where the procedural barrel sat)
    p.box((0.7, by + 0.1, FLOOR + 0.12), (0.5, 0.2, 0.05), "wood_dark")  # bracket
    for k in range(4):
        z0, z1 = FLOOR + 0.15 + k * 0.14, FLOOR + 0.15 + (k + 1) * 0.14
        r0 = 0.2 + 0.05 * math.sin(math.pi * k / 4)
        r1 = 0.2 + 0.05 * math.sin(math.pi * (k + 1) / 4)
        p.cyl((0.7, by - 0.05, z0), (0.7, by - 0.05, z1), r0, r1, "wood_light", seg=14, caps=k in (0, 3))
    for z in (FLOOR + 0.22, FLOOR + 0.43, FLOOR + 0.64):
        p.torus((0.7, by - 0.05, z), 0.245, 0.012, "iron", axis="z", seg=16, tube=4)
    p.box((-L / 2 - 0.2, 0, FLOOR + 0.2), (0.34, 1.2, 0.3), "plank")  # jockey box
    p.box((-L / 2 - 0.2, 0, FLOOR + 0.37), (0.4, 1.26, 0.04), "wood_dark", rot_y(0.08))
    for sy in (-0.4, 0.4):
        p.box((-L / 2 - 0.38, sy, FLOOR + 0.24), (0.02, 0.08, 0.16), "iron")
    p.box((0.55, 0.99, FLOOR + 0.5), (0.05, 0.04, 1.1), "wood_light", rot_y(-0.5))  # brake lever
    p.box((0.9, 0.99, 0.86), (0.75, 0.04, 0.05), "iron", rot_y(0.16))  # brake rod
    p.box((0.47, 1.02, 0.74), (0.1, 0.16, 0.26), "wood_dark")  # brake shoe
    p.tube([Vector((1.25, 0.3, 0.72)), Vector((1.25, 0.3, 0.52))], 0.01, "rope", seg=4)  # tar bucket
    p.cyl((1.25, 0.3, 0.34), (1.25, 0.3, 0.52), 0.09, 0.11, "wood_dark", seg=10)
    p.cyl((L / 2 + 0.16, -0.6, FLOOR + 0.52), (L / 2 + 0.16, 0.6, FLOOR + 0.52), 0.13, 0.13, "rope", seg=10)  # bedroll
    for y in (-0.35, 0.35):
        p.torus((L / 2 + 0.16, y, FLOOR + 0.52), 0.135, 0.012, "wood_dark", axis="y", seg=10, tube=4)
    p.box((-0.3, 0.955, FLOOR + 0.55), (1.1, 0.03, 0.04), "wood_light")  # shovel shaft
    p.box((0.36, 0.955, FLOOR + 0.55), (0.26, 0.02, 0.2), "tin")
    p.box((-0.9, 0.955, FLOOR + 0.3), (0.9, 0.03, 0.04), "wood_light")  # axe haft
    p.box((-0.5, 0.955, FLOOR + 0.33), (0.14, 0.03, 0.2), "tin")
    p.box((L / 2 + 0.07, -0.6, FLOOR + 0.72), (0.14, 0.02, 0.02), "iron")  # lantern hook
    return p


def slim(path):
    """Drop what the game never reads, exactly: UVs on untextured parts, then the
    vertices that differed only by UV. Every remaining number is left as it was."""
    blob = open(path, "rb").read()
    n = struct.unpack("<I", blob[12:16])[0]
    doc, data = json.loads(blob[20:20 + n]), blob[28 + n:]
    size = {"POSITION": 12, "NORMAL": 12, "TEXCOORD_0": 8}

    def rows(i, width):
        a = doc["accessors"][i]
        at = doc["bufferViews"][a["bufferView"]]["byteOffset"] + a.get("byteOffset", 0)
        return [data[at + k * width:at + (k + 1) * width] for k in range(a["count"])]

    accessors, views, out = [], [], bytearray()

    def store(old, items, target):
        out.extend(b"\0" * (-len(out) % 4))
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": sum(map(len, items)), "target": target})
        out.extend(b"".join(items))
        accessors.append({**doc["accessors"][old], "bufferView": len(views) - 1, "count": len(items)})
        return len(accessors) - 1

    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            keep = dict(prim["attributes"])
            if not doc["materials"][prim["material"]]["name"].startswith(("canvas", "plank")):
                keep.pop("TEXCOORD_0", None)
            index = doc["accessors"][prim["indices"]]
            assert index["componentType"] == 5123, "expected 16-bit indices"
            seen, remap = {}, []
            for row in zip(*(rows(i, size[k]) for k, i in keep.items())):
                remap.append(seen.setdefault(row, len(seen)))
            prim["attributes"] = {k: store(i, [row[c] for row in seen], 34962) for c, (k, i) in enumerate(keep.items())}
            prim["indices"] = store(prim["indices"], [struct.pack("<H", remap[struct.unpack("<H", r)[0]]) for r in rows(prim["indices"], 2)], 34963)
    out.extend(b"\0" * (-len(out) % 4))
    doc.update(accessors=accessors, bufferViews=views, buffers=[{"byteLength": len(out)}])
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(out)))
        f.write(struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(out), b"BIN\0") + out)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials = {}
    for name, rgb in COLORS.items():
        m = bpy.data.materials.new(name)
        m.diffuse_color = (*rgb, 1)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = (*rgb, 1)
        bsdf.inputs["Roughness"].default_value = 0.9
        m.use_backface_culling = name not in ("canvas", "shade")
        materials[name] = m

    body().build(materials)
    for name, x, y, r, n in (("wheel_rl", 1.25, 1.02, 0.72, 14), ("wheel_rr", 1.25, -1.02, 0.72, 14),
                             ("wheel_fl", -1.25, 1.02, 0.55, 12), ("wheel_fr", -1.25, -1.02, 0.55, 12)):
        part = wheel(name, r, n)
        if y > 0:  # built facing -Y; mirror the +Y pair so every hub cap faces outboard
            part.verts = [Vector((v.x, -v.y, v.z)) for v in part.verts]
            part.faces = [f[::-1] for f in part.faces]
            part.uvs = [u[::-1] for u in part.uvs]
        part.verts = [v + Vector((x, y, r)) for v in part.verts]
        part.build(materials, origin=(x, y, r))

    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects for p in o.data.polygons)
    bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=True, export_apply=True,
                              export_animations=False, export_materials="EXPORT")
    assert tris <= 15000, f"wagon is {tris} triangles; the budget is 15000"
    slim(OUT)
    assert os.path.getsize(OUT) <= 300 * 1024, f"wagon is {os.path.getsize(OUT)} bytes; the budget is 300 KB"
    print(f"WAGON_OK tris={tris} bytes={os.path.getsize(OUT)} out={OUT}")


main()
