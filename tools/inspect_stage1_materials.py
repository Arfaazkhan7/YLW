"""Print the Stage 1 material graph; read-only diagnostic helper."""

from pathlib import Path

import bpy


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "avatar" / "stage1" / "YLW-stage1-corrected.blend"


def main() -> None:
    bpy.ops.wm.open_mainfile(filepath=str(SOURCE))
    mesh = max((item for item in bpy.context.scene.objects if item.type == "MESH"), key=lambda item: len(item.data.polygons))
    for material in mesh.data.materials:
        if not material or not material.use_nodes:
            continue
        print("MATERIAL", material.name)
        for node in material.node_tree.nodes:
            detail = ""
            if hasattr(node, "image") and node.image:
                detail = f" image={node.image.name} size={tuple(node.image.size)} colorspace={node.image.colorspace_settings.name}"
            if node.type == "UVMAP":
                detail += f" uv_map={node.uv_map}"
            print(" NODE", node.type, node.name, detail)
        for link in material.node_tree.links:
            print(" LINK", link.from_node.name, link.from_socket.name, "->", link.to_node.name, link.to_socket.name)


if __name__ == "__main__":
    main()
