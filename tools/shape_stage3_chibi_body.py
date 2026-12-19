"""Stage 3 body-only reconstruction pass.

Transforms the CC0 MakeHuman source mesh with continuous coordinate fields.  It
does not add synthetic body parts, delete topology, or touch the Stage 1/2 asset.
Face, hair, clothing, UV painting, and rigging are deliberately out of scope.
"""

from pathlib import Path
import math
import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "assets" / "avatar" / "stage3"
BLEND = STAGE / "YLW-stage3-reconstruction.blend"
REVIEWS = STAGE / "reviews"
SOURCE_NAME = "YLW_CC0_BaseMesh_Neutral_Source"
BODY_NAME = "YLW_Chibi_Body_Stage3"


def smoothstep(value: float, edge0: float, edge1: float) -> float:
    factor = min(1.0, max(0.0, (value - edge0) / (edge1 - edge0)))
    return factor * factor * (3.0 - 2.0 * factor)


def remap(value: float, points: list[tuple[float, float]]) -> float:
    for (source_a, target_a), (source_b, target_b) in zip(points, points[1:]):
        if value <= source_b:
            ratio = (value - source_a) / (source_b - source_a)
            ratio = smoothstep(ratio, 0.0, 1.0)
            return target_a + (target_b - target_a) * ratio
    return points[-1][1]


def collection(name: str) -> bpy.types.Collection:
    found = bpy.data.collections.get(name)
    if found is None:
        found = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(found)
    return found


def move_to_collection(obj: bpy.types.Object, target: bpy.types.Collection) -> None:
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)
    target.objects.link(obj)


def create_chibi_body(source: bpy.types.Object) -> bpy.types.Object:
    previous = bpy.data.objects.get(BODY_NAME)
    if previous:
        bpy.data.objects.remove(previous, do_unlink=True)
    body = source.copy()
    body.data = source.data.copy()
    body.name = BODY_NAME
    body.hide_viewport = False
    body.hide_render = False
    bpy.context.scene.collection.objects.link(body)
    move_to_collection(body, collection("01_CC0_BASE_TOPOLOGY"))
    source.hide_viewport = True
    source.hide_render = True

    # MakeHuman's local Y axis is height. The imported object is rotated into
    # Blender's world-Z-up scene, but edits must use its local mesh space.
    # standing surface while shortening legs/torso and enlarging the head.
    vertical_map = [
        (-8.45, 0.00),  # soles
        (-5.10, 1.00),  # knees
        (-0.95, 2.45),  # hips
        ( 2.95, 3.75),  # chest/shoulders
        ( 4.45, 4.35),  # neck base
        ( 8.50, 8.45),  # crown after head enlargement
    ]
    neck_pivot = Vector((0.0, 4.35, 0.0))
    for vertex in body.data.vertices:
        point = vertex.co.copy()
        original_y = point.y
        point.y = remap(original_y, vertical_map)

        # Child-like torso and legs: broad stable stance, compact lower body.
        torso = smoothstep(original_y, -1.0, 3.9) * (1.0 - smoothstep(original_y, 4.3, 4.8))
        legs = 1.0 - smoothstep(original_y, -0.1, 1.0)
        point.x *= 1.0 + torso * 0.14 + legs * 0.05
        point.z *= 1.0 + torso * 0.12

        # Large chibi head, smoothly blended from the neck. It remains a
        # deformation of the original all-quad head topology.
        head = smoothstep(original_y, 4.25, 5.05)
        if head:
            expanded = neck_pivot + (point - neck_pivot) * Vector((1.27, 1.18, 1.24))
            point = point.lerp(expanded, head)

        # Convert the T-like arms into a relaxed A-pose while reducing arm
        # length. The falloff begins outside the torso and keeps shoulders
        # continuous, leaving elbow/hand topology intact for later rigging.
        outside_torso = smoothstep(abs(point.x), 1.45, 2.10) * smoothstep(original_y, 1.35, 3.25)
        if outside_torso:
            side = 1.0 if point.x >= 0.0 else -1.0
            shoulder_x = side * 1.45
            arm_distance = abs(point.x) - 1.45
            point.x = shoulder_x + side * arm_distance * (1.0 - 0.19 * outside_torso)
            point.y -= arm_distance * 0.34 * outside_torso
            point.z *= 1.0 + 0.04 * outside_torso

        vertex.co = point

    for polygon in body.data.polygons:
        polygon.use_smooth = True
    body["stage"] = "Stage 3 body proportions only"
    body["topology"] = "CC0 MakeHuman base; no faces added or removed"
    body["pose"] = "neutral A-pose body deformation; no armature yet"
    return body


def review_material(body: bpy.types.Object) -> None:
    material = bpy.data.materials.get("YLW Stage 3 clay review") or bpy.data.materials.new("YLW Stage 3 clay review")
    material.diffuse_color = (0.74, 0.48, 0.34, 1.0)
    material.metallic = 0.0
    material.roughness = 0.68
    body.data.materials.clear()
    body.data.materials.append(material)


def render_reviews(body: bpy.types.Object) -> None:
    REVIEWS.mkdir(parents=True, exist_ok=True)
    review = collection("90_REVIEW_LIGHTING")
    for obj in list(review.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 12.0
    move_to_collection(camera, review)
    bpy.context.scene.camera = camera
    for location, energy, size in (((5.5, -7.0, 6.0), 1200, 5.0), ((-5.0, -4.0, 4.0), 700, 4.0), ((0.0, 5.0, 5.0), 500, 3.0)):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = energy
        light.data.shape = "DISK"
        light.data.size = size
        move_to_collection(light, review)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 900
    scene.render.resolution_y = 1100
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("YLW Stage 3 review world")
    scene.world.color = (0.035, 0.025, 0.020)
    # The object is imported rotated, so review cameras use Blender world Z-up.
    target = Vector((0.0, 0.0, 4.10))
    for name, location in {
        "front": Vector((0.0, -18.0, 4.10)),
        "left": Vector((18.0, 0.0, 4.10)),
        "right": Vector((-18.0, 0.0, 4.10)),
        "back": Vector((0.0, 18.0, 4.10)),
    }.items():
        camera.location = location
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Z").to_euler()
        scene.render.filepath = str(REVIEWS / f"stage3-body-{name}.png")
        bpy.ops.render.render(write_still=True)


def main() -> None:
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
    source = bpy.data.objects.get(SOURCE_NAME)
    if source is None or source.type != "MESH":
        raise RuntimeError(f"Missing source mesh {SOURCE_NAME}")
    body = create_chibi_body(source)
    review_material(body)
    render_reviews(body)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    print("Created body", body.name, "vertices", len(body.data.vertices), "polygons", len(body.data.polygons))
    print("Renders", REVIEWS)
    print("Saved scene objects", [item.name for item in bpy.context.scene.objects])


if __name__ == "__main__":
    main()
