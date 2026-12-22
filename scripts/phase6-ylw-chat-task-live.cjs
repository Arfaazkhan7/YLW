const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { ScreenPerceptionService } = require('../dist-electron/tasks/screen-perception.js');

const taskText = process.env.YLW_LIVE_CHAT_TASK || 'Inspect the current screen and assess whether the active interface is waiting for input or showing a result. Explain your visual reasoning briefly, and do not click any other control.';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  app.setPath('userData', path.join(app.getPath('appData'), 'YLW-Development'));
  const settings = new SettingsStore().get();
  assert.equal(settings.screenCaptureEnabled, true, 'Screen capture must be enabled in the running YLW dev settings.');
  assert.equal(settings.applicationControlEnabled, true, 'Application control must be enabled in the running YLW dev settings.');
  const automation = new UiAutomationService(path.join(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  const perception = new ScreenPerceptionService();
  let submittedText = taskText;
  try {
    const windows = await automation.request({ id: 'ylw-chat-live-windows', operation: 'windows', maxElements: 200 });
    assert.ok(windows.Ok && Array.isArray(windows.Data), 'YLW windows could not be enumerated.');
    const ylw = windows.Data.filter((window) => String(window.process ?? '').toLowerCase() === 'electron' && String(window.title ?? '') === 'YLW');
    const foreground = ylw.find((window) => window.foreground) ?? (ylw.length === 1 ? ylw[0] : undefined);
    assert.ok(foreground, 'The YLW development window is not available.');
    if (process.env.YLW_LIVE_CHAT_OBSERVE_ONLY !== '1' && foreground.foreground !== true) {
      const activated = await automation.request({ id: 'ylw-chat-live-window-activate', operation: 'window-state', handle: foreground.handle, target: { name: 'YLW', controlType: 'window' }, windowState: 'normal' });
      const focused = activated.Ok ? activated : await automation.request({ id: 'ylw-chat-live-window-focus', operation: 'focus', handle: foreground.handle });
      assert.ok(focused.Ok, focused.Message || 'The YLW development window could not be brought to the foreground.');
    }
    let controlsResponse = await automation.request({ id: 'ylw-chat-live-controls', operation: 'controls', handle: foreground.handle, maxElements: 200 });
    assert.ok(controlsResponse.Ok && Array.isArray(controlsResponse.Data), 'YLW chat controls could not be observed.');
    let controls = controlsResponse.Data.filter((control) => control && typeof control === 'object');
    if (process.env.YLW_LIVE_CHAT_OBSERVE_ONLY === '1') {
      const snapshot = await perception.inspect(new AbortController().signal);
      const labels = controls.map((control) => String(control.name ?? control.Name ?? '')).join('\n');
      const combined = `${labels}\n${snapshot.text}`;
      const normalized = combined.toLocaleLowerCase();
      const normalizedPrompt = taskText.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '');
      const normalizedScreen = normalized.replace(/[^a-z0-9]+/g, '');
      const completion = combined.match(/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./i)?.[0]?.replace(/\.$/, '').toLocaleLowerCase().replace(/\s+/g, '-');
      const trace = combined.match(/Visual trace:\s*([\s\S]{0,700})/i)?.[1] ?? '';
      const promptIndex = normalizedScreen.lastIndexOf(normalizedPrompt.slice(0, 42));
      const responseText = promptIndex >= 0 ? normalizedScreen.slice(promptIndex + 42) : '';
      const uiaPromptIndex = labels.lastIndexOf(taskText);
      const uiaResponse = uiaPromptIndex >= 0 ? labels.slice(uiaPromptIndex + taskText.length) : '';
      const failureKind = /permission|denied|blocked/.test(responseText) ? 'permission-or-policy' : /no visible|not found|unavailable|could not locate/.test(responseText) ? 'target-unavailable' : /focus|foreground/.test(responseText) ? 'focus-or-foreground' : /no progress|repeated action|infinite/.test(responseText) ? 'progress-guard' : /cancel/.test(responseText) ? 'cancelled' : completion === 'failed' ? 'unclassified-failure' : undefined;
      const observerFailureMention = /observer[^.]{0,100}(?:fail|cancel|not|couldn|unable|reach|sync)/.test(responseText);
      const controlFailureMention = /(?:control|target)[^.]{0,100}(?:fail|cancel|not|couldn|unable|reach|found)/.test(responseText);
      const timeoutMention = /timeout|timed out|time limit/.test(responseText);
      const foregroundWindow = windows.Data.find((window) => window.foreground === true || window.Foreground === true);
      const foregroundProcess = String(foregroundWindow?.process ?? foregroundWindow?.Process ?? '').toLocaleLowerCase();
      const foregroundTitle = String(foregroundWindow?.title ?? foregroundWindow?.Title ?? '').toLocaleLowerCase();
      const foregroundControls = foregroundWindow ? await automation.request({ id: 'ylw-chat-live-observed-foreground-controls', operation: 'controls', handle: foregroundWindow.handle, maxElements: 200 }) : undefined;
      const foregroundRecords = foregroundControls?.Ok && Array.isArray(foregroundControls.Data) ? foregroundControls.Data.filter((control) => control && typeof control === 'object') : [];
      const visibleEnabledEdits = foregroundRecords.filter((control) => /edit/i.test(String(control.controlType ?? control.ControlType ?? '')) && (control.visible ?? control.Visible) === true && (control.enabled ?? control.Enabled) === true).length;
      const foregroundControlTypes = [...new Set(foregroundRecords.map((control) => String(control.controlType ?? control.ControlType ?? '').split('.').pop()).filter(Boolean))].slice(0, 12);
      console.log(JSON.stringify({ result: 'observed', localOcrConfidence: Math.round(snapshot.confidence), chatControlObserved: controls.some((control) => /chat/i.test(String(control.name ?? control.Name ?? ''))), composerObserved: controls.some((control) => /message for ylw/i.test(String(control.name ?? control.Name ?? '')) && /edit/i.test(String(control.controlType ?? control.ControlType ?? ''))), sendObserved: controls.some((control) => /^send$/i.test(String(control.name ?? control.Name ?? '')) && /button/i.test(String(control.controlType ?? control.ControlType ?? ''))), approvalControlObserved: /approve|allow|confirm|continue/i.test(labels), plainTextEditorVisible: /notepad|text editor|wordpad/i.test(normalized), foregroundWindowObserved: Boolean(foregroundWindow), foregroundIsTextEditor: /notepad|wordpad|text editor/.test(`${foregroundProcess} ${foregroundTitle}`), foregroundIsYLW: foregroundProcess === 'electron' && foregroundTitle === 'ylw', foregroundControlTypes, visibleEnabledEditControls: visibleEnabledEdits, taskPromptVisible: promptIndex >= 0, uiaTaskPromptVisible: uiaPromptIndex >= 0, uiaCompletion: uiaResponse.match(/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./i)?.[0]?.replace(/\.$/, '').toLocaleLowerCase().replace(/\s+/g, '-'), uiaGroundedActionsVerified: uiaResponse.match(/(\d+\/\d+) selected actions verified/i)?.[1], uiaObserverNotUsed: /Observer synchronization\s+not used/i.test(uiaResponse), completion, failureKind, responseLength: responseText.length, responseMentionsObserver: responseText.includes('observer'), responseMentionsControl: /control|accessibility|automation/.test(responseText), observerFailureMention, controlFailureMention, timeoutMention, tracePresent: Boolean(trace), modelSeconds: combined.match(/local model\s+(\d+)\s+s/i)?.[1], captureSeconds: combined.match(/fresh capture\s+(\d+)\s+s/i)?.[1], actionHandlerSeconds: combined.match(/action handlers\s+(\d+)\s+s/i)?.[1], observerSyncMs: combined.match(/Observer synchronization\s+(\d+)\s+ms/i)?.[1], observerNotUsed: /Observer synchronization\s+not used/i.test(combined), groundedActionsVerified: combined.match(/(\d+\/\d+) selected actions verified/i)?.[1], clarificationLikely: /which app|please clarify|could you clarify/i.test(responseText) }));
      return;
    }
    let composer = controls.find((control) => /message for ylw/i.test(String(control.name ?? control.Name ?? '')) && /edit/i.test(String(control.controlType ?? control.ControlType ?? '')));
    let send = controls.find((control) => /^send$/i.test(String(control.name ?? control.Name ?? '')) && /button/i.test(String(control.controlType ?? control.ControlType ?? '')));
    if ((!composer || !send) && process.env.YLW_LIVE_CHAT_OBSERVE_ONLY !== '1') {
      const chat = controls.find((control) => /^chat$/i.test(String(control.name ?? control.Name ?? '')) && /button|tabitem|menuitem/i.test(String(control.controlType ?? control.ControlType ?? '')));
      if (chat) {
        const opened = await automation.request({ id: 'ylw-chat-live-open-chat', operation: 'invoke', handle: foreground.handle, target: { name: String(chat.name ?? chat.Name), controlType: String(chat.controlType ?? chat.ControlType).toLowerCase().replace(/^controltype\./, '') } });
        assert.ok(opened.Ok, opened.Message || 'The YLW Chat view could not be opened.');
        controlsResponse = await automation.request({ id: 'ylw-chat-live-controls-after-open', operation: 'controls', handle: foreground.handle, maxElements: 200 });
        assert.ok(controlsResponse.Ok && Array.isArray(controlsResponse.Data), 'YLW Chat controls could not be observed after opening Chat.');
        controls = controlsResponse.Data.filter((control) => control && typeof control === 'object');
        composer = controls.find((control) => /message for ylw/i.test(String(control.name ?? control.Name ?? '')) && /edit/i.test(String(control.controlType ?? control.ControlType ?? '')));
        send = controls.find((control) => /^send$/i.test(String(control.name ?? control.Name ?? '')) && /button/i.test(String(control.controlType ?? control.ControlType ?? '')));
      }
    }
    assert.ok(composer && send, 'Open the YLW Chat composer before running a live task.');

    const initialLabels = controls.map((control) => String(control.name ?? control.Name ?? '')).join('\n');
    if (initialLabels.includes(taskText)) {
      const existingDeadline = Date.now() + 150_000;
      let lastOcrAt = 0;
      while (Date.now() < existingDeadline) {
        const freshWindows = await automation.request({ id: `ylw-chat-existing-poll-${Date.now()}`, operation: 'windows', maxElements: 200 });
        const activeYlw = freshWindows.Ok && Array.isArray(freshWindows.Data) ? freshWindows.Data.find((window) => String(window.process ?? '').toLowerCase() === 'electron' && String(window.title ?? '') === 'YLW') : undefined;
        if (!activeYlw) { await sleep(750); continue; }
        const fresh = await automation.request({ id: `ylw-chat-existing-state-${Date.now()}`, operation: 'controls', handle: activeYlw.handle, maxElements: 200 });
        const labels = fresh.Ok && Array.isArray(fresh.Data) ? fresh.Data.filter((control) => control && typeof control === 'object').map((control) => String(control.name ?? control.Name ?? '')).join('\n') : '';
        const confirmationVisible = fresh.Ok && Array.isArray(fresh.Data) && fresh.Data.some((control) => control && typeof control === 'object' && /allow once/i.test(String(control.name ?? control.Name ?? '')) && /button/i.test(String(control.controlType ?? control.ControlType ?? '')));
        if (confirmationVisible) { console.log(JSON.stringify({ result: 'awaiting-user-confirmation', route: 'actual YLW native per-action security dialog', confirmationVisible: true })); return; }
        let promptAt = labels.lastIndexOf(taskText);
        let response = promptAt >= 0 ? labels.slice(promptAt + taskText.length) : '';
        if (!/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./i.test(response) && Date.now() - lastOcrAt >= 5_000) {
          lastOcrAt = Date.now();
          const snapshot = await perception.inspect(new AbortController().signal);
          promptAt = snapshot.text.lastIndexOf(taskText);
          if (promptAt >= 0) response = snapshot.text.slice(promptAt + taskText.length);
        }
        const completion = response.match(/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./g)?.at(-1);
        if (completion) {
          const trace = response.match(/Visual trace:\s*([\s\S]{0,700})/i)?.[1] ?? '';
          console.log(JSON.stringify({ result: 'passed', route: 'actual YLW chat composer and local task pipeline', status: completion.replace(/\.$/, '').toLowerCase().replace(/\s+/g, '-'), existingTaskObserved: true, visualTraceReported: /Visual trace:/i.test(response), modelSeconds: trace.match(/local model\s+(\d+)\s+s/i)?.[1], captureSeconds: trace.match(/fresh capture\s+(\d+)\s+s/i)?.[1], actionHandlerSeconds: trace.match(/action handlers\s+(\d+)\s+s/i)?.[1], observerReported: /Observer synchronization\s+(?:\d+\s+ms|not used)/i.test(trace), groundedActionOutcomeReported: /\d+\/\d+ selected actions verified/i.test(trace) }));
          return;
        }
        await sleep(750);
      }
      throw new Error('The previously submitted live YLW task did not expose a completion result within 150 seconds.');
    }

    const startedAt = Date.now();
    const composerTarget = { name: String(composer.name ?? composer.Name), controlType: 'edit' };
    const currentDraft = await automation.request({ id: 'ylw-chat-live-read-draft', operation: 'read-value', handle: foreground.handle, target: composerTarget });
    const draftText = currentDraft.Ok && typeof currentDraft.Data?.value === 'string' ? currentDraft.Data.value : '';
    const hasUnsentDraft = draftText.trim().length > 0 && draftText.trim() !== composerTarget.name;
    const isPriorValidationDraft = hasUnsentDraft && draftText.includes('Inspect the current screen') && draftText.includes('do not click any other control');
    assert.ok(!hasUnsentDraft || draftText === taskText || isPriorValidationDraft, 'The YLW composer contains a different unsent draft; leaving it untouched.');
    if (isPriorValidationDraft) submittedText = draftText;
    let taskAlreadyVisible = draftText === taskText || isPriorValidationDraft;
    if (!currentDraft.Ok) {
      const existing = await perception.inspect(new AbortController().signal);
      const normalize = (value) => value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '');
      taskAlreadyVisible = existing.confidence >= 25 && normalize(existing.text).includes(normalize(taskText));
    }
    if (!taskAlreadyVisible) {
      const focused = await automation.request({ id: 'ylw-chat-live-focus', operation: 'click', handle: foreground.handle, target: composerTarget, verification: { target: composerTarget, name: composerTarget.name } });
      assert.ok(focused.Ok, focused.Message || 'The YLW composer could not be focused.');
      const entered = await automation.request({ id: 'ylw-chat-live-enter', operation: 'type-text', handle: foreground.handle, target: composerTarget, text: taskText, verification: { target: composerTarget, value: taskText } });
      if (!entered.Ok) {
        const observed = await perception.inspect(new AbortController().signal);
        const normalize = (value) => value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '');
        assert.ok(observed.confidence >= 25 && normalize(observed.text).includes(normalize(taskText)), 'The YLW composer text was not verified by its accessible value or fresh local OCR.');
      }
    }
    const sent = await automation.request({ id: 'ylw-chat-live-send', operation: 'invoke', handle: foreground.handle, target: { name: String(send.name ?? send.Name), controlType: 'button' } });
    assert.ok(sent.Ok, sent.Message || 'The YLW Send control could not be invoked.');

    const deadline = Date.now() + 150_000;
    let summary;
    let lastOcrAt = 0;
    while (Date.now() < deadline) {
      await sleep(750);
      const freshWindows = await automation.request({ id: `ylw-chat-live-poll-${Date.now()}`, operation: 'windows', maxElements: 200 });
      const activeYlw = freshWindows.Ok && Array.isArray(freshWindows.Data) ? freshWindows.Data.find((window) => String(window.process ?? '').toLowerCase() === 'electron' && String(window.title ?? '') === 'YLW') : undefined;
      if (!activeYlw) continue;
      const fresh = await automation.request({ id: `ylw-chat-live-state-${Date.now()}`, operation: 'controls', handle: activeYlw.handle, maxElements: 200 });
      if (!fresh.Ok || !Array.isArray(fresh.Data)) continue;
      const confirmationVisible = fresh.Data.some((control) => control && typeof control === 'object' && /allow once/i.test(String(control.name ?? control.Name ?? '')) && /button/i.test(String(control.controlType ?? control.ControlType ?? '')));
      if (confirmationVisible) { console.log(JSON.stringify({ result: 'awaiting-user-confirmation', route: 'actual YLW native per-action security dialog', confirmationVisible: true })); return; }
      const labels = fresh.Data.filter((control) => control && typeof control === 'object').map((control) => String(control.name ?? control.Name ?? '')).join('\n');
      const latest = labels.slice(-12_000);
      let promptAt = latest.lastIndexOf(submittedText);
      let response = promptAt >= 0 ? latest.slice(promptAt + submittedText.length) : '';
      if (!/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./i.test(response) && Date.now() - lastOcrAt >= 5_000) {
        lastOcrAt = Date.now();
        const snapshot = await perception.inspect(new AbortController().signal);
        promptAt = snapshot.text.lastIndexOf(submittedText);
        if (promptAt >= 0) response = snapshot.text.slice(promptAt + submittedText.length);
      }
      if (promptAt < 0) continue;
      const completion = response.match(/Successfully completed\.|Partially completed\.|Failed\.|Cancelled\./g)?.at(-1);
      if (!completion) continue;
      const traceMatch = response.match(/Visual trace:\s*([\s\S]{0,700})/i);
      const trace = traceMatch?.[1] ?? '';
      summary = {
        status: completion.replace(/\.$/, '').toLowerCase().replace(/\s+/g, '-'),
        elapsedMs: Date.now() - startedAt,
        visualTraceReported: Boolean(traceMatch),
        modelSeconds: trace.match(/local model\s+(\d+)\s+s/i)?.[1],
        captureSeconds: trace.match(/fresh capture\s+(\d+)\s+s/i)?.[1],
        actionHandlerSeconds: trace.match(/action handlers\s+(\d+)\s+s/i)?.[1],
        observerSyncMs: trace.match(/Observer synchronization\s+(\d+)\s+ms/i)?.[1],
        observerNotUsed: /Observer synchronization\s+not used/i.test(trace),
        groundedActionsVerified: trace.match(/(\d+\/\d+) selected actions verified/i)?.[1],
        observerReported: /Observer synchronization\s+(?:\d+\s+ms|not used)/i.test(trace),
        groundedActionOutcomeReported: /\d+\/\d+ selected actions verified/i.test(trace),
      };
      break;
    }
    assert.ok(summary, 'YLW did not expose a completed task result in the chat within 150 seconds.');
    console.log(JSON.stringify({ result: 'passed', route: 'actual YLW chat composer and local task pipeline', ...summary }));
  } finally {
    automation.dispose();
    await perception.dispose();
    app.quit();
  }
}).catch((error) => { console.error(error instanceof Error ? error.message : 'YLW live task validation failed.'); app.exit(1); });
