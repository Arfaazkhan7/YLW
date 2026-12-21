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
      result.push({ window: { handle: window.handle, title: window.title, process: window.process, bounds: window.bounds, foreground: window.foreground }, controls: controls.Ok && Array.isArray(controls.Data) ? controls.Data.map((control) => ({ name: control.name ?? control.Name, automationId: control.automationId ?? control.AutomationId, controlType: control.controlType ?? control.ControlType, bounds: control.bounds ?? control.Bounds, visible: control.visible ?? control.Visible, enabled: control.enabled ?? control.Enabled, scrollable: control.scrollable ?? control.Scrollable, invokable: control.invokable ?? control.Invokable })) : [], controlsError: controls.Ok ? undefined : controls.Message });
    }
    console.log(JSON.stringify({ result: candidates.length ? 'observed' : 'no-named-YLW-window', lastInputMonitorAvailable: true, windows: result }));
  } finally {
    automation.dispose();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
