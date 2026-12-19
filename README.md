# YLW — Observer desktop companion

YLW is a local-only Windows desktop companion built with Electron, React,
TypeScript, Three.js, `@pixiv/three-vrm`, and
`@pixiv/three-vrm-animation`. Observer is the only bundled avatar.

## Included runtime

- A fixed transparent overlay over the active display work area. Observer
  moves within the persistent Three.js scene, avoiding per-frame native-window
  movement during walking and dragging.
- Original `Observer.vrm` geometry and materials, loaded without procedural
  facial controls or replacement rendering materials.
- Downloaded VRMA clips with loader-plugin retargeting, `AnimationMixer`
  caching, crossfades, looped walking, and one-shot return to idle.
- Scene-space drag movement, visible-edge clamping, monitor-aware overlay
  migration, and persisted avatar position.
- Transparent empty regions that pass desktop input through. Only Observer and
  visible controls accept pointer input; the tray and Ctrl+Shift+Y remain
  click-through recovery controls.
- Local preferences only: no network calls, accounts, analytics, microphone,
  camera, screen capture, or paid services.

## Start and package

```powershell
npm install
npm run dev
npm run build
npm run start
npm run dist:win
```

The scripts clear `ELECTRON_RUN_AS_NODE` before launching Electron. The Windows
installer is generated under `dist/` and is unsigned.

## Controls

- Drag Observer to reposition it.
- Click Observer for a body-gesture acknowledgement.
- Right-click Observer for the compact context menu.
- Hover to reveal size and menu controls.
- Use the tray for animation tests, display reset, click-through, startup, and
  exit. `Ctrl+Shift+Y` toggles click-through recovery.

## Project structure

```text
electron/                 Electron main process, preload bridge, settings, overlay manager
src/avatar/               Persistent Three.js Observer stage and VRMA player
src/                      React interaction shell and styles
assets/avatar/            Bundled Observer.vrm only
assets/animations/        Downloaded VRMA clips grouped by category
docs/                     Observer integrity manifest and runtime diagnostics
tools/                    Read-only Observer/VRMA inspection utilities
dist/                     Generated installer and unpacked validation output
```

## Asset protection and verification

Observer and every downloaded animation are read-only application inputs. Their
original sizes and SHA-256 hashes are recorded in
[the integrity manifest](docs/OBSERVER-ASSET-MANIFEST.md).

Run:

```powershell
python tools/inspect_vrm_assets.py
npm run typecheck
npm run build
```

Observer and the downloaded VRMA files remain subject to their original
licensing terms. Electron, React, Three.js, Vite, and Pixiv's VRM libraries are
used under their respective open-source licences.
