# Draft ox for the 3D layer: a red-and-white working steer, plus the yoke and
# the wagon pole, built entirely in code (see sculpt.py).
#
#   blender --background --python scripts/blender/ox.py -- public/assets/models/ox.glb
#
# Contract with public/three/models.mjs createOxTeam().adoptModel():
#   - Blender X = forward (head at +X), Y = the ox's left, Z = up, hooves at 0.
#     (glTF export turns Z-up into Y-up; Blender Y becomes glTF -Z.)
#   - `body` (trunk, bow, neck stub) holds `head`, `tail` and the four legs
#     `leg_fl/fr/hl/hr`; each leg holds `shin_*`. Every origin is on its joint.
#     The legs stand straight at rest, soles at z=0: the game measures the limbs
#     from this pose and bends them itself.
#   - `yoke`: the beam, long axis Y, origin at its middle. Where the node stands
#     in the file is where the beam rests on this ox's neck. The iron ring hangs
#     from its underside, lowest point of the mesh.
#   - `pole`: long axis +X (toward the team), origin at the wagon end.
#   - One material, `hide`; all colour is per vertex. No animation, no textures.

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sculpt import *  # noqa: E402,F403

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "ox.glb"

RED = srgb(150, 86, 54)
RED_DARK = srgb(106, 58, 36)
CREAM = srgb(240, 224, 196)
CREAM_DARK = srgb(206, 180, 146)
PINK = srgb(214, 150, 128)
HOOF = srgb(74, 56, 42)
HORN = srgb(226, 208, 172)
HORN_TIP = srgb(74, 58, 44)
EYE = srgb(26, 17, 12)
WOOD = srgb(150, 98, 52)
WOOD_DARK = srgb(104, 64, 34)
IRON = srgb(60, 54, 50)

# Red patches: (centre, radii). Everything else is cream. The two flanks differ,
# and the game mirrors the second ox, so the pair never matches.
PATCHES = [
    ((0.52, 0.0, 1.18), (0.36, 0.60, 0.42)),  # shoulders and neck
    ((0.50, 0.25, 0.86), (0.24, 0.30, 0.28)),
    ((0.52, -0.25, 0.80), (0.22, 0.30, 0.34)),
    ((-0.30, 0.10, 1.24), (0.24, 0.34, 0.24)),  # saddle
    ((-0.22, 0.34, 0.96), (0.20, 0.20, 0.20)),
    ((-0.66, 0.0, 1.10), (0.28, 0.50, 0.34)),  # haunches
    ((-0.62, -0.25, 0.84), (0.24, 0.24, 0.26)),
    ((-0.10, -0.36, 1.02), (0.13, 0.16, 0.15)),
]


def coat(p, n):
    d = np.min([np.linalg.norm((p - V(*c)) / V(*r), axis=1) for c, r in PATCHES], axis=0)
    d = d + 0.17 * noise(p, 7, 3) + 0.09 * noise(p, 17, 5)
    red = mix(RED, RED_DARK, step(-0.2, 0.9, noise(p, 5, 9)) * 0.55)
    cream = mix(CREAM, CREAM_DARK, step(-0.1, 0.9, noise(p, 6, 11)) * 0.6)
    cream = mix(cream, CREAM_DARK, step(0.75, 0.52, p[:, 2]) * 0.6)  # dusty belly
    return mix(red, cream, step(0.95, 1.05, d))


def face(p, n):
    base = mix(CREAM, CREAM_DARK, step(0.0, 0.9, noise(p, 9, 21)) * 0.5)
    # Red neck behind the ears, and a red cheek patch round each eye.
    neck = p[:, 0] + 0.35 * (p[:, 2] - 1.2) + 0.05 * noise(p, 11, 4)
    base = mix(mix(RED, RED_DARK, step(0, 0.9, noise(p, 6, 9)) * 0.5), base, step(1.08, 1.13, neck))
    eye = np.linalg.norm((p * V(1, 0, 1) - V(1.31, 0, 1.285)) / V(0.095, 1, 0.08), axis=1) + 0.25 * noise(p, 22, 8)
    base = mix(RED, base, step(0.8, 1.15, eye))
    nose = p[:, 0] - 0.55 * (p[:, 2] - 1.0)
    return mix(base, PINK, step(1.55, 1.60, nose))


def leg_color(p, n):
    base = coat(p, n)
    dusty = mix(CREAM, CREAM_DARK, step(0.45, 0.10, p[:, 2]) * 0.8)
    return mix(dusty, base, step(0.50, 0.62, p[:, 2] + 0.06 * noise(p, 14, 6)))


def hoof(x, y):
    """Cloven hoof: two dark claws, sloped at the toe, flat sole at z=0."""
    parts = []
    for s in (-1, 1):
        def ring(t, r, z, s=s):
            k = z / 0.095
            cx = math.cos(t) * (0.095 - 0.022 * k) + (0.022 if math.cos(t) > 0 else 0) * (1 - k) + 0.012 - 0.012 * k
            cy = math.sin(t) * (0.045 - 0.006 * k) + s * 0.041
            return (x + cx * r, y + cy * r + (1 - r) * s * 0.037, z)
        parts.append(lathe([(0.02, 0.0), (1.0, 0.0), (1.0, 0.03), (1.0, 0.095), (0.02, 0.10)], HOOF, seg=9, shape=ring))
    return parts


def front_leg(y):
    top, knee, foot = (0.50, y, 0.96), (0.525, y, 0.455), (0.505, y, 0.0)
    upper = union(0.06, cone((0.47, y * 0.98, 1.00), (0.50, y, 0.74), 0.175, 0.125, (1, 1.40, 1)),
                  cone((0.50, y, 0.76), knee, 0.118, 0.078, (1, 1.1, 1)))
    lower = union(0.04, cone(knee, (0.52, y, 0.40), 0.077, 0.070), cone((0.52, y, 0.42), (0.512, y, 0.17), 0.062, 0.053),
                  ellipsoid((0.505, y, 0.135), (0.070, 0.066, 0.056)), cone((0.505, y, 0.13), (0.515, y, 0.08), 0.060, 0.066))
    up = mesh_sdf(upper, (0.20, y - 0.20, 0.33), (0.75, y + 0.20, 1.25), 0.022, 480, leg_color)
    lo = mesh_sdf(lower, (0.36, y - 0.12, 0.0), (0.66, y + 0.12, 0.58), 0.016, 360, leg_color)
    return top, knee, [up], [lo] + hoof(foot[0], y)


def hind_leg(y):
    top, hock, foot = (-0.46, y, 0.94), (-0.655, y, 0.49), (-0.61, y, 0.0)
    upper = union(0.08, ellipsoid((-0.50, y, 0.96), (0.235, 0.105, 0.27), rot("y", 14)),
                  cone((-0.47, y, 0.80), (-0.60, y, 0.60), 0.150, 0.088, (1, 1.3, 1)),
                  cone((-0.60, y, 0.60), hock, 0.084, 0.070))
    lower = union(0.035, cone(hock, (-0.65, y, 0.44), 0.069, 0.067), cone((-0.65, y, 0.46), (-0.622, y, 0.17), 0.065, 0.054),
                  ellipsoid((-0.618, y, 0.135), (0.070, 0.066, 0.056)), cone((-0.618, y, 0.13), (-0.602, y, 0.08), 0.060, 0.066))
    up = mesh_sdf(upper, (-0.88, y - 0.20, 0.36), (-0.18, y + 0.20, 1.30), 0.022, 520, leg_color)
    lo = mesh_sdf(lower, (-0.80, y - 0.12, 0.0), (-0.45, y + 0.12, 0.62), 0.016, 360, leg_color)
    return top, hock, [up], [lo] + hoof(foot[0], y)


def trunk():
    both = lambda f: (f, mirror_y(f))
    f = union(
        0.12,
        ellipsoid((-0.02, 0, 0.96), (0.74, 0.345, 0.335)),  # barrel
        ellipsoid((-0.05, 0, 0.82), (0.52, 0.27, 0.23)),  # belly
        ellipsoid((-0.56, 0, 1.08), (0.275, 0.29, 0.30)),  # pelvis
        ellipsoid((0.46, 0, 1.06), (0.29, 0.31, 0.36)),  # shoulders
        ellipsoid((0.64, 0, 0.84), (0.21, 0.17, 0.23)),  # brisket
        cone((-0.62, 0, 1.27), (0.40, 0, 1.30), 0.085, 0.10),  # topline
        ellipsoid((0.45, 0, 1.36), (0.25, 0.10, 0.10)),  # withers
        cone((0.55, 0, 1.13), (0.86, 0, 1.17), 0.25, 0.20, (1, 1.2, 1)),  # neck stub
        *both(ellipsoid((-0.42, 0.21, 1.27), (0.09, 0.06, 0.07))),  # hip bones
        *both(ellipsoid((0.47, 0.22, 1.02), (0.17, 0.10, 0.26), rot("y", -18))),  # shoulder blade
    )
    skin = mesh_sdf(f, (-0.95, -0.46, 0.45), (1.20, 0.46, 1.58), 0.030, 2900, coat)
    # Bow: the bent hickory hoop round the neck, a plate and pin under the beam.
    R = rot("y", -12)
    hoop = []
    for k in range(25):
        t = 2 * math.pi * k / 24
        hoop.append(tuple(V(0.875, 0, 1.165) + R @ V(0, 0.232 * math.sin(t), -0.305 * math.cos(t))))
    bow = sweep(hoop, [0.036] * 25, lambda p, n: mix(WOOD, WOOD_DARK, step(-0.3, 0.8, noise(p, 12, 2))), seg=7, flat=0.75, sub=1)
    return [skin, bow]


def head():
    f_half = lambda p: p * V(1, 0, 1) + np.abs(p) * V(0, 1, 0)

    core = union(
        0.07,
        cone((0.70, 0, 1.14), (1.10, 0, 1.22), 0.235, 0.175, (1, 1.25, 1)),  # neck
        cone((0.84, 0, 0.93), (1.12, 0, 1.06), 0.11, 0.09, (1, 1.8, 1)),  # throat, dewlap
        ellipsoid((1.215, 0, 1.270), (0.165, 0.158, 0.160)),  # skull
        cone((1.25, 0, 1.235), (1.515, 0, 1.045), 0.135, 0.102, (1, 1, 1)),  # face
        cone((1.16, 0, 1.11), (1.47, 0, 0.955), 0.100, 0.064),  # jaw
    )
    detail = union(
        0.035,
        core,
        ellipsoid((1.565, 0, 1.010), (0.072, 0.114, 0.082)),  # muzzle pad
        ellipsoid((1.135, 0, 1.385), (0.075, 0.105, 0.055)),  # poll
        lambda p: ellipsoid((1.290, 0.128, 1.318), (0.056, 0.030, 0.032))(f_half(p)),  # brow
        lambda p: ellipsoid((1.17, 0.100, 1.16), (0.11, 0.055, 0.095))(f_half(p)),  # cheek
    )
    skin = mesh_sdf(detail, (0.36, -0.30, 0.74), (1.72, 0.30, 1.52), 0.020, 2100, face)
    parts = [skin]
    for s in (-1, 1):
        parts.append(sweep([(1.135, s * 0.07, 1.385), (1.135, s * 0.19, 1.405), (1.15, s * 0.295, 1.445), (1.20, s * 0.345, 1.555), (1.265, s * 0.330, 1.675), (1.30, s * 0.300, 1.735)],
                           [0.060, 0.057, 0.050, 0.038, 0.022, 0.004],
                           lambda p, n: mix(HORN, HORN_TIP, step(1.56, 1.71, p[:, 2])), seg=8, sub=3))
        ear = sweep([(1.12, s * 0.12, 1.29), (1.10, s * 0.20, 1.285), (1.085, s * 0.28, 1.245), (1.08, s * 0.345, 1.185)], [0.032, 0.066, 0.062, 0.006],
                    lambda p, n: mix(RED, PINK, step(0.3, 0.8, n[:, 0]) * 0.6), seg=8, flat=0.38, sub=2)
        parts.append(ear)
        eye = ellipsoid((1.325, s * 0.132, 1.272), (0.032, 0.020, 0.028))
        parts.append(mesh_sdf(eye, (1.26, s * 0.132 - 0.05, 1.21), (1.39, s * 0.132 + 0.05, 1.33), 0.012, 60, EYE, occ=lambda p: np.ones(len(p))))
        nostril = ellipsoid((1.628, s * 0.055, 1.030), (0.016, 0.022, 0.016))
        parts.append(mesh_sdf(nostril, (1.585, s * 0.055 - 0.04, 0.98), (1.675, s * 0.055 + 0.04, 1.08), 0.010, 40, RED_DARK * 0.5, occ=lambda p: np.ones(len(p))))
    return parts


def tail():
    rope = sweep([(-0.76, 0, 1.30), (-0.835, 0, 1.24), (-0.875, 0, 1.08), (-0.885, 0, 0.88), (-0.885, 0, 0.74)], [0.045, 0.034, 0.026, 0.020, 0.018],
                 lambda p, n: mix(RED_DARK, RED, step(0.7, 1.2, p[:, 2])), seg=7, sub=3)
    tuft = sweep([(-0.885, 0, 0.78), (-0.888, 0, 0.70), (-0.888, 0, 0.60), (-0.88, 0, 0.45)], [0.020, 0.060, 0.055, 0.004], RED_DARK, seg=7, sub=2)
    return [rope, tuft]


def grain(p, n):
    return mix(WOOD, WOOD_DARK, step(-0.4, 0.8, noise(p * V(6, 1.2, 6), 5, 3)))


def yoke():
    """Origin at the middle of the beam; the necks are at y = +-0.62."""
    H = 0.095

    def beam(t, r, y):
        dip = 0.045 * math.exp(-((abs(y) - 0.62) / 0.16) ** 2)  # carved seats over the necks
        c, s = math.cos(t), math.sin(t)
        sq = 1 / max(abs(c), abs(s)) ** 0.75
        return (c * r * 0.075 * sq, y, s * r * (H - dip * 0.5) * sq + dip * 0.5)

    prof = [(0.02, -0.97), (0.8, -0.97), (0.9, -0.93), (0.9, -0.78), (1.05, -0.62), (0.95, -0.46), (0.95, -0.25), (1.2, -0.10), (1.2, 0.10), (0.95, 0.25), (0.95, 0.46), (1.05, 0.62), (0.9, 0.78), (0.9, 0.93), (0.8, 0.97), (0.02, 0.97)]
    b = lathe(prof, grain, seg=8, shape=beam)
    parts = [Part(b.verts, [q[::-1] for q in b.faces], -b.normals, b.colors)]  # spun about Y, so inside out
    for s in (-1, 1):  # bow ends and their keys, above the beam
        for d in (-0.2, 0.2):
            parts.append(sweep([(0, s * 0.62 + d, -0.12), (0, s * 0.62 + d, 0.17)], [0.030, 0.030], WOOD, seg=6, sub=1))
        parts.append(box((0, s * 0.62, 0.135), (0.03, 0.52, 0.026), WOOD_DARK))
    parts.append(sweep([(0, 0, -0.08), (0, 0, -0.17)], [0.028, 0.028], IRON, seg=6, sub=1))  # staple
    ring = [(0.0, 0.075 * math.sin(math.pi * k / 7), -0.235 - 0.075 * math.cos(math.pi * k / 7)) for k in range(15)]
    parts.append(sweep(ring, [0.016] * 15, IRON, seg=5, sub=1))
    return parts


def pole():
    """Origin on the wagon hitch, running +X to the yoke ring."""
    return [sweep([(0, 0, 0), (1.1, 0, 0), (2.12, 0, 0)], [0.058, 0.052, 0.040], lambda p, n: grain(p[:, [1, 0, 2]], n), seg=8, sub=1),
            sweep([(1.86, 0, 0), (1.92, 0, 0)], [0.054, 0.054], IRON, seg=8, sub=1)]


start()
hide = material("hide")
body = build("body", trunk(), hide, (0, 0, 0))
build("head", head(), hide, (0.72, 0, 1.18), body)
build("tail", tail(), hide, (-0.76, 0, 1.28), body)
for tag, make, y in (("fl", front_leg, 0.165), ("fr", front_leg, -0.165), ("hl", hind_leg, 0.175), ("hr", hind_leg, -0.175)):
    top, joint, up, lo = make(y)
    leg = build("leg_" + tag, up, hide, top, body)
    build("shin_" + tag, lo, hide, joint, leg)
build("yoke", yoke(), hide)["ob"].location = (0.815, 0, 1.455)  # where the beam rests on this neck
build("pole", pole(), hide)
export(OUT)
