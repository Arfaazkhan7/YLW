"""Render generated-coordinate colors to locate side-view projection artefacts."""
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]

def aim(camera, target):
    camera.rotation_euler=(target-camera.location).to_track_quat('-Z','Y').to_euler()

bpy.ops.import_scene.gltf(filepath=str(ROOT/'assets/avatar/YLW.glb'))
obj=max((o for o in bpy.context.scene.objects if o.type=='MESH'), key=lambda o:len(o.data.polygons))
for o in list(bpy.context.scene.objects):
    if o.type=='MESH' and o != obj: bpy.data.objects.remove(o, do_unlink=True)
bpy.context.view_layer.objects.active=obj; obj.select_set(True)
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode='OBJECT')
for p in obj.data.polygons: p.use_smooth=True
mat=bpy.data.materials.new('Generated coordinate diagnostic'); mat.use_nodes=True
n,l=mat.node_tree.nodes,mat.node_tree.links; n.clear()
out=n.new('ShaderNodeOutputMaterial'); em=n.new('ShaderNodeEmission'); tc=n.new('ShaderNodeTexCoord'); sep=n.new('ShaderNodeSeparateXYZ'); comb=n.new('ShaderNodeCombineXYZ')
l.new(tc.outputs['Generated'],sep.inputs['Vector']); l.new(sep.outputs['Y'],comb.inputs['X']); l.new(sep.outputs['Z'],comb.inputs['Y']); l.new(sep.outputs['X'],comb.inputs['Z']); l.new(comb.outputs['Vector'],em.inputs['Color']); l.new(em.outputs['Emission'],out.inputs['Surface'])
obj.data.materials.clear();obj.data.materials.append(mat)
bpy.ops.object.camera_add();camera=bpy.context.object;camera.data.type='ORTHO';camera.data.ortho_scale=2.3;bpy.context.scene.camera=camera;camera.location=(4.2,0,0);aim(camera,Vector((0,0,0)))
s=bpy.context.scene;s.render.engine='BLENDER_EEVEE';s.render.resolution_x=s.render.resolution_y=1024;s.render.image_settings.file_format='PNG';s.world.color=(.025,.016,.012);s.render.filepath=str(ROOT/'assets/avatar/stage1/trials/side-generated-coordinates.png');bpy.ops.render.render(write_still=True)
