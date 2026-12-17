"""Stage 1 material-mask refinement for the supplied Hunyuan YLW reconstruction.

The source GLB is imported read-only.  This script creates a separate Blender scene
with a non-destructive UV layout, six spatial material masks, cleaned loose geometry,
and per-turnaround reference projections.  It intentionally performs no rigging,
retopology, blendshape creation, VRM export, or application integration.
"""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
SOURCE_GLB = ROOT / "assets" / "avatar" / "YLW.glb"
REFERENCE_DIR = ROOT / "assets" / "references"
OUTPUT_DIR = ROOT / "assets" / "avatar" / "stage1"
BLEND_PATH = OUTPUT_DIR / "YLW-stage1-corrected.blend"

MATERIAL_NAMES = ("Hair", "Skin", "Sweatshirt", "Jeans", "Accessories", "Shoes")
PALETTE = {
    "Hair": (0.070, 0.015, 0.006, 1.0),
    "Skin": (0.68, 0.22, 0.095, 1.0),
    "Sweatshirt": (0.78, 0.61, 0.43, 1.0),
    "Jeans": (0.25, 0.39, 0.58, 1.0),
    "Accessories": (0.88, 0.70, 0.52, 1.0),
    "Shoes": (0.80, 0.77, 0.70, 1.0),
}


def point_at(camera: bpy.types.Object, target: Vector) -> None:
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def combine(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"])
    links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def invert(nodes, links, source):
    node = nodes.new("ShaderNodeMath")
    node.operation = "SUBTRACT"
    node.inputs[0].default_value = 1.0
    links.new(source, node.inputs[1])
    return node.outputs[0]


def reference_image(nodes, links, view: str, vector):
    reference = {
        "front": REFERENCE_DIR / "ylw-front.png",
        "side": REFERENCE_DIR / "ylw-side.png",
        "back": REFERENCE_DIR / "ylw-back.png",
    }[view]
    node = nodes.new("ShaderNodeTexImage")
    node.name = f"{view.title()} reference projection"
    node.image = bpy.data.images.load(str(reference), check_existing=True)
    node.interpolation = "Linear"
    links.new(vector, node.inputs["Vector"])
    return node


def side_content_mask(nodes, links, color):
    """Suppress the dark studio background without modifying the source side image.

    The side turnaround has no alpha channel.  Its near-black backdrop is keyed in
    the material graph; darker hair areas fall back to the dedicated hair material,
    which avoids a visible background plate or brown bleed onto clothes.
    """
    brightness = nodes.new("ShaderNodeRGBToBW")
    links.new(color, brightness.inputs["Color"])
    ramp = nodes.new("ShaderNodeMapRange")
    ramp.clamp = True
    ramp.inputs["From Min"].default_value = 0.055
    ramp.inputs["From Max"].default_value = 0.23
    ramp.inputs["To Min"].default_value = 0.0
    ramp.inputs["To Max"].default_value = 1.0
    links.new(brightness.outputs["Val"], ramp.inputs["Value"])
    return ramp.outputs["Result"]


def make_material(view: str, category: str) -> bpy.types.Material:
    material = bpy.data.materials.new(f"YLW corrected {view} {category}")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    shader = nodes.new("ShaderNodeBsdfPrincipled")
    shader.inputs["Roughness"].default_value = 0.64 if category in {"Hair", "Sweatshirt", "Jeans"} else 0.47
    shader.inputs["Specular IOR Level"].default_value = 0.16
    coordinate = nodes.new("ShaderNodeTexCoord")
    separate = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coordinate.outputs["Generated"], separate.inputs["Vector"])
    gx, gy, gz = separate.outputs["X"], separate.outputs["Y"], separate.outputs["Z"]
    if view == "front":
        vector = combine(nodes, links, gx, gz)
    elif view == "back":
        vector = combine(nodes, links, invert(nodes, links, gx), gz)
    else:
        vector = combine(nodes, links, gy, gz)
    artwork = reference_image(nodes, links, view, vector)
    fallback = nodes.new("ShaderNodeRGB")
    fallback.outputs["Color"].default_value = PALETTE[category]
    factor = artwork.outputs["Alpha"] if view != "side" else side_content_mask(nodes, links, artwork.outputs["Color"])
    mix = nodes.new("ShaderNodeMixRGB")
    links.new(factor, mix.inputs[0])
    links.new(fallback.outputs["Color"], mix.inputs[1])
    links.new(artwork.outputs["Color"], mix.inputs[2])
    links.new(mix.outputs["Color"], shader.inputs["Base Color"])
    links.new(shader.outputs["BSDF"], output.inputs["Surface"])
    return material


def normalized_bounds(mesh: bpy.types.Mesh):
    points = [vertex.co.copy() for vertex in mesh.vertices]
    lower = Vector((min(point.x for point in points), min(point.y for point in points), min(point.z for point in points)))
    upper = Vector((max(point.x for point in points), max(point.y for point in points), max(point.z for point in points)))
    return lower, upper, upper - lower


def classify_face(nx: float, nz: float) -> int:
    """Conservative region masks used only where the reference image is transparent.

    The artwork itself remains the supplied turnaround image.  A flat regional base
    material appears only outside its alpha/matte, preventing hair fallback color from
    contaminating hands, sleeves, denim, or shoes.
    """
    # Bow / earrings, including the bow's slightly asymmetric right-side placement.
    if nz > 0.70 and nx > 0.66:
        return MATERIAL_NAMES.index("Accessories")
    # White shoes.
    if nz < 0.18 and 0.18 < nx < 0.82:
        return MATERIAL_NAMES.index("Shoes")
    # Wide-leg jeans, excluding the outer hair curtain.
    if 0.18 <= nz < 0.49 and 0.20 < nx < 0.80:
        return MATERIAL_NAMES.index("Jeans")
    # Raised hands at the outer upper-arm ends.
    if 0.56 < nz < 0.79 and (nx < 0.19 or nx > 0.81):
        return MATERIAL_NAMES.index("Skin")
    # Face and ear area (leave the crown and lower side curtain to hair).
    if 0.55 < nz < 0.84 and 0.27 < nx < 0.73:
        return MATERIAL_NAMES.index("Skin")
    # Sweatshirt body and sleeves.  The bounds deliberately avoid outer hair volume.
    if 0.40 < nz < 0.67 and 0.12 < nx < 0.88:
        return MATERIAL_NAMES.index("Sweatshirt")
    return MATERIAL_NAMES.index("Hair")


def prepare_mesh() -> bpy.types.Object:
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(SOURCE_GLB))
    mesh_object = max(
        (item for item in bpy.context.scene.objects if item.type == "MESH"),
        key=lambda item: len(item.data.polygons),
    )
    mesh_object.name = "YLW_Hunyuan_Reconstruction_STAGE1_CORRECTED"
    mesh_object["source_glb"] = str(SOURCE_GLB)
    mesh_object["stage"] = "visual correction only; no rig, no retopology, no VRM"
    mesh_object["material_masks"] = ", ".join(MATERIAL_NAMES)
    # Drop only the auxiliary six-face import object.  The high-density reconstruction
    # is a single connected 767,286-face mesh, so there are no detached character
    # components to delete without changing the intended silhouette.
    for item in list(bpy.context.scene.objects):
        if item.type == "MESH" and item != mesh_object:
            bpy.data.objects.remove(item, do_unlink=True)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = mesh_object
    mesh_object.select_set(True)
    before_faces = len(mesh_object.data.polygons)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.mesh.delete_loose(use_verts=True, use_edges=True, use_faces=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh = mesh_object.data
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    # Create a UV layer suitable for subsequent texture baking instead of relying on
    # the GLB's absent UVs.  The preview materials use per-view projection so the
    # supplied turnarounds stay aligned while this neutral atlas is retained for Stage 2.
    if "YLW_AtlasUV" not in mesh.uv_layers:
        mesh.uv_layers.new(name="YLW_AtlasUV")
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=0.003, correct_aspect=True, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh_object["faces_before_cleanup"] = before_faces
    mesh_object["faces_after_cleanup"] = len(mesh.polygons)
    return mesh_object


def assign_material_masks(mesh_object: bpy.types.Object) -> None:
    """Assign durable per-face category indices after six material slots exist."""
    mesh = mesh_object.data
    lower, _upper, extent = normalized_bounds(mesh)
    for polygon in mesh.polygons:
        center = sum((mesh.vertices[index].co for index in polygon.vertices), Vector()) / len(polygon.vertices)
        nx = (center.x - lower.x) / extent.x
        nz = (center.z - lower.z) / extent.z
        polygon.material_index = classify_face(nx, nz)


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
        light.data.energy, light.data.shape, light.data.size = energy, "DISK", size
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.world.color = (0.025, 0.016, 0.012)
    return camera


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    mesh_object = prepare_mesh()
    camera = add_studio()
    scene = bpy.context.scene
    materials = {
        view: [make_material(view, category) for category in MATERIAL_NAMES]
        for view in ("front", "side", "back")
    }
    # Material indices reset to zero if all slots are cleared.  Populate the six slots
    # once, then replace each slot in-place for the matching preview view.
    mesh_object.data.materials.clear()
    for material in materials["front"]:
        mesh_object.data.materials.append(material)
    assign_material_masks(mesh_object)
    viewpoints = {
        "front": Vector((0, -4.2, 0)),
        "side": Vector((4.2, 0, 0)),
        "back": Vector((0, 4.2, 0)),
    }
    for view, location in viewpoints.items():
        for index, material in enumerate(materials[view]):
            mesh_object.data.materials[index] = material
        camera.location = location
        point_at(camera, Vector((0, 0, 0)))
        scene.render.filepath = str(OUTPUT_DIR / f"ylw-stage1-corrected-{view}.png")
        bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
    print(f"Corrected Stage 1 Blender scene: {BLEND_PATH}")


if __name__ == "__main__":
    main()
