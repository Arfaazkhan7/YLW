# Phase 4 Spatial Interaction Report

## Implemented foundation

Phase 4 introduces a local-only spatial coordinate engine and interaction controller. The coordinate engine reads Electron display geometry at runtime, preserving virtual-desktop positions, per-display work areas, scale factors, and negative monitor coordinates. For a verified target rectangle, it calculates a nearby reachable standing position rather than placing Observer over the target, plus a body-facing angle and movement distance.

The local interaction controller implements the choreography states: target detection, turn, walk, align, look, gesture, approved action, verification, reaction, and idle/cancel. It emits local interaction state and can provide target-bounds events to the renderer/next choreography layer. It contains no screenshot/OCR, no cloud egress, and no coordinate clicking.

## Preserved behavior

Observer’s existing stationary transparent overlay, VRMA locomotion, cursor-following, animation crossfades, click-through, and task cancellation were not changed. The spatial layer is kept separate from the renderer until a target is verified.

## Deliberate boundary

The project currently has no installed/native Windows UI Automation adapter. Therefore the following were **not** claimed or implemented:

- Active-window enumeration, window titles/bounds, desktop icon discovery, accessible control discovery, dialogs, tabs, browser profiles, or YouTube page targets.
- Screenshot capture, OCR, browser cookie/profile/token access, or fixed-coordinate clicking.
- Physical click choreography, Chrome profile selection, YouTube latest-video selection, or playback verification.

Without a verified local UI Automation target, the controller cancels/reports unavailable instead of clicking a stale coordinate or claiming a result. A future adapter must expose accessible targets locally, revalidate them immediately before a permitted action, and integrate with Phase 3 confirmations.

## Validation

- TypeScript check passed after adding the spatial modules.
- Production build and Electron startup are run as final validation.
- No visual perfection claim is made: no Windows UI Automation target or actual browser UI interaction was available for visual inspection in this phase.

## Current workspace audit — 2026-12-20

The earlier “no native Windows UI Automation adapter” boundary is obsolete. The current workspace builds and packages `native/YlwUiAutomation/YlwUiAutomation.exe`; the Electron service discovers windows, returns window/control bounds, inspects controls, and supports verified accessible actions. Local English OCR is available behind its separate screen-capture permission. Browser tabs, profiles, accessible YouTube controls and playback verification have targeted live smoke tests. Those capabilities are local; screenshots and OCR do not go to cloud providers.

The spatial interaction now has a limited production connection for individually confirmed generic accessible-control actions. The main task flow resolves a unique visible, enabled UIA target, passes current bounds into `LocalInteractionController`, and drives `CompanionWindow`'s eight-direction same-display walk. Main sends the refreshed target center in renderer-local DIPs. Observer's renderer solves a two-joint arm reach using the actual VRM upper-arm and lower-arm nodes and the distal index node as the fingertip contact proxy; it sends a one-shot, action-ID-matched success only when that projected contact is within 0.055 world units. Main re-reads UIA and cancels if target identity/bounds changed or if the finger contact point is unreachable, then calls the existing structured UIA action handler only after successful reach. This path does not issue coordinate clicks.

This is not a complete universal embodiment. A target can be re-approached once after a bounds change; disappearance, identity change, or a second move is cancelled. Cross-monitor movement is not functionally verified; only pointer movement is detected as manual interference; stationary clicks and keyboard activity are not detected; browser, application launch, filesystem, document and text-entry handlers are not all routed through this choreography. An actual Observer VRM smoke covered four desktop directions at three avatar scales; all 12 distal-index-node poses reached within 3 CSS pixels (worst 2.55 px). This verifies the rig and projection in a controlled renderer, not a full live application action; no PC Manager control was clicked.

UIA physical bounds are now converted to Electron DIPs corner by corner with `screen.screenToDipPoint`, preserving different per-monitor scale factors. The `test:phase6-spatial-coordinates` smoke round-tripped a synthetic accessible target on the sole attached display (1.25 scale) and verified work-area clamping. The converted target now feeds the same-display Observer approach path. Negative-coordinate and heterogeneous-scale hardware were not attached, so those configurations remain unverified.

The source preserves the Observer VRM and 25 VRMA assets, uses crossfaded animation playback, and keeps the transparent overlay/click-through behavior. The UIA control path synchronizes approval, movement, projected fingertip-proxy contact, fresh target read and structured native action by a unique task-step ID. A disposable Electron test parsed the real Observer rig, solved 12 projected poses, and invoked a discovered real UIA test button only after fingertip contact; the UIA and renderer postconditions passed. It did not drive the live YLW task pipeline. The Phase 3 task regression confirms a two-action PC Manager-shaped plan pauses separately before each click using a mock executor. Non-UIA handlers are not yet universally routed through the choreography.

During a confirmed UIA action, a local cursor-position guard cancels the pending step after at least five DIPs of pointer movement. A second guard samples Windows' last-input tick every 250 ms and cancels for keyboard or stationary mouse activity. Both stop only around operations that may generate their own pointer/keyboard events and resume afterward. Deterministic tests cover pointer jitter, user movement, stationary/keyboard takeover, one-shot cancellation, and clean disposal. The guard depends on Windows `GetLastInputInfo` and has a short 250 ms detection window; event-source attribution is unavailable during the brief YLW-generated-input windows.

Current acceptance remains **partial** against the supplied Phase 4 prompt. Remaining work includes live application-action visual acceptance, target-facing gaze, verified reach across target positions and applications, universal routing for supported visible task handlers, stationary-click/keyboard takeover detection, and verified multi-monitor behavior. No visual perfection claim is made.
## Real-rig UI Automation contact check — 2026-12-21

The follow-up disposable Electron harness now exposes the target as a genuine accessible button. It waits for the actual Observer rig's distal index contact proxy, then calls the production `activate` operation. The native helper uses InvokePattern when available and otherwise can use the freshly revalidated control bounds for a mouse activation. The harness verifies the button's changed accessible name and renderer state. All 12 actual-rig directional/scale samples remained within 3 CSS pixels (maximum 2.55 px), and the post-contact action verified. This closes the rig-to-native-accessible-action check in the test harness only; the non-Invoke mouse fallback has not been tested on Windows Search. It does not prove the live YLW pipeline's locomotion timing, target refresh, per-action permission, cancellation or application coverage. No PC Manager control was involved.

## Production Windows accessibility discovery — 2026-12-21

YLW now enables Electron accessibility at startup so Windows UI Automation receives renderer semantics. The running production development window changed from blank Chromium panes to a named `Document` and `YLW 3D companion` nodes. A read-only UIA enumeration of the already-running Calculator found 40+ named/enabled controls including its number pad, operators, and results, confirming external Windows control discovery on this machine. Native top-level window enumeration now includes actual `Shell_TrayWnd`/`Shell_SecondaryTrayWnd` roots. `test:phase6-taskbar-discovery` passed read-only discovery of this machine's Start and Search controls, their automation IDs, and live bounds. YLW's chat/options panels were closed during this check, so their controls were not exposed; no visible action was executed through the live YLW task pipeline.

The confirmed embodiment route now also covers UIA scroll, pointer positioning, and window-state operations. Natural-language application switch/focus plans target the observed window and request its normal state, which focuses it after the Observer contact stage. Main suspends pointer and system-input watchers only around YLW-generated pointer/keyboard operations, then restarts the relevant watcher. Phase 3 checks a separate confirmation for each visible control tool, in addition to the existing per-action PC Manager click/selection checks. These actions have controller and security regression coverage; no live taskbar or PC Manager control was invoked.

Windows UIA control discovery now includes real ScrollPattern and InvokePattern availability, and screen inspection reports these capabilities. The Windows Search launcher searches primary and secondary taskbar roots for a visible Start/Search button and uses the new secure `activate` path. The simulated multi-taskbar launch regression, VS Code result alias, unique action IDs, contact ordering, and pointer-watch handoff pass. The current running YLW window still exposes only its document/canvas accessibility nodes because chat is closed. No full `task:execute` path has yet been run through the live app, and no Start/Search button was activated.
