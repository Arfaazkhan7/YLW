# Phase 6 Native Helper Integration Report

Date: 2026-12-19

## Implemented

- `native/YlwUiAutomation` is a self-contained .NET 8 Windows UI Automation helper.
- Requests are JSON over standard input with fixed operation and argument schemas. There are no coordinate clicks, shell commands, arbitrary executable paths, or arbitrary UIA pattern names.
- Supported operations are foreground/window metadata, bounded accessible-tree inspection, window focus, invoke, non-sensitive value entry, scrolling, tab selection, and minimize/maximize/restore.
- Every target is re-identified by an exact structured selector immediately before the action. Ambiguous, missing, disabled, or off-screen targets fail safely.
- Value entry verifies the retained value and blocks password/credential-like controls. Invoke can verify a separate, requested postcondition. Scroll, tab selection, focus, and window state all verify their observable result.
- The Electron main process owns the helper. It enforces a 10-second child-process limit, bounded response buffer, one active request per ID, cancellation, and shutdown cleanup.
- The renderer exposes only helper availability. It cannot request automation operations directly. Registered `automation.*` skills pass through the Local Intent Router, Security Engine, confirmation policy, Workflow Engine timeout, and emergency-stop cancellation.
- `native/YlwUiAutomationTest` is a controlled WPF fixture used only for UIA validation. It is not packaged in YLW.
- Windows builds publish the helper from source with `scripts/build-native-helper.ps1`, then package it under `resources/native/YlwUiAutomation.exe`. The generated helper binary, build output, and test binaries are ignored by Git.

## Actual validation

The controlled WPF test application was started locally and targeted by its exact process window handle. The following helper results were observed:

- Accessibility tree inspection identified the test button, editable field, tabs, and scroll host.
- `invoke` on `invoke` changed a separate `status` control to `Invoked`; the requested postcondition was verified.
- `set-value` on the editable test field returned `Text entry verified.`
- `select-tab` on `tab-beta` returned `Tab selection verified.`
- `scroll` on `scroll-host` returned a changed vertical scroll position.
- `focus` returned `Window focus verified.`
- `window-state` returned verified `Maximized` and verified `Normal` states.
- `set-value` on `password-editor` was refused with `Text entry into password or credential controls is blocked.`

Regression/build checks passed:

- `npm.cmd run typecheck`
- `npm.cmd run test:phase2-security`
- `npm.cmd run test:phase3-tasks`
- `npm.cmd run test:phase5b-voice`
- `npm.cmd run build`
- .NET Release builds for the helper and controlled WPF test application

## Installer result

The legacy `dist/win-unpacked` output was locked by an unknown process, so it was not deleted. A separate final release-validation build completed at `dist-phase6-release/YLW-Setup-0.1.0.exe` and contains `resources/native/YlwUiAutomation.exe`.

- SHA-256: `EFB153893E5F9CCC630B23BA477F48B454DAAB91D6C3730E21B37A9F4D363261`
- Signing status: `NotSigned`
- The final unpacked package was launched with `ELECTRON_RUN_AS_NODE` cleared. The launch itself completed, but the follow-up process-tree query was blocked by an environment approval limit, so this report does not claim a final post-launch liveness result for that exact package. An earlier equivalent package was observed with main, GPU, utility, and renderer processes alive after seven seconds. This is a startup check, not a clean-machine installation test.

## Limitations and next work

- The helper is a Windows-only component and its self-contained executable is approximately 154 MB. .NET 8 SDK is required on build machines, not on end-user machines.
- UIA is intentionally limited to controls exposed by the target application's accessibility provider. It does not inspect screenshots or use guessed coordinates.
- Browser profile selection, Chrome/Edge tab workflows, YouTube playback verification, media controls, full encrypted-memory work, a configured offline speech model, clean-machine install testing, and final acceptance testing are not completed by this milestone.
- No claim is made that arbitrary third-party application controls or browser pages have been automated successfully.
