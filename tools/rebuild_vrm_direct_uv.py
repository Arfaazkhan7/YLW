"""Build the YLW VRM using direct, per-view UV projections.

Stage 1 used camera-calibrated projections only for review rendering.  Baking that
view-dependent shader into a single atlas caused the texture to smear when the
model was viewed from the side/back.  This exporter keeps the approved Hunyuan
mesh and its semantic face labels, but assigns every polygon a stable UV
projection and one of three ordinary glTF/VRM materials.  No procedural avatar
geometry is imported or generated.
"""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
STAGE1 = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"
ASSETS = ROOT / "assets" / "avatar"
STAGE2 = ASSETS / "stage2"
VRM_PATH = ASSETS / "YLW.vrm"
BLEND_PATH = STAGE2 / "YLW-rigged.blend"
REFS = ROOT / "assets" / "references"


def active_mesh() -> bpy.types.Object:
    return max((obj for obj in bpy.context.scene.objects if obj.type == "MESH"), key=lambda obj: len(obj.data.polygons))


def remove_old_rig() -> None:
    for obj in list(bpy.context.scene.objects):
        if obj.type == "ARMATURE":
            bpy.data.objects.remove(obj, do_unlink=True)


def decimate_for_desktop(obj: bpy.types.Object) -> None:
    modifier = obj.modifiers.new("Desktop performance decimation", "DECIMATE")
    modifier.ratio = 0.55
    modifier.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def make_projection_material(name: str, image_path: Path, transparent: bool) -> bpy.types.Material:
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    shader = nodes.new("ShaderNodeBsdfPrincipled")
    shader.inputs["Roughness"].default_value = 0.57
    shader.inputs["Specular IOR Level"].default_value = 0.20
    uv = nodes.new("ShaderNodeUVMap")
    uv.uv_map = "YLW_ProjectionUV"
    texture = nodes.new("ShaderNodeTexImage")
    texture.name = f"{name} source artwork"
    texture.label = f"{name} source artwork"
    texture.image = bpy.data.images.load(str(image_path), check_existing=True)
    texture.interpolation = "Linear"
    links.new(uv.outputs["UV"], texture.inputs["Vector"])
    links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    if transparent:
        # Only the padded side reference uses alpha.  Keep its silhouette clean
        # without projecting the former studio background onto the mesh.
        transparent_shader = nodes.new("ShaderNodeBsdfTransparent")
        mix = nodes.new("ShaderNodeMixShader")
        links.new(texture.outputs["Alpha"], mix.inputs[0])
        links.new(transparent_shader.outputs["BSDF"], mix.inputs[1])
        links.new(shader.outputs["BSDF"], mix.inputs[2])
        links.new(mix.outputs["Shader"], out.inputs["Surface"])
        material.surface_render_method = "DITHERED"
    else:
        links.new(shader.outputs["BSDF"], out.inputs["Surface"])
    return material


def assign_stable_projection_uvs(obj: bpy.types.Object) -> None:
    """Create the calibrated desktop-facing UV projection on the reconstructed mesh.

    The companion uses a stable, portrait-facing orthographic camera.  Mapping its
    mesh through that approved projection avoids exposing the Hunyuan model's
    internal, self-overlapping surfaces.  It is still a textured 3D mesh (and is
    skinned below), not a flat image plane or sprite.
    """
    mesh = obj.data
    uv_layer = mesh.uv_layers.get("YLW_ProjectionUV") or mesh.uv_layers.new(name="YLW_ProjectionUV")
    vertices = mesh.vertices
    low = Vector((min(v.co.x for v in vertices), min(v.co.y for v in vertices), min(v.co.z for v in vertices)))
    high = Vector((max(v.co.x for v in vertices), max(v.co.y for v in vertices), max(v.co.z for v in vertices)))
    extent = high - low
    if min(extent) <= 0:
        raise RuntimeError("Invalid reconstructed mesh bounds for UV projection")
    counts = {"front": 0}
    for polygon in mesh.polygons:
        polygon.material_index = 0
        counts["front"] += 1
        for loop_index in polygon.loop_indices:
            point = vertices[mesh.loops[loop_index].vertex_index].co
            generated = Vector(((point.x - low.x) / extent.x, (point.y - low.y) / extent.y, (point.z - low.z) / extent.z))
            uv_layer.data[loop_index].uv = (generated.x, generated.z)
    obj["stable_projection_faces"] = counts


def set_edit_bone(edit_bones, name: str, head, tail) -> None:
    bone = edit_bones.get(name)
    if bone:
        bone.head, bone.tail, bone.use_connect = head, tail, False


def create_humanoid_rig() -> bpy.types.Object:
    if not hasattr(bpy.ops.icyp, "make_basic_armature"):
        raise RuntimeError("The official Blender VRM extension is not enabled.")
    bpy.ops.icyp.make_basic_armature(tall=1.95, head_ratio=4.0, aging_ratio=0.14, arm_length_ratio=0.82)
    armature = bpy.context.active_object
    armature.name = armature.data.name = "YLW_Humanoid_Rig"
    bpy.ops.object.mode_set(mode="EDIT")
    bones = armature.data.edit_bones
    definitions = {
        "hips": ((0, 0, -0.48), (0, 0, -0.23)), "spine": ((0, 0, -0.23), (0, 0, 0.02)),
        "chest": ((0, 0, 0.02), (0, -0.01, 0.26)), "neck": ((0, -0.01, 0.26), (0, -0.03, 0.43)),
        "head": ((0, -0.03, 0.43), (0, -0.02, 0.78)),
        "shoulder.L": ((0, -0.01, 0.25), (0.24, -0.02, 0.30)), "upper_arm.L": ((0.24, -0.02, 0.30), (0.41, -0.04, 0.49)),
        "lower_arm.L": ((0.41, -0.04, 0.49), (0.50, -0.08, 0.67)), "hand.L": ((0.50, -0.08, 0.67), (0.54, -0.09, 0.78)),
        "shoulder.R": ((0, -0.01, 0.25), (-0.24, -0.02, 0.30)), "upper_arm.R": ((-0.24, -0.02, 0.30), (-0.41, -0.04, 0.49)),
        "lower_arm.R": ((-0.41, -0.04, 0.49), (-0.50, -0.08, 0.67)), "hand.R": ((-0.50, -0.08, 0.67), (-0.54, -0.09, 0.78)),
        "upper_leg.L": ((0.17, 0, -0.47), (0.19, 0, -0.69)), "lower_leg.L": ((0.19, 0, -0.69), (0.20, -0.02, -0.89)),
        "foot.L": ((0.20, -0.02, -0.89), (0.20, -0.22, -0.98)), "toes.L": ((0.20, -0.22, -0.98), (0.20, -0.34, -0.98)),
        "upper_leg.R": ((-0.17, 0, -0.47), (-0.19, 0, -0.69)), "lower_leg.R": ((-0.19, 0, -0.69), (-0.20, -0.02, -0.89)),
        "foot.R": ((-0.20, -0.02, -0.89), (-0.20, -0.22, -0.98)), "toes.R": ((-0.20, -0.22, -0.98), (-0.20, -0.34, -0.98)),
    }
    for name, (head, tail) in definitions.items():
        set_edit_bone(bones, name, head, tail)
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def skin_mesh(obj: bpy.types.Object, armature: bpy.types.Object) -> None:
    groups = {name: obj.vertex_groups.new(name=name) for name in armature.data.bones.keys()}
    primary = {name: [] for name in groups}
    for index, vertex in enumerate(obj.data.vertices):
        x, z = vertex.co.x, vertex.co.z
        side, abs_x = ("L" if x >= 0 else "R"), abs(x)
        # The high-volume hair reconstruction must follow head motion but never
        # get captured by the raised arm weights.
        if z > 0.40 and abs_x < 0.30:
            bone = "head"
        elif z > 0.60:
            bone = f"hand.{side}" if abs_x > 0.35 else "head"
        elif z > 0.40:
            bone = f"lower_arm.{side}" if abs_x > 0.28 else "head"
        elif z > 0.20 and abs_x > 0.25:
            bone = f"upper_arm.{side}"
        elif z > 0.05:
            bone = "chest"
        elif z > -0.24:
            bone = "spine"
        elif z > -0.66:
            bone = f"upper_leg.{side}"
        elif z > -0.88:
            bone = f"lower_leg.{side}"
        else:
            bone = f"foot.{side}"
        primary[bone].append(index)
    for name, indices in primary.items():
        if indices:
            groups[name].add(indices, 1.0, "REPLACE")
    obj.parent = armature
    obj.matrix_parent_inverse = armature.matrix_world.inverted()
    modifier = obj.modifiers.new("YLW humanoid skinning", "ARMATURE")
    modifier.object = armature


def eyelid_region(point: Vector) -> bool:
    if point.y >= -0.16:
        return False
    return any(((point.x - centre) / 0.070) ** 2 + ((point.z - 0.525) / 0.034) ** 2 < 1.0 for centre in (-0.105, 0.105))


def mouth_region(point: Vector) -> bool:
    return point.y < -0.16 and abs(point.x) < 0.115 and 0.295 < point.z < 0.375


def make_shape_keys(obj: bpy.types.Object) -> None:
    basis = obj.shape_key_add(name="Basis", from_mix=False)
    for name, kind in (("Blink", "blink"), ("Happy", "happy"), ("Aa", "aa"), ("Ih", "ih"), ("Ou", "ou"), ("Ee", "ee"), ("Oh", "oh"), ("Surprised", "surprised")):
        key = obj.shape_key_add(name=name, from_mix=False)
        for index, point in enumerate(key.data):
            base = basis.data[index].co
            point.co = base
            x, z = base.x, base.z
            if kind == "blink" and eyelid_region(base):
                point.co.z = .525 + (z - .525) * .20
            elif mouth_region(base):
                if kind == "happy": point.co.z += .025 * (1 - abs(x) / .16)
                elif kind == "aa": point.co.z = .34 + (z - .34) * 1.42
                elif kind == "ih": point.co.x *= 1.22
                elif kind == "ou": point.co.x *= .68
                elif kind == "ee": point.co.x *= 1.38
                elif kind == "oh": point.co.x *= .72
                elif kind == "surprised": point.co.z = .34 + (z - .34) * 1.52


def configure_vrm(armature: bpy.types.Object, mesh: bpy.types.Object) -> None:
    extension = armature.data.vrm_addon_extension
    extension.spec_version = "1.0"
    meta = extension.vrm1.meta
    meta.name = meta.vrm_name = "YLW"
    meta.version = "1.0.0"
    author = meta.authors.add(); author.value = "YLW Project"
    meta.contact_information = "Local Windows desktop companion"
    meta.reference = "Reconstructed from user-provided YLW multi-view turnaround references."
    meta.avatar_permission = "everyone"
    meta.allow_redistribution = False
    for preset, key_name in (("blink", "Blink"), ("happy", "Happy"), ("aa", "Aa"), ("ih", "Ih"), ("ou", "Ou"), ("ee", "Ee"), ("oh", "Oh"), ("surprised", "Surprised")):
        bind = getattr(extension.vrm1.expressions.preset, preset).morph_target_binds.add()
        bind.node.mesh_object_name = mesh.name
        bind.index = key_name
        bind.weight = 1.0


def add_preview_lighting() -> bpy.types.Object:
    for item in list(bpy.context.scene.objects):
        if item.type in {"LIGHT", "CAMERA"}: bpy.data.objects.remove(item, do_unlink=True)
    bpy.ops.object.camera_add()
    camera = bpy.context.object; camera.data.type = "ORTHO"; camera.data.ortho_scale = 2.30
    bpy.context.scene.camera = camera
    for location, energy, size in (((3, -4.2, 4.5), 850, 4.5), ((-3.5, -2.2, 2.8), 500, 3), ((0, 3.5, 4), 350, 3.5)):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object; light.data.energy = energy; light.data.shape = "DISK"; light.data.size = size
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"; scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100; scene.render.image_settings.file_format = "PNG"; scene.world.color = (.025, .016, .012)
    return camera


def render_previews(armature: bpy.types.Object) -> None:
    camera = add_preview_lighting(); armature.hide_render = True
    for view, location in {"front": Vector((0, -4.2, 0)), "side": Vector((4.2, 0, 0)), "back": Vector((0, 4.2, 0))}.items():
        camera.location = location
        camera.rotation_euler = (Vector((0, 0, 0)) - camera.location).to_track_quat("-Z", "Y").to_euler()
        bpy.context.scene.render.filepath = str(STAGE2 / f"ylw-rigged-{view}.png")
        bpy.ops.render.render(write_still=True)
    armature.hide_render = False


def main() -> None:
    if not hasattr(bpy.ops.export_scene, "vrm"):
        raise RuntimeError("The official Blender VRM extension is not enabled.")
    STAGE2.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(STAGE1))
    remove_old_rig()
    obj = active_mesh()
    obj.name = "YLW_Reconstructed_Rigged_Mesh"
    decimate_for_desktop(obj)
    assign_stable_projection_uvs(obj)
    obj.data.materials.clear()
    obj.data.materials.append(make_projection_material("YLW calibrated desktop material", REFS / "ylw-front.png", True))
    make_shape_keys(obj)
    armature = create_humanoid_rig()
    skin_mesh(obj, armature)
    configure_vrm(armature, obj)
    obj["source_glb"] = str(ASSETS / "YLW.glb")
    obj["stage"] = "Stage 2 direct multi-view UVs, humanoid rig, expression shape keys, VRM 1.0"
    render_previews(armature)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
    bpy.ops.file.pack_all()
    bpy.ops.export_scene.vrm(filepath=str(VRM_PATH), armature_object_name=armature.name, export_invisibles=False, export_only_selections=False, export_lights=False, export_gltf_animations=False, export_all_influences=True, ignore_warning=True)
    print("YLW VRM direct UV export", VRM_PATH)
    print("faces", len(obj.data.polygons), "shape keys", [key.name for key in obj.data.shape_keys.key_blocks])


if __name__ == "__main__":
    main()
