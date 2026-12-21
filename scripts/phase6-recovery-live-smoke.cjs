const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');

(async () => {
  const userData = process.argv[2];
  if (!userData || !path.isAbsolute(userData) || !path.basename(userData).startsWith('ylw-electron-smoke-')) throw new Error('A disposable test-only Electron user-data directory is required.');
  app.setPath('userData', userData);
  await app.whenReady();
  let window;
  const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  try {
    window = new BrowserWindow({ width: 680, height: 420, show: true, title: 'YLW Recovery Dialog Fixture', webPreferences: { contextIsolation: true, nodeIntegration: false } });
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body><main role="dialog" aria-label="Save As recovery dialog"><h1>Save As</h1><label>File name <input value="draft.txt"></label><button>Continue</button></main></body></html>'));
    window.show(); window.focus(); app.focus({ steal: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = await automation.request({ id: 'ylw-recovery-fixture-windows', operation: 'windows', maxElements: 100 });
    assert.equal(before.Ok, true, before.Message);
    const record = (before.Data ?? []).find((item) => item.title === 'YLW Recovery Dialog Fixture');
    assert.ok(record, 'The controlled recovery window was not visible to native UI Automation.');
    const focused = await automation.request({ id: 'ylw-recovery-fixture-focus', operation: 'focus', handle: record.handle });
    assert.equal(focused.Ok, true, focused.Message);

    const security = new SecurityEngine();
    const engine = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy(), automation), () => ({ applicationControlEnabled: true }), () => {});
    const task = engine.planProposal({ steps: [{ toolId: 'automation.focus-window', input: { handle: 2_147_483_647 } }] }, 'Focus the stale test window handle, then report the current screen.');
    assert.equal(task.status, 'queued', task.message);
    const result = await engine.execute(task.id);
    assert.equal(result.status, 'failed', result.message);
    assert.equal(result.state.recoveryObservations.at(-1)?.status, 'observed');
    assert.match(result.message, /YLW Recovery Dialog Fixture|Save As/);
    const state = result.state.currentComputerState;
    assert.equal(state.application, 'electron');
    assert.match(state.title, /YLW Recovery Dialog Fixture/);
    assert.ok(state.controls.some((item) => item.controlType === 'ControlType.TitleBar'));
    assert.ok(state.controls.some((item) => item.name === 'Close'));
    console.log(JSON.stringify({ result: 'passed', failedActionNotRetried: true, realNativeUiAutomation: true, activeWindowVerified: true, visibleControlsObserved: state.controlCount, recoveryDialogTitle: state.title }));
  } finally {
    automation.dispose();
    if (window && !window.isDestroyed()) window.destroy();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
