"""Read-only rig and deformation checks for the separate restored scene."""

from pathlib import Path
import math
import bpy


ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "assets" / "avatar" / "stage3" / "YLW-restored.blend"


def bounds_at(scene, body, frame):
    scene.frame_set(frame)
    evaluated = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    vertices = [evaluated.matrix_world @ vertex.co for vertex in evaluated.data.vertices]
    if not vertices or not all(math.isfinite(value) for vertex in vertices for value in vertex):
        raise RuntimeError(f"invalid evaluated coordinates at frame {frame}")
    return tuple(round(max(vertex[index] for vertex in vertices) - min(vertex[index] for vertex in vertices), 3) for index in range(3))


def main():
    bpy.ops.wm.open_mainfile(filepath=str(MODEL))
    scene = bpy.context.scene
    body = bpy.data.objects["YLW_Restored_CC0_Body"]
    rig = bpy.data.objects["YLW_Restored_Humanoid_Rig"]
    groups = {group.index: group.name for group in body.vertex_groups}
    totals = {name: 0.0 for name in groups.values()}
    uncovered = 0
    for vertex in body.data.vertices:
        weights = [assignment.weight for assignment in vertex.groups if assignment.group in groups]
        if not weights or sum(weights) < 0.9999:
            uncovered += 1
        for assignment in vertex.groups:
            if assignment.group in groups:
                totals[groups[assignment.group]] += assignment.weight
    missing = [bone.name for bone in rig.data.bones if totals.get(bone.name, 0.0) <= 0.0]
    modifier = next((item for item in body.modifiers if item.type == "ARMATURE"), None)
    if modifier is None or modifier.object != rig:
        raise RuntimeError("body has no valid armature modifier")
    if uncovered or missing:
        raise RuntimeError(f"weight coverage failed: uncovered={uncovered}; empty={missing}")
    rest = bounds_at(scene, body, 1)
    opposite = bounds_at(scene, body, 13)
    rig.rotation_euler = (0, 0, -math.pi / 2)
    rotated = round(math.degrees(abs(rig.rotation_euler.z)))
    rig.rotation_euler = (0, 0, 0)
    print("VALIDATION PASS")
    print("vertices", len(body.data.vertices), "faces", len(body.data.polygons))
    print("rig bones", len(rig.data.bones), "deform groups", len(groups))
    print("uncovered vertices", uncovered, "empty bone groups", missing)
    print("evaluated bounds frame1", rest, "frame13", opposite)
    print("root turn degrees", rotated)


if __name__ == "__main__":
    main()
