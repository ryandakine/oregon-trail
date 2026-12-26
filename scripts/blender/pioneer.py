# The two walkers beside the wagon: a man in hat, vest and boots, a woman in
# bonnet, long dress and apron. Built entirely in code (see sculpt.py).
#
#   blender --background --python scripts/blender/pioneer.py -- man public/assets/models/pioneer-man.glb
#   blender --background --python scripts/blender/pioneer.py -- woman public/assets/models/pioneer-woman.glb
#
# Contract with public/three/models.mjs createPioneer().adoptModel():
#   - Blender Y = forward, X = the walker's right, Z = up, soles at 0.
#     (glTF export turns Z-up into Y-up, so forward becomes glTF -Z.)
#   - `body` (trunk) holds `head`, `arm_l/r`, `thigh_l/r` and, on the woman,
#     `skirt`; each arm holds `forearm_*`, each thigh holds `shin_*`. Every
#     origin is on its joint; the limbs hang straight at rest. The woman's
#     thighs are hidden by the skirt, so those two nodes carry no mesh.
#   - The ankle is 0.12 up. It is not a node (that would be a draw call a foot):
#     the game turns the vertices below that height with the foot.
#   - The skirt's hem is 0.15 up and its folds run round the skirt's own axis: the
#     game pushes them out wherever a leg would come through.
#   - Two materials: `folk`, and on the woman `skirt`, the one open shell, seen
#     from both sides. All colour is per vertex; its alpha is how much ink outline
#     the part gets (0 for eyes and hair, or the lines black out a small face).
#     No animation, no textures.

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sculpt import *  # noqa: E402,F403

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["man", "pioneer-man.glb"]
WHO, OUT = args[0], args[1]

SKIN = srgb(234, 184, 146)
SKIN_DARK = srgb(204, 144, 110)
SHIRT = srgb(236, 222, 192)
VEST = srgb(132, 78, 52)
TROUSERS = srgb(122, 104, 82)
CUFF = srgb(158, 138, 108)
BOOT = srgb(104, 66, 40)
SOLE = srgb(52, 36, 26)
HAT = srgb(138, 92, 52)
HAT_BAND = srgb(74, 46, 30)
BELT = srgb(84, 54, 34)
BRASS = srgb(214, 172, 92)
SCARF = srgb(176, 58, 46)
BEARD = srgb(84, 52, 32)
EYE = srgb(34, 24, 20)
DRESS = srgb(84, 116, 176)
DRESS_DARK = srgb(58, 82, 136)
APRON = srgb(244, 234, 210)
BONNET = srgb(248, 238, 212)
HAIR = srgb(120, 72, 38)

NO_SHADE = lambda p: np.ones(len(p))
sym = lambda p: p * V(0, 1, 1) + np.abs(p) * V(1, 0, 0)


def worn(c, dark=0.72, freq=9, seed=1):
    """Cloth: the flat colour with soft, darker wear."""
    return lambda p, n: mix(c, c * dark, step(0.0, 0.9, noise(p, freq, seed)) * 0.7)


def face(cz, r=1.0, nose=1.0):
    """Head without hair or hat; cz is the height of its middle."""
    f = union(
        0.03,
        ellipsoid((0, -0.004, cz + 0.030), (0.080 * r, 0.098 * r, 0.095 * r)),
        ellipsoid((0, 0.030, cz - 0.045), (0.060 * r, 0.066 * r, 0.074 * r)),  # jaw
        ellipsoid((0, 0.082, cz - 0.098), (0.024, 0.024, 0.020)),  # chin
        cone((0, 0.088, cz + 0.030), (0, 0.088 + 0.024 * nose, cz - 0.008), 0.011 * nose, 0.017 * nose),  # nose
        cone((0, -0.015, cz - 0.19), (0, 0.0, cz - 0.06), 0.052, 0.050),  # neck
        lambda p: ellipsoid((0.034, 0.080, cz + 0.045), (0.028, 0.016, 0.011))(sym(p)),  # brow
    )
    ear = lambda p: ellipsoid((0.080 * r, -0.006, cz - 0.004), (0.012, 0.020, 0.030))(sym(p))
    return union(0.012, f, ear)


def skin_tone(cz):
    def c(p, n):
        cheek = np.linalg.norm((sym(p) - V(0.050, 0.075, cz - 0.030)) / V(0.03, 0.05, 0.03), axis=1)
        base = mix(SKIN, SKIN_DARK, step(0.5, 1.0, -n[:, 2]) * 0.7)
        base = mix(srgb(222, 140, 112), base, step(0.4, 1.2, cheek))
        lips = np.linalg.norm((p - V(0, 0.098, cz - 0.060)) / V(0.026, 0.03, 0.010), axis=1)
        return mix(srgb(176, 88, 74), base, step(0.7, 1.2, lips))
    return c


def eyes(cz):
    return [mesh_sdf(ellipsoid((s * 0.033, 0.0905, cz + 0.022), (0.013, 0.010, 0.014)), (s * 0.033 - 0.03, 0.06, cz - 0.01), (s * 0.033 + 0.03, 0.12, cz + 0.055), 0.007, 40, EYE, occ=NO_SHADE).bare() for s in (-1, 1)]


def fist(x, y, z):
    f = union(0.02, ellipsoid((x, y + 0.004, z), (0.028, 0.040, 0.046)), ellipsoid((x, y + 0.030, z + 0.022), (0.022, 0.018, 0.024)),
              cone((x, y - 0.004, z + 0.10), (x, y, z + 0.03), 0.027, 0.027))
    return mesh_sdf(f, (x - 0.07, y - 0.08, z - 0.08), (x + 0.07, y + 0.10, z + 0.16), 0.010, 210, lambda p, n: mix(SKIN, SKIN_DARK, step(0.2, 1, -n[:, 2])))


def boot(x, y, top, leather=BOOT):
    f = union(
        0.035,
        cone((x, y - 0.005, top), (x, y - 0.010, 0.08), 0.062, 0.050),
        ellipsoid((x, y - 0.018, 0.050), (0.046, 0.062, 0.052)),
        cone((x, y + 0.04, 0.060), (x, y + 0.150, 0.042), 0.046, 0.040),
    )
    upper = mesh_sdf(cut(f, lambda p: 0.022 - p[:, 2]), (x - 0.10, y - 0.12, 0.0), (x + 0.10, y + 0.24, top + 0.10), 0.013, 330, worn(leather, 0.65, 16, 4), occ=NO_SHADE)

    def outline(t, r, z):
        c, s = math.cos(t), math.sin(t)
        w = 0.052 if s > 0 else 0.046
        return (x + c * w * r, y + 0.058 + s * 0.138 * r, z)

    return [upper, lathe([(0.02, 0.0), (1.0, 0.0), (1.0, 0.026), (0.9, 0.030)], SOLE, seg=12, shape=outline)]


def man():
    HIP, KNEE = (0.092, 0.0, 0.92), (0.098, 0.018, 0.505)
    SHOULDER, ELBOW, HAND = (0.215, -0.005, 1.435), (0.236, -0.018, 1.150), (0.238, 0.030, 0.875)
    cz = 1.665
    chest = union(
        0.06,
        ellipsoid((0, 0.0, 1.315), (0.190, 0.122, 0.185)),
        ellipsoid((0, 0.006, 1.110), (0.158, 0.112, 0.170)),
        cone((-0.165, -0.008, 1.430), (0.165, -0.008, 1.430), 0.066, 0.066),
        cone((-0.05, -0.02, 1.475), (0.05, -0.02, 1.475), 0.055, 0.055),
    )
    hips = union(0.05, ellipsoid((0, -0.004, 0.965), (0.165, 0.118, 0.110)), cone((-0.075, -0.01, 0.905), (0.075, -0.01, 0.905), 0.092, 0.092))
    wide = ((-0.36, -0.25, 0.72), (0.36, 0.27, 1.62))

    def vest_cut(p):
        x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
        front = np.where(y > 0, 0.012 + np.maximum(z - 1.20, 0) * 0.42 + np.maximum(1.02 - z, 0) * 0.6 - x, -1)
        arm = 0.115 - np.linalg.norm(np.stack([(x - 0.245) * 0.9, z - 1.375], 1), axis=1)
        neck = np.where(y > 0, 0.085 - x - np.maximum(1.52 - z, 0) * 2, z - 1.49 - x * 0.2)
        return np.max([front, arm, neck, 0.965 - z - 0.02 * (y > 0)], axis=0)

    torso = [
        mesh_sdf(chest, *wide, 0.022, 800, worn(SHIRT, 0.80, 8, 2)),
        mesh_sdf(cut(grow(chest, 0.017), vest_cut), *wide, 0.018, 1500, worn(VEST, 0.68, 8, 7), occ=NO_SHADE),
        mesh_sdf(hips, *wide, 0.022, 420, worn(TROUSERS, 0.75, 9, 3)),
        lathe([(1.0, 0.985), (1.05, 0.990), (1.05, 1.030), (1.0, 1.035)], BELT, seg=18, shape=lambda t, r, z: (0.166 * r * math.cos(t), 0.004 + 0.121 * r * math.sin(t), z)),
        box((0, 0.133, 1.01), (0.055, 0.014, 0.045), BRASS),
        # Scarf: a rolled collar, its knot and two short tails.
        sweep([(0.082 * math.sin(math.pi * k / 6), -0.012 + 0.078 * math.cos(math.pi * k / 6), 1.500 - 0.028 * math.cos(math.pi * k / 6)) for k in range(13)], [0.030] * 13, worn(SCARF, 0.7, 20, 5), seg=7, flat=0.8, sub=1),
        mesh_sdf(ellipsoid((0, 0.098, 1.462), (0.030, 0.026, 0.026)), (-0.06, 0.05, 1.41), (0.06, 0.15, 1.51), 0.014, 60, SCARF, occ=NO_SHADE),
        sweep([(0.0, 0.105, 1.455), (0.025, 0.128, 1.40), (0.040, 0.132, 1.335)], [0.014, 0.034, 0.006], SCARF * 0.85, seg=6, flat=0.4, sub=2),
        sweep([(0.0, 0.105, 1.455), (-0.022, 0.130, 1.41), (-0.034, 0.134, 1.36)], [0.014, 0.030, 0.006], SCARF, seg=6, flat=0.4, sub=2),
    ]

    f = face(cz)
    beard = cut(union(0.03, grow(f, 0.013), ellipsoid((0, 0.074, cz - 0.105), (0.046, 0.044, 0.056))),
                lambda p: np.max([p[:, 2] - (cz - 0.034 + np.maximum(0.062 - p[:, 1], 0) * 0.85), (cz - 0.165) - p[:, 2], -0.022 - p[:, 1],
                                  0.013 - np.linalg.norm((p - V(0, 0.105, cz - 0.060)) * V(0.55, 0.3, 1.3), axis=1)], axis=0))
    hair = cut(grow(f, 0.014), lambda p: np.max([p[:, 1] - np.where(p[:, 2] > cz + 0.05, 0.06, -0.012), (cz - 0.085) - p[:, 2]], axis=0))

    def brim(t, r, z):  # curled at the sides, dipped front and back
        c, s = math.cos(t), math.sin(t)
        rim = max(r - 0.095, 0) / 0.11
        return (c * r * 0.97, -0.004 + s * r * 1.10, z + 0.034 * rim ** 2 * c * c - 0.018 * rim * s * s)

    def crown(t, r, z):
        c, s = math.cos(t), math.sin(t)
        k = max(z - (cz + 0.17), 0) / 0.05  # creased along the top
        return (c * r * 0.90, -0.004 + s * r * 1.08, z - 0.030 * k * (1 - min(abs(c) * r / 0.05, 1)))

    zb = cz + 0.072
    skull = [
        mesh_sdf(f, (-0.13, -0.15, cz - 0.27), (0.13, 0.16, cz + 0.16), 0.0125, 1100, skin_tone(cz)),
        mesh_sdf(beard, (-0.13, -0.05, cz - 0.20), (0.13, 0.17, cz + 0.06), 0.0125, 420, worn(BEARD, 0.7, 30, 6), occ=NO_SHADE),
        mesh_sdf(hair, (-0.14, -0.16, cz - 0.12), (0.14, 0.12, cz + 0.16), 0.0145, 300, worn(BEARD, 0.7, 30, 8), occ=NO_SHADE),
        *eyes(cz),
        lathe([(0.088, zb - 0.004), (0.150, zb - 0.006), (0.205, zb - 0.002), (0.208, zb + 0.006), (0.200, zb + 0.012), (0.150, zb + 0.008), (0.100, zb + 0.010)], worn(HAT, 0.72, 14, 3), seg=26, shape=brim),
        lathe([(0.112, zb + 0.004), (0.114, zb + 0.040)], HAT_BAND, seg=18, shape=crown),
        lathe([(0.108, zb + 0.036), (0.104, zb + 0.090), (0.096, zb + 0.140), (0.078, zb + 0.152), (0.040, zb + 0.150), (0.002, zb + 0.148)], worn(HAT, 0.72, 14, 3), seg=18, shape=crown),
    ]

    folk = material("folk")
    body = build("body", torso, folk)
    build("head", skull, folk, (0, -0.012, 1.50), body)
    for tag, s in (("l", -1), ("r", 1)):
        side = lambda q, s=s: V(*q) * V(s, 1, 1)
        sh, el, hd, hp, kn = map(side, (SHOULDER, ELBOW, HAND, HIP, KNEE))
        sleeve = union(0.03, cone(sh, sh * 0.45 + el * 0.55, 0.066, 0.064), cone(sh * 0.45 + el * 0.55, el, 0.064, 0.060))
        up = [mesh_sdf(sleeve, np.minimum(sh, el) - 0.10, np.maximum(sh, el) + 0.10, 0.018, 300, worn(SHIRT, 0.80, 12, 4 + s))]
        cuff_at = el * 0.62 + hd * 0.38
        lo = [
            mesh_sdf(union(0.02, cone(el, cuff_at, 0.058, 0.056), cone(cuff_at + (el - cuff_at) * 0.1, cuff_at, 0.064, 0.064)), np.minimum(el, cuff_at) - 0.10, np.maximum(el, cuff_at) + 0.10, 0.018, 220, worn(SHIRT, 0.80, 12, 8 + s)),
            mesh_sdf(cone(cuff_at, hd + V(0, -0.002, 0.03), 0.043, 0.030), np.minimum(cuff_at, hd) - 0.08, np.maximum(cuff_at, hd) + 0.08, 0.016, 130, SKIN),
            fist(hd[0], hd[1], hd[2] - 0.03),
        ]
        thigh = union(0.04, cone(hp + V(-0.012 * s, -0.006, 0.0), kn + V(0, -0.012, 0), 0.096, 0.073), cone(kn + V(0, -0.010, 0.03), kn + V(0, -0.012, 0), 0.075, 0.073))
        th = [mesh_sdf(thigh, (hp[0] - 0.16, -0.16, 0.38), (hp[0] + 0.16, 0.16, 1.06), 0.020, 360, worn(TROUSERS, 0.75, 9, 5 + s))]
        ank = V(0.100 * s, -0.010, 0.215)
        shin = cone(kn + V(0, -0.012, 0), ank, 0.073, 0.070)
        lo_leg = [
            mesh_sdf(shin, (kn[0] - 0.12, -0.14, 0.10), (kn[0] + 0.12, 0.14, 0.62), 0.018, 230, worn(TROUSERS, 0.75, 9, 9 + s)),
            lathe([(0.055, 0.180), (0.082, 0.176), (0.086, 0.190), (0.086, 0.258), (0.080, 0.268), (0.066, 0.266)], worn(CUFF, 0.8, 14, 2), seg=12, at=(ank[0], ank[1], 0)),
            *boot(ank[0], -0.008, 0.19),
        ]
        arm = build("arm_" + tag, up, folk, tuple(sh), body)
        build("forearm_" + tag, lo, folk, tuple(el), arm)
        leg = build("thigh_" + tag, th, folk, tuple(hp), body)
        build("shin_" + tag, lo_leg, folk, tuple(kn), leg)


def woman():
    HIP, KNEE = (0.085, 0.0, 0.87), (0.088, 0.016, 0.475)
    SHOULDER, ELBOW, HAND = (0.180, -0.005, 1.340), (0.204, -0.020, 1.075), (0.200, 0.040, 0.820)
    cz = 1.555
    dress = lambda p, n: mix(DRESS, DRESS_DARK, step(0.0, 0.9, noise(p, 9, 3)) * 0.6)
    chest = union(
        0.05,
        ellipsoid((0, 0.0, 1.245), (0.150, 0.105, 0.150)),
        lambda p: ellipsoid((0.058, 0.066, 1.245), (0.068, 0.058, 0.066))(sym(p)),
        cone((-0.130, -0.008, 1.345), (0.130, -0.008, 1.345), 0.058, 0.058),
        ellipsoid((0, 0.0, 1.060), (0.122, 0.094, 0.130)),
    )
    wide = ((-0.32, -0.24, 0.88), (0.32, 0.26, 1.50))
    # A white kerchief crossed over the shoulders, open at the throat.
    def shawl_cut(p):
        x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
        hem = np.where(y > 0, 1.175 + x * 0.75, 1.205 + x * 0.55)
        throat = np.where(y > 0, (z - 1.30) * 0.42 - x, -1)
        return np.max([hem - z, throat, x - 0.172], axis=0)

    torso = [
        mesh_sdf(chest, *wide, 0.020, 1100, dress),
        mesh_sdf(cut(grow(chest, 0.014), shawl_cut), *wide, 0.0165, 900, worn(APRON, 0.82, 10, 4), occ=NO_SHADE),
        lathe([(1.0, 0.985), (1.06, 0.990), (1.06, 1.035), (1.0, 1.040)], worn(APRON, 0.8, 12, 5), seg=18, shape=lambda t, r, z: (0.128 * r * math.cos(t), 0.100 * r * math.sin(t), z)),
        # Apron bow at the back.
        *[sweep([(0, -0.104, 1.01), (s * 0.055, -0.125, 1.035), (s * 0.095, -0.120, 1.01), (s * 0.05, -0.125, 0.985), (0, -0.104, 1.01)], [0.008, 0.020, 0.022, 0.018, 0.008], APRON, seg=5, flat=0.5, sub=1) for s in (-1, 1)],
    ]

    # Skirt: gathered at the waist, folds that deepen toward the hem.
    def folds(t, r, z):
        k = max(1.0 - z, 0) / 0.92
        w = 1 + 0.075 * k * math.cos(12 * t + 0.6) + 0.030 * k * math.cos(7 * t + 2)
        return (r * w * math.cos(t) * 1.0, r * w * math.sin(t) * (0.80 + 0.16 * k) - 0.012 * k, z)

    line = [(0.118, 1.035), (0.150, 0.990), (0.200, 0.900), (0.242, 0.760), (0.262, 0.660), (0.280, 0.560), (0.296, 0.460), (0.309, 0.370), (0.321, 0.290), (0.331, 0.215), (0.338, 0.150)]
    creased = lambda c, dark: lambda p, n: mix(c, dark, step(0.1, -0.9, np.cos(12 * np.arctan2(p[:, 1], p[:, 0]) + 0.6)) * 0.75)
    # The apron is the front of the skirt in white, not a second sheet over it:
    # the game moves the skirt with her legs, and two sheets would cut each other.
    seam = 2 * math.pi / 48 * 7
    front, back = (math.pi / 2 - seam, math.pi / 2 + seam), (math.pi / 2 + seam, math.pi * 5 / 2 - seam)
    skirt = [
        lathe(line, creased(DRESS, DRESS_DARK), seg=34, shape=folds, arc=back),
        lathe(line[-2:], creased(DRESS, DRESS_DARK), seg=14, shape=folds, arc=front),
        lathe(line[:-1], creased(APRON * 0.72, APRON * 0.48), seg=14, shape=folds, arc=front),
    ]

    f = face(cz, 0.95, 0.72)
    # Parted in the middle and drawn back, so her forehead and temples catch the light.
    hair = cut(grow(f, 0.012), lambda p: np.max([(cz + 0.098 - 1.15 * np.maximum(np.abs(p[:, 0]) - 0.012, 0) - 1.2 * np.maximum(0.055 - p[:, 1], 0)) - p[:, 2], p[:, 1] - 0.10], axis=0))
    # Slat bonnet: a deep hood with a flared brim, a gathered crown and a neck frill.
    hood = ellipsoid((0, -0.018, cz + 0.022), (0.126, 0.142, 0.140))
    bag = ellipsoid((0, -0.095, cz + 0.045), (0.098, 0.085, 0.100))
    shell = cut(union(0.03, hood, bag), lambda p: np.maximum(p[:, 1] - 0.042, (cz - 0.105) - p[:, 2]))
    lining = lambda p, n: mix(worn(BONNET, 0.85, 12, 3)(p, n), BONNET * 0.55, step(0.5, 0.8, n[:, 1]))

    def flare(t, r, z):  # profile z runs forward; r is the ring radius
        c, s = math.cos(t), math.sin(t)
        return (c * r * 1.0, z + 0.030 * max(s, 0), cz + 0.014 + s * r * 1.08)

    arc = (math.radians(-42), math.radians(222))
    out_ = [(0.116, 0.000), (0.124, 0.050), (0.132, 0.095), (0.144, 0.140)]
    outer = lathe(out_, worn(BONNET, 0.85, 12, 3), seg=22, shape=flare, arc=arc)
    inner = lathe([(r - 0.009, z) for r, z in out_], BONNET * 0.62, seg=22, shape=flare, arc=arc)
    inside_out = lambda q: Part(q.verts, [list(i)[::-1] for i in q.faces], -q.normals, q.colors)
    # The ring runs clockwise seen from the front, so the outside is the reversed one.
    edge = [V(*flare(arc[0] + (arc[1] - arc[0]) * k / 22, 0.1395, 0.140)) for k in range(23)]
    frill = lambda t, r, z: (r * math.cos(t) * (1 + 0.05 * math.cos(9 * t)), -0.020 + r * math.sin(t) * (1 + 0.05 * math.cos(9 * t)), z)
    skull = [
        mesh_sdf(f, (-0.13, -0.15, cz - 0.27), (0.13, 0.16, cz + 0.16), 0.0125, 1100, skin_tone(cz)),
        mesh_sdf(hair, (-0.13, -0.15, cz - 0.09), (0.13, 0.13, cz + 0.16), 0.0135, 260, worn(HAIR, 0.7, 26, 8), occ=NO_SHADE).bare(),
        *eyes(cz),
        mesh_sdf(shell, (-0.17, -0.22, cz - 0.14), (0.17, 0.09, cz + 0.20), 0.0155, 800, lining, occ=NO_SHADE),
        inside_out(outer), inner,
        sweep([tuple(q) for q in edge], [0.008] * 23, BONNET, seg=5, sub=1),
        lathe([(0.128, cz - 0.175), (0.106, cz - 0.110), (0.100, cz - 0.075)], worn(BONNET, 0.8, 14, 6), seg=22, shape=frill, arc=(math.radians(168), math.radians(372))),
        *[sweep([(s * 0.108, 0.060, cz - 0.070), (s * 0.066, 0.078, cz - 0.135), (0, 0.072, cz - 0.160)], [0.010, 0.010, 0.012], BONNET, seg=5, flat=0.5, sub=2) for s in (-1, 1)],
        *[sweep([(0, 0.074, cz - 0.160), (s * 0.030, 0.105, cz - 0.200), (s * 0.028, 0.118, cz - 0.262)], [0.009, 0.013, 0.004], BONNET, seg=5, flat=0.5, sub=2) for s in (-1, 1)],
    ]

    folk = material("folk")
    body = build("body", torso, folk)
    build("head", skull, folk, (0, -0.012, 1.40), body)
    build("skirt", skirt, material("skirt", both_sides=True), (0, 0, 1.00), body)
    for tag, s in (("l", -1), ("r", 1)):
        side = lambda q, s=s: V(*q) * V(s, 1, 1)
        sh, el, hd, hp, kn = map(side, (SHOULDER, ELBOW, HAND, HIP, KNEE))
        sleeve = union(0.03, cone(sh, sh * 0.55 + el * 0.45, 0.062, 0.066), cone(sh * 0.55 + el * 0.45, el, 0.060, 0.048))
        up = [mesh_sdf(sleeve, np.minimum(sh, el) - 0.10, np.maximum(sh, el) + 0.10, 0.017, 320, dress)]
        wr = el * 0.12 + hd * 0.88
        lo = [
            mesh_sdf(cone(el, wr, 0.047, 0.036), np.minimum(el, wr) - 0.08, np.maximum(el, wr) + 0.08, 0.016, 220, dress),
            mesh_sdf(cone(wr + (el - wr) * 0.10, wr, 0.042, 0.043), np.minimum(el, wr) - 0.08, np.maximum(el, wr) + 0.08, 0.014, 120, APRON, occ=NO_SHADE),
            fist(hd[0], hd[1], hd[2] - 0.03),
        ]
        arm = build("arm_" + tag, up, folk, tuple(sh), body)
        build("forearm_" + tag, lo, folk, tuple(el), arm)
        leg = build("thigh_" + tag, [], folk, tuple(hp), body)
        # Starts well below the knee: a bent knee would push through the skirt.
        stocking = cone((kn[0], 0.004, 0.32), (kn[0], -0.006, 0.20), 0.044, 0.046)
        build("shin_" + tag, [
            mesh_sdf(stocking, (kn[0] - 0.09, -0.10, 0.10), (kn[0] + 0.09, 0.10, 0.56), 0.017, 150, DRESS_DARK * 0.6),
            *boot(kn[0], -0.006, 0.20),
        ], folk, tuple(kn), leg)


start()
{"man": man, "woman": woman}[WHO]()
export(OUT)
