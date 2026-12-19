"""Build a clean, separate Stage 3 MakeHuman body and rig validation scene.

This uses only the CC0 MakeHuman body face group, the installed free VRM
humanoid generator, and Blender automatic weights. It does not read, overwrite,
or export the existing YLW GLB/VRM.
"""

from pathlib import Path
import math
import bpy
from mathutils import Quaternion, Vector


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "assets" / "avatar" / "stage3"
SOURCE = STAGE / "third_party" / "makehuman" / "base-body-only.obj"
OUTPUT = STAGE / "YLW-restored.blend"
REVIEW = STAGE / "restored-reviews"


def collection(name: str) -> bpy.types.Collection:
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


def move_to_collection(obj: bpy.types.Object, target: bpy.types.Collection) -> None:
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)
    target.objects.link(obj)


def set_bone(bones, name: str, head: tuple[float, float, float], tail: tuple[float, float, float], parent: str | None = None) -> None:
    bone = bones.get(name)
    if bone is None:
        raise RuntimeError(f"VRM humanoid generator did not create {name}")
    bone.head, bone.tail = head, tail
    bone.use_connect = False
    if parent:
        bone.parent = bones.get(parent)


def create_rig() -> bpy.types.Object:
    # The standard Blender armature is deliberately created here rather than
    # depending on a version-specific add-on.  It is a conventional, named
    # humanoid hierarchy that can later be mapped to VRM/Rigify if needed.
    bpy.ops.object.armature_add(enter_editmode=True, location=(0, 0, 0))
    armature = bpy.context.active_object
    armature.name = armature.data.name = "YLW_Restored_Humanoid_Rig"
    bones = armature.data.edit_bones
    bones.remove(bones[0])
    definitions = {
        "hips": ((0, 0, -0.05), (0, 0, 1.10), None),
        "spine": ((0, 0, 1.10), (0, 0, 2.35), "hips"),
        "chest": ((0, 0, 2.35), (0, 0, 3.65), "spine"),
        "neck": ((0, 0, 3.65), (0, 0, 4.45), "chest"),
        "head": ((0, 0, 4.45), (0, 0, 6.55), "neck"),
        "shoulder.L": ((0, 0, 3.48), (1.10, 0, 3.42), "chest"),
        "upper_arm.L": ((1.10, 0, 3.42), (2.75, 0, 2.75), "shoulder.L"),
        "lower_arm.L": ((2.75, 0, 2.75), (4.05, 0, 2.18), "upper_arm.L"),
        "hand.L": ((4.05, 0, 2.18), (4.65, -0.05, 2.06), "lower_arm.L"),
        "shoulder.R": ((0, 0, 3.48), (-1.10, 0, 3.42), "chest"),
        "upper_arm.R": ((-1.10, 0, 3.42), (-2.75, 0, 2.75), "shoulder.R"),
        "lower_arm.R": ((-2.75, 0, 2.75), (-4.05, 0, 2.18), "upper_arm.R"),
        "hand.R": ((-4.05, 0, 2.18), (-4.65, -0.05, 2.06), "lower_arm.R"),
        "upper_leg.L": ((0.85, 0, 0.95), (0.90, 0, -2.65), "hips"),
        "lower_leg.L": ((0.90, 0, -2.65), (0.90, 0, -6.15), "upper_leg.L"),
        "foot.L": ((0.90, 0, -6.15), (0.90, -1.25, -7.20), "lower_leg.L"),
        "toes.L": ((0.90, -1.25, -7.20), (0.90, -2.05, -7.20), "foot.L"),
        "upper_leg.R": ((-0.85, 0, 0.95), (-0.90, 0, -2.65), "hips"),
        "lower_leg.R": ((-0.90, 0, -2.65), (-0.90, 0, -6.15), "upper_leg.R"),
        "foot.R": ((-0.90, 0, -6.15), (-0.90, -1.25, -7.20), "lower_leg.R"),
        "toes.R": ((-0.90, -1.25, -7.20), (-0.90, -2.05, -7.20), "foot.R"),
    }
    for name, (head, tail, parent) in definitions.items():
        bone = bones.new(name)
        bone.head, bone.tail = head, tail
    for name, (_, _, parent) in definitions.items():
        if parent:
            bones[name].parent = bones[parent]
            bones[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def auto_weight(body: bpy.types.Object, armature: bpy.types.Object) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    body.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    modifier = next((item for item in body.modifiers if item.type == "ARMATURE"), None)
    if modifier is None or modifier.object != armature:
        raise RuntimeError("Automatic weights did not create an armature modifier")
    # Blender's heat-weight solver can leave a tiny unassigned remainder on
    # each vertex. Normalize explicitly so every body vertex has a complete,
    # deterministic deformation weight total before animation validation.
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    bpy.ops.object.vertex_group_normalize_all(lock_active=False)


def pose_quat(bone: bpy.types.PoseBone, frame: int, axis: tuple[float, float, float], angle: float) -> None:
    bone.rotation_mode = "QUATERNION"
    bone.rotation_quaternion = Quaternion(Vector(axis), angle)
    bone.keyframe_insert(data_path="rotation_quaternion", frame=frame)


def make_walk_preview(armature: bpy.types.Object) -> None:
    scene = bpy.context.scene
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="POSE")
    bones = armature.pose.bones
    # Three-frame, in-place walk test. Quaternions avoid Euler-axis accumulation.
    keys = {1: (0.0, 0.32), 13: (0.78, -0.32), 25: (0.0, 0.32)}
    for frame, (phase, stride) in keys.items():
        pose_quat(bones["upper_leg.L"], frame, (1, 0, 0), stride)
        pose_quat(bones["upper_leg.R"], frame, (1, 0, 0), -stride)
        pose_quat(bones["lower_leg.L"], frame, (1, 0, 0), max(0.0, -stride) * 0.85)
        pose_quat(bones["lower_leg.R"], frame, (1, 0, 0), max(0.0, stride) * 0.85)
        pose_quat(bones["foot.L"], frame, (1, 0, 0), max(0.0, stride) * -0.20)
        pose_quat(bones["foot.R"], frame, (1, 0, 0), max(0.0, -stride) * -0.20)
        pose_quat(bones["upper_arm.L"], frame, (1, 0, 0), -stride * 0.65)
        pose_quat(bones["upper_arm.R"], frame, (1, 0, 0), stride * 0.65)
        pose_quat(bones["lower_arm.L"], frame, (1, 0, 0), 0.08)
        pose_quat(bones["lower_arm.R"], frame, (1, 0, 0), 0.08)
        pose_quat(bones["hips"], frame, (0, 0, 1), math.sin(phase) * 0.04)
    bpy.ops.object.mode_set(mode="OBJECT")
    action = armature.animation_data.action if armature.animation_data else None
    if action:
        action.name = "YLW_Restored_Walk_Test"
    scene.frame_start, scene.frame_end = 1, 25


def setup_reviews(body: bpy.types.Object, armature: bpy.types.Object) -> None:
    REVIEW.mkdir(parents=True, exist_ok=True)
    material = bpy.data.materials.new("YLW restored clay")
    material.diffuse_color = (0.72, 0.48, 0.34, 1)
    material.roughness = 0.72
    body.data.materials.clear(); body.data.materials.append(material)
    bpy.ops.object.camera_add()
    camera = bpy.context.object; camera.data.type = "ORTHO"; camera.data.ortho_scale = 21
    bpy.context.scene.camera = camera
    for location, energy, size in (((6, -10, 9), 1100, 5), ((-6, -7, 5), 700, 4), ((0, 4, 8), 500, 4)):
        bpy.ops.object.light_add(type="AREA", location=location)
        light=bpy.context.object; light.data.energy=energy; light.data.shape="DISK"; light.data.size=size
    scene=bpy.context.scene
    scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=900; scene.render.resolution_y=1100; scene.render.resolution_percentage=100; scene.render.image_settings.file_format="PNG"
    if scene.world is None: scene.world=bpy.data.worlds.new("restored review world")
    scene.world.color=(0.11,0.08,0.06)
    target=Vector((0,0,0))
    armature.hide_render=True
    for name, location in {"front":Vector((0,-28,0)), "left":Vector((28,0,0)), "back":Vector((0,28,0))}.items():
        camera.location=location
        camera.rotation_euler=(target-location).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath=str(REVIEW / f"restored-{name}.png")
        bpy.ops.render.render(write_still=True)
    armature.hide_render=False
    for frame in (1, 7, 13, 19):
        scene.frame_set(frame)
        # A three-quarter review makes sagittal leg motion and opposite arm
        # swing visible, unlike a straight-on silhouette.
        camera.location=Vector((16,-23,1)); camera.rotation_euler=(target-camera.location).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath=str(REVIEW / f"walk-frame-{frame:02d}.png")
        bpy.ops.render.render(write_still=True)
    armature.rotation_euler=(0,0,-math.pi/2)
    camera.location=Vector((0,-28,0)); camera.rotation_euler=(target-camera.location).to_track_quat("-Z","Y").to_euler()
    scene.render.filepath=str(REVIEW / "turn-left-90.png")
    bpy.ops.render.render(write_still=True)
    armature.rotation_euler=(0,0,0)


def main() -> None:
    if not SOURCE.is_file(): raise RuntimeError(f"Missing body-only MakeHuman source: {SOURCE}")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=str(SOURCE))
    body=bpy.context.selected_objects[0]
    body.name="YLW_Restored_CC0_Body"
    bpy.context.view_layer.objects.active=body
    body.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.shade_smooth()
    for poly in body.data.polygons: poly.use_smooth=True
    body["source"]="MakeHuman body-only CC0 source"
    body["helper_geometry"]="Removed by extracting only OBJ g body faces"
    rig=create_rig()
    auto_weight(body, rig)
    make_walk_preview(rig)
    setup_reviews(body, rig)
    bpy.ops.wm.save_as_mainfile(filepath=str(OUTPUT))
    print("body_vertices", len(body.data.vertices))
    print("body_polygons", len(body.data.polygons))
    print("vertex_groups", len(body.vertex_groups))
    print("rig_bones", len(rig.data.bones))
    print("output", OUTPUT)


if __name__=="__main__": main()
