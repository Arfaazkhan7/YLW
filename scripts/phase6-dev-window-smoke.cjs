const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

(async () => {
  await app.whenReady();
  try {
    const helper = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
    const response = await helper.request({ id: 'dev-window-check', operation: 'windows', maxElements: 200 });
    assert.equal(response.Ok, true, response.Message);
    const windows = Array.isArray(response.Data) ? response.Data : [];
    const ylwWindows = windows.filter((window) => typeof window.title === 'string' && /\bylw\b/i.test(window.title));
    assert.ok(ylwWindows.length > 0, 'No visible YLW development window was found.');
    console.log(JSON.stringify({ result: 'passed', ylwWindowCount: ylwWindows.length }));
  } finally { app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
