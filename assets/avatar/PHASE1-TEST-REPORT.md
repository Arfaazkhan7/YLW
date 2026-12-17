# Phase 1 — Custom YLW avatar test report

Date: 2026-12-16

## Asset acceptance

- Source reconstruction preserved: `assets/avatar/YLW.glb`
  - SHA-256: `EA5DFB4BF837B43A6D7DCF00A0CE610E422C5889B4CDB188581A5AE219191E13`
- Final runtime asset: `assets/avatar/YLW.vrm`
  - 69,940,664 bytes
  - SHA-256: `99B08DC95D95901B42B632D522729486198E67DD3A6C210435CDC86FCF0C89EF`
- Blender glTF re-import verification passed:
  - VRM 1.0 manifest (`VRMC_vrm`)
  - 422,006 reconstructed mesh polygons
  - 54 humanoid bones
  - Textured material present
  - Facial shape keys: Blink, Happy, Aa, Ih, Ou, Ee, Oh, Surprised

## Desktop integration

- Built-in avatar mode resolves only to `assets/avatar/YLW.vrm`.
- The renderer has no automatic procedural-avatar or image-sprite fallback.
- The active local settings were verified as `avatarKind: "built-in"`.
- The Electron app was rebuilt and launched after replacing the stale process.
- Renderer settings: antialiasing, sRGB textures, mipmaps, anisotropic filtering
  (capped at 4x), ACES tone mapping, and a 1.5 DPR limit for integrated GPUs.

## Package verification

- `dist/win-unpacked/resources/assets/avatar/YLW.vrm` is byte-for-byte identical
  to the tested source VRM.
- Windows installer built: `dist/YLW-Setup-0.1.0.exe`.
- Packaged-launch smoke test passed: `dist/win-unpacked/YLW.exe` launched and
  remained running after clearing the inherited `ELECTRON_RUN_AS_NODE=1` test
  flag (which would otherwise force any Electron executable to act as Node).

## Visual note

The desktop companion uses the calibrated, texture-projected front view of the
real rigged mesh, which preserves the approved desktop-facing character details.
The supplied reconstruction still has self-overlapping generated surfaces, so a
fully clean conventional side/back UV unwrap would require manual retopology and
texture painting. That work was not misrepresented as complete.
