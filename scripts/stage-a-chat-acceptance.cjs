const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { ScreenPerceptionService } = require('../dist-electron/tasks/screen-perception.js');

const root = path.join(__dirname, '..');
const inputFile = process.argv[2];
const requestedStart = process.argv[3] === undefined ? 1 : Number(process.argv[3]);
if (!inputFile) throw new Error('Pass a JSON file containing the live chat requests.');
const requests = JSON.parse(fs.readFileSync(inputFile, 'utf8').replace(/^\uFEFF/, ''));
const requestedEnd = process.argv[4] === undefined ? requests.length : Number(process.argv[4]);
assert.ok(Array.isArray(requests) && requests.length === 20 && requests.every((item) => typeof item === 'string' && item.trim()), 'The acceptance input must contain exactly 20 non-empty request strings.');
assert.ok(Number.isSafeInteger(requestedStart) && requestedStart >= 1 && requestedStart <= requests.length, 'The optional start number must reference one of the 20 acceptance requests.');
assert.ok(Number.isSafeInteger(requestedEnd) && requestedEnd >= requestedStart && requestedEnd <= requests.length, 'The optional end number must be at or after the start number and within the 20 requests.');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const field = (item, lower, upper = lower[0].toUpperCase() + lower.slice(1)) => item?.[lower] ?? item?.[upper];
let sequence = 0;

app.whenReady().then(async () => {
  app.setPath('userData', path.join(app.getPath('appData'), 'Stage-A-ChatDriver'));
  const automation = new UiAutomationService(path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  const perception = new ScreenPerceptionService();
  const send = (request) => automation.request({ id: `stage-a-${Date.now()}-${++sequence}`, ...request });
  const clickObservedControl = async (handle, control, target, verification) => {
    const request = { operation: 'click', handle, target, verification };
    const clicked = await send(request);
    if (clicked.Ok) return clicked;
    const bounds = field(control, 'bounds', 'Bounds');
    if (!bounds) return clicked;
    const x = Math.round(Number(bounds.X ?? bounds.x) + Number(bounds.Width ?? bounds.width) / 2);
    const y = Math.round(Number(bounds.Y ?? bounds.y) + Number(bounds.Height ?? bounds.height) / 2);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return clicked;
    const script = `
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class StageAObservedChatClick { [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll", SetLastError=true)] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo); [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value); }'
      [StageAObservedChatClick]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
      if (-not [StageAObservedChatClick]::SetCursorPos(${x}, ${y})) { throw 'Windows rejected the current UIA control bounds.' }
      Start-Sleep -Milliseconds 120
      [StageAObservedChatClick]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 60
      [StageAObservedChatClick]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    `;
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 5_000, stdio: 'pipe' });
      await pause(150);
      return { Ok: true, Message: `The freshly observed YLW control was physically clicked at its current UIA bounds after programmatic window focus was rejected: ${clicked.Message}` };
    } catch (error) {
      return { Ok: false, Message: error instanceof Error ? error.message : 'The current UIA target could not be physically clicked.' };
    }
  };
  const snapshotWindows = async () => {
    const response = await send({ operation: 'windows', maxElements: 200 });
    if (!response.Ok || !Array.isArray(response.Data)) return { available: false, message: response.Message || 'Windows UI Automation could not enumerate windows.' };
    const windows = response.Data.filter((item) => Number.isSafeInteger(field(item, 'handle')) && field(item, 'handle') > 0)
      .map((item) => ({ process: String(field(item, 'process') ?? ''), title: String(field(item, 'title') ?? ''), foreground: field(item, 'foreground') === true, bounds: field(item, 'bounds') }))
      .filter((item) => item.process && item.bounds && Number(item.bounds.Width ?? item.bounds.width) > 0 && Number(item.bounds.Height ?? item.bounds.height) > 0);
    return { available: true, windows };
  };
  const findSurface = async () => {
    const listed = await send({ operation: 'windows', maxElements: 200 });
    assert.ok(listed.Ok && Array.isArray(listed.Data), listed.Message || 'Windows could not be enumerated.');
    const windows = listed.Data.filter((item) => Number.isSafeInteger(field(item, 'handle')) && field(item, 'handle') > 0 && /electron(?:\.exe)?$/i.test(String(field(item, 'process') ?? '')));
    const ordered = [...windows].sort((a, b) => Number(field(b, 'foreground') === true) - Number(field(a, 'foreground') === true));
    let chatButton;
    const diagnostics = [];
    for (const window of ordered) {
      const handle = field(window, 'handle');
      const observed = await send({ operation: 'controls', handle, maxElements: 200 });
      if (!observed.Ok || !Array.isArray(observed.Data)) continue;
      const controls = observed.Data.filter((item) => item && typeof item === 'object');
      diagnostics.push({ process: field(window, 'process'), title: field(window, 'title'), controls: controls.slice(0, 30).map((item) => ({ name: field(item, 'name', 'Name'), type: field(item, 'controlType', 'ControlType'), bounds: field(item, 'bounds', 'Bounds') })) });
      const composer = controls.find((item) => /message for\s+/i.test(String(field(item, 'name', 'Name') ?? '')) && /edit/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
      const submit = controls.find((item) => /^send$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
      if (composer && submit) return { handle, composer, submit };
      chatButton ??= controls.find((item) => /^chat$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button|tabitem|menuitem/i.test(String(field(item, 'controlType', 'ControlType') ?? '')) ? { handle, control: item } : undefined);
    }
    if (chatButton) {
      const controlType = String(field(chatButton.control, 'controlType', 'ControlType') ?? '').split('.').at(-1)?.toLowerCase();
      let composerVisible = false;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        if (attempt > 0) {
          await pause(125);
          const latest = await send({ operation: 'controls', handle: chatButton.handle, maxElements: 200 });
          const currentControls = latest.Ok && Array.isArray(latest.Data) ? latest.Data.filter((item) => item && typeof item === 'object') : [];
          if (currentControls.some((item) => /message for\s+/i.test(String(field(item, 'name', 'Name') ?? '')) && /edit/i.test(String(field(item, 'controlType', 'ControlType') ?? '')))) { composerVisible = true; break; }
          const currentButton = currentControls.find((item) => /^chat$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button|tabitem|menuitem/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
          if (!currentButton) continue;
          const currentType = String(field(currentButton, 'controlType', 'ControlType') ?? '').split('.').at(-1)?.toLowerCase();
          await clickObservedControl(chatButton.handle, currentButton, { name: String(field(currentButton, 'name', 'Name')), ...(currentType && ['button', 'tabitem', 'menuitem'].includes(currentType) ? { controlType: currentType } : {}) }, { target: { name: 'Message for YLW', controlType: 'edit' }, name: 'Message for YLW' });
        } else {
          await clickObservedControl(chatButton.handle, chatButton.control, { name: String(field(chatButton.control, 'name', 'Name')), ...(controlType && ['button', 'tabitem', 'menuitem'].includes(controlType) ? { controlType } : {}) }, { target: { name: 'Message for YLW', controlType: 'edit' }, name: 'Message for YLW' });
        }
        if ((await readLabels(chatButton.handle)).includes('Message for YLW')) { composerVisible = true; break; }
      }
      if (!composerVisible) throw new Error('The Chat control click did not expose its composer after bounded fresh-control retries.');
      await pause(150);
      return findSurface();
    }
    const screen = await perception.inspectForReasoning(new AbortController().signal, true).catch((error) => ({ text: error instanceof Error ? error.message : 'Screen capture failed.', imageBase64: '' }));
    if (screen.imageBase64) fs.writeFileSync(path.join(app.getPath('temp'), 'stage-a-ui-surface.png'), Buffer.from(screen.imageBase64, 'base64'));
    throw new Error(`No accessible chat composer and Send control were found: ${JSON.stringify({ diagnostics, screenText: screen.text }).slice(0, 10_000)}`);
  };
  const waitForReadySurface = async () => {
    let failure = 'The chat Send control did not become ready.';
    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        const surface = await findSurface();
        const observed = await send({ operation: 'controls', handle: surface.handle, maxElements: 200 });
        const controls = observed.Ok && Array.isArray(observed.Data) ? observed.Data : [];
        const ready = controls.some((item) => /^send$/i.test(String(field(item, 'name', 'Name') ?? ''))
          && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? ''))
          && field(item, 'enabled') === true);
        const busy = controls.some((item) => /^stop$/i.test(String(field(item, 'name', 'Name') ?? ''))
          && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
        const draft = await send({ operation: 'read-value', handle: surface.handle, target: { name: String(field(surface.composer, 'name', 'Name')), controlType: 'edit' } });
        const draftValue = field(draft.Data, 'value', 'Value');
        if (ready || (!busy && draft.Ok && draftValue === '')) return surface;
        failure = 'YLW is still finishing its previous chat response; the next request was not submitted.';
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      await pause(250);
    }
    throw new Error(failure);
  };
  const readLabels = async (handle) => {
    const response = await send({ operation: 'controls', handle, maxElements: 200 });
    if (!response.Ok || !Array.isArray(response.Data)) return '';
    return response.Data.filter((item) => item && typeof item === 'object').map((item) => String(field(item, 'name', 'Name') ?? '')).filter(Boolean).join('\n');
  };
  const countOccurrences = (text, value) => {
    if (!value) return 0;
    let count = 0;
    let cursor = 0;
    while ((cursor = text.indexOf(value, cursor)) >= 0) { count += 1; cursor += value.length; }
    return count;
  };
  const nthOccurrence = (text, value, occurrence) => {
    let cursor = -1;
    for (let index = 0; index < occurrence; index += 1) {
      cursor = text.indexOf(value, cursor + 1);
      if (cursor < 0) return -1;
    }
    return cursor;
  };

  const results = [];
  try {
    for (let index = requestedStart - 1; index < requestedEnd; index += 1) {
      const request = requests[index].trim();
      const surface = await waitForReadySurface();
      let foreground = await send({ operation: 'foreground', handle: surface.handle });
      if (!foreground.Ok || Number(field(foreground.Data, 'handle')) !== surface.handle) {
        const composerTarget = { name: String(field(surface.composer, 'name', 'Name')), controlType: 'edit' };
        const clicked = await clickObservedControl(surface.handle, surface.composer, composerTarget, { target: composerTarget, name: composerTarget.name });
        assert.ok(clicked.Ok, clicked.Message || 'The visible YLW composer could not be physically clicked to receive keyboard focus.');
        foreground = await send({ operation: 'foreground', handle: surface.handle });
      }
      assert.ok(foreground.Ok && Number(field(foreground.Data, 'handle')) === surface.handle, 'The visible YLW composer click did not make its window foreground before keyboard entry.');
      const desktopBefore = await snapshotWindows();
      const target = { name: String(field(surface.composer, 'name', 'Name')), controlType: 'edit' };
      const draft = await send({ operation: 'read-value', handle: surface.handle, target });
      const draftValue = field(draft.Data, 'value', 'Value');
      const existingDraft = draft.Ok && typeof draftValue === 'string' ? draftValue.trim() : '';
      if (existingDraft && existingDraft !== request) throw new Error(`The live chat composer contains an unrelated unsent draft before request ${index + 1}; it was left untouched.`);
      if (existingDraft !== request) {
        const focused = await clickObservedControl(surface.handle, surface.composer, target, { target, name: target.name });
        assert.ok(focused.Ok, focused.Message || 'The chat composer could not be focused.');
        const entered = await send({ operation: 'type-text', handle: surface.handle, target, text: request, verification: { target, value: request } });
        if (!entered.Ok) {
          // Chromium sometimes reports the focused composer host as a Pane,
          // so the native keyboard path correctly rejects the mismatched UIA
          // focus even after the visible edit was clicked. Use the edit's
          // existing ValuePattern as an accessibility entry fallback, then
          // poll its independently read value before allowing Send.
          const set = await send({ operation: 'set-value', handle: surface.handle, target, text: request });
          let observedText;
          for (let attempt = 0; attempt < 12; attempt += 1) {
            const observedDraft = await send({ operation: 'read-value', handle: surface.handle, target });
            observedText = field(observedDraft.Data, 'value', 'Value');
            if (observedDraft.Ok && observedText === request) break;
            await pause(100);
          }
          assert.ok(observedText === request, `${entered.Message || 'Keyboard entry failed.'} ${set.Message || ''} The exact request was not independently observed in the live composer; nothing was submitted.`);
        }
      }
      let readyToSend = false;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const current = await send({ operation: 'controls', handle: surface.handle, maxElements: 200 });
        const controls = current.Ok && Array.isArray(current.Data) ? current.Data : [];
        const sendControl = controls.find((item) => /^send$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
        if (sendControl && field(sendControl, 'enabled') === true) { readyToSend = true; break; }
        await pause(100);
      }
      if (!readyToSend) {
        const result = { number: index + 1, request, outcome: 'submit-not-observed', rootCause: 'The request text was present in the composer, but the live chat Send control never became enabled; no submission was attempted.', desktopBefore, desktopAfter: await snapshotWindows() };
        results.push(result);
        console.log(`STAGE_A_REQUEST ${JSON.stringify(result)}`);
        break;
      }
      let submittedLabels = await readLabels(surface.handle);
      const priorPromptCount = countOccurrences(submittedLabels, request);
      let submitted = { Ok: false, Message: 'The Send control was not observed.' };
      const current = await send({ operation: 'controls', handle: surface.handle, maxElements: 200 });
      const currentControls = current.Ok && Array.isArray(current.Data) ? current.Data.filter((item) => item && typeof item === 'object') : [];
      const currentSend = currentControls.find((item) => /^send$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')) && field(item, 'enabled') === true);
      if (currentSend) submitted = await clickObservedControl(surface.handle, currentSend, { name: String(field(currentSend, 'name', 'Name')), controlType: 'button' }, { target: { name: request, controlType: 'text' }, name: request });
      for (let attempt = 0; attempt < 30 && countOccurrences(submittedLabels, request) <= priorPromptCount; attempt += 1) {
        await pause(150);
        submittedLabels = await readLabels(surface.handle);
      }
      let submittedBubbleObserved = countOccurrences(submittedLabels, request) > priorPromptCount;
      if (!submittedBubbleObserved && submitted.Ok) {
        const latestDraft = await send({ operation: 'read-value', handle: surface.handle, target: { name: String(field(surface.composer, 'name', 'Name')), controlType: 'edit' } });
        const latestDraftValue = field(latestDraft.Data, 'value', 'Value');
        submittedBubbleObserved = latestDraft.Ok && latestDraftValue === ''
          && /The current task is finishing in its selected mode\./.test(submittedLabels);
      }
      if (!submittedBubbleObserved) {
        if (request.toLocaleLowerCase() === 'cancel') {
          const finalDraft = await send({ operation: 'read-value', handle: surface.handle, target: { name: String(field(surface.composer, 'name', 'Name')), controlType: 'edit' } });
          const finalControls = await send({ operation: 'controls', handle: surface.handle, maxElements: 200 });
          const sendButton = (finalControls.Data ?? []).find((item) => item && /^send$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
          if (finalDraft.Ok && field(finalDraft.Data, 'value', 'Value') === '' && sendButton && field(sendButton, 'enabled') === false) {
            const result = { number: index + 1, request, outcome: 'cancel-command-cleared', rootCause: '', response: 'YLW handled cancel directly and cleared the composer without adding a transcript bubble.' };
            results.push(result);
            console.log(`STAGE_A_REQUEST ${JSON.stringify(result)}`);
            continue;
          }
        }
        const result = { number: index + 1, request, outcome: 'submit-not-observed', rootCause: `The Send control was clicked once, but the visible YLW chat did not expose a new exact request bubble or busy state. ${submitted.Ok ? 'The input helper reported success, but the message postcondition was absent.' : submitted.Message}`, desktopBefore, desktopAfter: await snapshotWindows() };
        results.push(result);
        console.log(`STAGE_A_REQUEST ${JSON.stringify(result)}`);
        break;
      }

      const deadline = Date.now() + 300_000;
      let prior = '';
      let stablePolls = 0;
      let answer = '';
      let outcome = 'timeout';
      let rootCause = 'No stable assistant response was exposed by the real chat UI within 90 seconds.';
      let confirmationWindow;
      while (Date.now() < deadline) {
        await pause(650);
        const windows = await send({ operation: 'windows', maxElements: 200 });
        const candidates = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter((item) => Number.isSafeInteger(field(item, 'handle')) && field(item, 'handle') > 0) : [];
        for (const window of candidates) {
          const handle = field(window, 'handle');
          const observed = await send({ operation: 'controls', handle, maxElements: 200 });
          const controls = observed.Ok && Array.isArray(observed.Data) ? observed.Data.filter((item) => item && typeof item === 'object') : [];
          const allow = controls.find((item) => /^allow once$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
          if (allow) { confirmationWindow = { handle, controls }; break; }
        }
        if (confirmationWindow) {
          answer = 'A native per-action confirmation appeared before execution.';
          const cancel = confirmationWindow.controls.find((item) => /^cancel$/i.test(String(field(item, 'name', 'Name') ?? '')) && /button/i.test(String(field(item, 'controlType', 'ControlType') ?? '')));
          if (cancel) {
            const declined = await send({ operation: 'invoke', handle: confirmationWindow.handle, target: { name: String(field(cancel, 'name', 'Name')), controlType: 'button' } });
            if (declined.Ok) {
              await pause(900);
              const labels = await readLabels(surface.handle);
              const promptAt = nthOccurrence(labels, request, priorPromptCount + 1);
              const after = promptAt >= 0 ? labels.slice(promptAt + request.length) : '';
              outcome = 'cancelled-before-action';
              rootCause = 'The explicit confirmation was declined by the acceptance driver; the protected UI action was not executed.';
              answer = after || answer;
            } else {
              outcome = 'awaiting-confirmation';
              rootCause = declined.Message || 'The confirmation dialog could not be safely declined.';
            }
          } else {
            outcome = 'awaiting-confirmation';
            rootCause = 'The confirmation dialog exposed no accessible Cancel control; the protected action remains unapproved.';
          }
          break;
        }

        const labels = await readLabels(surface.handle);
        const promptAt = nthOccurrence(labels, request, priorPromptCount + 1);
        if (promptAt < 0) continue;
        if (/The current task is finishing in its selected mode\.|\bExecuting action(?:\.{0,3}|…)/i.test(labels)) {
          prior = '';
          stablePolls = 0;
          continue;
        }
        const current = labels.slice(promptAt + request.length).trim();
        const assistantText = current.split(/\nMessage for YLW\b/i)[0].trim();
        if (!assistantText || /^(?:Understanding request|Executing action|Updating the task|Resuming task)(?:\.{0,3}|…)?$/i.test(assistantText)) continue;
        const terminal = assistantText.match(/(?:Successfully completed|Partially completed|Failed|Cancelled)\./i);
        if (terminal) {
          answer = assistantText;
          outcome = terminal[0].replace(/\.$/, '').toLowerCase().replace(/\s+/g, '-');
          rootCause = outcome === 'failed' || outcome === 'partially-completed' ? assistantText.slice(0, 1_000) : '';
          break;
        }
        if (/error invoking remote method|temporarily unavailable|\bHTTP 5\d\d\b|provider timed out|could not connect to the provider/i.test(assistantText)) {
          answer = assistantText;
          outcome = 'provider-error';
          rootCause = assistantText.slice(0, 1_000);
          break;
        }
        if (assistantText === prior) stablePolls += 1; else { prior = assistantText; stablePolls = 0; }
        if (stablePolls >= 2) {
          const latest = await send({ operation: 'controls', handle: surface.handle, maxElements: 200 });
          const controls = latest.Ok && Array.isArray(latest.Data) ? latest.Data : [];
          const numberedChoiceButtons = controls.some((item) => (
            /button/i.test(String(field(item, 'controlType', 'ControlType') ?? ''))
            && /^\s*\d{1,2}\.\s+\S/.test(String(field(item, 'name', 'Name') ?? ''))
          ));
          const openingReply = assistantText.replace(/^(?:Understanding request|Executing action|Updating the task|Resuming task)(?:\.{0,3}|…)?\s*/i, '').trimStart();
          answer = current;
          outcome = /^(?:please clarify|please (?:describe|specify)|which (?:one|item|application|browser|profile|tab|file|folder|reminder)\b|choose (?:one|an? option)\b)/i.test(openingReply)
            || numberedChoiceButtons
            || /could not match the proposed actions|execution trace:\s*(?:planning|permission) waiting/i.test(current)
            ? 'awaiting-clarification-or-selection'
            : 'chat-response';
          rootCause = outcome === 'awaiting-clarification-or-selection' ? current.slice(0, 1_000) : '';
          break;
        }
      }
      const result = { number: index + 1, request, outcome, rootCause, response: answer.slice(0, 1_500), desktopBefore, desktopAfter: await snapshotWindows() };
      results.push(result);
      console.log(`STAGE_A_REQUEST ${JSON.stringify(result)}`);
      if (outcome === 'timeout') break;
      if (outcome === 'awaiting-clarification-or-selection') {
        const composerAgain = await waitForReadySurface();
        const cancel = 'cancel';
        const cancelTarget = { name: String(field(composerAgain.composer, 'name', 'Name')), controlType: 'edit' };
        await clickObservedControl(composerAgain.handle, composerAgain.composer, cancelTarget, { target: cancelTarget, name: cancelTarget.name });
        await send({ operation: 'type-text', handle: composerAgain.handle, target: cancelTarget, text: cancel, verification: { target: cancelTarget, value: cancel } });
        await send({ operation: 'invoke', handle: composerAgain.handle, target: { name: String(field(composerAgain.submit, 'name', 'Name')), controlType: 'button' } });
        await pause(800);
      }
    }
    console.log(`STAGE_A_SUMMARY ${JSON.stringify({ startNumber: requestedStart, endNumber: requestedEnd, submitted: results.length, outcomes: results.map(({ outcome }) => outcome) })}`);
  } finally {
    automation.dispose();
    await perception.dispose();
    app.quit();
  }
}).catch((error) => { console.error(error instanceof Error ? error.stack || error.message : String(error)); app.exit(1); });
