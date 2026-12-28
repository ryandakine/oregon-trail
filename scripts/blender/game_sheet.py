# Photographs one sheet of posed animals (scripts/game-sheets.mjs) for the 2D hunt.
#
#   blender --background --python scripts/blender/game_sheet.py -- /tmp/sheets/deer.json public/assets/game/deer.webp

import json
import math
import sys

import bpy

src, out = (sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:])[:2]
sheet = json.load(open(src))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

mat = bpy.data.materials.new("hide")
mat.use_nodes = True
nodes, links = mat.node_tree.nodes, mat.node_tree.links
paint = nodes.new("ShaderNodeVertexColor")
paint.layer_name = "Col"
nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
links.new(paint.outputs[0], nodes["Principled BSDF"].inputs["Base Color"])

# The camera looks down 8 degrees, as the hunter does. Each cell hangs at its own
# height, so stretch heights by what that tilt takes off them.
TILT = math.radians(8)
for i, m in enumerate(sheet["meshes"]):
    at, col, idx = m["at"], m["color"], m["index"]
    row = math.floor((min(at[1::3]) + 0.3) / (sheet["high"] / 3))
    lift = row * sheet["high"] / 3 * (1 / math.cos(TILT) - 1)
    mesh = bpy.data.meshes.new(str(i))
    mesh.from_pydata([(at[k], -at[k + 2], at[k + 1] + lift) for k in range(0, len(at), 3)], [], [idx[k:k + 3] for k in range(0, len(idx), 3)])
    layer = mesh.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    layer.data.foreach_set("color", [c for k in range(0, len(col), 3) for c in (*col[k:k + 3], 1.0)])
    mesh.materials.append(mat)
    mesh.shade_smooth()
    scene.collection.objects.link(bpy.data.objects.new(str(i), mesh))

sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 3.6
sun.rotation_euler = (math.radians(42), math.radians(-14), 0)
sun.data.use_shadow = False  # or each row would shade the one under it
scene.collection.objects.link(sun)
world = bpy.data.worlds.new("sky")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.72, 0.80, 0.90, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.75

cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
scene.collection.objects.link(cam)
scene.camera = cam
cam.data.type = "ORTHO"
cam.data.ortho_scale = max(sheet["wide"], sheet["high"])
mid = sheet["high"] / 2 / math.cos(TILT)
cam.location = (sheet["wide"] / 2, -40 * math.cos(TILT), mid + 40 * math.sin(TILT))
cam.rotation_euler = (math.pi / 2 - TILT, 0, 0)

scene.render.engine = "CYCLES"
scene.cycles.samples = 24
scene.cycles.use_denoising = False
scene.view_settings.view_transform = "Standard"
scene.render.film_transparent = True
scene.render.resolution_x = round(sheet["wide"] * sheet["ppm"])
scene.render.resolution_y = round(sheet["high"] * sheet["ppm"])
scene.render.image_settings.file_format = "WEBP"
scene.render.image_settings.color_mode = "RGBA"
scene.render.image_settings.quality = 82
scene.render.filepath = out
bpy.ops.render.render(write_still=True)
print("SHEET_OK", out)
