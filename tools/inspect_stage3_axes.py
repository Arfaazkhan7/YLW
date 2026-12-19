"""Read-only coordinate-orientation previews for the Stage 3 source mesh."""
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
BLEND = ROOT / "assets" / "avatar" / "stage3" / "YLW-stage3-reconstruction.blend"
OUT = ROOT / "assets" / "avatar" / "stage3" / "axis-check"


def render(name: str, location: Vector, up: str) -> None:
    bpy.ops.object.camera_add(location=location)
    camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 20
    camera.rotation_euler = (Vector((0, 0, 0)) - location).to_track_quat("-Z", up).to_euler()
    bpy.context.scene.camera = camera
    bpy.context.scene.render.filepath = str(OUT / f"{name}.png")
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(camera, do_unlink=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
    for obj in bpy.context.scene.objects:
        if obj.type == "EMPTY": obj.hide_render = True
    material = bpy.data.materials.new("axis clay")
    material.diffuse_color = (0.65, 0.45, 0.3, 1)
    body = bpy.data.objects["YLW_CC0_BaseMesh_Neutral_Source"]
    body.data.materials.clear(); body.data.materials.append(material)
    bpy.ops.object.light_add(type="AREA", location=(6, -6, 8)); bpy.context.object.data.energy=1500; bpy.context.object.data.shape="DISK"; bpy.context.object.data.size=6
    scene=bpy.context.scene; scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=700; scene.render.resolution_y=900; scene.render.image_settings.file_format="PNG"
    if scene.world is None: scene.world=bpy.data.worlds.new("axis world")
    scene.world.color=(0.04,0.04,0.04)
    render("look-z-yup", Vector((0,0,-20)), "Y")
    render("look-y-zup", Vector((0,-20,0)), "Z")

if __name__ == "__main__": main()
