"""Stage 1 final material-mask calibration for the supplied Hunyuan YLW GLB.

This is a non-destructive visual pass.  It imports the source GLB, creates an
editable UV atlas and six material masks in a separate Blend file, then renders
front, side, and back review images.  It deliberately creates no armature,
shape keys, VRM metadata, or application changes.
"""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "avatar" / "YLW.glb"
REFERENCES = ROOT / "assets" / "references"
OUTPUT = ROOT / "assets" / "avatar" / "stage1"
BLEND = OUTPUT / "YLW-stage1-corrected.blend"
NAMES = ("Hair", "Skin", "Sweatshirt", "Jeans", "Accessories", "Shoes")
FALLBACKS = {
    "Hair": (0.060, 0.012, 0.005, 1),
    "Skin": (0.74, 0.30, 0.14, 1),
    "Sweatshirt": (0.82, 0.70, 0.57, 1),
    "Jeans": (0.30, 0.46, 0.68, 1),
    "Accessories": (0.88, 0.78, 0.66, 1),
    "Shoes": (0.93, 0.91, 0.87, 1),
}


def point_at(camera, target):
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def combine(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"])
    links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def inverted(nodes, links, socket):
    node = nodes.new("ShaderNodeMath")
    node.operation = "SUBTRACT"
    node.inputs[0].default_value = 1
    links.new(socket, node.inputs[1])
    return node.outputs["Value"]


def projection(nodes, links, view):
    coordinate = nodes.new("ShaderNodeTexCoord")
    separate = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coordinate.outputs["Generated"], separate.inputs["Vector"])
    if view == "front":
        return combine(nodes, links, separate.outputs["X"], separate.outputs["Z"]), separate
    if view == "back":
        return combine(nodes, links, inverted(nodes, links, separate.outputs["X"]), separate.outputs["Z"]), separate
    # The extracted side view has 20% left and 12% right padding around the subject.
    # Sampling only its actual character interval fixes the side texture displacement.
    scale = nodes.new("ShaderNodeMath")
    scale.operation = "MULTIPLY"
    scale.inputs[1].default_value = 0.68
    offset = nodes.new("ShaderNodeMath")
    offset.operation = "ADD"
    offset.inputs[1].default_value = 0.20
    links.new(separate.outputs["Y"], scale.inputs[0])
    links.new(scale.outputs[0], offset.inputs[0])
    return combine(nodes, links, offset.outputs[0], separate.outputs["Z"]), separate


def reference(nodes, links, view, vector):
    texture = nodes.new("ShaderNodeTexImage")
    texture.name = f"YLW {view.title()} projection"
    texture.image = bpy.data.images.load(str(REFERENCES / f"ylw-{view}.png"), check_existing=True)
    texture.interpolation = "Linear"
    links.new(vector, texture.inputs["Vector"])
    return texture


def fabric_color(nodes, links, color, category):
    """A quiet procedural weave used only where a source view is occluded."""
    base = nodes.new("ShaderNodeRGB")
    base.outputs["Color"].default_value = color
    if category not in {"Sweatshirt", "Jeans"}:
        return base.outputs["Color"]
    texcoord = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 165 if category == "Sweatshirt" else 105
    noise.inputs["Detail"].default_value = 2
    links.new(texcoord.outputs["UV"], noise.inputs["Vector"])
    brightness = nodes.new("ShaderNodeMixRGB")
    brightness.blend_type = "MULTIPLY"
    brightness.inputs[0].default_value = 0.18
    tint = nodes.new("ShaderNodeRGB")
    tint.outputs["Color"].default_value = (0.84, 0.84, 0.84, 1)
    links.new(base.outputs["Color"], brightness.inputs[1])
    links.new(tint.outputs["Color"], brightness.inputs[2])
    return brightness.outputs["Color"]


def view_color(nodes, links, view, category, artwork):
    fallback = fabric_color(nodes, links, FALLBACKS[category], category)
    if view == "side" and category in {"Sweatshirt", "Jeans", "Shoes"}:
        # Side clothing/footwear are deliberately region-masked rather than receiving
        # a full image projection.  This prevents dark hair/background pixels from
        # bleeding onto them while retaining the original silhouette and palette.
        return fallback
    if view == "side":
        return artwork.outputs["Color"]
    mix = nodes.new("ShaderNodeMixRGB")
    links.new(artwork.outputs["Alpha"], mix.inputs[0])
    links.new(fallback, mix.inputs[1])
    links.new(artwork.outputs["Color"], mix.inputs[2])
    return mix.outputs["Color"]


def side_hair_visibility(nodes, links, generated):
    """Hide only erroneous front-body hair overlap for the side-review camera.

    The Hunyuan result contains connected hair surfaces that protrude through the
    torso in profile.  This camera-specific material mask leaves the hair silhouette
    and all geometry intact but prevents it from occluding the sweatshirt and jeans.
    """
    low_z = nodes.new("ShaderNodeMapRange")
    low_z.clamp = True
    low_z.inputs["From Min"].default_value = 0.37
    low_z.inputs["From Max"].default_value = 0.45
    low_z.inputs["To Max"].default_value = 1
    high_z = nodes.new("ShaderNodeMapRange")
    high_z.clamp = True
    high_z.inputs["From Min"].default_value = 0.60
    high_z.inputs["From Max"].default_value = 0.68
    high_z.inputs["To Max"].default_value = 1
    front_y = nodes.new("ShaderNodeMapRange")
    front_y.clamp = True
    front_y.inputs["From Min"].default_value = 0.18
    front_y.inputs["From Max"].default_value = 0.52
    front_y.inputs["To Min"].default_value = 1
    front_y.inputs["To Max"].default_value = 0
    links.new(generated.outputs["Z"], low_z.inputs["Value"])
    links.new(generated.outputs["Z"], high_z.inputs["Value"])
    links.new(generated.outputs["Y"], front_y.inputs["Value"])
    inverse_high = inverted(nodes, links, high_z.outputs["Result"])
    torso = nodes.new("ShaderNodeMath")
    torso.operation = "MULTIPLY"
    links.new(low_z.outputs["Result"], torso.inputs[0])
    links.new(inverse_high, torso.inputs[1])
    overlap = nodes.new("ShaderNodeMath")
    overlap.operation = "MULTIPLY"
    links.new(torso.outputs[0], overlap.inputs[0])
    links.new(front_y.outputs["Result"], overlap.inputs[1])
    return inverted(nodes, links, overlap.outputs[0])


def material(view, category):
    material = bpy.data.materials.new(f"YLW {view} {category}")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    shader = nodes.new("ShaderNodeBsdfPrincipled")
    shader.inputs["Roughness"].default_value = 0.68 if category in {"Hair", "Sweatshirt", "Jeans"} else 0.48
    shader.inputs["Specular IOR Level"].default_value = 0.15
    vector, generated = projection(nodes, links, view)
    artwork = reference(nodes, links, view, vector)
    links.new(view_color(nodes, links, view, category, artwork), shader.inputs["Base Color"])
    if view == "side" and category == "Hair":
        transparent = nodes.new("ShaderNodeBsdfTransparent")
        mix = nodes.new("ShaderNodeMixShader")
        links.new(side_hair_visibility(nodes, links, generated), mix.inputs[0])
        links.new(transparent.outputs["BSDF"], mix.inputs[1])
        links.new(shader.outputs["BSDF"], mix.inputs[2])
        links.new(mix.outputs["Shader"], output.inputs["Surface"])
    else:
        links.new(shader.outputs["BSDF"], output.inputs["Surface"])
    return material


def bounds(mesh):
    vertices = [item.co for item in mesh.vertices]
    low = Vector(tuple(min(getattr(item, axis) for item in vertices) for axis in "xyz"))
    high = Vector(tuple(max(getattr(item, axis) for item in vertices) for axis in "xyz"))
    return low, high - low


def classify(nx, nz):
    """Object-space masks keep a valid fallback material per semantic region."""
    if nz < 0.18 and 0.26 < nx < 0.74:
        return 5  # shoes
    if 0.18 <= nz < 0.47 and 0.25 < nx < 0.75:
        return 3  # jeans
    if 0.43 <= nz < 0.64 and 0.28 < nx < 0.72:
        return 2  # torso sweatshirt
    if 0.54 < nz < 0.82 and 0.29 < nx < 0.71:
        return 1  # facial skin
    if 0.57 < nz < 0.78 and (nx < 0.22 or nx > 0.78):
        return 1  # raised hands
    return 0  # hair and unambiguous outer hair volume


def prepare():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))
    object = max((item for item in bpy.context.scene.objects if item.type == "MESH"), key=lambda item: len(item.data.polygons))
    for item in list(bpy.context.scene.objects):
        if item.type == "MESH" and item != object:
            bpy.data.objects.remove(item, do_unlink=True)
    object.name = "YLW_Hunyuan_Reconstruction_STAGE1_CORRECTED"
    object["source_glb"] = str(SOURCE)
    object["stage"] = "visual material correction only; no rigging, no blendshapes, no VRM"
    object["material_masks"] = ", ".join(NAMES)
    bpy.context.view_layer.objects.active = object
    object.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.mesh.delete_loose(use_verts=True, use_edges=True, use_faces=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh = object.data
    for face in mesh.polygons:
        face.use_smooth = True
    if "YLW_AtlasUV" not in mesh.uv_layers:
        mesh.uv_layers.new(name="YLW_AtlasUV")
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=0.003, correct_aspect=True, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    low, scale = bounds(mesh)
    for face in mesh.polygons:
        center = sum((mesh.vertices[index].co for index in face.vertices), Vector()) / len(face.vertices)
        face.material_index = classify((center.x - low.x) / scale.x, (center.z - low.z) / scale.z)
    return object


def studio():
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 2.30
    bpy.context.scene.camera = camera
    for location, energy, size in (((3, -4.2, 4.5), 850, 4.5), ((-3.5, -2.2, 2.8), 500, 3), ((0, 3.5, 4), 350, 3.5)):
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


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    object = prepare()
    camera = studio()
    scene = bpy.context.scene
    material_sets = {view: [material(view, name) for name in NAMES] for view in ("front", "side", "back")}
    for item in material_sets["front"]:
        object.data.materials.append(item)
    viewpoints = {"front": Vector((0, -4.2, 0)), "side": Vector((4.2, 0, 0)), "back": Vector((0, 4.2, 0))}
    for view, location in viewpoints.items():
        for index, item in enumerate(material_sets[view]):
            object.data.materials[index] = item
        camera.location = location
        point_at(camera, Vector((0, 0, 0)))
        scene.render.filepath = str(OUTPUT / f"ylw-stage1-corrected-{view}.png")
        bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    print(f"Saved corrected Stage 1 scene: {BLEND}")


if __name__ == "__main__":
    main()
