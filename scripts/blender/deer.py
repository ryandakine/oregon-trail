# The hunted deer: one mesh set for buck and doe (the game hides `antlers`),
# built entirely in code (see sculpt.py).
#
#   blender --background --python scripts/blender/deer.py -- public/assets/models/deer.glb
#
# Contract with public/three/game-animals.mjs:
#   - Blender X = forward (nose at +X), Y = left, Z = up, soles at 0.
#   - `body` holds `neck` (which holds `head`, which holds `antlers`), `tail` and
#     the legs `leg_fl/fr/hl/hr`; each leg holds its `shin_*`. Every origin is on
#     its joint, the legs stand straight at rest: the game bends them itself.
#   - One material, `hide`; all colour is per vertex. No animation, no textures.
#
# It is seen 50 to 100 pixels long on a phone, so what tells a deer from anything
# else at that size is drawn big: ears, white rump and tail, throat patch, a dark
# back over a pale belly, and antlers thicker than life.

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sculpt import *  # noqa: E402,F403

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "deer.glb"

COAT = srgb(178, 116, 64)
BACK = srgb(126, 76, 42)
CREAM = srgb(238, 218, 184)
WHITE = srgb(250, 246, 236)
MUZZLE = srgb(92, 62, 44)
NOSE = srgb(30, 22, 18)
HOOF = srgb(48, 36, 28)
HORN = srgb(214, 186, 138)
HORN_BASE = srgb(142, 106, 68)
EYE = srgb(20, 13, 10)
PINK = srgb(206, 154, 124)


def coat(p, n):
    base = mix(COAT, BACK, step(0.92, 1.08, p[:, 2] + 0.03 * noise(p, 9, 3)))
    base = mix(base, BACK, step(0.1, 0.9, noise(p, 7, 5)) * 0.25)
    belly = step(0.79, 0.70, p[:, 2] + 0.02 * noise(p, 12, 7)) * step(0.32, 0.20, p[:, 0])
    base = mix(base, CREAM, belly)
    # The white patch round the tail.
    rump = np.linalg.norm((p - V(-0.60, 0, 0.90)) / V(0.16, 0.15, 0.20), axis=1)
    return mix(WHITE, base, step(0.85, 1.05, rump + 0.08 * noise(p, 16, 2)))


def neck_color(p, n):
    base = mix(COAT, BACK, step(0.92, 1.12, p[:, 2] - 0.5 * (p[:, 0] - 0.42) + 0.03 * noise(p, 9, 3)) * step(0.55, -0.35, n[:, 0]))
    # Down the front of the throat, just under the jaw.
    throat = step(0.25, 0.65, n[:, 0]) * step(1.12, 1.20, p[:, 2])
    return mix(base, WHITE, throat)


def face(p, n):
    base = mix(COAT, BACK, step(0.3, 0.9, n[:, 2]) * 0.7)
    chin = step(1.355, 1.325, p[:, 2] + 0.42 * (p[:, 0] - 0.74))
    base = mix(base, WHITE, chin * 0.9)
    ring = np.linalg.norm((p * V(1, 0, 1) - V(0.765, 0, 1.415)) / V(0.05, 1, 0.042), axis=1)
    base = mix(CREAM, base, step(0.75, 1.1, ring))
    along = p[:, 0] - 0.35 * (p[:, 2] - 1.32)
    base = mix(base, MUZZLE, step(0.855, 0.885, along) * step(0.2, 0.5, n[:, 2] + 0.5 * np.abs(n[:, 1])))
    return mix(base, NOSE, step(0.925, 0.945, along))


def leg_color(p, n):
    inner = step(0.2, 0.8, -n[:, 1] * np.sign(p[:, 1])) * step(0.86, 0.62, p[:, 2])
    base = mix(COAT, BACK, step(0.50, 0.20, p[:, 2]) * 0.45)
    return mix(base, CREAM, inner * 0.85)


def hoof(x, y):
    def ring(t, r, z):
        k = z / 0.075
        return (x + (math.cos(t) * (0.056 - 0.012 * k) + 0.010 * (1 - k)) * r, y + math.sin(t) * (0.040 - 0.006 * k) * r, z)
    return lathe([(0.02, 0.0), (1.0, 0.0), (1.0, 0.075), (0.02, 0.08)], HOOF, seg=8, shape=ring)


def front_leg(y):
    top, knee, foot = (0.30, y, 0.80), (0.315, y, 0.42), (0.30, y, 0.0)
    upper = union(0.05, cone((0.27, y * 0.92, 0.88), (0.305, y, 0.62), 0.105, 0.062, (1, 1.35, 1)), cone((0.305, y, 0.64), knee, 0.060, 0.044))
    lower = union(0.02, cone(knee, (0.31, y, 0.36), 0.045, 0.037), cone((0.31, y, 0.38), (0.30, y, 0.06), 0.036, 0.032))
    up = mesh_sdf(upper, (0.10, y - 0.14, 0.34), (0.46, y + 0.14, 1.04), 0.017, 210, leg_color)
    lo = mesh_sdf(lower, (0.23, y - 0.08, 0.0), (0.39, y + 0.08, 0.50), 0.012, 150, leg_color)
    return top, knee, [up], [lo, hoof(foot[0], y)]


def hind_leg(y):
    top, hock, foot = (-0.36, y, 0.84), (-0.50, y, 0.44), (-0.45, y, 0.0)
    upper = union(0.05, ellipsoid((-0.37, y * 0.95, 0.82), (0.165, 0.078, 0.20), rot("y", 16)), cone((-0.36, y, 0.70), (-0.46, y, 0.52), 0.092, 0.052, (1, 1.25, 1)),
                  cone((-0.46, y, 0.53), hock, 0.050, 0.044))
    lower = union(0.02, cone(hock, (-0.49, y, 0.37), 0.045, 0.039), cone((-0.49, y, 0.39), (-0.452, y, 0.06), 0.037, 0.032))
    up = mesh_sdf(upper, (-0.62, y - 0.15, 0.36), (-0.12, y + 0.15, 1.08), 0.017, 250, leg_color)
    lo = mesh_sdf(lower, (-0.58, y - 0.08, 0.0), (-0.37, y + 0.08, 0.52), 0.012, 150, leg_color)
    return top, hock, [up], [lo, hoof(foot[0], y)]


def trunk():
    f = union(
        0.09,
        ellipsoid((-0.02, 0, 0.86), (0.48, 0.175, 0.195)),  # barrel
        ellipsoid((0.28, 0, 0.85), (0.22, 0.165, 0.235)),  # chest
        ellipsoid((-0.38, 0, 0.90), (0.225, 0.165, 0.205)),  # rump
        cone((-0.44, 0, 1.01), (0.34, 0, 1.02), 0.065, 0.075),  # back
        cone((0.34, 0, 0.93), (0.45, 0, 1.03), 0.155, 0.122, (1, 1.1, 1)),  # root of the neck
        ellipsoid((0.27, 0.105, 0.86), (0.13, 0.075, 0.19)),  # shoulders
        ellipsoid((0.27, -0.105, 0.86), (0.13, 0.075, 0.19)),
    )
    return [mesh_sdf(f, (-0.70, -0.27, 0.55), (0.72, 0.27, 1.32), 0.024, 1250, coat)]


def neck():
    f = union(0.05, cone((0.44, 0, 1.00), (0.64, 0, 1.33), 0.122, 0.074, (1, 1.15, 1)), ellipsoid((0.65, 0, 1.36), (0.075, 0.062, 0.075)))
    return [mesh_sdf(f, (0.26, -0.18, 0.82), (0.80, 0.18, 1.50), 0.018, 330, neck_color)]


def head():
    f = union(
        0.035,
        ellipsoid((0.715, 0, 1.395), (0.105, 0.070, 0.078)),  # skull
        cone((0.74, 0, 1.380), (0.925, 0, 1.305), 0.060, 0.038),  # face
        cone((0.70, 0, 1.335), (0.86, 0, 1.285), 0.046, 0.026),  # jaw
    )
    parts = [mesh_sdf(f, (0.56, -0.13, 1.20), (1.02, 0.13, 1.52), 0.013, 560, face)]
    for s in (-1, 1):
        parts.append(sweep([(0.665, s * 0.045, 1.44), (0.645, s * 0.11, 1.50), (0.625, s * 0.185, 1.545), (0.610, s * 0.255, 1.570)], [0.030, 0.056, 0.050, 0.006],
                           lambda p, n: mix(BACK, PINK, step(0.25, 0.7, n[:, 0])), seg=7, flat=0.36, sub=2))
        eye = ellipsoid((0.765, s * 0.063, 1.416), (0.022, 0.014, 0.020))
        parts.append(mesh_sdf(eye, (0.725, s * 0.063 - 0.03, 1.380), (0.805, s * 0.063 + 0.03, 1.452), 0.009, 44, EYE, occ=lambda p: np.ones(len(p))))
    return parts


def antlers():
    horn = lambda p, n: mix(HORN_BASE, HORN, step(1.48, 1.66, p[:, 2]))
    parts = []
    for s in (-1, 1):
        parts.append(sweep([(0.685, s * 0.035, 1.455), (0.640, s * 0.085, 1.57), (0.615, s * 0.175, 1.69), (0.660, s * 0.245, 1.80), (0.755, s * 0.250, 1.87), (0.845, s * 0.215, 1.90)],
                           [0.026, 0.025, 0.024, 0.021, 0.016, 0.004], horn, seg=6, sub=2))
        for a, b in (((0.672, 0.055, 1.50), (0.765, 0.075, 1.60)), ((0.618, 0.165, 1.68), (0.640, 0.150, 1.86)), ((0.655, 0.240, 1.795), (0.660, 0.235, 1.99)), ((0.745, 0.250, 1.865), (0.765, 0.235, 2.01))):
            parts.append(sweep([(a[0], s * a[1], a[2]), (b[0], s * b[1], b[2])], [0.019, 0.004], horn, seg=5, sub=1))
    return parts


def tail():
    """Carried down at rest; lifted, its white underside is the last thing you see."""
    return [sweep([(-0.575, 0, 0.99), (-0.635, 0, 0.955), (-0.670, 0, 0.87), (-0.675, 0, 0.76)], [0.030, 0.050, 0.046, 0.006],
                  lambda p, n: mix(WHITE, BACK, step(0.1, 0.5, -n[:, 0]) * 0.55), seg=7, flat=0.6, sub=2)]


start()
hide = material("hide")
body = build("body", trunk(), hide, (0, 0, 0))
n = build("neck", neck(), hide, (0.44, 0, 1.00), body)
h = build("head", head(), hide, (0.66, 0, 1.365), n)
build("antlers", antlers(), hide, (0.68, 0, 1.46), h)
build("tail", tail(), hide, (-0.585, 0, 0.985), body)
for tag, make, y in (("fl", front_leg, 0.098), ("fr", front_leg, -0.098), ("hl", hind_leg, 0.102), ("hr", hind_leg, -0.102)):
    top, joint, up, lo = make(y)
    leg = build("leg_" + tag, up, hide, top, body)
    build("shin_" + tag, lo, hide, joint, leg)
export(OUT, budget=6000)
