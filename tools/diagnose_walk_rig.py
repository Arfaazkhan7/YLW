"""Read-only audit of the current YLW stage-2 mesh and humanoid weights."""

from pathlib import Path
import bpy


ROOT = Path(__file__).resolve().parents[1]
BLEND = ROOT / "assets" / "avatar" / "stage2" / "YLW-rigged.blend"


def main() -> None:
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    armatures = [obj for obj in bpy.context.scene.objects if obj.type == "ARMATURE"]
    if len(armatures) != 1 or not meshes:
        raise RuntimeError(f"Expected one armature and a mesh, found {len(armatures)} armatures / {len(meshes)} meshes")
    mesh_object = max(meshes, key=lambda obj: len(obj.data.vertices))
    armature = armatures[0]
    group_names = {group.index: group.name for group in mesh_object.vertex_groups}
    influence_counts: dict[str, int] = {name: 0 for name in group_names.values()}
    unconstrained = 0
    over_four = 0
    for vertex in mesh_object.data.vertices:
        if not vertex.groups:
            unconstrained += 1
        if len(vertex.groups) > 4:
            over_four += 1
        for assignment in vertex.groups:
            if assignment.weight > 0.0001:
                influence_counts[group_names[assignment.group]] += 1
    print("mesh", mesh_object.name)
    print("vertices", len(mesh_object.data.vertices))
    print("polygons", len(mesh_object.data.polygons))
    print("armature", armature.name)
    print("bones", len(armature.data.bones))
    print("vertex_groups", len(mesh_object.vertex_groups))
    print("unweighted_vertices", unconstrained)
    print("vertices_over_four_influences", over_four)
    for name in ("upper_arm.L", "lower_arm.L", "hand.L", "upper_arm.R", "lower_arm.R", "hand.R", "upper_leg.L", "lower_leg.L", "foot.L", "upper_leg.R", "lower_leg.R", "foot.R", "head"):
        print(f"influenced_{name}", influence_counts.get(name, 0))
    modifiers = [(modifier.name, modifier.type, getattr(modifier, "object", None).name if getattr(modifier, "object", None) else None) for modifier in mesh_object.modifiers]
    print("modifiers", modifiers)


if __name__ == "__main__":
    main()
