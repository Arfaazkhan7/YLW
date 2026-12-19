# YLW Cloud Intelligence + Local Execution Architecture

## Current architecture

YLW is an Electron application with a React renderer, a privileged Electron main process, and a Three.js/VRM renderer. Observer, VRMA playback, cursor following, transparent rendering, tray controls, and chat presentation remain separate from the AI provider boundary.

The renderer can request chat, cancellation, provider tests, settings changes, and memory controls through the narrow preload bridge. The main process owns all provider requests and all encrypted Gemini key access. Renderer code never receives provider secrets.

## Cloud intelligence boundary (implemented in this phase)

- Primary provider: Vireonix `POST https://vireonix.ai/v1/chat/completions`, model `auto`, SSE streaming, no account or API key.
- Backup provider: Gemini only when the user has explicitly enabled backup *and* configured an encrypted key.
- Vireonix retries network, `429`, and `5xx` failures at most twice after the initial attempt, with exponential backoff. Requests time out after 30 seconds and can be cancelled.
- Responses are constrained to text plus locally derived emotion, intent, existing-animation suggestion, and a non-executable task description.
- No cloud reply can invoke a shell, script, desktop operation, browser operation, file operation, or arbitrary code.

`OutboundPrivacyGuard` is the sole cloud-request construction point. It sends only the system prompt, the current user message, and approved, non-sensitive short-term conversation context. It blocks messages that look like credentials, API keys, tokens, cookies, private keys, common local paths, payment/identity numbers, screenshots/OCR references, clipboard data, browser data, or explicit file contents. It never accesses the filesystem, clipboard, screenshots, OCR, browser state, or desktop task results. Optional long-term memory is stored locally and is never sent to either cloud provider.

Vireonix’s published privacy policy says submitted chat traces may be stored and used to improve models. YLW discloses this in settings and does not send sensitive local data.

## Phase boundaries

### Phase 1 / current scope

Cloud conversation, context, local memory, personality, streaming, cancellation, safe intent recognition, and non-executable task identification.

### Future Local Task Engine (not implemented)

Any local task must require explicit user confirmation, a scoped allow-list, visible audit data, and a separate local execution service. Cloud AI will only be allowed to propose structured requests; it will never receive private task output by default.

### Out of scope

No desktop automation, browser automation, shell execution, clipboard collection, file inspection, screenshot/OCR collection, model downloads, model training, or bundled local LLMs.
