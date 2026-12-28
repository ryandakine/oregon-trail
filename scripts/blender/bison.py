# The hunted buffalo, built entirely in code (see sculpt.py).
#
#   blender --background --python scripts/blender/bison.py -- public/assets/models/bison.glb
#
# Contract with public/three/game-animals.mjs: the same as deer.py, without
# `antlers`. The neck is short and mostly mane: head, beard and horns ride on it.
#
# What reads at 90 pixels: the hump far higher than the rump, the head carried
# below it, a near-black shaggy front end on a lighter brown rear, pale horns.

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sculpt import *  # noqa: E402,F403

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "bison.glb"

HIDE = srgb(134, 86, 50)
HIDE_LIGHT = srgb(172, 118, 70)
CAPE = srgb(104, 66, 40)
MANE = srgb(64, 41, 29)
DARK = srgb(44, 30, 23)
MUZZLE = srgb(92, 74, 64)
NOSE = srgb(22, 17, 16)
HOOF = srgb(40, 33, 29)
HORN = srgb(206, 190, 156)
HORN_TIP = srgb(52, 44, 40)
EYE = srgb(14, 10, 9)


def hide_color(p, n):
    """Light and smooth behind, a shaggy cape in front, mane at the shoulder."""
    rough = noise(p, 5, 3) + 0.4 * noise(p, 13, 9)
    base = mix(HIDE, HIDE_LIGHT, step(0.2, 0.9, n[:, 2]) * 0.6)
    base = mix(base, HIDE_LIGHT, step(0.2, 0.9, noise(p, 6, 5)) * 0.3)
    front = p[:, 0] + 0.09 * rough
    base = mix(base, CAPE, step(0.02, 0.20, front))
    base = mix(base, CAPE * 1.25, step(0.02, 0.2, front) * step(0.3, 0.9, n[:, 2]) * 0.8)
    low = step(1.05, 0.72, p[:, 2] + 0.10 * rough)
    base = mix(base, MANE, step(0.30, 0.62, front + 0.22 * low[:, 0]))
    return base


def mane_color(p, n):
    rough = noise(p, 9, 3) + 0.4 * noise(p, 21, 9)
    base = mix(MANE, CAPE, step(0.3, 1.0, n[:, 2] + 0.2 * rough) * 0.8)
    return mix(base, DARK, step(0.95, 0.70, p[:, 2] + 0.05 * rough))


def face(p, n):
    rough = noise(p, 14, 4)
    base = mix(DARK, MANE, step(0.0, 0.8, n[:, 2] + 0.3 * rough))
    base = mix(base, CAPE * 1.1, step(0.4, 0.9, noise(p, 10, 6)) * 0.35)
    ring = np.linalg.norm((p * V(1, 0, 1) - V(1.335, 0, 0.945)) / V(0.075, 1, 0.070), axis=1)
    base = mix(HIDE_LIGHT, base, step(0.7, 1.15, ring) * 0.75 + 0.25)
    base = mix(base, MUZZLE, step(0.74, 0.64, p[:, 2] + 0.02 * rough))
    return mix(base, NOSE, step(1.47, 1.505, p[:, 0]) * step(0.70, 0.66, p[:, 2]))


def leg_color(p, n):
    return mix(HIDE * 0.9, MANE, step(0.75, 0.45, p[:, 2] + 0.05 * noise(p, 11, 2)))


def front_leg_color(p, n):
    return mix(MANE, DARK, step(0.6, 0.2, p[:, 2]))


def hoof(x, y, w=0.105):
    def ring(t, r, z):
        k = z / 0.11
        return (x + (math.cos(t) * (w - 0.020 * k) + 0.014 * (1 - k)) * r, y + math.sin(t) * (w * 0.82 - 0.014 * k) * r, z)
    return lathe([(0.02, 0.0), (1.0, 0.0), (1.0, 0.11), (0.02, 0.12)], HOOF, seg=9, shape=ring)


def front_leg(y):
    top, knee, foot = (0.56, y, 0.92), (0.56, y, 0.46), (0.56, y, 0.0)
    # Long hair hangs to the knee like breeches.
    upper = union(0.06, cone((0.54, y * 0.95, 1.00), (0.56, y, 0.66), 0.185, 0.140, (1.1, 1, 1)), cone((0.56, y, 0.68), (0.555, y, 0.48), 0.138, 0.090))
    lower = union(0.03, cone(knee, (0.555, y, 0.36), 0.080, 0.064), cone((0.555, y, 0.38), (0.56, y, 0.09), 0.064, 0.062))
    up = mesh_sdf(upper, (0.28, y - 0.24, 0.36), (0.84, y + 0.24, 1.24), 0.032, 250, front_leg_color)
    lo = mesh_sdf(lower, (0.42, y - 0.13, 0.0), (0.70, y + 0.13, 0.60), 0.020, 140, front_leg_color)
    return top, knee, [up], [lo, hoof(foot[0], y)]


def hind_leg(y):
    top, hock, foot = (-0.78, y, 0.96), (-0.95, y, 0.48), (-0.88, y, 0.0)
    upper = union(0.07, ellipsoid((-0.78, y * 0.95, 0.95), (0.27, 0.135, 0.29), rot("y", 14)), cone((-0.78, y, 0.80), (-0.90, y, 0.58), 0.150, 0.094),
                  cone((-0.90, y, 0.60), hock, 0.090, 0.076))
    lower = union(0.03, cone(hock, (-0.93, y, 0.38), 0.078, 0.064), cone((-0.93, y, 0.40), (-0.885, y, 0.09), 0.062, 0.060))
    up = mesh_sdf(upper, (-1.18, y - 0.24, 0.36), (-0.42, y + 0.24, 1.32), 0.032, 270, leg_color)
    lo = mesh_sdf(lower, (-1.08, y - 0.13, 0.0), (-0.74, y + 0.13, 0.62), 0.020, 140, leg_color)
    return top, hock, [up], [lo, hoof(foot[0], y, 0.098)]


def trunk():
    f = union(
        0.14,
        ellipsoid((-0.25, 0, 1.08), (0.86, 0.36, 0.40)),  # barrel
        ellipsoid((-0.80, 0, 1.12), (0.40, 0.30, 0.34)),  # rump
        ellipsoid((0.42, 0, 1.12), (0.56, 0.42, 0.56)),  # shoulder and chest
        ellipsoid((0.38, 0, 1.50), (0.46, 0.23, 0.42), rot("y", 12)),  # hump
        cone((-0.70, 0, 1.28), (0.16, 0, 1.60), 0.14, 0.20),  # the long slope of the back
        ellipsoid((0.62, 0, 0.72), (0.34, 0.24, 0.24)),  # brisket
    )

    def shag(p):
        front = np.clip((p[:, 0] - 0.05) / 0.4, 0, 1)
        return f(p) - 0.026 * front * noise(p, 13, 4)

    return [mesh_sdf(shag, (-1.40, -0.62, 0.36), (1.18, 0.62, 2.12), 0.046, 1700, hide_color)]


def neck():
    f = union(
        0.10,
        ellipsoid((0.86, 0, 1.12), (0.34, 0.32, 0.40), rot("y", 30)),  # mane
        ellipsoid((1.02, 0, 0.80), (0.20, 0.16, 0.26)),  # throat hair
    )

    def shag(p):
        return f(p) - 0.034 * noise(p, 13, 7)

    return [mesh_sdf(shag, (0.36, -0.46, 0.44), (1.36, 0.46, 1.66), 0.040, 620, mane_color)]


def head():
    f = union(
        0.08,
        ellipsoid((1.17, 0, 1.06), (0.225, 0.225, 0.24)),  # poll and forehead
        cone((1.23, 0, 0.98), (1.40, 0, 0.67), 0.180, 0.135, (1, 1.05, 1)),  # face, hung nearly straight down
        ellipsoid((1.415, 0, 0.62), (0.105, 0.125, 0.095)),  # muzzle
        ellipsoid((1.13, 0, 1.24), (0.19, 0.18, 0.14)),  # the woolly top
    )

    def shag(p):
        wool = np.clip((p[:, 2] - 0.82) / 0.2, 0, 1)
        return f(p) - 0.022 * wool * noise(p, 17, 5)

    parts = [mesh_sdf(shag, (0.84, -0.36, 0.42), (1.62, 0.36, 1.52), 0.028, 760, face)]
    beard = union(0.05, cone((1.16, 0, 0.80), (1.20, 0, 0.54), 0.125, 0.085, (1.2, 0.8, 1)), cone((1.20, 0, 0.56), (1.18, 0, 0.33), 0.080, 0.014))
    parts.append(mesh_sdf(lambda p: beard(p) - 0.012 * noise(p, 18, 8), (0.96, -0.18, 0.26), (1.42, 0.18, 0.98), 0.028, 150, DARK))
    for s in (-1, 1):
        parts.append(sweep([(1.15, s * 0.18, 1.19), (1.16, s * 0.33, 1.19), (1.18, s * 0.43, 1.29), (1.16, s * 0.42, 1.44), (1.13, s * 0.355, 1.53)], [0.080, 0.074, 0.060, 0.038, 0.005],
                           lambda p, n: mix(HORN, HORN_TIP, step(1.38, 1.50, p[:, 2])), seg=8, sub=2))
        parts.append(sweep([(1.06, s * 0.19, 1.08), (1.02, s * 0.29, 1.07), (0.99, s * 0.37, 1.02)], [0.032, 0.056, 0.008], CAPE, seg=6, flat=0.4, sub=2))
        eye = ellipsoid((1.335, s * 0.168, 0.945), (0.034, 0.018, 0.034))
        parts.append(mesh_sdf(eye, (1.28, s * 0.168 - 0.035, 0.89), (1.39, s * 0.168 + 0.035, 1.0), 0.012, 44, EYE, occ=lambda p: np.ones(len(p))))
    return parts


def tail():
    cord = sweep([(-1.13, 0, 1.22), (-1.21, 0, 1.16), (-1.25, 0, 0.98), (-1.25, 0, 0.80)], [0.038, 0.028, 0.022, 0.020], HIDE * 0.8, seg=6, sub=2)
    tuft = sweep([(-1.25, 0, 0.83), (-1.255, 0, 0.74), (-1.25, 0, 0.62), (-1.245, 0, 0.52)], [0.020, 0.050, 0.044, 0.006], DARK, seg=7, sub=2)
    return [cord, tuft]


start()
hide = material("hide")
body = build("body", trunk(), hide, (0, 0, 0))
n = build("neck", neck(), hide, (0.72, 0, 1.18), body)
build("head", head(), hide, (1.04, 0, 1.08), n)
build("tail", tail(), hide, (-1.13, 0, 1.22), body)
for tag, make, y in (("fl", front_leg, 0.21), ("fr", front_leg, -0.21), ("hl", hind_leg, 0.20), ("hr", hind_leg, -0.20)):
    top, joint, up, lo = make(y)
    leg = build("leg_" + tag, up, hide, top, body)
    build("shin_" + tag, lo, hide, joint, leg)
export(OUT, budget=6000)
