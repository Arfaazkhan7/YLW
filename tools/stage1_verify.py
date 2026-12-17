"""Verification for the Stage 1-only Blender scene."""
from pathlib import Path
import bpy

ROOT = Path(__file__).resolve().parents[1]
blend = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"
bpy.ops.wm.open_mainfile(filepath=str(blend))
mesh = next(item for item in bpy.context.scene.objects if item.type == "MESH")
print("mesh", mesh.name)
print("faces", len(mesh.data.polygons))
print("uv_layers", [layer.name for layer in mesh.data.uv_layers])
print("material_slots", [item.name if item else None for item in mesh.data.materials])
print("armatures", len([item for item in bpy.context.scene.objects if item.type == "ARMATURE"]))
print("shape_keys", 0 if mesh.data.shape_keys is None else len(mesh.data.shape_keys.key_blocks))
print("stage", mesh.get("stage"))
