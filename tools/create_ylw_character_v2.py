"""Create the separate, non-production YLW character-v2 Blender scene.

The character is built from the clean Stage 3 MakeHuman topology.  All added
features are meshes or curves: the reference PNGs are never projected onto the
model and are not packed into this blend file.
"""

from pathlib import Path
import json
import math
import bpy
from mathutils import Vector, Quaternion


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "assets" / "avatar" / "stage3"
SOURCE = STAGE / "YLW-restored.blend"
BACKUP = STAGE / "backups" / "YLW-restored-before-character-v2.blend"
OUTPUT = STAGE / "YLW-character-v2.blend"
REVIEWS = STAGE / "character-v2-reviews"


def mat(name, rgba, metallic=0.0, roughness=0.55):
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.diffuse_color = rgba
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    principled.inputs["Base Color"].default_value = rgba
    principled.inputs["Roughness"].default_value = roughness
    principled.inputs["Metallic"].default_value = metallic
    return material


SKIN = HAIR = HAIR_HIGHLIGHT = CREAM = DENIM = WHITE = BROWN = BLACK = PINK = PEARL = None


def initialize_materials():
    # Must run after opening the source .blend: opening clears all data-blocks.
    global SKIN, HAIR, HAIR_HIGHLIGHT, CREAM, DENIM, WHITE, BROWN, BLACK, PINK, PEARL
    SKIN = mat("YLW skin", (0.93, 0.43, 0.25, 1), roughness=0.58)
    HAIR = mat("YLW wavy chestnut hair", (0.115, 0.028, 0.012, 1), roughness=0.38)
    HAIR_HIGHLIGHT = mat("YLW hair warm highlight", (0.32, 0.065, 0.018, 1), roughness=0.42)
    CREAM = mat("YLW cream knit", (0.96, 0.79, 0.61, 1), roughness=0.72)
    DENIM = mat("YLW blue denim", (0.18, 0.38, 0.68, 1), roughness=0.68)
    WHITE = mat("YLW shoe white", (0.93, 0.87, 0.79, 1), roughness=0.42)
    BROWN = mat("YLW eye brown", (0.13, 0.025, 0.01, 1), roughness=0.25)
    BLACK = mat("YLW lash brown", (0.025, 0.006, 0.003, 1), roughness=0.38)
    PINK = mat("YLW lip pink", (0.8, 0.08, 0.11, 1), roughness=0.45)
    PEARL = mat("YLW pearl", (1.0, 0.92, 0.82, 1), metallic=0.0, roughness=0.18)


def active(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def smooth(obj):
    if hasattr(obj.data, "polygons"):
        for face in obj.data.polygons:
            face.use_smooth = True


def material(obj, material):
    if hasattr(obj.data, "materials"):
        obj.data.materials.clear()
        obj.data.materials.append(material)


def apply_bevel(obj, width=0.16, segments=3):
    modifier = obj.modifiers.new("soft tailored edges", "BEVEL")
    modifier.width = width
    modifier.segments = segments


def uv_sphere(name, loc, scale, material_ref, segments=32, rings=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    smooth(obj); material(obj, material_ref)
    return obj


def rounded_cube(name, loc, scale, material_ref, bevel=0.24):
    bpy.ops.mesh.primitive_cube_add(location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    apply_bevel(obj, bevel)
    material(obj, material_ref)
    return obj


def cylinder_between(name, a, b, radius, material_ref):
    a, b = Vector(a), Vector(b)
    direction = b - a
    midpoint = (a + b) / 2
    bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=radius, depth=direction.length, location=midpoint)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = direction.to_track_quat("Z", "Y")
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    apply_bevel(obj, radius * 0.25, 2)
    smooth(obj); material(obj, material_ref)
    return obj


def curve(name, points, radius, material_ref, resolution=3):
    curve_data = bpy.data.curves.new(name, "CURVE")
    curve_data.dimensions = "3D"
    curve_data.resolution_u = resolution
    curve_data.bevel_depth = radius
    curve_data.bevel_resolution = 3
    spline = curve_data.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for item, point in zip(spline.bezier_points, points):
        item.co = point
        item.handle_left_type = item.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve_data)
    bpy.context.collection.objects.link(obj)
    material(obj, material_ref)
    return obj


def parent_to_bone(obj, rig, bone):
    # Preserve the object's authored world-space placement when attaching it
    # to a named bone.  Using only the armature inverse shifts items by the
    # bone rest transform (the source of the rejected first review render).
    world = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = bone
    obj.matrix_parent_inverse = (rig.matrix_world @ rig.pose.bones[bone].matrix).inverted()
    obj.matrix_world = world


def shape_chibi(body, rig):
    # Preserve the base topology while giving the body a chibi silhouette:
    # oversized head and compact torso/legs, with a smooth transition at neck.
    def remap(co):
        if co.z >= 3.6:
            return Vector((co.x * 1.28, co.y * 1.28, 3.6 + (co.z - 3.6) * 1.12))
        return Vector((co.x * 1.08, co.y * 1.08, 3.6 + (co.z - 3.6) * 0.62))
    for vertex in body.data.vertices:
        vertex.co = remap(vertex.co)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for bone in rig.data.edit_bones:
        bone.head = remap(bone.head)
        bone.tail = remap(bone.tail)
    bpy.ops.object.mode_set(mode="OBJECT")


def bind_single_bone(obj, rig, bone_name):
    group = obj.vertex_groups.new(name=bone_name)
    group.add(range(len(obj.data.vertices)), 1.0, "REPLACE")
    modifier = obj.modifiers.new("YLW humanoid binding", "ARMATURE")
    modifier.object = rig


def create_eyes_and_face(rig):
    parts = []
    for side, x in (("L", -1.55), ("R", 1.55)):
        white = uv_sphere(f"YLW eye white {side}", (x, -4.0, 5.86), (1.12, 0.20, 1.25), WHITE)
        iris = uv_sphere(f"YLW iris {side}", (x, -4.22, 5.83), (0.70, 0.10, 0.79), BROWN)
        pupil = uv_sphere(f"YLW pupil {side}", (x, -4.31, 5.82), (0.30, 0.055, 0.43), BLACK)
        highlight = uv_sphere(f"YLW eye glint {side}", (x - 0.18, -4.36, 6.15), (0.17, 0.035, 0.20), WHITE)
        # A genuine eyelid mesh with an independent blink shape key.
        lid = uv_sphere(f"YLW eyelid {side}", (x, -4.33, 6.58), (1.20, 0.055, 0.22), SKIN)
        basis = lid.shape_key_add(name="Basis")
        blink = lid.shape_key_add(name=f"Blink_{side}")
        for vertex in blink.data:
            vertex.co.z -= 1.30
            vertex.co.y -= 0.04
        lid["expression"] = f"blink_{side.lower()}"
        lid.data.shape_keys.key_blocks[blink.name].value = 0.0
        for item in (white, iris, pupil, highlight, lid):
            parent_to_bone(item, rig, "head")
            parts.append(item)
        # Curved eyebrow and lashes are 3D bevel curves, not texture strokes.
        brow = curve(f"YLW brow {side}", [(x - .62, -4.18, 6.98), (x, -4.34, 7.15), (x + .62, -4.18, 6.98)], .075, HAIR)
        lash = curve(f"YLW lash {side}", [(x - .92, -4.26, 6.03), (x, -4.42, 6.40), (x + .92, -4.26, 6.03)], .055, BLACK)
        parent_to_bone(brow, rig, "head"); parent_to_bone(lash, rig, "head")
        parts += [brow, lash]
    mouth = uv_sphere("YLW expressive mouth", (0, -4.26, 4.94), (0.56, 0.06, 0.31), PINK)
    mouth.shape_key_add(name="Basis")
    for name, scale_z, shift_z in (("Happy", 1.25, .08), ("Sad", .55, -.08), ("Surprised", 1.55, 0), ("Angry", .70, -.02), ("aa", 1.45, 0), ("ih", .80, .04), ("ou", 1.05, -.02)):
        key = mouth.shape_key_add(name=name)
        for vertex in key.data:
            vertex.co.z = vertex.co.z * scale_z + shift_z
            if name == "Surprised": vertex.co.x *= .62
    parent_to_bone(mouth, rig, "head")
    parts.append(mouth)
    for x in (-2.62, 2.62):
        cheek = uv_sphere("YLW soft blush", (x, -4.14, 5.10), (.48, .025, .17), mat("YLW blush", (1.0, .32, .29, 1), roughness=.7))
        parent_to_bone(cheek, rig, "head"); parts.append(cheek)
    return parts


def create_hair(rig):
    hair = []
    # Full 3D rear volume plus twenty-four soft, wavy curve strands.
    cap = uv_sphere("YLW hair rear volume", (0, 0.15, 5.52), (3.85, 2.55, 4.50), HAIR, 40, 24)
    parent_to_bone(cap, rig, "head"); hair.append(cap)
    for side in (-1, 1):
        for index in range(12):
            t = index / 11
            x0 = side * (0.45 + t * 2.6)
            z0 = 7.80 - t * 2.1
            x1 = side * (2.10 + t * 1.0)
            z1 = 3.5 - t * 2.6
            points = [
                (x0, -2.2 + t * 1.3, z0),
                (side * (1.0 + t * 2.8), -0.4, z0 - 1.25),
                (side * (1.6 + t * 2.5), -1.0 + .5 * math.sin(index), z0 - 2.7),
                (x1 + side * .32 * math.sin(index * 1.7), -.15, z1),
            ]
            strand = curve(f"YLW wavy hair {side}_{index:02d}", points, .16 + .04 * (index % 3), HAIR_HIGHLIGHT if index % 4 == 0 else HAIR)
            parent_to_bone(strand, rig, "head")
            hair.append(strand)
    # Side fringe that frames rather than covers the large eyes.
    for side in (-1, 1):
        fringe = curve(f"YLW face framing fringe {side}", [(side*.25, -3.45, 7.92), (side*1.35, -4.0, 7.5), (side*1.92, -3.95, 6.55), (side*1.60, -3.72, 6.12)], .18, HAIR)
        parent_to_bone(fringe, rig, "head"); hair.append(fringe)
    return hair


def create_accessories(rig):
    items=[]
    # Bow is assembled from actual rounded meshes and follows the head bone.
    for x, z, rotation in ((2.75, 7.2, -.45), (3.72, 7.2, .45)):
        loop=uv_sphere("YLW cream bow loop", (x, -2.6, z), (.75, .26, .48), CREAM)
        loop.rotation_euler.y=rotation; parent_to_bone(loop, rig, "head"); items.append(loop)
    knot=uv_sphere("YLW cream bow knot", (3.22, -2.82, 7.2), (.28,.22,.30), CREAM); parent_to_bone(knot,rig,"head"); items.append(knot)
    for x, dx in ((-3.25,-.34),(3.25,.34)):
        pearl=uv_sphere("YLW pearl earring",(x,-1.15,5.60),(.25,.25,.25),PEARL); parent_to_bone(pearl,rig,"head"); items.append(pearl)
    return items


def create_clothing(rig):
    clothes=[]
    # Sweater torso, cuffs and segmented sleeves are separate weighted meshes
    # so shoulder/elbow motion has no pull on the torso.
    torso=rounded_cube("YLW cream heart sweatshirt torso",(0,-.45,2.24),(3.05,2.05,1.30),CREAM,.36)
    bind_single_bone(torso,rig,"chest"); clothes.append(torso)
    for side in (-1,1):
        upper=cylinder_between("YLW sweater upper sleeve",(side*2.55,-.30,3.24),(side*3.72,-.35,2.72),.62,CREAM)
        lower=cylinder_between("YLW sweater lower sleeve",(side*3.72,-.35,2.72),(side*4.32,-.38,2.40),.54,CREAM)
        cuff=uv_sphere("YLW sweater cuff",(side*4.35,-.40,2.38),(.60,.58,.40),CREAM)
        bind_single_bone(upper,rig,"upper_arm.L" if side<0 else "upper_arm.R")
        bind_single_bone(lower,rig,"lower_arm.L" if side<0 else "lower_arm.R")
        bind_single_bone(cuff,rig,"hand.L" if side<0 else "hand.R")
        clothes += [upper,lower,cuff]
    # Raised heart embroidery made as a real bevelled curve on sweater front.
    heart=curve("YLW sweatshirt heart embroidery",[(0,-2.57,2.57),(-.35,-2.60,2.85),(-.67,-2.58,2.60),(0,-2.60,2.18),(.67,-2.58,2.60),(.35,-2.60,2.85),(0,-2.57,2.57)],.075,BROWN)
    parent_to_bone(heart,rig,"chest"); clothes.append(heart)
    for side in (-1,1):
        jeans=rounded_cube("YLW wide leg blue jeans",(side*1.38,-.10,-.72),(1.48,1.52,2.58),DENIM,.34)
        cuff=rounded_cube("YLW denim cuff",(side*1.38,-.12,-3.13),(1.55,1.58,.24),DENIM,.16)
        shoe=rounded_cube("YLW white shoe",(side*1.38,-1.15,-3.70),(1.58,1.70,.58),WHITE,.30)
        bind_single_bone(jeans,rig,"upper_leg.L" if side<0 else "upper_leg.R")
        bind_single_bone(cuff,rig,"lower_leg.L" if side<0 else "lower_leg.R")
        bind_single_bone(shoe,rig,"foot.L" if side<0 else "foot.R")
        clothes += [jeans,cuff,shoe]
    return clothes


def create_actions(rig, lids, hair):
    # In-place walk validation: opposing limbs, knee flexion, hips and feet.
    bpy.context.view_layer.objects.active=rig
    action=bpy.data.actions.new("YLW_character_v2_walk")
    if rig.animation_data is None: rig.animation_data_create()
    rig.animation_data.action=action
    for pose in rig.pose.bones: pose.rotation_mode="QUATERNION"
    frames=((1,.00),(7,.36),(13,0.00),(19,-.36),(25,.00))
    for frame, stride in frames:
        for name, sign in (("upper_leg.L",1),("upper_leg.R",-1)):
            rig.pose.bones[name].rotation_quaternion=Quaternion((1,0,0),sign*stride)
            rig.pose.bones[name].keyframe_insert("rotation_quaternion",frame=frame)
        for name, sign in (("lower_leg.L",1),("lower_leg.R",-1)):
            rig.pose.bones[name].rotation_quaternion=Quaternion((1,0,0),max(0,-sign*stride)*.95)
            rig.pose.bones[name].keyframe_insert("rotation_quaternion",frame=frame)
        for name, sign in (("foot.L",1),("foot.R",-1)):
            rig.pose.bones[name].rotation_quaternion=Quaternion((1,0,0),max(0,sign*stride)*-.22)
            rig.pose.bones[name].keyframe_insert("rotation_quaternion",frame=frame)
        for name, sign in (("upper_arm.L",-1),("upper_arm.R",1)):
            rig.pose.bones[name].rotation_quaternion=Quaternion((1,0,0),sign*stride*.72)
            rig.pose.bones[name].keyframe_insert("rotation_quaternion",frame=frame)
        rig.pose.bones["hips"].rotation_quaternion=Quaternion((0,0,1),stride*.10)
        rig.pose.bones["hips"].keyframe_insert("rotation_quaternion",frame=frame)
    # Separate head/eyelid action: two brief independent blinks, never tied to walk frames.
    for index,lid in enumerate(lids):
        key=lid.data.shape_keys.key_blocks[1]
        for frame,value in ((1,0),(68+index*8,0),(70+index*8,1),(72+index*8,0),(140,0)):
            key.value=value; key.keyframe_insert("value",frame=frame)
    # Smooth root body turns. Quaternion keyframes intentionally rotate whole rig.
    turn=bpy.data.actions.new("YLW_character_v2_root_turns")
    for frame,angle in ((40,0),(52,math.pi/2),(64,0),(76,-math.pi/2),(88,0)):
        rig.rotation_mode="QUATERNION"; rig.rotation_quaternion=Quaternion((0,0,1),angle)
        rig.keyframe_insert(data_path="rotation_quaternion",frame=frame,group="root 90 degree turns")
    rig.rotation_quaternion=Quaternion((1,0,0,0))
    rig["vrm_expression_bindings"]=json.dumps({"blinkLeft":"YLW eyelid L:Blink_L","blinkRight":"YLW eyelid R:Blink_R","happy":"YLW expressive mouth:Happy","sad":"YLW expressive mouth:Sad","surprised":"YLW expressive mouth:Surprised","angry":"YLW expressive mouth:Angry","aa":"YLW expressive mouth:aa","ih":"YLW expressive mouth:ih","ou":"YLW expressive mouth:ou"})


def review_scene(rig):
    REVIEWS.mkdir(parents=True,exist_ok=True)
    scene=bpy.context.scene
    # Remove inherited review cameras/lights to avoid accidental old composition.
    for obj in list(scene.objects):
        if obj.type in {"LIGHT","CAMERA"}: bpy.data.objects.remove(obj,do_unlink=True)
    bpy.ops.object.camera_add(); camera=bpy.context.object; camera.data.type="ORTHO"; camera.data.ortho_scale=18; scene.camera=camera
    for location,energy,size in (((7,-12,11),1500,5),((-7,-10,6),900,4),((0,5,10),700,5)):
        bpy.ops.object.light_add(type="AREA",location=location); light=bpy.context.object; light.data.energy=energy; light.data.shape="DISK"; light.data.size=size
    scene.render.engine="BLENDER_EEVEE"; scene.render.resolution_x=720; scene.render.resolution_y=900; scene.render.resolution_percentage=100
    scene.render.image_settings.file_format="PNG"; scene.render.film_transparent=False
    scene.world.color=(0.035,0.018,0.010)
    target=Vector((0,0,1.8))
    views={"front":(0,-25,1.4),"side":(25,0,1.4),"back":(0,25,1.4),"three-quarter":(16,-19,3.0)}
    scene.frame_set(1)
    for name,location in views.items():
        camera.location=location; camera.rotation_euler=(target-camera.location).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath=str(REVIEWS/f"character-v2-{name}.png"); bpy.ops.render.render(write_still=True)
    for frame in (1,7,13,19):
        scene.frame_set(frame); camera.location=Vector((16,-19,3)); camera.rotation_euler=(target-camera.location).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath=str(REVIEWS/f"walk-{frame:02d}.png"); bpy.ops.render.render(write_still=True)
    # Restore the walking action and render a lossless PNG animation sequence.
    # Blender 5.3 deliberately exposes movie encoding separately from ImageSettings;
    # the caller encodes this sequence after render.
    rig.animation_data.action=bpy.data.actions["YLW_character_v2_walk"]
    scene.frame_start=1; scene.frame_end=25; scene.render.resolution_x=480; scene.render.resolution_y=600; scene.render.image_settings.file_format="PNG"; scene.render.filepath=str(REVIEWS/"walk-animation-")
    bpy.ops.render.render(animation=True)
    scene.render.resolution_x=720; scene.render.resolution_y=900


def main():
    if not SOURCE.is_file(): raise RuntimeError(f"missing {SOURCE}")
    bpy.ops.wm.open_mainfile(filepath=str(SOURCE))
    BACKUP.parent.mkdir(parents=True,exist_ok=True)
    if not BACKUP.exists(): bpy.ops.wm.save_as_mainfile(filepath=str(BACKUP),copy=True)
    initialize_materials()
    body=bpy.data.objects["YLW_Restored_CC0_Body"]
    rig=bpy.data.objects["YLW_Restored_Humanoid_Rig"]
    shape_chibi(body,rig); material(body,SKIN); smooth(body)
    face=create_eyes_and_face(rig)
    lids=[bpy.data.objects["YLW eyelid L"],bpy.data.objects["YLW eyelid R"]]
    hair=create_hair(rig); accessories=create_accessories(rig); clothing=create_clothing(rig)
    create_actions(rig,lids,hair)
    review_scene(rig)
    bpy.ops.wm.save_as_mainfile(filepath=str(OUTPUT))
    print("OUTPUT",OUTPUT); print("ADDED",len(face)+len(hair)+len(accessories)+len(clothing),"3D character components")


if __name__=="__main__": main()
