# Phase 1 test report — 2026-12-16

## Automated / build evidence

| Check | Result | Evidence |
| --- | --- | --- |
| TypeScript typecheck | Pass | `npm.cmd run typecheck` completed with exit code 0. |
| Production renderer + main build | Pass | `npm.cmd run build` completed with exit code 0. |
| Electron launch smoke test | Pass | `npm.cmd start` opened the Electron process for ~12 seconds without a main/renderer startup error; it was then deliberately closed. |
| Single inherited-environment launch issue | Fixed | The host had `ELECTRON_RUN_AS_NODE=1`; Windows npm scripts now clear it before Electron launches. |
| Windows x64 NSIS package | Pass | `npm.cmd run dist:win` produced `dist/YLW-Setup-0.1.0.exe` (85,072,547 bytes). |
| Blender installation | Pass | Blender 5.3.1 launches headlessly and reports its version correctly. |
| VRM exporter | Pass | Official free `VRM format` extension was installed, enabled, and exposes VRM import/export operations. |
| YLW VRM export/re-import | Pass | `assets/avatar/YLW.vrm` re-imported as VRM 1.0 with 54 humanoid bones, blink binds (2), and mouth/expression binds (7). |
| Rejected VRM candidate | Technical export only | It re-imports as VRM 1.0, but visual review rejected it. The app was reverted to the original fallback before approval. |

## Implementation review

| Phase 1 area | Status | Notes |
| --- | --- | --- |
| Transparent/framed-less/always-on-top desktop window | Implemented | Electron `BrowserWindow` uses transparent, frameless, skip-taskbar, screen-saver always-on-top configuration. Manual visual acceptance still required. |
| Secure renderer boundary | Implemented | Context isolation and sandboxing enabled; Node integration disabled; narrow preload API only. |
| High-fidelity built-in 3D character | Blocked | The prior VRM candidate is technically valid but visually rejected. Current hardware cannot run Hunyuan3D-2mv or an equivalent CUDA image-to-3D reconstruction pipeline. |
| VRM 0.x/1.0 import | Implemented | Local-file validation, local copy, `VRMLoaderPlugin`, friendly fallback on load failure. Needs user-asset acceptance test. |
| Drag, bounds, location persistence | Implemented | Main-process window movement, display-aware clamp, local JSON. Needs physical multi-monitor test. |
| Click-through recovery | Implemented | Tray control plus `Ctrl+Shift+Y`; needs manual click-through test. |
| Tray, reset, size, hide/show, startup | Implemented | All requested actions are wired. Windows sign-in behavior needs a sign-out/sign-in test. |
| Single instance | Implemented | Electron single-instance lock restores the first instance. |
| Privacy restrictions | Implemented | No capture/media permissions, external API, credential, or automation code is present. |

## Remaining physical acceptance checks

1. Run a genuine pre-trained multi-view reconstruction (Hunyuan3D-2mv or equivalent) on CUDA-capable hardware, using the saved turnarounds.
2. Render its front/side/back result, compare it to the references, correct differences in Blender, and present previews for user approval **before rigging**.
3. After approval, rig, add blendshapes, export the approved `YLW.vrm`, and set it as the default built-in avatar.
4. Manually test the tray icon, click-through recovery, multi-monitor placement, Windows sign-in launch, and 30-minute performance behavior on the target desktop.
5. Replace the default Electron installer icon and optionally code-sign the final installer for smoother SmartScreen handling.
