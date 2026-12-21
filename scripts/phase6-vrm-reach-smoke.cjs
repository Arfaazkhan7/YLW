const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

(async () => {
  await app.whenReady();
  app.setAccessibilitySupportEnabled(true);
  let window;
  try {
    window = new BrowserWindow({ width: 360, height: 485, frame: false, show: true, alwaysOnTop: true, webPreferences: { backgroundThrottling: false } });
    await window.loadURL('http://127.0.0.1:5173/scripts/phase6-vrm-reach.html');
    let result;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      result = await window.webContents.executeJavaScript(`(() => { const status = document.querySelector('#status'); return status ? { result: status.dataset.result, report: status.dataset.report, text: status.textContent } : null; })()`);
      if (result?.result) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(result?.result, 'reached', result?.text ?? 'The Observer rig reach smoke timed out.');
    const helperPath = path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
    const service = new UiAutomationService(helperPath);
    const handle = window.getNativeWindowHandle().readBigInt64LE(0).toString();
    let controlList = [];
    let button;
    const controlsDeadline = Date.now() + 5_000;
    while (Date.now() < controlsDeadline && !button) {
      const controls = await service.request({ id: `reach-controls-${Date.now()}`, operation: 'controls', handle: Number(handle), maxElements: 200 });
      assert.equal(controls.Ok, true, controls.Message);
      controlList = Array.isArray(controls.Data) ? controls.Data : [];
      button = controlList.find((item) => item.AutomationId === 'embodied-reach-target' || item.automationId === 'embodied-reach-target')
        ?? controlList.find((item) => item.Name === 'Touch test target' || item.name === 'Touch test target');
      if (!button) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(button, `UI Automation did not expose the reachable test button. Controls: ${JSON.stringify(controlList.slice(0, 20))}`);
    const selector = button.AutomationId || button.automationId
      ? { automationId: button.AutomationId || button.automationId, controlType: 'button' }
      : { name: 'Touch test target', controlType: 'button' };
    const activation = await service.request({
      id: 'reach-contact-activation', operation: 'activate', handle: Number(handle), target: selector,
    });
    const activated = await window.webContents.executeJavaScript(`(() => { const target = document.querySelector('#embodied-reach-target'); return target?.dataset.activated === 'true' && target.getAttribute('aria-label') === 'Action verified'; })()`);
    assert.equal(activation.Ok, true, `${activation.Message}; renderer activation=${activated}; selector=${JSON.stringify(selector)}; accessible target=${JSON.stringify(button)}; window bounds=${JSON.stringify(window.getBounds())}`);
    assert.equal(activated, true, 'The real UI Automation activation did not activate the control after fingertip contact.');
    assert.equal(window.isFocused(), true, 'The accessible action did not preserve focus in its target window.');
    result = { ...result, actionVerified: true, actionMessage: activation.Message };
    const image = await window.webContents.capturePage();
    const screenshotPath = path.join(os.tmpdir(), 'ylw-observer-reach-smoke.png');
    fs.writeFileSync(screenshotPath, image.toPNG());
    console.log(JSON.stringify({ result: result?.result ?? 'timeout', actionVerified: result?.actionVerified ?? false, actionMessage: result?.actionMessage, ...(result?.report ? JSON.parse(result.report) : {}), text: result?.text, screenshotPath }));
    assert.equal(result?.result, 'reached');
  } finally {
    if (window && !window.isDestroyed()) window.setAlwaysOnTop(false);
    if (window && !window.isDestroyed()) window.destroy();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
