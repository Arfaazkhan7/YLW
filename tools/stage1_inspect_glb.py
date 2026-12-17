"""Non-destructive visual inspection renders for the supplied Hunyuan GLB."""

from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "avatar" / "YLW.glb"
OUTPUT = ROOT / "assets" / "avatar" / "stage1" / "raw"
OUTPUT.mkdir(parents=True, exist_ok=True)


def point(camera: bpy.types.Object, target: Vector) -> None:
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def main() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))
    mesh = next(obj for obj in bpy.context.scene.objects if obj.type == "MESH" and len(obj.data.polygons) > 1000)
    mesh.name = "YLW_Hunyuan_Reconstruction_RAW"
    for polygon in mesh.data.polygons:
        polygon.use_smooth = True
    # The GLB's auxiliary cube is not part of the reconstructed character.
    for obj in list(bpy.context.scene.objects):
        if obj.type == "MESH" and obj != mesh:
            bpy.data.objects.remove(obj, do_unlink=True)

    material = bpy.data.materials.new("Inspection clay")
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.55, 0.33, 0.23, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.56
    mesh.data.materials.append(material)

    bpy.ops.object.camera_add()
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    bpy.ops.object.light_add(type="AREA", location=(3, -4, 4))
    bpy.context.object.data.energy = 900
    bpy.context.object.data.shape = "DISK"
    bpy.context.object.data.size = 4
    bpy.ops.object.light_add(type="AREA", location=(-3, -2, 2))
    bpy.context.object.data.energy = 420
    bpy.context.object.data.size = 3
    bpy.ops.object.light_add(type="AREA", location=(0, 3, 3))
    bpy.context.object.data.energy = 300
    bpy.context.object.data.size = 3

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.world.color = (0.035, 0.035, 0.035)

    viewpoints = {
        "front": Vector((0, -4.2, 0)),
        "side": Vector((4.2, 0, 0)),
        "back": Vector((0, 4.2, 0)),
    }
    for name, position in viewpoints.items():
        camera.location = position
        point(camera, Vector((0, 0, 0)))
        scene.render.filepath = str(OUTPUT / f"ylw-raw-{name}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
