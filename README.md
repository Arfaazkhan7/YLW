# YLW — desktop companion foundation

YLW is a local-only Windows desktop companion built with Electron, React, TypeScript, Three.js, and `@pixiv/three-vrm`. It creates a transparent frameless companion window rather than a conventional application surface.

## What is working

- Transparent, borderless, always-on-top Windows companion window with no taskbar entry.
- Built-in procedural 3D YLW fallback while high-fidelity reconstruction is pending approval. A rejected Blender VRM candidate is retained as source material only and is not served as the default avatar.
- Hierarchical animated body parts, idle breathing, head movement, eye blinking, hover lift, and click acknowledgement.
- Drag positioning, bounds clamping, per-monitor placement, high-DPI rendering, and persisted last location.
- Context menu, system tray menu, show/hide, size controls, and compact settings popover.
- Click-through mode with tray recovery and `Ctrl+Shift+Y` emergency toggle.
- Single-instance guard and optional Windows sign-in launch.
- Local JSON preferences only; no network calls, user accounts, analytics, screen capture, microphone, camera, or AI services.
- Import validation and rendering for local VRM 0.x / VRM 1.0 avatars, plus restoration of the original built-in YLW fallback.
- NSIS installer configuration and a successfully produced unsigned Windows installer.

## Quick start

Prerequisite: Node.js 20+ on Windows.

```powershell
npm install
npm run dev
```

`npm run dev` starts Vite and Electron. The scripts intentionally clear an inherited `ELECTRON_RUN_AS_NODE` flag before launching Electron; this avoids a common managed-environment launch failure.

## Production build

```powershell
npm run build
npm run start
npm run dist:win
```

The installer produced by the last successful build is [YLW-Setup-0.1.0.exe](dist/YLW-Setup-0.1.0.exe). It is unsigned, so Windows may display a SmartScreen notice. The installer is local and does not make the app code-signed.

## Controls

- Drag YLW to move her; positions are retained across restarts and clamped to a visible display.
- Click YLW for a visual acknowledgement.
- Right-click YLW for the compact context menu.
- Hover to reveal `−`, `+`, and menu controls.
- Use the tray icon to show/hide YLW, import a VRM, change size, reset placement, toggle startup, or exit.
- Click-through mode passes clicks through to other apps. Toggle it from the tray, or press `Ctrl+Shift+Y` to return to interactive mode.

## Project structure

```text
electron/                 Electron main process, preload bridge, JSON store, window manager
src/avatar/               Three.js YLW sculpt and VRM loader
src/                      React interaction shell and minimal styling
assets/avatar/            Bundled YLW.vrm, editable Blender source, preview, and build script
docs/                     avatar handoff and Phase 1 test report
dist/                     generated Windows installer (not source-controlled)
```

## Avatar status

The original procedural YLW remains the default temporary fallback. The retained [Blender candidate](assets/avatar/YLW.blend) and [VRM candidate](assets/avatar/YLW.vrm) are technically valid but **not approved for integration** because they do not meet the supplied reference's visual-fidelity bar. They remain available only as a non-destructive technical record.

See [the reconstruction status](assets/avatar/README.md) for the verified local hardware blocker and the conditions for replacing the fallback with an approved high-detail asset.

## Licences and attribution

- The fallback geometry and rejected candidate were authored in this project from the user-supplied turnaround. No third-party character asset is bundled.
- [Electron](https://github.com/electron/electron), [React](https://github.com/facebook/react), [Three.js](https://github.com/mrdoob/three.js), [Vite](https://github.com/vitejs/vite), and [three-vrm](https://github.com/pixiv/three-vrm) are used under their respective open-source licences.
- Imported VRM files remain the responsibility of their owner/licence holder; YLW copies a selected model into its local application-data folder for reliable restoration.

## Verification and known scope boundary

See [the Phase 1 test report](docs/PHASE1_TEST_REPORT.md). Build and Electron launch checks have passed, but the final visual-avatar phase is blocked until a CUDA-capable image-to-3D environment is available. Physical desktop behavior—multiple monitors, all tray actions, Windows sign-in launch, and a longer performance measurement—also needs a short interactive acceptance pass on the target setup.
