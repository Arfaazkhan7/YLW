"""Stage 2: rig and export the approved Hunyuan-based YLW reconstruction as VRM 1.0.

This script intentionally starts from the Stage 1 reconstruction and never imports
or modifies the retired procedural avatar. The downloaded YLW.glb remains untouched.
"""
from __future__ import annotations

from array import array
import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
STAGE1 = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"
ASSET_DIR = ROOT / "assets" / "avatar"
STAGE2_DIR = ASSET_DIR / "stage2"
VRM_PATH = ASSET_DIR / "YLW.vrm"
BLEND_PATH = STAGE2_DIR / "YLW-rigged.blend"
TEXTURE_PATH = STAGE2_DIR / "YLW-baked-albedo.png"
EXPORT_UV_NAME = "YLW_ExportUV"
NAMES = ("Hair", "Skin", "Sweatshirt", "Jeans", "Accessories", "Shoes", "SideProjectionCleanup")
FALLBACKS = {
    "Hair": (0.060, 0.012, 0.005, 1.0),
    "Skin": (0.74, 0.30, 0.14, 1.0),
    "Sweatshirt": (0.82, 0.70, 0.57, 1.0),
    "Jeans": (0.30, 0.46, 0.68, 1.0),
    "Accessories": (0.88, 0.78, 0.66, 1.0),
    "Shoes": (0.93, 0.91, 0.87, 1.0),
    "SideProjectionCleanup": (0.060, 0.012, 0.005, 1.0),
}


def ensure_vrm_extension() -> None:
    if not hasattr(bpy.ops.export_scene, "vrm") or not hasattr(bpy.ops.icyp, "make_basic_armature"):
        raise RuntimeError("The official Blender VRM extension is not enabled.")


def active_mesh() -> bpy.types.Object:
    return max(
        (item for item in bpy.context.scene.objects if item.type == "MESH"),
        key=lambda item: len(item.data.polygons),
    )


def node_combine(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"])
    links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def image_texture(nodes, links, path: Path, vector, label: str):
    node = nodes.new("ShaderNodeTexImage")
    node.name = label
    node.label = label
    node.image = bpy.data.images.load(str(path), check_existing=True)
    node.interpolation = "Linear"
    links.new(vector, node.inputs["Vector"])
    return node


def mix_with_fallback(nodes, links, texture, fallback):
    mixed = nodes.new("ShaderNodeMixRGB")
    links.new(texture.outputs["Alpha"], mixed.inputs[0])
    links.new(fallback, mixed.inputs[1])
    links.new(texture.outputs["Color"], mixed.inputs[2])
    return mixed.outputs["Color"]


def make_bake_projection_material(category: str, alpha_only: bool = False) -> bpy.types.Material:
    """Bake the approved front projection for one semantic source material."""
    material = bpy.data.materials.new(f"YLW baked {category}")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    emission = nodes.new("ShaderNodeEmission")
    coordinate = nodes.new("ShaderNodeTexCoord")
    generated = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coordinate.outputs["Generated"], generated.inputs["Vector"])
    gx, gz = generated.outputs["X"], generated.outputs["Z"]
    front = image_texture(nodes, links, ROOT / "assets" / "references" / "ylw-front.png", node_combine(nodes, links, gx, gz), "Front turnaround")
    fallback = nodes.new("ShaderNodeRGB")
    fallback.outputs["Color"].default_value = FALLBACKS[category]
    front_color = mix_with_fallback(nodes, links, front, fallback.outputs["Color"])
    # The desktop camera is permanently front-facing.  The source correction is
    # intentionally a front-view approval asset; using side/back photographs on
    # adjacent surface normals projects a second face and limbs through the
    # character.  Bake the approved front material only, with its semantic
    # fallback, so the VRM preserves that exact visible character rather than
    # inventing unsupported texture detail on hidden surfaces.
    if alpha_only:
        opacity = nodes.new("ShaderNodeCombineColor")
        opacity.mode = "RGB"
        links.new(front.outputs["Alpha"], opacity.inputs[0])
        links.new(front.outputs["Alpha"], opacity.inputs[1])
        links.new(front.outputs["Alpha"], opacity.inputs[2])
        links.new(opacity.outputs["Color"], emission.inputs["Color"])
    else:
        links.new(front_color, emission.inputs["Color"])
    links.new(emission.outputs["Emission"], output.inputs["Surface"])
    return material


def make_bake_target(material: bpy.types.Material, image: bpy.types.Image) -> None:
    nodes = material.node_tree.nodes
    bake_target = nodes.new("ShaderNodeTexImage")
    bake_target.name = "YLW baked atlas target"
    bake_target.image = image
    nodes.active = bake_target


def merge_baked_alpha(color: bpy.types.Image, alpha: bpy.types.Image) -> None:
    """Transfer the opacity bake into the albedo PNG without modifying RGB."""
    color_pixels = array("f", [0.0]) * len(color.pixels)
    alpha_pixels = array("f", [0.0]) * len(alpha.pixels)
    color.pixels.foreach_get(color_pixels)
    alpha.pixels.foreach_get(alpha_pixels)
    for index in range(3, len(color_pixels), 4):
        color_pixels[index] = alpha_pixels[index - 3]
    color.pixels.foreach_set(color_pixels)
    color.update()
    color.save()


def bake_texture(obj: bpy.types.Object) -> bpy.types.Image:
    """Bake the front approval materials and their alpha masks into export UVs."""
    STAGE2_DIR.mkdir(parents=True, exist_ok=True)
    if TEXTURE_PATH.exists():
        TEXTURE_PATH.unlink()
    face_categories = [min(polygon.material_index, len(NAMES) - 1) for polygon in obj.data.polygons]
    image = bpy.data.images.new("YLW baked multi-view albedo", width=2048, height=2048, alpha=True)
    image.filepath_raw = str(TEXTURE_PATH)
    image.file_format = "PNG"
    image.colorspace_settings.name = "sRGB"
    alpha = bpy.data.images.new("YLW baked front alpha", width=2048, height=2048, alpha=False)

    def assign_bake_materials(alpha_only: bool, target: bpy.types.Image) -> None:
        obj.data.materials.clear()
        for category in NAMES:
            material = make_bake_projection_material(category, alpha_only)
            obj.data.materials.append(material)
            make_bake_target(material, target)
        for polygon, category in zip(obj.data.polygons, face_categories):
            polygon.material_index = category

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    scene.render.bake.margin = 8
    scene.render.bake.use_clear = True
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    assign_bake_materials(False, image)
    bpy.ops.object.bake(type="EMIT")
    assign_bake_materials(True, alpha)
    bpy.ops.object.bake(type="EMIT")
    merge_baked_alpha(image, alpha)
    return image


def create_export_uv_atlas(obj: bpy.types.Object) -> None:
    """Create UVs suitable for a single baked VRM texture.

    Stage 1's texture coordinates intentionally overlap because each original
    material was view-projected independently.  A direct single-texture bake
    into those UVs overwrites unrelated surface regions.  The resulting atlas
    looked correct head-on but produced black/white shards and repeated faces
    from other directions.  A fresh, non-overlapping atlas is required before
    the projection material is baked for glTF/VRM.
    """
    mesh = obj.data
    previous = mesh.uv_layers.get(EXPORT_UV_NAME)
    if previous:
        mesh.uv_layers.remove(previous)
    export_uv = mesh.uv_layers.new(name=EXPORT_UV_NAME)
    export_uv_index = list(mesh.uv_layers).index(export_uv)
    mesh.uv_layers.active_index = export_uv_index
    mesh.uv_layers.active_render = export_uv
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(66.0),
        island_margin=0.0025,
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh.uv_layers.active_index = export_uv_index
    mesh.uv_layers.active_render = export_uv
    if mesh.uv_layers.active is None or mesh.uv_layers.active.name != EXPORT_UV_NAME:
        raise RuntimeError("The VRM export UV atlas could not be made active for baking.")


def retain_export_uv_atlas(obj: bpy.types.Object) -> None:
    """Leave the baked asset with precisely the UV channel its material uses."""
    mesh = obj.data
    for layer in list(mesh.uv_layers):
        if layer.name != EXPORT_UV_NAME:
            mesh.uv_layers.remove(layer)
    mesh.uv_layers.active_index = 0
    mesh.uv_layers.active_render = mesh.uv_layers[0]


def make_final_material(image: bpy.types.Image) -> bpy.types.Material:
    material = bpy.data.materials.new("YLW baked PBR material")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    shader = nodes.new("ShaderNodeBsdfPrincipled")
    shader.inputs["Roughness"].default_value = 0.64
    shader.inputs["Specular IOR Level"].default_value = 0.18
    coordinate = nodes.new("ShaderNodeTexCoord")
    texture = nodes.new("ShaderNodeTexImage")
    texture.name = "YLW baked albedo"
    texture.image = image
    texture.interpolation = "Linear"
    texture.projection = "FLAT"
    links.new(coordinate.outputs["UV"], texture.inputs["Vector"])
    links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    links.new(texture.outputs["Alpha"], shader.inputs["Alpha"])
    links.new(shader.outputs["BSDF"], output.inputs["Surface"])
    return material


def vertex_categories(mesh: bpy.types.Mesh) -> list[int]:
    """Return each vertex's dominant Stage 1 semantic face category."""
    counts = array("I", [0]) * (len(mesh.vertices) * len(NAMES))
    for face in mesh.polygons:
        category = min(face.material_index, len(NAMES) - 1)
        for vertex in face.vertices:
            counts[vertex * len(NAMES) + category] += 1
    result = []
    for vertex in range(len(mesh.vertices)):
        offset = vertex * len(NAMES)
        result.append(max(range(len(NAMES)), key=lambda category: counts[offset + category]))
    return result


def set_edit_bone(edit_bones, name: str, head, tail) -> None:
    bone = edit_bones.get(name)
    if not bone:
        return
    bone.head = head
    bone.tail = tail
    bone.use_connect = False


def create_humanoid_rig() -> bpy.types.Object:
    bpy.ops.icyp.make_basic_armature(tall=1.95, head_ratio=4.0, aging_ratio=0.14, arm_length_ratio=0.82)
    armature = bpy.context.active_object
    armature.name = "YLW_Humanoid_Rig"
    armature.data.name = "YLW_Humanoid_Rig"
    bpy.ops.object.mode_set(mode="EDIT")
    bones = armature.data.edit_bones
    definitions = {
        "hips": ((0, 0, -0.48), (0, 0, -0.23)),
        "spine": ((0, 0, -0.23), (0, 0, 0.02)),
        "chest": ((0, 0, 0.02), (0, -0.01, 0.26)),
        "neck": ((0, -0.01, 0.26), (0, -0.03, 0.43)),
        "head": ((0, -0.03, 0.43), (0, -0.02, 0.78)),
        "shoulder.L": ((0, -0.01, 0.25), (0.24, -0.02, 0.30)),
        "upper_arm.L": ((0.24, -0.02, 0.30), (0.41, -0.04, 0.49)),
        "lower_arm.L": ((0.41, -0.04, 0.49), (0.50, -0.08, 0.67)),
        "hand.L": ((0.50, -0.08, 0.67), (0.54, -0.09, 0.78)),
        "shoulder.R": ((0, -0.01, 0.25), (-0.24, -0.02, 0.30)),
        "upper_arm.R": ((-0.24, -0.02, 0.30), (-0.41, -0.04, 0.49)),
        "lower_arm.R": ((-0.41, -0.04, 0.49), (-0.50, -0.08, 0.67)),
        "hand.R": ((-0.50, -0.08, 0.67), (-0.54, -0.09, 0.78)),
        "upper_leg.L": ((0.17, 0, -0.47), (0.19, 0, -0.69)),
        "lower_leg.L": ((0.19, 0, -0.69), (0.20, -0.02, -0.89)),
        "foot.L": ((0.20, -0.02, -0.89), (0.20, -0.22, -0.98)),
        "toes.L": ((0.20, -0.22, -0.98), (0.20, -0.34, -0.98)),
        "upper_leg.R": ((-0.17, 0, -0.47), (-0.19, 0, -0.69)),
        "lower_leg.R": ((-0.19, 0, -0.69), (-0.20, -0.02, -0.89)),
        "foot.R": ((-0.20, -0.02, -0.89), (-0.20, -0.22, -0.98)),
        "toes.R": ((-0.20, -0.22, -0.98), (-0.20, -0.34, -0.98)),
    }
    for name, (head, tail) in definitions.items():
        set_edit_bone(bones, name, head, tail)
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def group_add(groups, name: str, indices: list[int], weight: float = 1.0) -> None:
    if indices:
        groups[name].add(indices, weight, "REPLACE")


def skin_mesh(obj: bpy.types.Object, armature: bpy.types.Object, categories: list[int]) -> None:
    mesh = obj.data
    vertices = mesh.vertices
    groups = {name: obj.vertex_groups.new(name=name) for name in armature.data.bones.keys()}
    primary: dict[str, list[int]] = {name: [] for name in groups}
    blends: list[tuple[int, str, str, float]] = []
    for index, vertex in enumerate(vertices):
        point = vertex.co
        category = categories[index]
        x, z = point.x, point.z
        side = "L" if x >= 0 else "R"
        abs_x = abs(x)
        # Hair/bow remains anchored to the head so arm animation cannot pull strands.
        if category in (0, 4, 6):
            bone = "head"
        elif category == 5:
            bone = f"foot.{side}"
        elif category == 3:
            if z < -0.87:
                bone = f"foot.{side}"
                if z > -0.93:
                    blends.append((index, f"lower_leg.{side}", f"foot.{side}", (z + 0.93) / 0.06))
            elif z < -0.66:
                bone = f"lower_leg.{side}"
                if z > -0.72:
                    blends.append((index, f"upper_leg.{side}", f"lower_leg.{side}", (z + 0.72) / 0.06))
            else:
                bone = f"upper_leg.{side}"
        elif category == 1 and z > 0.40 and abs_x < 0.30:
            bone = "head"
        elif abs_x > 0.25 and z > 0.20:
            if z > 0.67:
                bone = f"hand.{side}"
            elif z > 0.45:
                bone = f"lower_arm.{side}"
                if z < 0.51:
                    blends.append((index, f"upper_arm.{side}", f"lower_arm.{side}", (z - 0.45) / 0.06))
            else:
                bone = f"upper_arm.{side}"
        elif z > 0.32:
            bone = "neck" if z > 0.39 else "chest"
        elif z > 0.02:
            bone = "chest"
            if z < 0.08:
                blends.append((index, "spine", "chest", (z - 0.02) / 0.06))
        elif z > -0.24:
            bone = "spine"
            if z < -0.18:
                blends.append((index, "hips", "spine", (z + 0.24) / 0.06))
        else:
            bone = "hips"
        primary[bone].append(index)
    for name, indices in primary.items():
        group_add(groups, name, indices)
    for index, lower, upper, weight in blends:
        weight = min(1.0, max(0.0, weight))
        groups[lower].add([index], 1.0 - weight, "REPLACE")
        groups[upper].add([index], weight, "REPLACE")
    obj.parent = armature
    obj.matrix_parent_inverse = armature.matrix_world.inverted()
    modifier = obj.modifiers.new("YLW humanoid skinning", "ARMATURE")
    modifier.object = armature


def eyelid_region(point: Vector) -> bool:
    """Only deform the painted eye ovals; never forehead, hair, or brows."""
    if point.y >= -0.16:
        return False
    return any(((point.x - centre) / 0.070) ** 2 + ((point.z - 0.525) / 0.034) ** 2 < 1.0 for centre in (-0.105, 0.105))


def mouth_region(point: Vector) -> bool:
    return point.y < -0.16 and abs(point.x) < 0.115 and 0.295 < point.z < 0.375


def make_shape_keys(obj: bpy.types.Object) -> None:
    mesh = obj.data
    basis = obj.shape_key_add(name="Basis", from_mix=False)
    configurations = {
        "Blink": "blink",
        "Happy": "happy",
        "Aa": "aa",
        "Ih": "ih",
        "Ou": "ou",
        "Ee": "ee",
        "Oh": "oh",
        "Surprised": "surprised",
    }
    for name, kind in configurations.items():
        key = obj.shape_key_add(name=name, from_mix=False)
        for index, point in enumerate(key.data):
            base = basis.data[index].co
            point.co = base
            x, z = base.x, base.z
            if kind == "blink" and eyelid_region(base):
                # Local vertical closure keeps brows, pupils, fringe, and the
                # surrounding facial surface at their rest positions.
                point.co.z = 0.525 + (z - 0.525) * 0.20
            elif mouth_region(base):
                center = 0.34
                if kind == "happy":
                    point.co.z += .025 * (1.0 - abs(x) / .16)
                    point.co.x *= 1.10
                elif kind == "aa":
                    point.co.z = center + (z - center) * 1.42
                    point.co.x *= .86
                elif kind == "ih":
                    point.co.z = center + (z - center) * .65
                    point.co.x *= 1.22
                elif kind == "ou":
                    point.co.z = center + (z - center) * 1.16
                    point.co.x *= .68
                elif kind == "ee":
                    point.co.z = center + (z - center) * .55
                    point.co.x *= 1.38
                elif kind == "oh":
                    point.co.z = center + (z - center) * 1.28
                    point.co.x *= .72
                elif kind == "surprised":
                    point.co.z = center + (z - center) * 1.52
                    point.co.x *= .68


def bind_expression(expression, mesh: bpy.types.Object, key: str) -> None:
    bind = expression.morph_target_binds.add()
    bind.node.mesh_object_name = mesh.name
    bind.index = key
    bind.weight = 1.0


def configure_vrm(armature: bpy.types.Object, mesh: bpy.types.Object) -> None:
    extension = armature.data.vrm_addon_extension
    extension.spec_version = "1.0"
    meta = extension.vrm1.meta
    meta.name = "YLW"
    meta.vrm_name = "YLW"
    meta.version = "1.0.0"
    author = meta.authors.add()
    author.value = "YLW Project"
    meta.contact_information = "Local Windows desktop companion"
    meta.reference = "Reconstructed from user-provided YLW multi-view turnaround references."
    meta.avatar_permission = "everyone"
    meta.allow_redistribution = False
    presets = extension.vrm1.expressions.preset
    for preset, key in (("blink", "Blink"), ("happy", "Happy"), ("aa", "Aa"), ("ih", "Ih"), ("ou", "Ou"), ("ee", "Ee"), ("oh", "Oh"), ("surprised", "Surprised")):
        bind_expression(getattr(presets, preset), mesh, key)
    presets.blink.is_binary = False


def add_preview_lighting() -> bpy.types.Object:
    for item in list(bpy.context.scene.objects):
        if item.type in {"LIGHT", "CAMERA"}:
            bpy.data.objects.remove(item, do_unlink=True)
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.name = "YLW Stage 2 preview camera"
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 2.30
    bpy.context.scene.camera = camera
    for location, energy, size in (((3,-4.2,4.5),850,4.5),((-3.5,-2.2,2.8),500,3),((0,3.5,4),350,3.5)):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy, light.data.shape, light.data.size = energy, "DISK", size
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.world.color = (0.025, 0.016, 0.012)
    return camera


def render_previews(obj: bpy.types.Object, armature: bpy.types.Object) -> None:
    STAGE2_DIR.mkdir(parents=True, exist_ok=True)
    camera = add_preview_lighting()
    armature.hide_render = True
    scene = bpy.context.scene
    for view, location in {"front":Vector((0,-4.2,0)), "side":Vector((4.2,0,0)), "back":Vector((0,4.2,0))}.items():
        camera.location = location
        camera.rotation_euler = (Vector((0,0,0))-camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(STAGE2_DIR / f"ylw-rigged-{view}.png")
        bpy.ops.render.render(write_still=True)
    armature.hide_render = False


def run_pose_sanity_check(armature: bpy.types.Object) -> None:
    bpy.context.view_layer.objects.active = armature
    armature.select_set(True)
    bpy.ops.object.mode_set(mode="POSE")
    bone = armature.pose.bones.get("lower_arm.L")
    if not bone:
        raise RuntimeError("Required VRM lower_arm.L bone is absent")
    bone.rotation_mode = "XYZ"
    bone.rotation_euler.x = 0.12
    bpy.context.view_layer.update()
    bone.rotation_euler = (0, 0, 0)
    bpy.ops.object.mode_set(mode="OBJECT")


def main() -> None:
    ensure_vrm_extension()
    STAGE2_DIR.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(STAGE1))
    obj = active_mesh()
    source_faces = len(obj.data.polygons)
    # The Stage 1 mesh carries dense, view-corrected topology.  Collapsing it
    # before baking folds its thin side-view features across unrelated UV
    # islands.  That was the source of the black/white shards in the VRM, so
    # this export intentionally preserves every source face.
    categories = vertex_categories(obj.data)
    create_export_uv_atlas(obj)
    baked = bake_texture(obj)
    retain_export_uv_atlas(obj)
    final_material = make_final_material(baked)
    obj.data.materials.clear()
    obj.data.materials.append(final_material)
    for face in obj.data.polygons:
        face.material_index = 0
    make_shape_keys(obj)
    armature = create_humanoid_rig()
    skin_mesh(obj, armature, categories)
    configure_vrm(armature, obj)
    run_pose_sanity_check(armature)
    obj.name = "YLW_Reconstructed_Rigged_Mesh"
    obj["source_stage1"] = str(STAGE1)
    obj["source_glb"] = str(ASSET_DIR / "YLW.glb")
    obj["stage"] = "Stage 2: baked multi-view texture, humanoid rig, facial shape keys, VRM 1.0"
    obj["faces_before_export"] = source_faces
    obj["faces_after_export"] = len(obj.data.polygons)
    obj["source_topology_preserved"] = len(obj.data.polygons) == source_faces
    obj["export_uv"] = EXPORT_UV_NAME
    render_previews(obj, armature)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
    bpy.ops.file.pack_all()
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
    print("source faces", source_faces)
    print("rigged faces", len(obj.data.polygons))
    print("shape keys", [key.name for key in obj.data.shape_keys.key_blocks])
    print("blend", BLEND_PATH)
    print("vrm", VRM_PATH)


if __name__ == "__main__":
    main()
