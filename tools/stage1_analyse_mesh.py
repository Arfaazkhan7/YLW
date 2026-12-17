"""Read-only inspection of the supplied Hunyuan reconstruction mesh."""

from __future__ import annotations

from pathlib import Path

import bpy


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "avatar" / "YLW.glb"


def find(parent: list[int], item: int) -> int:
    while parent[item] != item:
        parent[item] = parent[parent[item]]
        item = parent[item]
    return item


def union(parent: list[int], left: int, right: int) -> None:
    root_left, root_right = find(parent, left), find(parent, right)
    if root_left != root_right:
        parent[root_right] = root_left


def main() -> None:
    bpy.ops.import_scene.gltf(filepath=str(SOURCE))
    mesh_object = max(
        (item for item in bpy.context.scene.objects if item.type == "MESH"),
        key=lambda item: len(item.data.polygons),
    )
    mesh = mesh_object.data
    parent = list(range(len(mesh.vertices)))
    used = set()
    for polygon in mesh.polygons:
        vertices = polygon.vertices[:]
        used.update(vertices)
        for vertex in vertices[1:]:
            union(parent, vertices[0], vertex)

    components: dict[int, list[int]] = {}
    for vertex in used:
        components.setdefault(find(parent, vertex), []).append(vertex)

    report = []
    for vertices in components.values():
        xs = [mesh.vertices[index].co.x for index in vertices]
        ys = [mesh.vertices[index].co.y for index in vertices]
        zs = [mesh.vertices[index].co.z for index in vertices]
        report.append((len(vertices), min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)))
    for component in sorted(report, reverse=True)[:40]:
        print(
            "component vertices=%s bounds=x[%+.3f,%+.3f] y[%+.3f,%+.3f] z[%+.3f,%+.3f]"
            % component
        )
    print(f"components={len(report)} vertices={len(mesh.vertices)} faces={len(mesh.polygons)}")


if __name__ == "__main__":
    main()
