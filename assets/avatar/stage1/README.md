# YLW Stage 1 visual review

This folder contains the non-destructive Blender visual pass built from the supplied
`YLW.glb`. The source GLB is never overwritten.

- `YLW-stage1-corrected.blend` contains the imported reconstruction, repaired normals,
  a `YLW_AtlasUV` UV layer, and separate face-material masks for hair, skin,
  sweatshirt, jeans, accessories, and shoes.
- `ylw-stage1-corrected-front.png`, `ylw-stage1-corrected-side.png`, and
  `ylw-stage1-corrected-back.png` are the approval previews.
- `ylw-side-alpha-v1.png` is a non-destructive transparent matte derived from the
  original side reference; it prevents the former studio backdrop from being
  projected onto the character.

Stage 1 contains no armature, shape keys, VRM export, or desktop-app changes. Rigging
and integration are intentionally blocked until the user approves the visual review.
