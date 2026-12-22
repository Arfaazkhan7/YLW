const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

(async () => {
  await app.whenReady();
  const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  try {
    const listed = await automation.request({ id: 'live-task-windows', operation: 'windows', maxElements: 200 });
    if (!listed.Ok || !Array.isArray(listed.Data)) throw new Error(listed.Message || 'Windows UI Automation enumeration failed.');
    const context = await automation.request({ id: 'live-task-input-context', operation: 'user-context' });
    const contextData = context.Ok && context.Data && typeof context.Data === 'object' ? context.Data : undefined;
    const lastInputTick = contextData?.lastInputTick ?? contextData?.LastInputTick;
    if (!Number.isSafeInteger(lastInputTick) || lastInputTick < 0) throw new Error('Windows did not expose its local last-input tick.');
    const candidates = listed.Data.filter((window) => String(window.process ?? '').toLocaleLowerCase() === 'electron' && String(window.title ?? '').trim() === 'YLW');
    const result = [];
    for (const window of candidates) {
      const controls = await automation.request({ id: `live-task-controls-${window.handle}`, operation: 'controls', handle: window.handle, maxElements: 200 });
      const records = controls.Ok && Array.isArray(controls.Data) ? controls.Data.filter((control) => control && typeof control === 'object') : [];
      const labels = records.map((control) => String(control.name ?? control.Name ?? '')).join('\n').toLocaleLowerCase();
      const types = records.map((control) => String(control.controlType ?? control.ControlType ?? '')).join(' ').toLocaleLowerCase();
      result.push({ window: { bounds: window.bounds, foreground: window.foreground }, controlCount: records.length, chatComposerObserved: /message for ylw|tell ylw what you need/i.test(labels) || /edit/.test(types), settingsLabelObserved: /privacy & safety|ylw options/i.test(labels), controlsError: controls.Ok ? undefined : 'UI Automation controls could not be enumerated.' });
    }
    console.log(JSON.stringify({ result: candidates.length ? 'observed' : 'no-named-YLW-window', lastInputMonitorAvailable: true, windows: result }));
  } finally {
    automation.dispose();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
