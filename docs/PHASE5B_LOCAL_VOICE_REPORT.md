# Phase 5B Local Voice Report

## Checkpoint

Created before Phase 5B: `4b69efc` (`feat: add phase 4 spatial and phase 5 voice foundations`).

## Implemented

- Optional, local-only `whisper.cpp` adapter. YLW runs only a user-selected local `.exe` and local `.bin`/`.gguf` model. There is no cloud recognition fallback.
- Availability detection, executable/model file selection, model-size guidance, transcription timeout/cancellation, and meaningful unavailable errors.
- Explicit microphone gate through the existing Privacy & Safety control, visible `Listening locally` status, microphone button, configurable global push-to-talk shortcut, recognition preview, and cancellation.
- One-shot microphone capture converts PCM to temporary WAV in memory. The main process writes it only to an isolated temp directory for whisper.cpp and removes the entire directory after transcription, success or failure. Raw audio is not retained.
- Recognized text is inserted into the existing chat composer. It therefore passes through the same local intent/security routing as typed commands before any conversational AI route.
- Existing local TTS interrupts before recording, preventing YLW from transcribing its own current speech.

## Resource and language notes

- Whisper model files are not bundled or downloaded. A tiny/base model is typically roughly 75–150 MB; multilingual models capable of Tamil or Tamil-English may require more RAM/storage and must be selected by the user.
- Language is requested as whisper.cpp `auto`; actual Tamil/mixed-language quality depends on the selected multilingual model. No Tamil support was claimed or tested because no model is configured on this device.
- Local TTS continues to use installed Windows/Chromium voices. Tamil output is available only if a compatible installed voice appears in the selector.

## Remaining limitations

- This environment has no configured whisper.cpp executable/model or microphone-hardware test result, so end-to-end transcription is not claimed as tested.
- Browser/cloud speech recognition is deliberately not used.
- Structured encrypted-memory dashboard/edit/export, wake-word processing, lip-sync blendshape driving, watch-together, and active-screen context remain future work. Observer's existing body animation and limited facial capabilities are preserved.

## Validation

- TypeScript checks, production build, existing Phase 2/3 regression tests, and the local recognizer availability/security test are run during final validation.
