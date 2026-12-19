const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
const testApp = path.join(root, 'native', 'YlwUiAutomationTest', 'bin', 'Release', 'net8.0-windows', 'YlwUiAutomationTest.exe');
let sequence = 0;
const automation = {
  request(request) {
    return new Promise((resolve, reject) => {
      const child = execFile(helper, { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
        if (error) reject(error);
        else { try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(parseError); } }
      });
      child.stdin.end(JSON.stringify(request));
    });
  },
  cancel: () => false,
};
const call = (operation, handle) => automation.request({ id: `smoke-${++sequence}`, operation, ...(handle ? { handle } : {}) });

app.whenReady().then(async () => {
  const context = await call('user-context');
  assert.equal(context.Ok, true, context.Message);
  assert.equal(typeof context.Data.ForegroundProcess, 'string');
  assert.equal(typeof context.Data.IdleSeconds, 'number');
  assert.equal(Object.hasOwn(context.Data, 'WindowTitle'), false, 'Activity awareness must not read window titles.');
  const child = spawn(testApp, [], { windowsHide: false, stdio: 'ignore' });
  try {
    let window;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const listed = await new LocalSkills(new RestrictedFilesystemPolicy(), automation).execute('application.list-windows', {}, {}, new AbortController().signal);
      assert.equal(listed.verified, true);
      window = listed.data.windows.find((entry) => entry.process === 'YlwUiAutomationTest' && entry.title === 'YLW UI Automation Test');
      if (window) break;
    }
    assert.ok(window, 'Controlled test window was not discovered.');
    assert.equal((await call('focus', window.handle)).Ok, true);
    const closeResult = await call('close-window', window.handle);
    assert.equal(closeResult.Ok, true, closeResult.Message);
    const after = await call('windows');
    assert.equal(after.Data.some((entry) => entry.handle === window.handle), false);
    console.log('Phase 6 Electron window discovery, focus and close: passed');
  } finally { if (child.exitCode === null) child.kill(); }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
