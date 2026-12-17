# Facial and walking validation

Validated on 17 December 2026 against the bundled `assets/avatar/YLW.vrm`.

- A pre-change copy of the VRM, Blender source, and exporter scripts is at `assets/avatar/backups/facial-walking-2026-12-17/`.
- Blender re-import verification passed: VRM 1.0, 767,286 polygons, 54 bones, one textured material, and all required facial targets.
- `Blink` was evaluated at weights 0, 0.5, and 1.0. It changes 956 localized vertices (maximum displacement 0.0270234) and produces no non-finite geometry.
- Static Electron validation is captured in `docs/diagnostics/electron-static.png`. It has no black texture patches, flicker, overlapping geometry, or deformation.
- Electron walking validation is captured in `docs/diagnostics/electron-walking-canvas.png`. The desktop process reported the expected `TURNING`, `WALKING_LEFT`, `WALKING_RIGHT`, and `IDLE` transitions while the renderer stayed visible.
- The full VRM secondary constraint/spring-bone update is intentionally not run. It is the unstable subsystem for this export; YLW uses only its mapped humanoid bones and expression manager for safe locomotion and blinking.

No Phase 2 work was started.

## Directional turning validation

- Desktop walking now uses sequenced direction-aware states: `IDLE`, `TURNING`, and `WALKING`, with `LEFT` or `RIGHT` carried through the renderer IPC payload.
- The native window does not receive a movement interval until the renderer reports that its full-body quaternion turn reached the target orientation. The measured development trace was `TURNING LEFT` → capture at 180 ms → `WALKING LEFT`.
- A controlled left walk completed, returned to `IDLE`, then performed `TURNING RIGHT` and `WALKING RIGHT`; this exercises direction reversal through the front-facing idle pose.
- Dragging, hiding, and disabling walking all cancel the pending destination/timers, emit `IDLE`, and therefore smoothly return the root pivot to its calibrated front-facing quaternion.
- The avatar uses a texture-safe full-body shoulder lead of 7.5 degrees. A larger side-facing turn revealed duplicate projected rear geometry, so the approved range was kept free of black patches and overlaps. The stationary pre-movement Electron frame is `docs/diagnostics/electron-turn-before-move.png`.
