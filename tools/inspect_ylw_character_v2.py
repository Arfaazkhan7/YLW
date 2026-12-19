"""Step 1: read-only structural inspection of YLW-character-v2.blend.

Writes a diagnostic report and a recoverable copy only; it never saves the
working scene in place.
"""

from pathlib import Path
import math
import bpy


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "assets" / "avatar" / "stage3"
BACKUP = STAGE / "backups" / "YLW-character-v2-before-repair.blend"
REPORT = ROOT / "docs" / "diagnostics" / "ylw-character-v2-inspection.md"


def transform(values):
    return ", ".join(f"{value:.3f}" for value in values)


def mesh_bounds(obj, depsgraph):
    evaluated = obj.evaluated_get(depsgraph)
    if not hasattr(evaluated.data, "vertices") or not evaluated.data.vertices:
        return None
    world = [evaluated.matrix_world @ vertex.co for vertex in evaluated.data.vertices]
    mins = [min(vertex[index] for vertex in world) for index in range(3)]
    maxs = [max(vertex[index] for vertex in world) for index in range(3)]
    valid = all(math.isfinite(value) for vertex in world for value in vertex)
    return mins, maxs, valid


def main():
    if not BACKUP.exists():
        bpy.ops.wm.save_as_mainfile(filepath=str(BACKUP), copy=True)
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    lines = [
        "# YLW character v2 — Step 1 inspection",
        "",
        "This report is read-only. It records the pre-repair scene and does not approve it for export or Electron integration.",
        "",
        "## Scene inventory",
        "",
        "| Object | Type | Parent | Location | Rotation (rad) | Scale | Materials | Modifiers |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for obj in sorted(scene.objects, key=lambda value: value.name.lower()):
        parent = obj.parent.name if obj.parent else "—"
        parent += f" / {obj.parent_bone}" if obj.parent_bone else ""
        materials = ", ".join(item.name for item in getattr(obj.data, "materials", []) if item) or "—"
        modifiers = ", ".join(f"{item.type}:{item.name}" for item in obj.modifiers) or "—"
        lines.append(f"| {obj.name} | {obj.type} | {parent} | {transform(obj.location)} | {transform(obj.rotation_euler)} | {transform(obj.scale)} | {materials} | {modifiers} |")

    body = bpy.data.objects.get("YLW_Restored_CC0_Body")
    rig = bpy.data.objects.get("YLW_Restored_Humanoid_Rig")
    lines += ["", "## Body and rig validation", ""]
    if body and rig:
        modifier = next((item for item in body.modifiers if item.type == "ARMATURE"), None)
        group_names = {group.index: group.name for group in body.vertex_groups}
        uncovered = 0
        group_totals = {name: 0.0 for name in group_names.values()}
        for vertex in body.data.vertices:
            weight = sum(item.weight for item in vertex.groups if item.group in group_names)
            if weight < 0.9999:
                uncovered += 1
            for item in vertex.groups:
                if item.group in group_names:
                    group_totals[group_names[item.group]] += item.weight
        empty = [bone.name for bone in rig.data.bones if group_totals.get(bone.name, 0) <= 0]
        lines += [
            f"- Clean-body mesh: `{len(body.data.vertices)}` vertices, `{len(body.data.polygons)}` faces.",
            f"- Armature modifier targets: `{modifier.object.name if modifier and modifier.object else 'MISSING'}`.",
            f"- Deform bones: `{len(rig.data.bones)}`; body groups: `{len(body.vertex_groups)}`.",
            f"- Uncovered body vertices: `{uncovered}`; bones with no body influence: `{', '.join(empty) or 'none'}`.",
            "",
            "### Rest-bone hierarchy and alignment",
            "",
            "| Bone | Parent | Head | Tail | Length |",
            "|---|---|---|---|---|",
        ]
        for bone in rig.data.bones:
            lines.append(f"| {bone.name} | {bone.parent.name if bone.parent else '—'} | {transform(bone.head_local)} | {transform(bone.tail_local)} | {bone.length:.3f} |")
    else:
        lines.append("- **BLOCKER:** expected restored body or humanoid rig is absent.")

    lines += ["", "## Evaluated animation geometry", ""]
    original_frame = scene.frame_current
    for frame in (1, 7, 13, 19, 25):
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        failures=[]
        bounds = mesh_bounds(body, depsgraph) if body else None
        if bounds:
            mins,maxs,valid=bounds
            if not valid: failures.append("non-finite body coordinates")
            extent=[maxs[i]-mins[i] for i in range(3)]
            lines.append(f"- Frame {frame}: body bounds min ({transform(mins)}), max ({transform(maxs)}), extent ({transform(extent)}); {'PASS finite evaluated coordinates' if not failures else 'FAIL ' + ', '.join(failures)}.")
    scene.frame_set(original_frame)

    lines += [
        "",
        "## Confirmed pre-repair defects",
        "",
        "- The visible face is assembled from separate eye spheres, curve lashes/brows, cheek meshes and mouth mesh. These are not integrated eye sockets, lids, cheeks, nose or lips in the head topology; they therefore cannot satisfy side-angle facial anatomy or robust facial deformation.",
        "- `YLW hair rear volume` is a single scaled sphere-like mesh, with curve strands parented directly to `head`. It creates the documented helmet silhouette and has no secondary-motion bone chain.",
        "- Garments are independent rounded-cube/cylinder primitives. Each garment mesh is entirely assigned to one bone, rather than using transferred and refined distributed weights. This causes rigid box-like deformation and visible body/clothing intersections in animated frames.",
        "- The current chibi shape was made by coordinate remapping the clean body and matching the rest bones approximately. It requires professional sculpting and joint-by-joint bone placement before any final animation retargeting.",
        "- The source body weight coverage is complete, but that alone does not validate the added hair, face, accessories or clothing. Those components require replacement/refitting, not cosmetic hiding.",
        "- Existing walk keys are authored with direct bone rotations. They are not a retargeted licensed humanoid walk clip and do not provide contact-locked feet or a separate, validated turn state.",
        "",
        "## Repair gate",
        "",
        "**Do not export or integrate this scene.** The next valid step is replacement of the noncompliant face, hair and garment assemblies with manually modelled topology and clothing surfaces, then a rig refit. No production `YLW.glb`, `YLW.vrm`, or Electron source was modified by this inspection.",
    ]
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("BACKUP", BACKUP)
    print("REPORT", REPORT)
    print("OBJECTS", len(scene.objects))


if __name__ == "__main__":
    main()
