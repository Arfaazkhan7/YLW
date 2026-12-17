"""Report semantic material slots hit by the visibly incorrect side-torso area."""
from pathlib import Path
import bpy
from mathutils import Vector

ROOT=Path(__file__).resolve().parents[1]
bpy.ops.wm.open_mainfile(filepath=str(ROOT/"assets/avatar/stage1/YLW-stage1-corrected.blend"))
obj=next(item for item in bpy.context.scene.objects if item.type=="MESH")
bpy.ops.object.camera_add()
camera=bpy.context.object;camera.data.type="ORTHO";camera.data.ortho_scale=2.3;camera.location=(4.2,0,0);camera.rotation_euler=(Vector((0,0,0))-camera.location).to_track_quat("-Z","Y").to_euler()
depsgraph=bpy.context.evaluated_depsgraph_get()
direction=(camera.matrix_world.to_3x3() @ Vector((0,0,-1))).normalized()
for px,py in ((395,420),(410,440),(430,440),(450,440),(410,470),(430,470),(450,470),(470,470)):
    origin=camera.matrix_world @ Vector((((px+.5)/1024-.5)*2.3,(.5-(py+.5)/1024)*2.3,0))
    hit,location,normal,index,hitobj,matrix=bpy.context.scene.ray_cast(depsgraph,origin,direction)
    if hit:
        vertices=obj.data.vertices
        low=Vector((min(v.co.x for v in vertices),min(v.co.y for v in vertices),min(v.co.z for v in vertices)))
        high=Vector((max(v.co.x for v in vertices),max(v.co.y for v in vertices),max(v.co.z for v in vertices)))
        size=high-low
        generated=Vector(((location.x-low.x)/size.x,(location.y-low.y)/size.y,(location.z-low.z)/size.z))
        print(px,py,"face",index,"slot",obj.data.polygons[index].material_index, "generated",tuple(round(v,3) for v in generated),"material", obj.data.materials[obj.data.polygons[index].material_index].name)
