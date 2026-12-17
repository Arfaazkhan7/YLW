"""Stage 1 only: texture/render the Hunyuan YLW GLB without changing the source asset.

This imports the user-provided reconstruction, creates a separate .blend scene with
front/back/side artwork projections, and renders approval previews. It intentionally
does not add a rig, retopology, shape keys, or VRM export.
"""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
SOURCE_GLB = ROOT / "assets" / "avatar" / "YLW.glb"
REFERENCE_DIR = ROOT / "assets" / "references"
OUTPUT_DIR = ROOT / "assets" / "avatar" / "stage1"
BLEND_PATH = OUTPUT_DIR / "YLW-stage1-visual.blend"


def point_at(camera: bpy.types.Object, target: Vector) -> None:
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def image_node(nodes, links, image_path: Path, vector_socket, label: str):
    node = nodes.new("ShaderNodeTexImage")
    node.name = label
    node.label = label
    node.image = bpy.data.images.load(str(image_path), check_existing=True)
    node.interpolation = "Linear"
    links.new(vector_socket, node.inputs["Vector"])
    return node


def invert(nodes, links, source):
    node = nodes.new("ShaderNodeMath")
    node.operation = "SUBTRACT"
    node.inputs[0].default_value = 1.0
    links.new(source, node.inputs[1])
    return node.outputs[0]


def combine(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"])
    links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def directional_weight(nodes, links, normal_component, *, inverse_component: bool = False):
    source = invert(nodes, links, normal_component) if inverse_component else normal_component
    clamp = nodes.new("ShaderNodeMapRange")
    clamp.clamp = True
    clamp.inputs["From Min"].default_value = 0.0
    clamp.inputs["From Max"].default_value = 0.72
    clamp.inputs["To Min"].default_value = 0.0
    clamp.inputs["To Max"].default_value = 1.0
    links.new(source, clamp.inputs["Value"])
    return clamp.outputs["Result"]


def texture_material() -> bpy.types.Material:
    mat = bpy.data.materials.new("YLW multiview artwork projection")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()

    output = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.62
    bsdf.inputs["Specular IOR Level"].default_value = 0.18
    links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])

    texcoord = nodes.new("ShaderNodeTexCoord")
    separate_generated = nodes.new("ShaderNodeSeparateXYZ")
    links.new(texcoord.outputs["Generated"], separate_generated.inputs["Vector"])
    gx = separate_generated.outputs["X"]
    gy = separate_generated.outputs["Y"]
    gz = separate_generated.outputs["Z"]
    inv_x = invert(nodes, links, gx)

    # The GLB is normalized to a unit bounding box. These three projections map the
    # original turnarounds by view direction, preserving facial and clothing artwork.
    front = image_node(nodes, links, REFERENCE_DIR / "ylw-front.png", combine(nodes, links, gx, gz), "Front artwork projection")
    back = image_node(nodes, links, REFERENCE_DIR / "ylw-back.png", combine(nodes, links, inv_x, gz), "Back artwork projection")
    side = image_node(nodes, links, REFERENCE_DIR / "ylw-side.png", combine(nodes, links, gy, gz), "Side artwork projection")

    geometry = nodes.new("ShaderNodeNewGeometry")
    normal = nodes.new("ShaderNodeSeparateXYZ")
    links.new(geometry.outputs["Normal"], normal.inputs["Vector"])
    front_weight = directional_weight(nodes, links, normal.outputs["Y"], inverse_component=True)
    back_weight = directional_weight(nodes, links, normal.outputs["Y"])
    side_weight = directional_weight(nodes, links, normal.outputs["X"])

    # Transparent front/back turnarounds only contribute where their alpha contains the character.
    front_alpha = nodes.new("ShaderNodeMath")
    front_alpha.operation = "MULTIPLY"
    links.new(front_weight, front_alpha.inputs[0])
    links.new(front.outputs["Alpha"], front_alpha.inputs[1])
    back_alpha = nodes.new("ShaderNodeMath")
    back_alpha.operation = "MULTIPLY"
    links.new(back_weight, back_alpha.inputs[0])
    links.new(back.outputs["Alpha"], back_alpha.inputs[1])

    base = nodes.new("ShaderNodeRGB")
    base.outputs[0].default_value = (0.26, 0.12, 0.07, 1.0)
    side_mix = nodes.new("ShaderNodeMixRGB")
    links.new(side_weight, side_mix.inputs[0])
    links.new(base.outputs[0], side_mix.inputs[1])
    links.new(side.outputs["Color"], side_mix.inputs[2])
    back_mix = nodes.new("ShaderNodeMixRGB")
    links.new(back_alpha.outputs[0], back_mix.inputs[0])
    links.new(side_mix.outputs[0], back_mix.inputs[1])
    links.new(back.outputs["Color"], back_mix.inputs[2])
    front_mix = nodes.new("ShaderNodeMixRGB")
    links.new(front_alpha.outputs[0], front_mix.inputs[0])
    links.new(back_mix.outputs[0], front_mix.inputs[1])
    links.new(front.outputs["Color"], front_mix.inputs[2])
    links.new(front_mix.outputs[0], bsdf.inputs["Base Color"])
    return mat


def approval_view_material(view: str) -> bpy.types.Material:
    """One matching reference projection per approval camera.

    The reconstruction has self-intersecting hair volumes, so normal-based blending
    exposes artwork from the wrong side. A camera-specific projection is the honest
    way to compare each reconstructed silhouette with its supplied turnaround view.
    """
    image_by_view = {
        "front": REFERENCE_DIR / "ylw-front.png",
        "side": REFERENCE_DIR / "ylw-side.png",
        "back": REFERENCE_DIR / "ylw-back.png",
    }
    mat = bpy.data.materials.new(f"YLW Stage 1 {view.title()} artwork")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.68
    bsdf.inputs["Specular IOR Level"].default_value = 0.14
    texcoord = nodes.new("ShaderNodeTexCoord")
    separate = nodes.new("ShaderNodeSeparateXYZ")
    links.new(texcoord.outputs["Generated"], separate.inputs["Vector"])
    gx, gy, gz = separate.outputs["X"], separate.outputs["Y"], separate.outputs["Z"]
    if view == "front":
        vector = combine(nodes, links, gx, gz)
    elif view == "back":
        vector = combine(nodes, links, invert(nodes, links, gx), gz)
    else:
        vector = combine(nodes, links, gy, gz)
    artwork = image_node(nodes, links, image_by_view[view], vector, f"{view.title()} approval artwork")
    fallback = nodes.new("ShaderNodeRGB")
    # Transparent pixels in front/back turnarounds represent the surrounding hair volume,
    # not a black texture. Keep the reconstructed volume warm dark-brown in those areas.
    fallback.outputs["Color"].default_value = (0.065, 0.014, 0.006, 1.0)
    color_mix = nodes.new("ShaderNodeMixRGB")
    links.new(artwork.outputs["Alpha"], color_mix.inputs[0])
    links.new(fallback.outputs["Color"], color_mix.inputs[1])
    links.new(artwork.outputs["Color"], color_mix.inputs[2])
    links.new(color_mix.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    return mat


def stage1_scene() -> bpy.types.Object:
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(SOURCE_GLB))
    mesh = next(obj for obj in bpy.context.scene.objects if obj.type == "MESH" and len(obj.data.polygons) > 1000)
    mesh.name = "YLW_Hunyuan_Reconstruction_STAGE1"
    mesh["source_glb"] = str(SOURCE_GLB)
    mesh["stage"] = "visual appearance only; no rigging or topology changes"
    # Hunyuan output contains some mixed winding. Repair normals on this imported copy,
    # never on the original GLB, so directional artwork projections select the correct view.
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = mesh
    mesh.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    for polygon in mesh.data.polygons:
        polygon.use_smooth = True
    for obj in list(bpy.context.scene.objects):
        if obj.type == "MESH" and obj != mesh:
            bpy.data.objects.remove(obj, do_unlink=True)
    mesh.data.materials.clear()
    # Keep the multiview blend in the editable scene for later texture baking, but
    # approval renders use their matching camera projection below.
    mesh.data.materials.append(texture_material())
    return mesh


def add_studio() -> bpy.types.Object:
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    for location, energy, size in (
        ((3.0, -4.2, 4.5), 850, 4.5),
        ((-3.5, -2.2, 2.8), 500, 3.0),
        ((0.0, 3.5, 4.0), 350, 3.5),
    ):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = energy
        light.data.shape = "DISK"
        light.data.size = size
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.world.color = (0.025, 0.016, 0.012)
    return camera


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    mesh = stage1_scene()
    camera = add_studio()
    scene = bpy.context.scene
    viewpoints = {
        "front": Vector((0, -4.2, 0)),
        "side": Vector((4.2, 0, 0)),
        "back": Vector((0, 4.2, 0)),
    }
    approval_materials = {view: approval_view_material(view) for view in viewpoints}
    for name, location in viewpoints.items():
        # All imported faces use slot zero, so swap that single slot per render.
        mesh.data.materials[0] = approval_materials[name]
        camera.location = location
        point_at(camera, Vector((0, 0, 0)))
        scene.render.filepath = str(OUTPUT_DIR / f"ylw-stage1-{name}.png")
        bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
    print(f"Stage 1 Blender scene: {BLEND_PATH}")


if __name__ == "__main__":
    main()
