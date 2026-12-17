"""Non-destructive trial of normal-gated multi-view reference projection."""

from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
GLB = ROOT / "assets" / "avatar" / "YLW.glb"
REF = ROOT / "assets" / "references"
OUT = ROOT / "assets" / "avatar" / "stage1" / "trials"


def inv(nodes, links, socket):
    node = nodes.new("ShaderNodeMath")
    node.operation = "SUBTRACT"
    node.inputs[0].default_value = 1
    links.new(socket, node.inputs[1])
    return node.outputs[0]


def vec(nodes, links, u, v):
    node = nodes.new("ShaderNodeCombineXYZ")
    links.new(u, node.inputs["X"])
    links.new(v, node.inputs["Y"])
    return node.outputs["Vector"]


def map_weight(nodes, links, socket):
    node = nodes.new("ShaderNodeMapRange")
    node.clamp = True
    node.inputs["From Min"].default_value = 0.0
    node.inputs["From Max"].default_value = 0.55
    node.inputs["To Max"].default_value = 1.0
    links.new(socket, node.inputs["Value"])
    return node.outputs["Result"]


def texture(nodes, links, path, vector):
    node = nodes.new("ShaderNodeTexImage")
    node.image = bpy.data.images.load(str(path), check_existing=True)
    node.interpolation = "Linear"
    links.new(vector, node.inputs["Vector"])
    return node


def product(nodes, links, *inputs):
    result = inputs[0]
    for input_socket in inputs[1:]:
        node = nodes.new("ShaderNodeMath")
        node.operation = "MULTIPLY"
        links.new(result, node.inputs[0])
        links.new(input_socket, node.inputs[1])
        result = node.outputs[0]
    return result


def material():
    mat = bpy.data.materials.new("YLW normal-gated multi-view projection trial")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    output, bsdf = nodes.new("ShaderNodeOutputMaterial"), nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.62
    coordinates = nodes.new("ShaderNodeTexCoord")
    generated = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coordinates.outputs["Generated"], generated.inputs["Vector"])
    gx, gy, gz = generated.outputs["X"], generated.outputs["Y"], generated.outputs["Z"]
    front = texture(nodes, links, REF / "ylw-front.png", vec(nodes, links, gx, gz))
    back = texture(nodes, links, REF / "ylw-back.png", vec(nodes, links, inv(nodes, links, gx), gz))
    side = texture(nodes, links, REF / "ylw-side.png", vec(nodes, links, gy, gz))
    geometry, normal = nodes.new("ShaderNodeNewGeometry"), nodes.new("ShaderNodeSeparateXYZ")
    links.new(geometry.outputs["Normal"], normal.inputs["Vector"])
    front_w = map_weight(nodes, links, inv(nodes, links, normal.outputs["Y"]))
    back_w = map_weight(nodes, links, normal.outputs["Y"])
    side_w = map_weight(nodes, links, normal.outputs["X"])
    # Key the opaque side reference's nearly black studio background in-shader.
    luma, side_key = nodes.new("ShaderNodeRGBToBW"), nodes.new("ShaderNodeMapRange")
    links.new(side.outputs["Color"], luma.inputs["Color"])
    side_key.clamp = True
    side_key.inputs["From Min"].default_value = 0.07
    side_key.inputs["From Max"].default_value = 0.32
    side_key.inputs["To Max"].default_value = 1
    links.new(luma.outputs["Val"], side_key.inputs["Value"])
    fw = product(nodes, links, front_w, front.outputs["Alpha"])
    bw = product(nodes, links, back_w, back.outputs["Alpha"])
    sw = product(nodes, links, side_w, side_key.outputs["Result"])
    base = nodes.new("ShaderNodeRGB")
    base.outputs["Color"].default_value = (0.062, 0.012, 0.005, 1)
    side_mix, back_mix, front_mix = (nodes.new("ShaderNodeMixRGB") for _ in range(3))
    links.new(sw, side_mix.inputs[0]); links.new(base.outputs["Color"], side_mix.inputs[1]); links.new(side.outputs["Color"], side_mix.inputs[2])
    links.new(bw, back_mix.inputs[0]); links.new(side_mix.outputs["Color"], back_mix.inputs[1]); links.new(back.outputs["Color"], back_mix.inputs[2])
    links.new(fw, front_mix.inputs[0]); links.new(back_mix.outputs["Color"], front_mix.inputs[1]); links.new(front.outputs["Color"], front_mix.inputs[2])
    links.new(front_mix.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    return mat


def point_at(camera, target):
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    bpy.ops.import_scene.gltf(filepath=str(GLB))
    obj = max((item for item in bpy.context.scene.objects if item.type == "MESH"), key=lambda item: len(item.data.polygons))
    for item in list(bpy.context.scene.objects):
        if item.type == "MESH" and item != obj:
            bpy.data.objects.remove(item, do_unlink=True)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode="OBJECT")
    for polygon in obj.data.polygons: polygon.use_smooth = True
    obj.data.materials.clear(); obj.data.materials.append(material())
    bpy.ops.object.camera_add(); camera = bpy.context.object; bpy.context.scene.camera = camera
    for position, energy, size in (((3,-4.2,4.5),850,4.5),((-3.5,-2.2,2.8),500,3),((0,3.5,4),350,3.5)):
        bpy.ops.object.light_add(type="AREA", location=position)
        light=bpy.context.object; light.data.energy=energy; light.data.shape="DISK"; light.data.size=size
    scene=bpy.context.scene; scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=scene.render.resolution_y=1024; scene.render.image_settings.file_format="PNG"; scene.world.color=(.025,.016,.012)
    for name, location in {"front":Vector((0,-4.2,0)),"side":Vector((4.2,0,0)),"back":Vector((0,4.2,0))}.items():
        camera.location=location; point_at(camera, Vector((0,0,0))); scene.render.filepath=str(OUT/f"multiview-{name}.png"); bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
