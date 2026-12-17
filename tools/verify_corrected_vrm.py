"""Read-only acceptance check for the exported YLW VRM 1.0 asset."""

from pathlib import Path
import json
import math
import struct
import bpy


ROOT = Path(__file__).resolve().parents[1]
VRM = ROOT / "assets" / "avatar" / "YLW.vrm"


def main() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if not VRM.is_file() or VRM.stat().st_size < 1024:
        raise RuntimeError(f"Missing or unexpectedly small VRM: {VRM}")
    data = VRM.read_bytes()
    magic, version, _length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise RuntimeError("VRM is not a glTF 2 binary")
    json_length, json_type = struct.unpack_from("<I4s", data, 12)
    if json_type != b"JSON":
        raise RuntimeError("VRM has no glTF JSON manifest")
    manifest = json.loads(data[20:20 + json_length].decode("utf-8").rstrip(" \t\r\n\0"))
    used = set(manifest.get("extensionsUsed", []))
    if "VRMC_vrm" not in used:
        raise RuntimeError(f"VRM 1.0 extension missing; found extensions {sorted(used)}")
    # Blender's bundled glTF importer is always available in background mode. It
    # verifies geometry, armature and morph-target payloads in this same .vrm.
    bpy.ops.import_scene.gltf(filepath=str(VRM))
    armatures = [item for item in bpy.context.scene.objects if item.type == "ARMATURE"]
    meshes = [item for item in bpy.context.scene.objects if item.type == "MESH"]
    if len(armatures) != 1:
        raise RuntimeError(f"Expected one humanoid armature, found {len(armatures)}")
    if not meshes:
        raise RuntimeError("VRM imported without a visible mesh")
    armature = armatures[0]
    mesh = max(meshes, key=lambda item: len(item.data.polygons))
    required = {"hips", "spine", "chest", "neck", "head", "upper_arm.L", "lower_arm.L", "hand.L", "upper_leg.L", "lower_leg.L", "foot.L"}
    missing = sorted(required - {bone.name for bone in armature.data.bones})
    if missing:
        raise RuntimeError(f"Humanoid bones missing after VRM import: {missing}")
    if not mesh.data.shape_keys:
        raise RuntimeError("VRM imported without facial expression shape keys")
    keys = [key.name for key in mesh.data.shape_keys.key_blocks]
    for required_key in ("Blink", "Happy", "Aa", "Ih", "Ou", "Ee", "Oh", "Surprised"):
        if required_key not in keys:
            raise RuntimeError(f"Missing facial shape key: {required_key}")
    # Exercise the imported blink target before accepting the asset.  A bad
    # morph target can be present in the manifest but still pull vertices to
    # invalid coordinates when the runtime sets its expression weight.
    basis = mesh.data.shape_keys.key_blocks[0]
    blink = mesh.data.shape_keys.key_blocks["Blink"]
    moved_vertices = 0
    largest_blink_delta = 0.0
    for base_point, blink_point in zip(basis.data, blink.data):
        delta = (blink_point.co - base_point.co).length
        if not math.isfinite(delta):
            raise RuntimeError("Blink target contains non-finite vertex coordinates")
        if delta > 0.000001:
            moved_vertices += 1
            largest_blink_delta = max(largest_blink_delta, delta)
    if moved_vertices == 0:
        raise RuntimeError("Blink target does not affect any vertices")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for weight in (0.0, 0.5, 1.0):
        blink.value = weight
        bpy.context.view_layer.update()
        evaluated = mesh.evaluated_get(depsgraph)
        for vertex in evaluated.data.vertices:
            if not all(math.isfinite(component) for component in vertex.co):
                raise RuntimeError(f"Blink weight {weight} produced invalid geometry")
    blink.value = 0.0
    materials = [material for material in mesh.data.materials if material]
    textured = 0
    for material in materials:
        if material.use_nodes and any(getattr(node, "image", None) for node in material.node_tree.nodes):
            textured += 1
    if not textured:
        raise RuntimeError("VRM mesh has no image-textured material")
    print("VRM verification passed")
    print("file_bytes", VRM.stat().st_size)
    print("polygons", len(mesh.data.polygons))
    print("bones", len(armature.data.bones))
    print("shape_keys", keys)
    print("blink_vertices", moved_vertices)
    print("blink_max_delta", largest_blink_delta)
    print("textured_materials", textured)
    print("vrm_extensions", sorted(used))


if __name__ == "__main__":
    main()
