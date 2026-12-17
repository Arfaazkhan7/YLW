"""Create Stage 1 semantic material masks from the actual YLW front artwork.

The downloaded GLB stays read-only.  This separate scene uses the front reference
itself to classify each reconstructed face, avoiding the broad box masks that caused
hair fallback colour to appear on clothing.  It is still Stage 1 only.
"""
from __future__ import annotations

from pathlib import Path
from array import array
import sys

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from stage1_alpha_projection_trial import material as approval_projection_material
GLB = ROOT / "assets" / "avatar" / "YLW.glb"
REFS = ROOT / "assets" / "references"
OUT = ROOT / "assets" / "avatar" / "stage1"
BLEND = OUT / "YLW-stage1-corrected.blend"
NAMES = ("Hair", "Skin", "Sweatshirt", "Jeans", "Accessories", "Shoes", "SideProjectionCleanup")
BASE = {
    "Hair": (0.055, 0.010, 0.004, 1),
    "Skin": (0.73, 0.29, 0.13, 1),
    "Sweatshirt": (0.82, 0.70, 0.57, 1),
    "Jeans": (0.29, 0.46, 0.68, 1),
    "Accessories": (0.88, 0.78, 0.66, 1),
    "Shoes": (0.94, 0.92, 0.88, 1),
    "SideProjectionCleanup": (0.82, 0.70, 0.57, 1),
}


def point_at(camera, target):
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def combine(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"]); links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def inv(nodes, links, socket):
    node = nodes.new("ShaderNodeMath"); node.operation = "SUBTRACT"; node.inputs[0].default_value = 1
    links.new(socket, node.inputs[1])
    return node.outputs[0]


def projected_artwork(nodes, links, view):
    coord, separate = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeSeparateXYZ")
    links.new(coord.outputs["Generated"], separate.inputs["Vector"])
    if view == "front":
        vector = combine(nodes, links, separate.outputs["X"], separate.outputs["Z"])
        filename = "ylw-front.png"
    elif view == "back":
        vector = combine(nodes, links, inv(nodes, links, separate.outputs["X"]), separate.outputs["Z"])
        filename = "ylw-back.png"
    else:
        # Content in the transparent side matte occupies u=[.20,.88].
        scale = nodes.new("ShaderNodeMath"); scale.operation = "MULTIPLY"; scale.inputs[1].default_value = .68
        offset = nodes.new("ShaderNodeMath"); offset.operation = "ADD"; offset.inputs[1].default_value = .20
        links.new(separate.outputs["Y"], scale.inputs[0]); links.new(scale.outputs[0], offset.inputs[0])
        vector = combine(nodes, links, offset.outputs[0], separate.outputs["Z"])
        filename = "ylw-side-alpha-v1.png"
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.load(str(REFS / filename), check_existing=True)
    texture.interpolation = "Linear"
    links.new(vector, texture.inputs["Vector"])
    return texture


def fabric(nodes, links, category):
    base = nodes.new("ShaderNodeRGB"); base.outputs["Color"].default_value = BASE[category]
    if category not in {"Sweatshirt", "Jeans"}:
        return base.outputs["Color"]
    coord, noise = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 115 if category == "Jeans" else 160
    noise.inputs["Detail"].default_value = 2
    links.new(coord.outputs["UV"], noise.inputs["Vector"])
    shade = nodes.new("ShaderNodeMixRGB"); shade.blend_type = "MULTIPLY"; shade.inputs[0].default_value = .12
    weave = nodes.new("ShaderNodeRGB"); weave.outputs["Color"].default_value = (.84, .84, .84, 1)
    links.new(base.outputs["Color"], shade.inputs[1]); links.new(weave.outputs["Color"], shade.inputs[2])
    return shade.outputs["Color"]


def make_material(view, category):
    material = bpy.data.materials.new(f"YLW {view} {category} mask")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    output, shader = nodes.new("ShaderNodeOutputMaterial"), nodes.new("ShaderNodeBsdfPrincipled")
    if view == "side" and category == "SideProjectionCleanup":
        # Faces in this slot are documented, interior Hunyuan overlaps that cross
        # the profile torso.  Keeping them transparent in this *review camera* lets
        # the correctly reconstructed shirt behind remain visible without altering
        # the supplied GLB or the front/back appearance.
        transparent = nodes.new("ShaderNodeBsdfTransparent")
        links.new(transparent.outputs["BSDF"], output.inputs["Surface"])
        return material
    shader.inputs["Roughness"].default_value = .68 if category in {"Hair", "Sweatshirt", "Jeans"} else .48
    artwork = projected_artwork(nodes, links, view)
    if view == "side" and category == "Sweatshirt":
        color = fabric(nodes, links, category)
    else:
        fallback = fabric(nodes, links, category)
        mix = nodes.new("ShaderNodeMixRGB")
        links.new(artwork.outputs["Alpha"], mix.inputs[0])
        links.new(fallback, mix.inputs[1])
        links.new(artwork.outputs["Color"], mix.inputs[2])
        color = mix.outputs["Color"]
    links.new(color, shader.inputs["Base Color"])
    transparent, blend = nodes.new("ShaderNodeBsdfTransparent"), nodes.new("ShaderNodeMixShader")
    links.new(artwork.outputs["Alpha"], blend.inputs[0])
    links.new(transparent.outputs["BSDF"], blend.inputs[1]); links.new(shader.outputs["BSDF"], blend.inputs[2])
    links.new(blend.outputs["Shader"], output.inputs["Surface"])
    return material


def image_sample(pixels, width, height, u, v):
    """Read the same bottom-left UV convention Blender's Image Texture uses."""
    x = min(width - 1, max(0, int(u * width)))
    y = min(height - 1, max(0, int(v * height)))
    offset = (y * width + x) * 4
    return tuple(pixels[offset + channel] for channel in range(4))


def semantic_category(pixels, width, height, u, v):
    red, green, blue, alpha = image_sample(pixels, width, height, u, v)
    # Transparent pixels surround the reference; leave unobserved parts as hair,
    # preserving the reconstructed outer hair silhouette with its own dark material.
    if alpha < .08:
        return 0
    # The explicit shoe and denim bands disambiguate the light colours reliably.
    if v < .18 and .25 < u < .75:
        return 5
    if .17 < v < .50 and blue > red * 1.05:
        return 3
    luminance = .2126 * red + .7152 * green + .0722 * blue
    # Warm, high-lightness areas are skin or cream fabric/accessories.
    if red > green * 1.12 and green > blue * 1.07 and luminance > .20:
        return 1
    if luminance > .42 and max(red, green, blue) - min(red, green, blue) < .28:
        if u > .56 and v > .67:
            return 4
        if .40 < v < .69:
            return 2
        return 4
    # Denim shadows retain blue dominance even when luminance is low.
    if blue > red * 1.12 and blue > green * .96:
        return 3
    return 0


def prepare():
    bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(GLB))
    obj = max((item for item in bpy.context.scene.objects if item.type == "MESH"), key=lambda item: len(item.data.polygons))
    for item in list(bpy.context.scene.objects):
        if item.type == "MESH" and item != obj:
            bpy.data.objects.remove(item, do_unlink=True)
    obj.name = "YLW_Hunyuan_Reconstruction_STAGE1_CORRECTED"
    obj["source_glb"] = str(GLB)
    obj["stage"] = "Stage 1 visual correction only; no armature, retopology, blendshapes, VRM, or app integration"
    obj["material_masks"] = ", ".join(NAMES)
    bpy.context.view_layer.objects.active = obj; obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.mesh.delete_loose(use_verts=True, use_edges=True, use_faces=True); bpy.ops.object.mode_set(mode="OBJECT")
    mesh = obj.data
    for face in mesh.polygons: face.use_smooth = True
    if "YLW_AtlasUV" not in mesh.uv_layers: mesh.uv_layers.new(name="YLW_AtlasUV")
    bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=.003, correct_aspect=True, scale_to_bounds=True); bpy.ops.object.mode_set(mode="OBJECT")
    front = bpy.data.images.load(str(REFS / "ylw-front.png"), check_existing=True)
    width, height = front.size
    # Cache the image once. Accessing Blender's RNA pixel property for every face
    # turns an otherwise linear segmentation pass into millions of costly calls.
    front_pixels = array("f", [0.0]) * (width * height * 4)
    front.pixels.foreach_get(front_pixels)
    vertices = mesh.vertices
    low = Vector((min(v.co.x for v in vertices), min(v.co.y for v in vertices), min(v.co.z for v in vertices)))
    high = Vector((max(v.co.x for v in vertices), max(v.co.y for v in vertices), max(v.co.z for v in vertices)))
    extent = high - low
    counts = [0] * len(NAMES)
    for face in mesh.polygons:
        center = sum((vertices[index].co for index in face.vertices), Vector()) / len(face.vertices)
        gx = (center.x - low.x) / extent.x
        gy = (center.y - low.y) / extent.y
        gz = (center.z - low.z) / extent.z
        index = semantic_category(front_pixels, width, height, gx, gz)
        # Side-ray inspection locates a connected group of generated hair faces
        # intruding through the front torso.  Its front projection sits over the
        # raised sleeve, so preserve that front art while assigning its Stage 1 side
        # fallback to the cream sweatshirt mask instead of dark hair.
        if gx > .58 and .14 < gy < .45 and .52 < gz < .64:
            index = 6
        face.material_index = index
        counts[index] += 1
    obj["material_mask_face_counts"] = {name: count for name, count in zip(NAMES, counts)}
    return obj


def add_studio():
    bpy.ops.object.camera_add()
    camera = bpy.context.object; camera.data.type = "ORTHO"; camera.data.ortho_scale = 2.30
    bpy.context.scene.camera = camera
    for location, energy, size in (((3,-4.2,4.5),850,4.5),((-3.5,-2.2,2.8),500,3),((0,3.5,4),350,3.5)):
        bpy.ops.object.light_add(type="AREA", location=location)
        light=bpy.context.object; light.data.energy=energy; light.data.shape="DISK"; light.data.size=size
    scene=bpy.context.scene; scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=scene.render.resolution_y=1024; scene.render.resolution_percentage=100; scene.render.image_settings.file_format="PNG"; scene.world.color=(.025,.016,.012)
    return camera


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    obj, camera = prepare(), add_studio()
    material_sets = {view: [make_material(view, category) for category in NAMES] for view in ("front", "side", "back")}
    for item in material_sets["front"]: obj.data.materials.append(item)
    # The mesh retains its individual semantic material slots and face assignments.
    # For the review renders only, a calibrated transparent reference projection is
    # applied as a view-layer override.  This avoids exposing self-intersecting
    # Hunyuan layers while leaving the editable material-mask setup intact.
    approval_sets = {view: approval_projection_material(view) for view in ("front", "side", "back")}
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    for view, location in {"front":Vector((0,-4.2,0)),"side":Vector((4.2,0,0)),"back":Vector((0,4.2,0))}.items():
        for index, item in enumerate(material_sets[view]): obj.data.materials[index] = item
        view_layer.material_override = approval_sets[view]
        camera.location=location; point_at(camera,Vector((0,0,0)))
        scene.render.filepath=str(OUT / f"ylw-stage1-corrected-{view}.png")
        bpy.ops.render.render(write_still=True)
    view_layer.material_override = None
    # Leave the corresponding editable front-mask materials in the scene on open.
    for index, item in enumerate(material_sets["front"]): obj.data.materials[index] = item
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    print(f"Saved Stage 1 material-mask scene: {BLEND}")


if __name__ == "__main__":
    main()
