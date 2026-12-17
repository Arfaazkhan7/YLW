"""Non-destructive trial: recess the diagnosed profile-torso overlap."""
from pathlib import Path
import sys
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from stage1_alpha_projection_trial import GLB, point_at, material
OUT = ROOT / "assets" / "avatar" / "stage1" / "trials"

OUT.mkdir(parents=True, exist_ok=True)
bpy.ops.import_scene.gltf(filepath=str(GLB))
obj=max((item for item in bpy.context.scene.objects if item.type=="MESH"), key=lambda item:len(item.data.polygons))
for item in list(bpy.context.scene.objects):
    if item.type=="MESH" and item != obj: bpy.data.objects.remove(item, do_unlink=True)
bpy.context.view_layer.objects.active=obj;obj.select_set(True)
bpy.ops.object.mode_set(mode="EDIT");bpy.ops.mesh.select_all(action="SELECT");bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode="OBJECT")
vertices=obj.data.vertices
low=Vector((min(v.co.x for v in vertices),min(v.co.y for v in vertices),min(v.co.z for v in vertices)))
high=Vector((max(v.co.x for v in vertices),max(v.co.y for v in vertices),max(v.co.z for v in vertices)))
extent=high-low
changed=0
for vertex in vertices:
    gx=(vertex.co.x-low.x)/extent.x; gy=(vertex.co.y-low.y)/extent.y; gz=(vertex.co.z-low.z)/extent.z
    # A feathered, profile-only recession of the diagnosed self-overlap volume.
    if gx>.66 and .14<gy<.45 and .52<gz<.64:
        edge=min((gx-.66)/.34,(gy-.14)/.12,(.45-gy)/.12,(gz-.52)/.12,(.64-gz)/.12,1)
        vertex.co.x -= .34*max(0,edge)
        changed+=1
for face in obj.data.polygons: face.use_smooth=True
obj["trial"]="profile overlap recessed without changing source GLB";obj["vertices_recessed"]=changed
bpy.ops.object.camera_add();camera=bpy.context.object;camera.data.type="ORTHO";camera.data.ortho_scale=2.3;bpy.context.scene.camera=camera
for location,energy,size in (((3,-4.2,4.5),850,4.5),((-3.5,-2.2,2.8),500,3),((0,3.5,4),350,3.5)):
    bpy.ops.object.light_add(type="AREA",location=location);light=bpy.context.object;light.data.energy=energy;light.data.shape="DISK";light.data.size=size
scene=bpy.context.scene;scene.render.engine="BLENDER_EEVEE";scene.render.resolution_x=scene.render.resolution_y=1024;scene.render.image_settings.file_format="PNG";scene.world.color=(.025,.016,.012)
for view,location in {"front":Vector((0,-4.2,0)),"side":Vector((4.2,0,0)),"back":Vector((0,4.2,0))}.items():
    obj.data.materials.clear();obj.data.materials.append(material(view))
    camera.location=location;point_at(camera,Vector((0,0,0)));scene.render.filepath=str(OUT/f"profile-shift-{view}.png");bpy.ops.render.render(write_still=True)
print("vertices recessed",changed)
