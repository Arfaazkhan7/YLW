"""Inspect the reconstructed geometry occluding the side-view torso."""
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
scene = bpy.context.scene
bpy.ops.import_scene.gltf(filepath=str(ROOT / "assets/avatar/YLW.glb"))
obj=max((item for item in scene.objects if item.type=="MESH"), key=lambda item:len(item.data.polygons))
for item in list(scene.objects):
    if item.type=="MESH" and item != obj: bpy.data.objects.remove(item, do_unlink=True)
bpy.context.view_layer.objects.active=obj;obj.select_set(True)
bpy.ops.object.mode_set(mode="EDIT");bpy.ops.mesh.select_all(action="SELECT");bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.object.camera_add()
camera=bpy.context.object;camera.data.type="ORTHO";camera.data.ortho_scale=2.3;camera.location=(4.2,0,0);camera.rotation_euler=(Vector((0,0,0))-camera.location).to_track_quat("-Z","Y").to_euler()
depsgraph=bpy.context.evaluated_depsgraph_get()
world_to_camera=camera.matrix_world.to_3x3()
direction=(world_to_camera @ Vector((0,0,-1))).normalized()
for px,py in ((425,455),(455,455),(485,455)):
    local_x=((px+.5)/1024-.5)*2.3
    local_y=(.5-(py+.5)/1024)*2.3
    origin=camera.matrix_world @ Vector((local_x,local_y,0))
    hit, location, normal, face_index, hit_object, matrix=scene.ray_cast(depsgraph,origin,direction)
    if hit:
        low=Vector((min(v.co.x for v in obj.data.vertices),min(v.co.y for v in obj.data.vertices),min(v.co.z for v in obj.data.vertices)))
        high=Vector((max(v.co.x for v in obj.data.vertices),max(v.co.y for v in obj.data.vertices),max(v.co.z for v in obj.data.vertices)))
        extent=high-low
        generated=Vector(((location.x-low.x)/extent.x,(location.y-low.y)/extent.y,(location.z-low.z)/extent.z))
        print(f"pixel={px},{py} face={face_index} loc={tuple(round(a,3) for a in location)} normal={tuple(round(a,3) for a in normal)} generated={tuple(round(a,3) for a in generated)}")
    else: print(f"pixel={px},{py} no-hit")
