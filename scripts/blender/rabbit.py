# The hunted jackrabbit, built entirely in code (see sculpt.py).
#
#   blender --background --python scripts/blender/rabbit.py -- public/assets/models/rabbit.glb
#
# Contract with public/three/game-animals.mjs:
#   - Blender X = forward (nose at +X), Y = left, Z = up, soles at 0.
#   - `body` holds `head`, `leg_fl/fr` and the folded haunches `leg_hl/hr`. No
#     shins and no neck: it is small, it hops, and it sits up between hops.
#   - One material, `hide`; all colour is per vertex. No animation, no textures.
#
# Half as big again as a real one, or a phone would show a speck. It is modelled
# at 1.0 below and shrunk as a whole at the end.

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sculpt import *  # noqa: E402,F403

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "rabbit.glb"

FUR = srgb(184, 146, 102)
BACK = srgb(126, 94, 66)
CREAM = srgb(240, 226, 200)
WHITE = srgb(252, 249, 242)
EAR_IN = srgb(228, 172, 146)
EAR_TIP = srgb(44, 34, 30)
NOSE = srgb(150, 92, 84)
EYE = srgb(20, 13, 10)


def fur(p, n):
    base = mix(FUR, BACK, step(0.35, 0.50, p[:, 2] + 0.03 * noise(p, 16, 3)))
    base = mix(base, BACK, step(0.2, 0.9, noise(p, 14, 5)) * 0.3)
    return mix(CREAM, base, step(0.11, 0.18, p[:, 2] + 0.02 * noise(p, 18, 7)))


def face(p, n):
    base = mix(FUR, BACK, step(0.2, 0.8, n[:, 2]) * 0.6)
    base = mix(base, CREAM, step(0.40, 0.36, p[:, 2] + 0.12 * (p[:, 0] - 0.40)))
    ring = np.linalg.norm((p * V(1, 0, 1) - V(0.388, 0, 0.462)) / V(0.050, 1, 0.044), axis=1)
    base = mix(CREAM, base, step(0.8, 1.1, ring))
    return mix(base, NOSE, step(0.492, 0.504, p[:, 0]) * step(0.395, 0.41, p[:, 2]))


def limb(p, n):
    return mix(CREAM, FUR, step(0.03, 0.09, p[:, 2]))


def haunch(p, n):
    base = mix(FUR, BACK, step(0.28, 0.42, p[:, 2]) * 0.8)
    return mix(CREAM, base, step(0.03, 0.09, p[:, 2]))


def trunk():
    f = union(
        0.05,
        ellipsoid((-0.12, 0, 0.27), (0.235, 0.150, 0.195)),  # round behind
        ellipsoid((0.13, 0, 0.26), (0.185, 0.115, 0.145), rot("y", -14)),  # chest
        cone((0.18, 0, 0.32), (0.30, 0, 0.42), 0.095, 0.070),  # neck
    )
    scut = ellipsoid((-0.375, 0, 0.29), (0.070, 0.066, 0.078))
    white = lambda p, n: mix(WHITE, EAR_TIP, step(0.34, 0.37, p[:, 2]) * 0.6)
    return [mesh_sdf(f, (-0.44, -0.24, 0.02), (0.46, 0.24, 0.56), 0.020, 700, fur), mesh_sdf(scut, (-0.48, -0.10, 0.18), (-0.28, 0.10, 0.40), 0.018, 90, white)]


def head():
    f = union(0.03, ellipsoid((0.350, 0, 0.455), (0.105, 0.080, 0.085)), ellipsoid((0.440, 0, 0.415), (0.066, 0.055, 0.050)))
    parts = [mesh_sdf(f, (0.20, -0.12, 0.32), (0.56, 0.12, 0.58), 0.014, 380, face)]
    ear = lambda p, n: mix(mix(BACK, EAR_IN, step(0.1, 0.6, n[:, 0])), EAR_TIP, step(0.80, 0.84, p[:, 2]))
    for s in (-1, 1):
        parts.append(sweep([(0.315, s * 0.035, 0.515), (0.285, s * 0.060, 0.62), (0.250, s * 0.085, 0.75), (0.225, s * 0.095, 0.885)], [0.034, 0.060, 0.056, 0.006], ear, seg=7, flat=0.62, sub=3))
        eye = ellipsoid((0.388, s * 0.073, 0.462), (0.026, 0.014, 0.024))
        parts.append(mesh_sdf(eye, (0.345, s * 0.073 - 0.03, 0.42), (0.431, s * 0.073 + 0.03, 0.504), 0.010, 44, EYE, occ=lambda p: np.ones(len(p))))
    return parts


def front_leg(y):
    f = union(0.03, cone((0.20, y, 0.24), (0.235, y, 0.05), 0.050, 0.030), ellipsoid((0.260, y, 0.028), (0.055, 0.030, 0.028)))
    return (0.20, y, 0.24), [mesh_sdf(f, (0.10, y - 0.08, 0.0), (0.36, y + 0.08, 0.34), 0.014, 150, limb)]


def hind_leg(y):
    f = union(0.03, ellipsoid((-0.13, y, 0.185), (0.150, 0.066, 0.150), rot("y", 20)), ellipsoid((-0.045, y * 1.05, 0.032), (0.150, 0.040, 0.032)))
    return (-0.20, y, 0.22), [mesh_sdf(f, (-0.34, y - 0.10, 0.0), (0.14, y + 0.10, 0.38), 0.018, 260, haunch)]


start()
hide = material("hide")
body = build("body", trunk(), hide, (0, 0, 0))
build("head", head(), hide, (0.27, 0, 0.40), body)
for tag, make, y in (("fl", front_leg, 0.055), ("fr", front_leg, -0.055), ("hl", hind_leg, 0.120), ("hr", hind_leg, -0.120)):
    top, up = make(y)
    build("leg_" + tag, up, hide, top, body)
body["ob"].scale = (0.86, 0.86, 0.86)
export(OUT, budget=6000)
