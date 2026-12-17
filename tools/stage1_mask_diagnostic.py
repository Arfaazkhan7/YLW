"""Render a non-destructive material-mask diagnostic for Stage 1 refinement."""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
BLEND = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"
OUT = ROOT / "assets" / "avatar" / "stage1"
COLORS = {
    "Hair": (0.8, 0.02, 0.02, 1),
    "Skin": (0.04, 0.8, 0.06, 1),
    "Sweatshirt": (0.08, 0.25, 0.95, 1),
    "Jeans": (0.05, 0.85, 0.85, 1),
    "Accessories": (0.95, 0.06, 0.9, 1),
    "Shoes": (0.96, 0.9, 0.04, 1),
}


def point_at(camera, target):
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def main():
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
    mesh_object = next(item for item in bpy.context.scene.objects if item.type == "MESH")
    mesh = mesh_object.data
    replacements = []
    for name, color in COLORS.items():
        material = bpy.data.materials.new(f"mask {name}")
        material.diffuse_color = color
        material.use_nodes = True
        material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = color
        material.node_tree.nodes.get("Principled BSDF").inputs["Roughness"].default_value = 0.8
        replacements.append(material)
    # Replacing slots in-place preserves the face material indices stored by the
    # refinement scene; clearing slots would reset every face to index zero.
    for index, material in enumerate(replacements):
        mesh.materials[index] = material
    camera = bpy.context.scene.camera
    for view, location in {
        "front": Vector((0, -4.2, 0)),
        "side": Vector((4.2, 0, 0)),
        "back": Vector((0, 4.2, 0)),
    }.items():
        camera.location = location
        point_at(camera, Vector((0, 0, 0)))
        bpy.context.scene.render.filepath = str(OUT / f"ylw-stage1-mask-{view}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
