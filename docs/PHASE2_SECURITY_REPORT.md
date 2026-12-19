# Phase 2: Local Intent Router and Security Engine

## Implemented boundary

Phase 2 adds a deterministic main-process local intent router for English, Tamil, and Tanglish. It recognizes conversational, informational, reasoning, joke, file, application, browser, system, reminder, ambiguous, and unsupported requests. It extracts conservative action/application/file/folder/website/query entities, splits simple multi-step requests, and retains only local task context for follow-up references.

Task-like and ambiguous requests are never forwarded to Vireonix or Gemini. The chat IPC returns a local, non-executing response instead. Cloud model output is not used to choose or invoke tools.

## Security policy

- `SecurityEngine` is deny-by-default and applies risk, permission, and confirmation decisions.
- `SafeToolRegistry` is typed and schema-validated. Only registered mock tools exist in this phase; no renderer or model can call arbitrary OS APIs.
- Destructive and sensitive actions require confirmation and still have no executor. Unregistered tools and shell-like requests are denied.
- `RestrictedFilesystemPolicy` canonicalizes paths, rejects protected Windows locations, requires approved roots, detects symlink/junction escape through canonical paths, and blocks deletion in Phase 2.
- The privacy dashboard defaults all local capabilities to off, controls approved folders, shows redacted activity only, and provides an emergency stop.
- Trusted main-window sender validation is applied to settings, AI, local policy, privacy picker, and avatar-import IPC routes. Popup and navigation restrictions were added to the companion window.

## Tests run

`npm run test:phase2-security` passed after compiling the main process. It covers:

- English (`open calculator`), Tamil (`கோப்பை தேடு`), and Tanglish (`file thedu apram open chrome`) intent routing.
- Cloud suppression for local delete requests, unknown desktop-control requests, and injection-like shell instructions.
- Invalid IPC sender rejection.
- Unregistered tool denial, deletion confirmation, and emergency-stop blocking.
- Path traversal, directory-junction escape, and deletion blocking.
- Outbound privacy guard blocking a credential-shaped message while allowing benign text.

## Deliberate limitations

There is no desktop, browser, filesystem, screen, microphone, shell, or reminder executor in Phase 2. Tools only return mock validation results. Phase 3 must add separately reviewed, confirmation-driven executors before any local action can occur.
