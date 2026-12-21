const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

(async () => {
  await app.whenReady();
  const helperPath = path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
  const automation = new UiAutomationService(helperPath);
  try {
    const windows = await automation.request({ id: 'taskbar-window-discovery', operation: 'windows', maxElements: 200 });
    assert.equal(windows.Ok, true, windows.Message);
    const taskbar = (Array.isArray(windows.Data) ? windows.Data : []).find((item) =>
      item.className === 'Shell_TrayWnd' || item.className === 'Shell_SecondaryTrayWnd');
    assert.ok(taskbar, `Windows taskbar was not returned by UIA discovery. Windows: ${JSON.stringify(windows.Data)}`);

    const controls = await automation.request({ id: 'taskbar-control-discovery', operation: 'controls', handle: taskbar.handle, maxElements: 200 });
    assert.equal(controls.Ok, true, controls.Message);
    const items = Array.isArray(controls.Data) ? controls.Data : [];
    const get = (lower, upper) => items.map((item) => ({
      name: item[lower] ?? item[upper],
      automationId: item.automationId ?? item.AutomationId,
      controlType: item.controlType ?? item.ControlType,
      bounds: item.bounds ?? item.Bounds,
      scrollable: item.scrollable ?? item.Scrollable,
      invokable: item.invokable ?? item.Invokable,
      enabled: item.enabled ?? item.Enabled,
      visible: item.visible ?? item.Visible,
    }));
    const start = get('name', 'Name').find((item) => item.automationId === 'StartButton' && item.controlType === 'ControlType.Button');
    assert.ok(start && start.visible && start.enabled && start.bounds, `A visible, enabled Start control with live bounds was not found. Controls: ${JSON.stringify(items)}`);
    assert.equal(typeof start.scrollable, 'boolean', 'Discovered controls must expose actual ScrollPattern availability.');
    assert.equal(typeof start.invokable, 'boolean', 'Discovered controls must expose actual InvokePattern availability.');
    const search = get('name', 'Name').find((item) => item.automationId === 'SearchButton' && item.controlType === 'ControlType.Button');
    console.log(JSON.stringify({ result: 'passed', taskbarClass: taskbar.className, start, search: search ?? null, controlsObserved: items.length, interactionPerformed: false }));
  } finally {
    automation.dispose();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
