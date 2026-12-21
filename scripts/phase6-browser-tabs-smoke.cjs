const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

const root = path.resolve(__dirname, '..');
const helper = process.env.YLW_NATIVE_HELPER_TEST || path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
const browserId = process.env.YLW_BROWSER_SMOKE === 'edge' ? 'edge' : 'chrome';
const executable = browserId === 'edge' ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const processName = browserId === 'edge' ? 'msedge' : 'chrome';
let sequence = 0;
const automation = new UiAutomationService(helper);

app.whenReady().then(async () => {
  let destinationRequests = 0;
  const server = http.createServer((request, response) => {
    if (request.url?.startsWith('/destination')) destinationRequests += 1;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const title = request.url?.startsWith('/destination') ? 'YLW Browser Smoke Destination' : 'YLW Browser Smoke Start';
    response.end(`<!doctype html><title>${title}</title><p>Local navigation test</p>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const destinationUrl = `${origin}/destination`;
  const profile = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-browser-tabs-')));
  if (!profile.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe browser test profile path.');
  const browser = spawn(executable, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--new-window', `${origin}/start`], { windowsHide: false, stdio: 'ignore' });
  try {
    let window;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const result = await automation.request({ id: `browser-${++sequence}`, operation: 'windows', maxElements: 200 });
      window = result.Data?.find((entry) => entry.process === processName && entry.title.includes('YLW Browser Smoke Start'));
      if (window) break;
    }
    assert.ok(window, `The isolated ${browserId} window did not show the local destination page. Visible browser windows: ${JSON.stringify((await automation.request({ id: `browser-${++sequence}`, operation: 'windows', maxElements: 200 })).Data?.filter((entry) => entry.process === processName).map((entry) => ({ title: entry.title, pid: entry.processId })))}`);
    const address = await automation.request({ id: `browser-${++sequence}`, operation: 'read-value', handle: window.handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } });
    assert.equal(address.Ok, true, JSON.stringify({ message: address.Message, diagnostics: address.Data }));
    assert.match(address.Data.value, new RegExp(`^(?:https?:\\/\\/)?127\\.0\\.0\\.1:${server.address().port}\\/start`));
    const skill = new LocalSkills(new RestrictedFilesystemPolicy(), automation);
    const signal = new AbortController().signal;
    const run = (id, values = {}) => skill.execute(id, { browser: browserId, handle: window.handle, ...values }, {}, signal);
    const navigated = await run('browser.navigate', { url: destinationUrl, expectedTitle: 'YLW Browser Smoke Destination' });
    assert.equal(navigated.verified, true, navigated.message);
    assert.ok(destinationRequests > 0, `The local destination was not requested by ${browserId}.`);
    const before = await run('browser.list-tabs');
    assert.equal(before.verified, true, before.message);
    assert.equal(before.data.tabs.length, 1);
    const opened = await run('browser.new-tab');
    assert.equal(opened.verified, true, opened.message);
    const selected = await run('browser.select-tab', { titlePrefix: 'YLW Browser Smoke Destination' });
    assert.equal(selected.verified, true, selected.message);
    const closed = await run('browser.close-tab', { titlePrefix: 'New Tab' });
    assert.equal(closed.verified, true, closed.message);
    const after = await run('browser.list-tabs');
    assert.equal(after.data.tabs.length, 1);
    console.log(`Phase 6 isolated ${browserId} navigation and tab list/open/select/close: passed`);
  } finally {
    try { execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Browser may have closed itself. */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    server.close();
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
