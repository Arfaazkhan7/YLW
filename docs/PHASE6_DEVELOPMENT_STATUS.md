# Phase 6 development status — 2026-12-19

## Implemented and verified in this increment

- Local Chrome/Edge profile discovery reads only safe directory identifiers. A real local discovery returned Chrome and Edge profile identifiers; a temporary fixture confirmed unrelated directories are ignored.
- Browser tool validation rejects profile path traversal and non-HTTP(S) URLs. Explicit browser/profile public-URL requests now pass through the local intent router and task policy. Page load and tab state remain unverified; no successful browser navigation is claimed.
- Task execution rejects duplicate runs, aborts on timeout, and reports cancellation. The Phase 3 regression suite exercised duplicate prevention and cancellation.
- Supported multi-step requests now queue sequential steps with dependencies; a test verified `open calculator then open notepad` ordering and truthful partial status when the second step fails. This is a local workflow test with controlled executors, not a claim of two live app launches.
- An unverified partial result stops dependent steps and does not emit a `result-verified` event. A regression test confirmed that the second step is not invoked.
- Confirmation-required task execution now prompts from Electron main; the renderer cannot provide a confirmation flag. The chat Stop button cancels the current local task.
- Local speech transcription now submits recognized text to the same chat and local task pipeline. The actual microphone and offline model were not available for live speech testing.

## Checks performed

- `npm.cmd run typecheck` — passed.
- `npm.cmd run test:phase2-security` — passed.
- `npm.cmd run test:phase3-tasks` — passed, including new browser profile and workflow cases.
- `npm.cmd run test:phase5b-voice` — passed; this is an availability/security test, not a microphone test.
- `npm.cmd run build` — passed, including native helper publish. This does not create an installer.
- `npm.cmd run dev` — Vite and Electron started; Observer VRM loaded, 25 VRMA files registered with zero asset issues, and the renderer reported the scene ready. The existing VRM 0.x look-at/proxy warnings remain in development logs.

## Still incomplete or unverified

- Full browser tab automation, YouTube search and playback verification, in-app UI actions, and planning for unsupported or conditional multi-step requests.
- Chat-level confirmation for real file deletion and full application/window coverage.
- Live microphone recognition, compatible Tamil TTS voice, and actual spoken-command test.
- Live private-memory panel interaction, native reminder delivery, watch-together/media awareness, autonomous context features, and a full end-to-end desktop acceptance pass.
- Visual confirmation of every avatar animation and movement scenario in this increment.

The application remains under development. No installer or Setup.exe was generated for this increment.

## Current functional status (next increment)

| Area | Status | Evidence and limitation |
| --- | --- | --- |
| Observer and VRMA startup | Implemented and live tested | Development renderer reports Observer ready and 25 valid animations. Full movement and animation visual review remains open. |
| Native UI Automation | Partially implemented | Controlled WPF actions and top-level window discovery, focus and verified close pass real Windows tests. General browser and multi-app workflows remain open. |
| Browser profiles and public URLs | Partially implemented | Profile identifiers were discovered locally. Isolated Chrome and Edge sessions passed verified local-page navigation and tab operations. Existing user-profile selection, public-site page verification and YouTube playback remain open. |
| Local files | Partially live tested | A real Electron smoke test created an approved temporary folder and file, copied, moved, renamed and recycled temporary items successfully. The full chat confirmation path, file opening and arbitrary user-approved folders remain untested. |
| Reminders | Implemented but not fully live tested | A short reminder fired once after store restart in the controlled scheduler test. The Electron desktop notification and voice delivery path has not been observed end to end. |
| Local voice | Blocked by environment | No configured whisper.cpp executable/model or confirmed microphone result. Speech-to-task routing and local TTS are wired; actual English/Tamil/mixed recognition remains untested. |
| Long-term conversation memory | Partially implemented | New writes use Electron Windows secure storage when available; legacy plaintext JSON is migrated on read. A separate private fact store now supports review, editing and export; the private store passed an actual Electron Windows protected-storage round trip. |
| Watch-together and media awareness | Partially implemented | Later media increment below documents real isolated Chrome playback, title, pause and resume tests. Broader player support and visual UI testing remain open. |
| Autonomous context behaviour | Partially implemented | Existing idle/startup routines plus opt-in process-name awareness and break prompts are implemented. Full inactivity transitions, visual behavior review and broad app-aware reactions remain open. |

Additional checks: `test:phase6-reminders` passed; Phase 2, Phase 3 and Phase 5B regressions, TypeScript check, and `npm.cmd run build` passed after these changes. No final installer work was performed.

## Structured private memory increment

Checkpoint before this increment: `95a33c3`. Latest validated functional checkpoint: `35c5fb7`. The current changes add a separate structured private memory store under Electron user data. The store uses Electron `safeStorage` on Windows and refuses reads or writes when protected storage is unavailable. It retains at most 100 user-approved facts and writes ciphertext atomically. Existing encrypted conversation history remains separate and is never supplied as cloud context.

Explicit `remember that ...`, `what do you remember`, `list memories`, and `forget memory <ID>` chat commands are handled locally before task planning or cloud chat. The local intent router also blocks these phrases from cloud fallback. The AI settings panel now has review, add, edit, individual delete, confirmed clear-all, and user-selected readable JSON export controls. The exported file is intentionally unencrypted, so the user chooses its destination in a native save dialog.

`test:phase6-memory` passed: encrypted persistence across store instances, edit/delete/clear/export, rejection without secure storage, corrupt-file preservation, and private-command cloud blocking. `test:phase6-memory-electron` passed against Electron's actual Windows `safeStorage` API: temporary encrypted write, reload, deletion and no plaintext on disk. `npm.cmd run build` passed without generating an installer. Phase 2, Phase 3, Phase 5B, reminder, and memory regression scripts passed against that build. The visible memory panel, native dialogs and renderer bridge still need an interactive end-to-end test before marking them fully live-tested.

| Remaining area | Status | Actual evidence and limitation |
| --- | --- | --- |
| Browser tabs and YouTube | Partially implemented | Isolated Chrome and Edge navigation, tab listing, creation, selection and closing passed real tests. User-profile selection, YouTube search, channel/video choice and playback verification remain unimplemented or untested. |
| Desktop and file operations | Partially implemented | `test:phase6-files-electron` passed for temporary file operations; `test:phase6-windows-electron` passed for controlled WPF window discovery, focus and close. Main-process confirmation and broader application/UI interaction still need end-to-end validation. |
| Multi-step intelligence | Partially implemented | Sequential supported workflows and partial-result stopping pass tests. Tamil/Tanglish conditional and multi-application flows are incomplete. |
| Local voice | Blocked by environment | No installed offline recognizer/model or confirmed microphone and Tamil voice. Routing and cancellation have regression coverage only. |
| Reminders | Implemented but not fully live-tested | Controlled short reminder survives restart and fires once. Native notification and spoken delivery are not yet observed in the desktop app. |
| Private memory | Implemented but not fully live-tested | Encrypted store passed a real Electron Windows protected-storage round trip. Renderer controls, native dialog and readable export still need live interaction checks. |
| Media awareness and watch-together | Partially implemented | Later media increment below documents real isolated Chrome playback and a local opt-in monitor. Full watch-together acceptance remains open. |
| Autonomous context behaviour | Partially implemented | Startup and idle routines exist. Local app change comments and break prompts have regression coverage; full inactivity transitions and renderer review remain open. |
| Observer visual behaviour | Partially validated | Observer and 25 VRMA assets loaded in the dev renderer. Complete animation and motion visual acceptance has not been performed. |
| Settings and offline operation | Partially validated | Existing settings and new memory controls compile. Individual live UI and offline acceptance checks remain open. |

After checkpoint `35c5fb7`, `npm.cmd run dev` restarted successfully. Electron reported Observer VRM 0.x, 25 valid VRMA assets, zero animation registry issues and a ready renderer scene. Existing VRM look-at/proxy and development CSP warnings remain. The private-memory buttons and dialogs were not exercised visually in this startup check.

`test:phase6-files-electron` subsequently passed against a disposable directory under the Windows temporary folder. The test verified actual file and folder creation, copy, move, rename and `shell.trashItem` removal, then cleaned up its own remaining temporary directory. This calls the local skills directly; it does not prove the chat, permission or confirmation UI end to end.

## Window-control and per-step confirmation increment

Validated functional checkpoint: `6002094`.

The native helper now enumerates bounded visible top-level windows and returns process, title, handle and bounds. It can focus an exact window and close an exact window using the accessibility WindowPattern, with a verified `WM_CLOSE` fallback if UI Automation fails during teardown. It reports failure if the window remains open, including when unsaved-work confirmation may be pending. The local task layer routes listing windows, switching to a unique allow-listed application window and closing an allow-listed application window. Ambiguous or missing targets cause no action. Window titles and handles remain local.

The workflow engine now binds confirmation to one specific step ID. A multi-step regression test showed that approving the first close did not authorize the second. Electron main shows another native confirmation dialog for each protected step. That dialog loop passed TypeScript/build checks and a workflow-level test; it has not yet been clicked through in the actual companion.

The controlled WPF test app was discovered, focused and closed by the native helper on Windows. An intermittent UI Automation initialization error appeared on repeat runs; the exact-handle `WM_CLOSE` fallback was added and three subsequent controlled runs passed. This is evidence for the controlled window path, not every third-party application. `npm.cmd run build` passed after these changes; all Phase 2, Phase 3, Phase 5B, reminder and memory regression scripts passed. The browser, YouTube and full chat-level desktop acceptance work remains open.

The development app was restarted from `6002094`. Electron logged Observer VRM 0.x, 25 valid VRMA assets, zero asset registry issues and a ready renderer scene. The same VRM 0.x look-at/proxy and development CSP warnings remain. The visible task confirmation loop and application switching from chat have not been manually exercised in this startup check.

An isolated Chrome test used a new disposable profile and navigated only to YLW's local development page. The native helper discovered the Chrome window and its handle, but `controls` failed with `Native helper failed: Dll was not found.` Browser tabs, address value and page-state verification could therefore not be established through this UI Automation path. The test Chrome processes were stopped and the disposable profile was removed after verifying its workspace path. This failure remains unresolved; no browser tab or YouTube success is claimed.

## Browser accessibility and tab integration increment

The helper now returns a bounded exception chain with exception types, HRESULTs and method names when native UI Automation fails; it does not include browser content. A diagnostic run showed an x64 helper on x64 Windows, UIAutomationClient 8.0, and the system UIAutomationCore DLL present and loadable. The earlier `Dll was not found` failure did not recur in 20 repeated isolated Chrome control-tree inspections, so its exact failing dependency remains unidentified. Electron retries a fresh helper process once only for read-only accessibility requests with a DLL/type-initialization failure. It does not retry clicks, text entry, closing or other actions.

Browser tasks now list, create, select and close tabs in a uniquely identified Chrome or Edge window. Tab selection uses a unique title prefix because Chromium appends changing memory-usage text; ambiguous selectors fail without acting. Closing a tab requires its own main-process confirmation, and the native helper verifies that the tab count decreases. Browser navigation targets an accessible address edit, checks focus before sending Enter, and requires the address plus an expected page title before reporting success. Without an expected title it reports only a partial result. These requests remain local and require browser automation permission.

`test:phase6-browser-tabs` and `test:phase6-browser-tabs-edge` passed against disposable isolated profiles. Each test loaded a controlled localhost page, observed the local destination request, verified the address and expected page title, then listed, opened, selected and closed tabs. The tests used the production `UiAutomationService` and `LocalSkills`, and cleaned their disposable profiles. These are real browser actions; they do not prove existing-profile selection, general public-site availability, YouTube results, or playback. The app's chat and confirmation UI have not yet been exercised end to end for browser commands.

The project is still in development. No installer or Setup.exe was generated. Do not treat the incomplete areas as finished.

## Local media-session and settings increment

Latest validated browser/settings checkpoint: `08cd28f`. The browser test suite was rerun after the checkpoint: isolated Chrome and Edge both passed real navigation and tab list/open/select/close. The Gemini backup setting had a reload bug: schema 10 silently reset an explicitly enabled backup. It now preserves consent for schemas 7 through 10; `test:phase6-settings-electron` verified enable/reload, disable/reload and legacy schema 6 remaining disabled. Neither browser test used the user's normal profile.

Windows' Global System Media Transport Controls API is now reached through a fixed, packaged PowerShell script. The Electron main process invokes only that script with a fixed action, parses bounded JSON, and verifies resulting playback status. Local intent routing recognizes “what's playing”, “pause media” and “resume media”; the existing registry and security engine require a separate opt-in media-awareness permission. The status response names the available application and title locally. It is not sent to Vireonix or Gemini. With no active session, the query reports that honestly.

`test:phase6-media-active` used an isolated Chrome profile and a localhost page serving nearly silent generated WAV audio. The page independently reported that audio was playing. Windows exposed a `Chrome` media session with title `YLW Silent Media Fixture`; the local router and workflow successfully queried its title, paused it, and resumed it, with resulting Windows playback states verified. The local monitor observed actual start, stop and resume transitions. The disposable browser profile was removed after the test. This proves the controlled Chrome fixture only; YouTube and other player compatibility are untested.

Opt-in media monitoring samples the local session conservatively, at 12-second intervals while active and 30 seconds otherwise. It suppresses duplicate events. Watch-together comments are a separate off-by-default preference; they use local metadata only, respect Quiet Mode and active chat/task interaction, and have a ten-minute cooldown. The comments do not claim to understand video content or speak over media. The renderer comment behavior has not been clicked through visually. This monitor uses polling; a persistent WinRT event subscription is not implemented.

`npm.cmd run build` and `npm.cmd run typecheck` passed. Phase 2, Phase 3, Phase 5B, structured memory, reminder and media monitor Node regressions passed. Electron memory, settings, temporary file, controlled window, isolated Chrome and isolated Edge smoke tests passed. `test:phase6-media-electron` passed the no-session IPC and cancellation cases. No installer or Setup.exe was generated.

| Remaining acceptance area | Status and actual evidence |
| --- | --- |
| Native UI Automation DLL failure | Later investigation identified the WPF `PresentationNative_cor3.dll` import from the actual failing stack. A self-contained folder publish with the DLL adjacent passed isolated Chrome, Edge and YouTube tests. Broader long-run reliability remains unmeasured. |
| Browser and YouTube | Real isolated Chrome/Edge tabs and local-page navigation passed. A later signed-out YouTube test passed channel search, Videos/Latest selection, requested title and matching playback. Existing profile selection and the YLW chat UI remain untested. |
| Media awareness | Implemented and live tested for the isolated Chrome audio fixture: title, status, pause, resume and transition detection. General player support and renderer controls remain unverified. |
| Watch together | Partially implemented. Local opt-in metadata comments and cooldown exist; actual renderer presentation and broad media scenarios remain untested. |
| Active app and break awareness | Implemented locally with separate opt-in. The native helper samples process name and idle seconds only; interaction frequency, Focus Mode, Quiet Mode and autonomous behavior gate comments. Deterministic tests cover app changes, break prompts and suppression controls. Renderer comments have not been reviewed visually. |
| Private memory, reminders, files and windows | Lower-level and controlled Electron tests pass as described above; full chat UI, confirmation dialogs, native notification, export and persistence acceptance remain open. |
| Local voice | Blocked by absent configured whisper.cpp binary/model and no live microphone or Tamil voice test. No recognition success is claimed. |
| Autonomous context | Startup and idle routines exist. Local process-name awareness and working-session break prompts are implemented as detailed below; full user inactivity transitions remain open. |
| Observer visual acceptance and settings | Renderer startup showed Observer and 25 valid VRMA assets in prior checks. Full movement, animation, media comment and every-setting visual acceptance remain open. |

## Signed-out YouTube accessibility increment

The native browser helper now returns up to 200 visible accessible controls from a bounded scan of at most 5,000 descendants. Previously it stopped scanning after the first 200 descendants, often before reaching page content. A native `scroll-into-view` operation brings a uniquely selected offscreen result into view and checks that it became visible before invocation. The helper continues to reject ambiguous or unavailable controls. An isolated signed-out Chrome YouTube page exposed its Search control, channel links, Videos and Latest tabs, and video links after this change.

The local intent router, registered tool schemas and existing browser permission now support public YouTube search, a requested video title, and “play the latest video from [channel] on YouTube.” The latest workflow searches the public page, requires one exact accessible channel, verifies the channel page address, opens its Videos tab, selects Latest, chooses the first visible video link after that tab, verifies a YouTube watch URL, and then requires a matching Windows media-session title and `Playing` status. A missing or ambiguous channel, unavailable control, failed navigation or unverified playback returns a failed or partial result; it does not claim playback. Playback verification requires the separate media-awareness permission.

`test:phase6-youtube-latest` passed in a disposable, signed-out, muted Chrome profile for both the latest-video and requested-title paths. The observed channel was `OpenAI`; the first video link after choosing Latest opened a watch URL, and Windows reported matching Chrome playback. The title and ordering are page data at test time and may change. The test did not access any normal browser profile, cookies or saved credentials. Public YouTube availability, layout and consent screens can vary; Edge, other channels, and the actual YLW chat UI remain untested for this workflow. The one-off exploratory probe was also run, but the repeatable smoke test is the acceptance evidence.

The intermittent `Dll was not found` error recurred during the exploratory YouTube probe. Its bounded exception chain identified nested `TypeInitializationException` instances in `System.Windows.Automation.CacheRequest`, `Automation`, `AutomationElement`, `AutomationElementIdentifiers`, `MS.Internal.Automation.AutomationIdentifierConstants` and `MS.Internal.UIAutomationTypes.Interop.OSVersionHelper`. A later reproduction exposed the base `DllNotFoundException` at `OSVersionHelper.IsWindows10RS5OrGreater`. The [Microsoft WPF source](https://source.dot.net/UIAutomationTypes/src/wpf/src/Microsoft.DotNet.Wpf/src/Shared/System/Windows/Interop/OSVersionHelper.cs.html) imports `PresentationNative_cor3.dll` for that method. The single-file publish had only a 153 MB EXE and intermittently failed during that native import. A self-contained folder publish contained the official .NET 8 `PresentationNative_cor3.dll` beside the helper. The browser test passed twice with that folder variant.

The native project now publishes a self-contained folder, and the app's resource manifest includes the whole folder. Its measured size in this build was 151,589,145 bytes across 243 files; no extra end-user .NET installation is required. The default folder build passed real isolated Chrome tab, Edge tab and signed-out YouTube latest/requested-title playback tests. Read-only helper requests retain up to two fresh-process retries for other transient initialization failures. Native actions are never retried automatically. No third-party DLL was downloaded and no installer was generated. A packaged runtime was not tested in this increment, so the resource manifest is build-validated rather than package-validated.

## Local active-app and break awareness increment

The native helper exposes a bounded `user-context` operation backed by Windows input-idle and foreground-process APIs. It returns only the foreground process name and seconds since the last keyboard or mouse input. It does not retrieve window titles or document contents. `CompanionContextMonitor` polls every 30 seconds only after the user enables active-app awareness. It accumulates active work time, detects supported application switches and emits a break suggestion at 30, 45 or 60 active minutes according to the Low, Normal or High interaction preference. App comments use 15, 30 or 60 minute cooldowns according to that preference. Focus Mode, Quiet Mode and Autonomous Behaviour suppress proactive comments. Awareness is disabled by default and does not use cloud AI.

The Privacy Dashboard exposes active-app awareness, Focus Mode and interaction frequency. `test:phase6-context-monitor` passed deterministic app-change, frequency, break-prompt, focus-mode, Quiet Mode and disabled-awareness checks. The native Windows smoke test verified that the context query returns a process name and idle duration with no window-title field. TypeScript and full production builds passed. Actual time-based comments were not waited out in the UI, and visual voice interruptions were not reviewed. Sampling uses a short-lived helper process every 30 seconds while enabled; device CPU cost has not been measured.

After this increment, `npm.cmd run dev` was restarted and left running. Electron confirmed Observer VRM 0.x, 25 valid VRMA assets and a ready renderer scene. The stale-preload `onContext` error did not recur. Existing development CSP and VRM 0.x look-at/proxy warnings still appear. The app remains in development mode; no installer was generated.

Voice environment check on this Windows device found only `Microsoft David Desktop` and `Microsoft Zira Desktop`, both `en-US`; no installed Tamil synthesis voice was found. `assets/models` is absent, so no offline model is bundled there. A working whisper.cpp executable/model path and actual microphone transcription remain unverified. No audio was recorded during this check.

## Final feature completion and end-to-end acceptance — 2026-12-20

Acceptance was reviewed against the supplied final feature completion brief and this status history. The development app is intended to remain un-packaged. No installer or Setup.exe was created. The repository was clean at the start of this acceptance pass, on `main` at checkpoint `bb05f83` (22 commits ahead of `origin/main`).

### Acceptance matrix

| Feature | Status | Evidence and remaining limitation |
| --- | --- | --- |
| Native Windows UI Automation and helper deployment | Implemented; controlled scenarios verified | Self-contained folder publish resolved the `PresentationNative_cor3.dll` issue. Controlled window and isolated browser smoke tests are recorded above. Broad app coverage and long-run lifecycle/performance measurement remain open. |
| Chrome and Edge browser tabs | Implemented; isolated browser tests verified | Isolated profiles verified navigation and list/open/select/close. Full chat-to-action pipeline and normal-profile operation have not been verified. |
| YouTube requested title/latest channel playback | Implemented; isolated signed-out Chrome verified | Recorded test observed matching Windows media title and Playing status. The YLW chat pipeline and Edge/general public-site variability remain unverified. |
| Voice setup workflow | Not implemented | No user-facing microphone/model setup, download/cancellation flow, or verified live microphone transcription is evidenced. The local voice path is wired; this does not establish speech recognition. |
| English, Tamil and mixed speech recognition | Blocked by missing configured dependencies and live input | No whisper.cpp executable/model or live microphone result. Tamil recognition is not verified. |
| Local speech output | Partially implemented; Tamil unavailable | Windows voice check found David and Zira (`en-US`) only. No compatible local Tamil voice has been tested. |
| Multi-step English/Tamil/Tanglish intelligence | Partially implemented | Sequential local workflows, dependency stopping, cancellation and per-step confirmation have regression evidence. Live multi-app, contextual, conditional, Tanglish and ambiguity-resolution acceptance is incomplete. |
| Private memory | Implemented; storage and service tests verified | Electron protected-storage round trip and store operations passed. Actual panel, native export dialog, restart UI persistence and retention control acceptance remain open. Limit is 100 approved facts; memory is kept out of cloud context by design. |
| Reminders | Implemented; scheduler verified | Persistence and one controlled scheduler firing are recorded. Native notification, spoken delivery, missed reminder and offline behavior through the running UI remain unverified. |
| Desktop and file operations | Partially verified | Disposable Electron file operations and controlled WPF window discovery/focus/close passed. Chat confirmation, broad window actions, file open, permission rejection, protected paths and emergency-stop acceptance remain open. |
| Media awareness and watch-together | Implemented in controlled media test; UI partially verified | Isolated Chrome fixture verified title, pause/resume and state transitions. Watch-together UI behavior, broader media players and cooldown behavior in the running UI remain open. |
| Active-app awareness and breaks | Implemented; deterministic and native query checks recorded | Only process name and idle seconds are sampled. Monitor/UI runtime cost and visible comment/cooldown behavior have not been measured end to end. |
| Observer and 25 VRMA assets | Assets load; visual acceptance pending | Development startup recorded a ready scene, 25 registered assets and zero registry issues. Individual animation, directional movement, boundaries, transitions and overlay stability need human visual confirmation. |
| Settings and provider privacy | Partially verified | Gemini opt-in persistence was tested. Every visible setting, real cloud availability/failure, and offline workflows have not been exercised. Vireonix remains default; no mandatory paid service or local LLM is introduced. |
| Runtime stability and performance | Not measured | No current CPU/RAM/GPU, idle/animation, helper lifecycle, monitor, or voice-processing measurements are recorded. Existing CSP and VRM 0.x look-at/proxy development warnings remain documented. |
| Full renderer/Electron end-to-end acceptance | Not complete | Existing evidence is a mix of native smoke tests and service/regression tests. It does not demonstrate every actual chat, panel, confirmation and notification workflow. |

### Latest evidence and limits

At the start of this acceptance pass, the latest validated source checkpoint was `bb05f83`. The silent-recording guard and refreshed acceptance evidence were checkpointed as `34581fe` after typecheck, Phase 5B voice regression, and `git diff --check` passed. Earlier evidence in this document records the Phase 2, Phase 3, reminder, memory, settings, media, context, file, window, browser and YouTube tests. The specifically named tests above were rerun in this acceptance pass; other historical results are not represented as rerun. No new runtime performance figures are available. Development startup was retried after the checkpoint and still exits with Chromium cache/GPU cache access-denied errors; the app is not confirmed running.

### Consolidated user-side actions

1. Approve or decline a trusted official whisper.cpp executable and multilingual model download after the exact source, license, model size and disk impact are presented. No download has been started.
2. Select and test a microphone, grant recording permission, and speak English, Tamil and mixed Tamil-English phrases for real transcription tests.
3. If visual acceptance is desired, use an interactive animation panel to review each Observer movement and animation. Until then those scenarios stay unverified.
4. Grant explicit access before any test of a normal Chrome/Edge profile. Existing acceptance evidence uses disposable isolated profiles and does not inspect cookies, credentials or private history.
5. Provide service availability/configuration for live Vireonix/Gemini checks where needed. No response should be fabricated when a provider is unavailable.

No setup executable or packaged release was produced. This checkpoint is a truthful acceptance record, not a claim that all planned features have passed end-to-end acceptance.

### Acceptance rerun after the initial matrix

The following checks were rerun in this session on 2026-12-20:

- `npm.cmd run typecheck` — passed.
- `npm.cmd run build` — passed, including the self-contained native helper publish. Vite reported the existing CJS API deprecation and a 932 kB minified JavaScript chunk warning. No installer was generated.
- `npm.cmd run test:phase2-security` — passed.
- `npm.cmd run test:phase3-tasks` — passed.
- `npm.cmd run test:phase5b-voice` — passed (availability/security only).
- `npm.cmd run test:phase6-reminders` — passed (scheduler regression only).
- `npm.cmd run test:phase6-memory` — passed (store/service regression only).
- `npm.cmd run test:phase6-context-monitor` — passed (local app awareness, frequency and suppression regression).
- `npm.cmd run test:phase6-media-monitor` — passed (permission, transition and duplicate suppression regression).

`npm.cmd run dev` was attempted. Vite became ready and Electron logged Observer VRM 0.x and 25 valid VRMA assets with zero registry issues. Electron then logged Chromium cache access-denied/GPU-cache errors and exited; `concurrently` stopped Vite. The app was therefore not left running and renderer readiness was not verified in this attempt. Investigate the cache failure before treating development startup as accepted.

### Development instance and restored companion controls

The runtime exit above was traced to four already-running packaged `dist/win-unpacked/YLW.exe` processes. The development app shared Electron's userData path and single-instance lock with that packaged build, so the source build quit while the old UI stayed open. Development now uses a separate `%APPDATA%\YLW-Development` userData directory before acquiring its single-instance lock. TypeScript checks passed; a subsequent `npm.cmd run dev` stayed running, connected to Vite, served `assets/avatar/Observer.vrm`, loaded the 25-animation registry with zero issues, and logged `[YLW] VRM scene is ready for rendering.` The packaged app was left untouched. This makes current source controls available in the separate development window: single-click the avatar for the T-pose hand menu (Chat on the left hand, YLW options on the right); choose Chat to open the composer, whose focus starts `Custom/chat.vrma`. The two custom clips are valid VRMA assets with 22 channels each. Manual visual/click-through confirmation is still pending.

Voice component decision: the user explicitly approved downloading the official whisper.cpp Windows CPU executable and multilingual `base` model. The official upstream release is v1.9.2; its Windows x64 release asset is `whisper-bin-x64.zip`. The executable archive SHA-256 matched `49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a`. The model downloaded from the ggml-org Hugging Face repository to `%LOCALAPPDATA%\YLW\voice\ggml-base.bin`, size 147,951,465 bytes (147.37 MiB); SHA-256 is `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`. The CPU executable loaded the model and processed a disposable generated silent WAV in about 1.9 seconds, but hallucinated `you` for silence. `PushToTalkRecorder` now rejects recordings below local RMS/peak thresholds before transcription; typecheck and the voice availability/security regression pass after this change. This is not live microphone or speech-language acceptance. The project's existing voice settings offer manual executable/model selection; microphone enumeration, input-level UI, model download progress/cancellation, and a speech recognition test workflow remain missing.

### Windows startup selection — 2026-12-20

The user requested that only the larger current development companion return after laptop restart and that the packaged copy stop returning. The packaged app's persisted `startWithWindows` preference was true; it is now false, and its process tree was stopped. The development preference is true. A user Startup shortcut (`YLW Development.lnk`) runs `scripts/start-dev.vbs`, which launches `npm.cmd run dev` hidden from the project root. The development settings handler registers this launcher with Windows when the Start with Windows option changes. The development avatar's saved size was 0.7; it is now 1.15 and the options panel has an Avatar size slider (70%–135%). TypeScript and production build passed after this UI change. The development renderer again reached scene ready with all 25 animations. The packaged copy is no longer running; the development Electron window remains running. Ctrl+Shift+Y is the current source build's show/hide shortcut. The old small build's reported Ctrl+Shift+P behavior no longer has a packaged process to respond to.
