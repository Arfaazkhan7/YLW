"""Build the original YLW chibi avatar as a Blender scene and VRM 1.0 asset.

Run with Blender 5.3+ after enabling the official VRM format extension:
  blender --background --python tools/build_ylw_vrm.py

The mesh is deliberately authored from the supplied front/side/back references. It
uses simple, editable forms and a standard VRM humanoid armature rather than any
downloaded/generic avatar. The generated .blend remains the source of truth.
"""

from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "assets" / "avatar"
OUTPUT.mkdir(parents=True, exist_ok=True)
BLEND_PATH = OUTPUT / "YLW.blend"
VRM_PATH = OUTPUT / "YLW.vrm"
PREVIEW_PATH = OUTPUT / "YLW-preview.png"


def ensure_vrm_extension() -> None:
    if not hasattr(bpy.ops.export_scene, "vrm"):
        raise RuntimeError(
            "The official VRM format Blender extension is not enabled. "
            "Install the `vrm` extension before running this build."
        )


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for collection in (bpy.data.materials, bpy.data.curves, bpy.data.meshes, bpy.data.cameras, bpy.data.lights):
        for datablock in list(collection):
            if datablock.users == 0:
                collection.remove(datablock)


def material(name: str, rgba: tuple[float, float, float, float], roughness: float = 0.58) -> bpy.types.Material:
    result = bpy.data.materials.new(name)
    result.use_nodes = True
    principled = result.node_tree.nodes.get("Principled BSDF")
    assert principled
    principled.inputs["Base Color"].default_value = rgba
    principled.inputs["Roughness"].default_value = roughness
    principled.inputs["Specular IOR Level"].default_value = 0.28
    result.diffuse_color = rgba
    return result


SKIN = None
HAIR = None
HAIR_HIGHLIGHT = None
SWEATER = None
SWEATER_SHADE = None
DENIM = None
DENIM_STITCH = None
SHOE = None
PINK = None
DARK = None
PEARL = None


def smooth(obj: bpy.types.Object) -> None:
    if obj.type == "MESH":
        for polygon in obj.data.polygons:
            polygon.use_smooth = True


def attach_material(obj: bpy.types.Object, mat: bpy.types.Material) -> None:
    if obj.type == "MESH":
        obj.data.materials.append(mat)


def skin_to_bone(obj: bpy.types.Object, armature: bpy.types.Object, bone_name: str) -> None:
    """Use a full-weight vertex group so the object exports as armature-skinned geometry."""
    if obj.type != "MESH":
        return
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    # glTF/VRM requires skinned meshes to be parented to their armature as well as carry an Armature modifier.
    obj.parent = armature
    obj.matrix_parent_inverse = armature.matrix_world.inverted()
    modifier = obj.modifiers.new("YLW humanoid rig", "ARMATURE")
    modifier.object = armature


def sphere(
    name: str,
    loc: Vector | tuple[float, float, float],
    scale: tuple[float, float, float],
    mat: bpy.types.Material,
    armature: bpy.types.Object | None = None,
    bone: str | None = None,
    segments: int = 28,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=18, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    smooth(obj)
    attach_material(obj, mat)
    if armature and bone:
        skin_to_bone(obj, armature, bone)
    return obj


def rounded_cube(
    name: str,
    loc: Vector | tuple[float, float, float],
    scale: tuple[float, float, float],
    mat: bpy.types.Material,
    armature: bpy.types.Object | None = None,
    bone: str | None = None,
    bevel: float = 0.04,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel_mod = obj.modifiers.new("soft chibi edges", "BEVEL")
    bevel_mod.width = bevel
    bevel_mod.segments = 3
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=bevel_mod.name)
    smooth(obj)
    attach_material(obj, mat)
    if armature and bone:
        skin_to_bone(obj, armature, bone)
    return obj


def cylinder_between(
    name: str,
    start: Vector,
    end: Vector,
    radius: float,
    mat: bpy.types.Material,
    armature: bpy.types.Object | None = None,
    bone: str | None = None,
) -> bpy.types.Object:
    direction = end - start
    bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=radius, depth=direction.length, location=(start + end) / 2)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = direction.to_track_quat("Z", "Y")
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel_mod = obj.modifiers.new("soft cloth contour", "BEVEL")
    bevel_mod.width = radius * 0.38
    bevel_mod.segments = 3
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=bevel_mod.name)
    smooth(obj)
    attach_material(obj, mat)
    if armature and bone:
        skin_to_bone(obj, armature, bone)
    return obj


def tube(
    name: str,
    points: list[Vector],
    radius: float,
    mat: bpy.types.Material,
    armature: bpy.types.Object,
    bone: str,
) -> bpy.types.Object:
    curve_data = bpy.data.curves.new(name, "CURVE")
    curve_data.dimensions = "3D"
    curve_data.resolution_u = 3
    curve_data.bevel_depth = radius
    curve_data.bevel_resolution = 3
    spline = curve_data.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for point, coordinate in zip(spline.bezier_points, points):
        point.co = coordinate
        point.handle_left_type = "AUTO"
        point.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve_data)
    bpy.context.collection.objects.link(obj)
    curve_data.materials.append(mat)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    smooth(obj)
    skin_to_bone(obj, armature, bone)
    return obj


def make_heart(loc: Vector, armature: bpy.types.Object) -> None:
    points = [
        Vector((0.0, -0.142, 0.0)),
        Vector((-0.035, -0.142, 0.028)),
        Vector((-0.062, -0.142, 0.058)),
        Vector((-0.068, -0.142, 0.091)),
        Vector((-0.04, -0.142, 0.108)),
        Vector((0.0, -0.142, 0.077)),
        Vector((0.04, -0.142, 0.108)),
        Vector((0.068, -0.142, 0.091)),
        Vector((0.062, -0.142, 0.058)),
        Vector((0.035, -0.142, 0.028)),
        Vector((0.0, -0.142, 0.0)),
    ]
    tube("Sweater heart symbol", [loc + point for point in points], 0.008, DARK, armature, "chest")


def create_armature() -> bpy.types.Object:
    # The official add-on creates both a standards-compliant VRM 1.0 armature and its human-bone mappings.
    bpy.ops.icyp.make_basic_armature(tall=1.18, head_ratio=4.0, aging_ratio=0.14, arm_length_ratio=0.82)
    armature = bpy.context.active_object
    armature.name = "YLW_Humanoid_Rig"
    armature.data.name = "YLW_Humanoid_Rig"
    return armature


def create_body(armature: bpy.types.Object) -> tuple[bpy.types.Object, bpy.types.Object, bpy.types.Object]:
    bones = armature.data.bones
    hips = bones["hips"].head_local.copy()
    chest = bones["chest"].head_local.copy()
    head_base = bones["head"].head_local.copy()

    # Chibi torso and neck, maintaining the small body / large head proportions of the reference.
    rounded_cube("Cream oversized sweatshirt", Vector((0, -0.005, chest.z - 0.025)), (0.235, 0.135, 0.16), SWEATER, armature, "chest", 0.055)
    sphere("Sweatshirt hem", Vector((0, -0.003, chest.z - 0.175)), (0.23, 0.135, 0.035), SWEATER_SHADE, armature, "spine")
    sphere("Neck", Vector((0, -0.004, head_base.z - 0.025)), (0.067, 0.06, 0.065), SKIN, armature, "neck")
    make_heart(Vector((0.065, -0.002, chest.z - 0.03)), armature)

    # The face is a separate forward volume from the hair cap so the face remains visible from the front.
    hair_cap = sphere("Long wavy hair cap", Vector((0, 0.06, head_base.z + 0.09)), (0.365, 0.285, 0.35), HAIR, armature, "head", 32)
    face = sphere("YLW face", Vector((0, -0.04, head_base.z + 0.075)), (0.263, 0.245, 0.268), SKIN, armature, "head", 32)
    face["reference"] = "front-side-back turnaround"
    hair_cap["asymmetric_bow_side"] = "character-left / Blender +X"

    # Large warm-brown eyes, lashes, brows, blush and open smile.
    left_eye = sphere("Eye.L", Vector((0.095, -0.262, head_base.z + 0.102)), (0.068, 0.017, 0.078), material("EyeWhite", (1.0, 0.96, 0.92, 1.0), 0.32), armature, "head")
    right_eye = sphere("Eye.R", Vector((-0.095, -0.262, head_base.z + 0.102)), (0.068, 0.017, 0.078), material("EyeWhiteR", (1.0, 0.96, 0.92, 1.0), 0.32), armature, "head")
    for side, eye in ((1, left_eye), (-1, right_eye)):
        sphere(f"Brown iris {side}", eye.location + Vector((0, -0.017, -0.004)), (0.043, 0.009, 0.053), material(f"Iris{side}", (0.18, 0.065, 0.026, 1.0), 0.34), armature, "head")
        sphere(f"Pupil {side}", eye.location + Vector((0, -0.027, -0.005)), (0.022, 0.006, 0.032), DARK, armature, "head")
        sphere(f"Eye glint {side}", eye.location + Vector((side * -0.015, -0.033, 0.017)), (0.012, 0.004, 0.013), material(f"Glint{side}", (1, 1, 1, 1), 0.15), armature, "head", 16)
        tube(f"Brow {side}", [eye.location + Vector((side * -0.045, -0.27, 0.105)), eye.location + Vector((0, -0.275, 0.125)), eye.location + Vector((side * 0.045, -0.27, 0.112))], 0.009, DARK, armature, "head")
        sphere(f"Blush {side}", Vector((side * 0.17, -0.262, head_base.z + 0.035)), (0.045, 0.006, 0.012), PINK, armature, "head")

    # The mouth carries VRM morph targets, while eyes carry a real blink key.
    mouth = sphere("MouthExpressions", Vector((0, -0.276, head_base.z - 0.008)), (0.060, 0.011, 0.040), PINK, armature, "head")
    add_mouth_shape_keys(mouth)
    add_eye_blink_keys(left_eye)
    add_eye_blink_keys(right_eye)

    # Pearl earrings are intentionally preserved on both sides from the turnarounds.
    for side in (-1, 1):
        sphere(f"Pearl earring {side}", Vector((side * 0.252, -0.075, head_base.z + 0.01)), (0.026, 0.024, 0.026), PEARL, armature, "head", 16)

    add_hair(armature, head_base)
    add_bow(armature, head_base)
    add_clothes_and_limbs(armature, hips, chest)
    return mouth, left_eye, right_eye


def add_hair(armature: bpy.types.Object, head: Vector) -> None:
    # Fixed, non-mirrored lock layout: more volume trails down character-right in the front view,
    # while the rear view has a dense central curtain down to the jeans.
    # Main rear curtain, required by the supplied back view. It extends behind the sweatshirt down to the jeans.
    sphere("Long wavy rear hair mass", head + Vector((0, 0.115, -0.25)), (0.385, 0.19, 0.50), HAIR, armature, "head", 32)
    # Wide face-framing side masses make the thick hair readable in front view without obscuring the eyes.
    for side in (-1, 1):
        sphere(f"Face framing hair mass {side}", head + Vector((side * 0.285, -0.035, -0.04)), (0.125, 0.10, 0.34), HAIR, armature, "head", 24)

    lock_specs = [
        (-0.23, -0.01, 0.12, -0.31, -0.02, -0.08),
        (-0.18, 0.12, 0.13, -0.28, 0.12, -0.20),
        (-0.12, 0.18, 0.11, -0.22, 0.18, -0.27),
        (-0.06, 0.22, 0.10, -0.16, 0.22, -0.30),
        (0.07, 0.23, 0.13, 0.18, 0.23, -0.28),
        (0.14, 0.20, 0.15, 0.28, 0.20, -0.18),
        (0.20, 0.12, 0.16, 0.32, 0.12, -0.10),
        (0.24, 0.02, 0.13, 0.34, 0.00, -0.06),
        (-0.26, 0.06, 0.02, -0.35, 0.08, -0.17),
        (0.28, 0.08, 0.03, 0.37, 0.07, -0.16),
    ]
    for index, (x0, y0, z0, x1, y1, z1) in enumerate(lock_specs):
        start = head + Vector((x0, y0, z0))
        end = head + Vector((x1, y1, z1))
        mid_a = start.lerp(end, 0.34) + Vector((0.035 * (-1 if index % 2 else 1), -0.025, -0.015))
        mid_b = start.lerp(end, 0.7) + Vector((0.045 * (1 if index % 3 else -1), 0.03, -0.025))
        tube(f"Wavy hair lock {index + 1}", [start, mid_a, mid_b, end], 0.028 if index < 8 else 0.021, HAIR, armature, "head")
        if index in (1, 4, 6):
            highlight_points = [start + Vector((0, -0.025, 0.005)), mid_a + Vector((0, -0.028, 0.005)), mid_b + Vector((0, -0.025, 0.005))]
            tube(f"Hair highlight {index + 1}", highlight_points, 0.0045, HAIR_HIGHLIGHT, armature, "head")
    # Explicit foreground curls based on the front view, placed to the side of the face rather than mirrored across it.
    for index, side in enumerate((-1, 1)):
        start = head + Vector((side * 0.24, -0.17, 0.16))
        tube(
            f"Front wavy curl {side}",
            [start, head + Vector((side * 0.35, -0.19, -0.02)), head + Vector((side * 0.30, -0.16, -0.20)), head + Vector((side * 0.36, -0.11, -0.38))],
            0.032,
            HAIR,
            armature,
            "head",
        )
    # Soft fringe over the forehead.
    for index, x in enumerate((-0.16, -0.08, 0.0, 0.08, 0.16)):
        tube(f"Forehead fringe {index}", [head + Vector((x * 0.7, -0.18, 0.23)), head + Vector((x, -0.255, 0.16)), head + Vector((x * 0.85, -0.27, 0.105))], 0.017, HAIR, armature, "head")


def add_bow(armature: bpy.types.Object, head: Vector) -> None:
    # Character-left = Blender +X; this is deliberately not mirrored.
    anchor = head + Vector((0.245, -0.025, 0.155))
    left = sphere("Cream bow left loop", anchor + Vector((-0.05, -0.055, 0)), (0.085, 0.026, 0.055), SWEATER, armature, "head")
    right = sphere("Cream bow right loop", anchor + Vector((0.05, -0.055, 0)), (0.085, 0.026, 0.055), SWEATER, armature, "head")
    sphere("Cream bow knot", anchor + Vector((0, -0.084, 0)), (0.029, 0.020, 0.031), SWEATER_SHADE, armature, "head", 16)
    tube("Cream bow tail lower", [anchor + Vector((0.018, -0.015, -0.025)), anchor + Vector((0.045, -0.03, -0.085)), anchor + Vector((0.025, -0.02, -0.11))], 0.013, SWEATER, armature, "head")
    left["asymmetric_feature"] = True
    right["asymmetric_feature"] = True


def add_clothes_and_limbs(armature: bpy.types.Object, hips: Vector, chest: Vector) -> None:
    # Raised sleeves/hands follow the original pose while remaining weighted to VRM arm bones.
    for side, side_name in ((1, "L"), (-1, "R")):
        shoulder = Vector((side * 0.19, -0.005, chest.z + 0.055))
        elbow = Vector((side * 0.34, -0.03, chest.z + 0.19))
        wrist = Vector((side * 0.42, -0.055, chest.z + 0.255))
        cylinder_between(f"Cream raised sleeve upper {side_name}", shoulder, elbow, 0.080, SWEATER, armature, f"upper_arm.{side_name}")
        cylinder_between(f"Cream raised sleeve lower {side_name}", elbow, wrist, 0.070, SWEATER, armature, f"lower_arm.{side_name}")
        sphere(f"Raised hand {side_name}", wrist + Vector((side * 0.016, -0.012, 0.01)), (0.072, 0.060, 0.072), SKIN, armature, f"hand.{side_name}")
        # Cuff ring
        bpy.ops.mesh.primitive_torus_add(major_radius=0.068, minor_radius=0.011, major_segments=18, minor_segments=8, location=wrist - Vector((side * 0.018, 0, 0.018)))
        cuff = bpy.context.object
        cuff.name = f"Sweater cuff {side_name}"
        cuff.rotation_euler[1] = math.pi / 2
        attach_material(cuff, SWEATER_SHADE)
        skin_to_bone(cuff, armature, f"lower_arm.{side_name}")

    # Wide light-blue jeans with seam tubes and white shoes.
    for side, side_name in ((1, "L"), (-1, "R")):
        x = side * 0.092
        upper_start = Vector((x, 0.0, hips.z - 0.02))
        knee = Vector((x * 1.14, 0.005, 0.29))
        ankle = Vector((x * 1.55, -0.005, 0.083))
        cylinder_between(f"Blue wide-leg jeans upper {side_name}", upper_start, knee, 0.112, DENIM, armature, f"upper_leg.{side_name}")
        cylinder_between(f"Blue wide-leg jeans lower {side_name}", knee, ankle, 0.127, DENIM, armature, f"lower_leg.{side_name}")
        tube(f"Jeans outside seam {side_name}", [upper_start + Vector((side * 0.08, -0.113, 0)), knee + Vector((side * 0.09, -0.13, 0)), ankle + Vector((side * 0.1, -0.13, 0))], 0.004, DENIM_STITCH, armature, f"lower_leg.{side_name}")
        rounded_cube(f"White shoe {side_name}", Vector((x * 1.55, -0.078, 0.037)), (0.125, 0.16, 0.052), SHOE, armature, f"foot.{side_name}", 0.035)

    # Waist drawstring from the reference.
    tube("Cream waist drawstring left", [Vector((-0.025, -0.145, hips.z + 0.02)), Vector((-0.055, -0.154, hips.z - 0.04)), Vector((-0.07, -0.15, hips.z - 0.075))], 0.007, SWEATER_SHADE, armature, "hips")
    tube("Cream waist drawstring right", [Vector((0.025, -0.145, hips.z + 0.02)), Vector((0.055, -0.154, hips.z - 0.04)), Vector((0.07, -0.15, hips.z - 0.075))], 0.007, SWEATER_SHADE, armature, "hips")


def add_mouth_shape_keys(obj: bpy.types.Object) -> None:
    basis = obj.shape_key_add(name="Basis")
    for name, sx, sz, dz in (
        ("happy", 1.18, 0.82, 0.008),
        ("aa", 0.92, 1.35, -0.005),
        ("ih", 1.28, 0.62, 0.0),
        ("ou", 0.62, 1.14, 0.0),
        ("ee", 1.45, 0.48, 0.005),
        ("oh", 0.72, 1.36, -0.003),
        ("surprised", 0.68, 1.5, -0.006),
    ):
        key = obj.shape_key_add(name=name)
        for point in key.data:
            point.co.x *= sx
            point.co.z = point.co.z * sz + dz
    basis.value = 0.0


def add_eye_blink_keys(obj: bpy.types.Object) -> None:
    obj.shape_key_add(name="Basis")
    blink = obj.shape_key_add(name="blink")
    for point in blink.data:
        point.co.z *= 0.10


def bind_expression(expression, obj: bpy.types.Object, key_name: str) -> None:
    bind = expression.morph_target_binds.add()
    bind.node.mesh_object_name = obj.name
    # VRM Add-on 4.x stores the morph target selector as the Blender shape-key name.
    bind.index = key_name
    bind.weight = 1.0


def configure_vrm(armature: bpy.types.Object, mouth: bpy.types.Object, left_eye: bpy.types.Object, right_eye: bpy.types.Object) -> None:
    extension = armature.data.vrm_addon_extension
    if extension.spec_version != "1.0":
        extension.spec_version = "1.0"
    meta = extension.vrm1.meta
    meta.name = "YLW"
    meta.vrm_name = "YLW"
    meta.version = "1.0.0"
    author = meta.authors.add()
    author.value = "YLW Project"
    meta.contact_information = "Local-only YLW desktop companion"
    meta.reference = "Reconstructed from user-provided YLW front, side and back turnaround references."
    meta.avatar_permission = "everyone"
    meta.allow_redistribution = False

    presets = extension.vrm1.expressions.preset
    for expression_name in ("happy", "aa", "ih", "ou", "ee", "oh", "surprised"):
        bind_expression(getattr(presets, expression_name), mouth, expression_name)
    for eye in (left_eye, right_eye):
        bind_expression(presets.blink, eye, "blink")
    presets.blink.is_binary = False


def setup_preview_scene() -> None:
    bpy.ops.object.camera_add(location=(0, -3.4, 0.72))
    camera = bpy.context.object
    camera.name = "Preview Camera (not exported)"
    camera.rotation_euler = (math.radians(83), 0, 0)
    # Point camera at the chibi face/body center.
    direction = Vector((0, 0, 0.62)) - camera.location
    camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = camera
    bpy.ops.object.light_add(type="AREA", location=(-1.5, -2.0, 2.4))
    bpy.context.object.data.energy = 450
    bpy.context.object.data.shape = "DISK"
    bpy.context.object.data.size = 2.2
    bpy.ops.object.light_add(type="AREA", location=(1.4, -1.3, 1.3))
    bpy.context.object.data.energy = 220
    bpy.context.object.data.size = 1.4
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 768
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = True
    scene.render.filepath = str(PREVIEW_PATH)


def main() -> None:
    global SKIN, HAIR, HAIR_HIGHLIGHT, SWEATER, SWEATER_SHADE, DENIM, DENIM_STITCH, SHOE, PINK, DARK, PEARL
    ensure_vrm_extension()
    clear_scene()
    SKIN = material("Warm YLW skin", (0.93, 0.47, 0.29, 1.0), 0.52)
    HAIR = material("YLW deep wavy brown hair", (0.105, 0.027, 0.012, 1.0), 0.44)
    HAIR_HIGHLIGHT = material("YLW warm hair highlights", (0.46, 0.13, 0.045, 1.0), 0.42)
    SWEATER = material("YLW cream sweatshirt", (0.97, 0.84, 0.73, 1.0), 0.78)
    SWEATER_SHADE = material("YLW cream knit shade", (0.77, 0.59, 0.49, 1.0), 0.72)
    DENIM = material("YLW pale blue jeans", (0.32, 0.49, 0.68, 1.0), 0.74)
    DENIM_STITCH = material("YLW denim stitching", (0.93, 0.69, 0.45, 1.0), 0.6)
    SHOE = material("YLW white shoes", (0.97, 0.92, 0.86, 1.0), 0.45)
    PINK = material("YLW rose cheeks and smile", (0.86, 0.18, 0.20, 1.0), 0.5)
    DARK = material("YLW lashes and heart", (0.075, 0.012, 0.008, 1.0), 0.48)
    PEARL = material("YLW pearl earrings", (1.0, 0.96, 0.92, 1.0), 0.2)

    armature = create_armature()
    mouth, left_eye, right_eye = create_body(armature)
    configure_vrm(armature, mouth, left_eye, right_eye)
    setup_preview_scene()

    # Keep a fully editable source file and a transparent preview alongside the exported VRM.
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
    bpy.ops.render.render(write_still=True)
    bpy.ops.export_scene.vrm(
        filepath=str(VRM_PATH),
        armature_object_name=armature.name,
        export_invisibles=False,
        export_only_selections=False,
        export_lights=False,
        export_gltf_animations=False,
        export_all_influences=True,
        ignore_warning=True,
    )
    print(f"YLW Blender source: {BLEND_PATH}")
    print(f"YLW VRM 1.0 export: {VRM_PATH}")
    print(f"YLW preview: {PREVIEW_PATH}")


if __name__ == "__main__":
    main()
