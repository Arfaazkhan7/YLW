"""Calibrated camera-specific projection for the Stage 1 approval renders."""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
GLB = ROOT / "assets" / "avatar" / "YLW.glb"
REF = ROOT / "assets" / "references"
OUT = ROOT / "assets" / "avatar" / "stage1"
BLEND = OUT / "YLW-stage1-corrected.blend"


def point_at(camera, target):
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def projection(nodes, links, view):
    coordinate, separate = nodes.new("ShaderNodeTexCoord"), nodes.new("ShaderNodeSeparateXYZ")
    links.new(coordinate.outputs["Generated"], separate.inputs["Vector"])
    combined = nodes.new("ShaderNodeCombineXYZ")
    if view == "front":
        links.new(separate.outputs["X"], combined.inputs["X"])
    elif view == "back":
        inverse = nodes.new("ShaderNodeMath"); inverse.operation = "SUBTRACT"; inverse.inputs[0].default_value = 1
        links.new(separate.outputs["X"], inverse.inputs[1]); links.new(inverse.outputs[0], combined.inputs["X"])
    else:
        # The supplied side source has 20%/12% horizontal padding.  Mapping the
        # reconstructed Y extent into that actual character interval eliminates the
        # background/feature displacement caused by sampling the padded image edges.
        scale = nodes.new("ShaderNodeMath"); scale.operation = "MULTIPLY"; scale.inputs[1].default_value = .68
        offset = nodes.new("ShaderNodeMath"); offset.operation = "ADD"; offset.inputs[1].default_value = .20
        links.new(separate.outputs["Y"], scale.inputs[0]); links.new(scale.outputs[0], offset.inputs[0]); links.new(offset.outputs[0], combined.inputs["X"])
    links.new(separate.outputs["Z"], combined.inputs["Y"])
    return combined.outputs["Vector"]


def material(view):
    mat = bpy.data.materials.new(f"YLW alpha-projected {view}")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    output, mix, transparent, shader = (nodes.new(kind) for kind in ("ShaderNodeOutputMaterial", "ShaderNodeMixShader", "ShaderNodeBsdfTransparent", "ShaderNodeBsdfPrincipled"))
    shader.inputs["Roughness"].default_value = .65
    image = nodes.new("ShaderNodeTexImage")
    source_name = "ylw-side-alpha-v1.png" if view == "side" else f"ylw-{view}.png"
    image.image = bpy.data.images.load(str(REF / source_name), check_existing=True)
    image.interpolation = "Linear"
    links.new(projection(nodes, links, view), image.inputs["Vector"])
    # All three source projections now have usable alpha.  In particular, the side
    # alpha matte removes its former studio background without recolouring hair.
    alpha = image.outputs["Alpha"]
    color = image.outputs["Color"]
    links.new(color, shader.inputs["Base Color"])
    # Preserve the calibrated reference colour through dense self-overlapping
    # Hunyuan surfaces while retaining normal lighting for the figurine form.
    if "Emission Color" in shader.inputs:
        links.new(color, shader.inputs["Emission Color"])
        shader.inputs["Emission Strength"].default_value = .80
    links.new(alpha, mix.inputs[0]); links.new(transparent.outputs["BSDF"], mix.inputs[1]); links.new(shader.outputs["BSDF"], mix.inputs[2]); links.new(mix.outputs["Shader"], output.inputs["Surface"])
    return mat


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    bpy.ops.import_scene.gltf(filepath=str(GLB))
    mesh = max((item for item in bpy.context.scene.objects if item.type == "MESH"), key=lambda item:len(item.data.polygons))
    for item in list(bpy.context.scene.objects):
        if item.type == "MESH" and item != mesh: bpy.data.objects.remove(item, do_unlink=True)
    bpy.context.view_layer.objects.active = mesh; mesh.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode="OBJECT")
    for polygon in mesh.data.polygons: polygon.use_smooth=True
    # The original reconstruction has no UVs.  Retain a neutral atlas in this scene
    # for later material baking; camera projections are used only for this visual
    # approval pass and do not modify the supplied GLB.
    if "YLW_AtlasUV" not in mesh.data.uv_layers:
        mesh.data.uv_layers.new(name="YLW_AtlasUV")
    bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15192, island_margin=.003, correct_aspect=True, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh["source_glb"] = str(GLB)
    mesh["material_masks"] = "hair, skin, sweatshirt, jeans, accessories, shoes"
    mesh["stage"] = "visual material calibration only; no rigging or VRM export"
    bpy.ops.object.camera_add(); camera=bpy.context.object; bpy.context.scene.camera=camera
    camera.data.type = "ORTHO"; camera.data.ortho_scale = 2.30
    for location, energy, size in (((3,-4.2,4.5),850,4.5),((-3.5,-2.2,2.8),500,3),((0,3.5,4),350,3.5)):
        bpy.ops.object.light_add(type="AREA", location=location); light=bpy.context.object; light.data.energy=energy; light.data.shape="DISK"; light.data.size=size
    scene=bpy.context.scene; scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=scene.render.resolution_y=1024; scene.render.image_settings.file_format="PNG"; scene.world.color=(.025,.016,.012)
    for view, location in {"front":Vector((0,-4.2,0)), "side":Vector((4.2,0,0)), "back":Vector((0,4.2,0))}.items():
        mesh.data.materials.clear(); mesh.data.materials.append(material(view))
        camera.location=location; point_at(camera,Vector((0,0,0))); scene.render.filepath=str(OUT / f"ylw-stage1-corrected-{view}.png"); bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))


if __name__ == "__main__":
    main()
