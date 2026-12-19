"""Create the non-destructive Stage 3 YLW reconstruction workspace.

This deliberately creates no substitute hair, clothing, or facial geometry. Those
visible character assets require a manual artist pass against the supplied
turnarounds; generic primitives would not preserve YLW's identity.
"""

from pathlib import Path
import bpy


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "assets" / "avatar" / "stage3"
BASE = STAGE / "third_party" / "makehuman" / "base-body-only.obj"
REFS = ROOT / "assets" / "references"
OUTPUT = STAGE / "YLW-stage3-reconstruction.blend"


def collection(name: str) -> bpy.types.Collection:
    item = bpy.data.collections.get(name)
    if item is None:
        item = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(item)
    return item


def move_to_collection(obj: bpy.types.Object, target: bpy.types.Collection) -> None:
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)
    target.objects.link(obj)


def add_reference(name: str, path: Path, location: tuple[float, float, float], rotation: tuple[float, float, float]) -> None:
    bpy.ops.object.empty_add(type="IMAGE", location=location, rotation=rotation)
    empty = bpy.context.object
    empty.name = name
    empty.data = bpy.data.images.load(str(path), check_existing=True)
    empty.empty_display_size = 2.0
    empty.color[3] = 0.65
    empty.hide_render = True
    empty.empty_image_side = "FRONT"
    empty.lock_location = empty.lock_rotation = empty.lock_scale = (True, True, True)
    move_to_collection(empty, collection("00_REFERENCE_TURNAROUNDS"))


def main() -> None:
    if not BASE.is_file():
        raise RuntimeError(f"Missing CC0 MakeHuman base mesh: {BASE}")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for name in ("00_REFERENCE_TURNAROUNDS", "01_CC0_BASE_TOPOLOGY", "02_FACE_MANUAL", "03_HAIR_MANUAL", "04_CLOTHING_MANUAL", "05_ACCESSORIES_MANUAL", "90_REVIEW_LIGHTING"):
        collection(name)

    bpy.ops.wm.obj_import(filepath=str(BASE))
    body = bpy.context.selected_objects[0]
    body.name = "YLW_CC0_BaseMesh_Neutral_Source"
    move_to_collection(body, collection("01_CC0_BASE_TOPOLOGY"))
    body["source_asset"] = "MakeHuman base.obj"
    body["source_license"] = "CC0 1.0 Universal; see third_party/makehuman/LICENSE.ASSETS.md"
    body["reconstruction_status"] = "Clean topology base only; no visual YLW details have been fabricated."
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    bpy.ops.object.shade_smooth()

    material = bpy.data.materials.new("YLW neutral sculpt review")
    material.diffuse_color = (0.55, 0.34, 0.25, 1.0)
    body.data.materials.append(material)

    # Turnaround convention: front looks along Blender -Y, side looks along +X,
    # and back looks along +Y. These are guide images, never render geometry.
    add_reference("YLW reference – front", REFS / "ylw-front.png", (0, 0.72, 1.0), (1.5708, 0, 3.14159))
    add_reference("YLW reference – side", REFS / "ylw-side-v2.png", (-0.72, 0, 1.0), (1.5708, 0, -1.5708))
    add_reference("YLW reference – back", REFS / "ylw-back.png", (0, -0.72, 1.0), (1.5708, 0, 0))

    checklist = bpy.data.texts.new("STAGE_3_MANUAL_MODELING_CHECKLIST")
    checklist.write(
        "YLW Stage 3 manual modeling checklist\n\n"
        "1. In Edit/Sculpt mode, reshape only the CC0 base into the chibi A-pose: shortened limbs, larger head, relaxed arms about 35–45 degrees below horizontal. Preserve quad flow around shoulders, elbows, hips, knees, mouth, and eyelids.\n"
        "2. Build YLW's face as clean subdivision topology: large eyes, eyelid loops, nose/mouth, cheeks, and asymmetric bow-side profile. Do not project the old Stage 2 mesh.\n"
        "3. Model hair as authored, separate low-overlap clumps following the front/side/back references. Keep scalp, bow, and hair groups separate for later weighting.\n"
        "4. Model sweatshirt, wide jeans, sleeves, hands, shoes, earrings, and bow as separate clean meshes. Add thickness where silhouette requires it.\n"
        "5. UV unwrap every finished mesh with non-overlapping islands. Bake/paint base color, roughness, normal, and opacity maps from the approved turnarounds.\n"
        "6. Produce front, left, right, and back review renders before any armature, VRM export, or Electron integration.\n"
    )

    scene = bpy.context.scene
    scene["stage"] = "Stage 3 – manual reconstruction from approved turnarounds"
    scene["integration_locked"] = True
    scene["existing_vrm_preserved"] = str(ROOT / "assets" / "avatar" / "YLW.vrm")
    bpy.ops.wm.save_as_mainfile(filepath=str(OUTPUT))
    print("Created", OUTPUT)
    print("Base", body.name, "vertices", len(body.data.vertices), "polygons", len(body.data.polygons))


if __name__ == "__main__":
    main()
