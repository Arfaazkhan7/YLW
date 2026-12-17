"""Inspect the official VRM extension's basic humanoid armature bones."""
import bpy

if not hasattr(bpy.ops.icyp, "make_basic_armature"):
    raise RuntimeError("VRM extension not enabled")
bpy.ops.icyp.make_basic_armature(tall=1.9, head_ratio=4.0, aging_ratio=.14, arm_length_ratio=.82)
armature = bpy.context.active_object
print("armature", armature.name)
print("bones", ",".join(armature.data.bones.keys()))
