# Stage 3 — approved YLW reconstruction

This pass is intentionally separate from the production VRM and Stage 1/2 assets.
The starting body mesh is MakeHuman's official `base.obj`, distributed with its
CC0 asset license at `assets/avatar/stage3/third_party/makehuman/LICENSE.ASSETS.md`.

## What is automated

- A clean, all-quad CC0 humanoid base is imported into the isolated Stage 3
  Blender file.
- Front, profile, and back YLW references are locked as image guides.
- Character-part collections and an in-file artist checklist are created.

## Manual modeling required

No automatic operation can faithfully create YLW's asymmetric face, layered hair,
bow, fitted sweatshirt, jeans, footwear, or 360-degree texture artwork from three
2D references without inventing visible character details. An artist should follow
the in-file `STAGE_3_MANUAL_MODELING_CHECKLIST` before review renders are made.

Do not export or integrate this work until front, side, and back renders are
approved. The existing application, VRM, Stage 1/2 files, and backups are not
modified by this stage.
