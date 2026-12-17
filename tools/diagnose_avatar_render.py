"""Render the avatar at each hand-off point without modifying source assets.

Usage from Blender background mode:
    blender --background --python tools/diagnose_avatar_render.py -- <source|rigged|rigged-no-skin|vrm>

The output belongs in ``docs/diagnostics`` so visual verification can be kept
alongside the source model instead of relying on a runtime-only observation.
"""

from __future__ import annotations

import sys
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "diagnostics"
SOURCE = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"
RIGGED = ROOT / "assets" / "avatar" / "stage2" / "YLW-rigged.blend"
VRM = ROOT / "assets" / "avatar" / "YLW.vrm"


def requested_mode() -> str:
    if "--" not in sys.argv:
        raise RuntimeError("Pass one diagnostic mode after --")
    mode = sys.argv[sys.argv.index("--") + 1]
    if mode not in {"source", "rigged", "rigged-no-skin", "vrm"}:
        raise RuntimeError(f"Unsupported mode: {mode}")
    return mode


def primary_mesh():
    return max(
        (item for item in bpy.context.scene.objects if item.type == "MESH"),
        key=lambda item: len(item.data.polygons),
    )


def zero_shape_keys() -> None:
    for item in bpy.context.scene.objects:
        if item.type == "MESH" and item.data.shape_keys:
            for key in item.data.shape_keys.key_blocks:
                key.value = 0.0


def render_views(mode: str) -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    mesh = primary_mesh()
    armatures = [item for item in bpy.context.scene.objects if item.type == "ARMATURE"]
    for armature in armatures:
        armature.hide_render = True

    camera_data = bpy.data.cameras.new("Diagnostic camera")
    camera = bpy.data.objects.new("Diagnostic camera", camera_data)
    bpy.context.collection.objects.link(camera)
    bpy.context.scene.camera = camera
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 1.55
    for location, energy, size in (
        ((-2.2, -3.6, 3.2), 1000, 2.8),
        ((2.6, -1.7, 1.8), 550, 2.2),
    ):
        light_data = bpy.data.lights.new("Diagnostic area", "AREA")
        light_data.energy = energy
        light_data.shape = "DISK"
        light_data.size = size
        light = bpy.data.objects.new("Diagnostic area", light_data)
        light.location = location
        bpy.context.collection.objects.link(light)

    scene = bpy.context.scene
    # Blender 5.3 retains the legacy enum name while using EEVEE Next.
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if scene.world is None:
        scene.world = bpy.data.worlds.new("Diagnostic world")
    scene.world.color = (0.025, 0.016, 0.012)
    center = Vector((0.0, 0.0, 0.0))
    for view, position in {
        "front": Vector((0, -4.2, 0)),
        "side": Vector((4.2, 0, 0)),
        "back": Vector((0, 4.2, 0)),
    }.items():
        camera.location = position
        camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(OUTPUT / f"{mode}-{view}.png")
        bpy.ops.render.render(write_still=True)

    materials = [material for material in mesh.data.materials if material]
    print("diagnostic_mode", mode)
    print("mesh", mesh.name, "faces", len(mesh.data.polygons), "vertices", len(mesh.data.vertices))
    print("uv_layers", [layer.name for layer in mesh.data.uv_layers])
    print("materials", [material.name for material in materials])
    print("armatures", [item.name for item in armatures])
    print("shape_keys", 0 if not mesh.data.shape_keys else [key.name for key in mesh.data.shape_keys.key_blocks])
    print("outputs", OUTPUT)


def main() -> None:
    mode = requested_mode()
    if mode == "source":
        bpy.ops.wm.open_mainfile(filepath=str(SOURCE))
    elif mode in {"rigged", "rigged-no-skin"}:
        bpy.ops.wm.open_mainfile(filepath=str(RIGGED))
        if mode == "rigged-no-skin":
            mesh = primary_mesh()
            for modifier in mesh.modifiers:
                if modifier.type == "ARMATURE":
                    modifier.show_render = False
                    modifier.show_viewport = False
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(VRM))
    zero_shape_keys()
    render_views(mode)


if __name__ == "__main__":
    main()
