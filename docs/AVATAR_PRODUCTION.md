# YLW VRM production notes

## Delivered asset

The bundled [YLW.vrm](../assets/avatar/YLW.vrm) is the default avatar served by Electron. It is a genuine VRM 1.0 model built in Blender from the supplied front/side/back turnaround—not a flat image, sprite, or downloaded generic avatar. Its editable [YLW.blend](../assets/avatar/YLW.blend) source and [build script](../tools/build_ylw_vrm.py) are included.

The expanded turnaround resolved the earlier missing side/back information. The delivered model preserves the character's chibi silhouette, large brown eyes, long brown hair, character-left cream bow, earrings, cream heart sweatshirt, wide blue jeans, and white shoes. It provides 54 standard humanoid bones, two blink morph binds, and seven mouth/expression morph binds. It has been exported and then re-imported with Blender's official VRM extension as VRM 1.0.

## Future art refinement reference pack

For a high-detail art refinement beyond this real-time optimized build, provide the same character with:

1. Full-body front, back, left, and right orthographic-style views.
2. Three-quarter left and right face close-ups; eyes open and neutral mouth.
3. Back-of-head close-up showing hair layers and bow attachment.
4. Front/back/side clothing close-ups, including cuffs, waistband/tie, trouser cut, and footwear.
5. Optional expression sheet: blink, closed smile, happy/open-mouth, surprised, and `aa/ih/ou/ee/oh` mouth shapes.

Use an A-pose or relaxed T-pose for the full-body views if possible. PNG files at 2048 px or more with a plain or transparent background are ideal. These views are needed to validate visual similarity, not to redesign YLW.

## Repeatable free production pipeline

1. Run `blender --background --python tools/build_ylw_vrm.py` from the project root. The script recreates the authored scene and outputs `assets/avatar/YLW.blend`, `YLW.vrm`, and `YLW-preview.png`.
2. Retopologise for a desktop target (aim for 20–45k triangles, separate transparent-hair material only if actually needed, and 1–2 texture atlases at 1024–2048 px).
3. Build a conventional humanoid armature: hips, spine, chest, neck, head, upper/lower arms, hands, upper/lower legs, feet, and eye bones.
4. Add shape keys for blink plus the expression/mouth list above. Check weights in arms-up, seated, and crouched poses.
5. The free official Blender VRM extension assigns the humanoid armature and exports **VRM 1.0** directly. No Unity, paid service, or online character generator is required.
6. The app serves `assets/avatar/YLW.vrm` in development and packages it under `resources/assets/avatar/YLW.vrm` for production. The tray still supports importing an alternative local VRM and restoring this original.

## Delivered VRM validation checklist

- [x] VRM 1.0 re-import succeeds in Blender.
- [x] Standard humanoid rig is present (54 bones) and every mesh is armature-skinned.
- [x] Eye blink and seven mouth/expression clips are bound in VRM metadata.
- [x] Long hair, asymmetric bow, sweater heart, trousers, and footwear are modelled as volumetric geometry.
- [x] Bundled default avatar is served in Electron and included in the NSIS build.
- [ ] At 0.8×, 1.0×, and 1.2× desktop scale, the character remains sharp and unclipped.
- [ ] GPU/CPU impact is profiled while idle for at least 30 minutes.
