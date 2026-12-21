const assert = require('node:assert/strict');
const { app } = require('electron');
const { execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');

app.whenReady().then(async () => {
  const server = http.createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>YLW Guest Profile Smoke</title>'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/guest-test`;
  const browser = process.env.YLW_BROWSER_SMOKE === 'edge' ? 'edge' : 'chrome';
  const helper = path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-profile-smoke-'));
  const userData = path.join(localAppData, browser === 'edge' ? 'Microsoft' : 'Google', browser === 'edge' ? 'Edge' : 'Chrome', 'User Data');
  fs.mkdirSync(path.join(userData, 'Profile 9'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 9': { name: 'Arfa' } } } }));
  const priorLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = localAppData;
  const browserPids = [];
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 45_000);
  const automation = new UiAutomationService(helper);
  try {
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, undefined, undefined, { [browser]: userData });
    const named = await skills.execute('browser.open-public', { browser, profileId: 'arfah', url }, { browserAutomationEnabled: true }, controller.signal);
    assert.equal(named.verified, true, named.message);
    console.log('Disposable named profile launch and URL verification passed.');
    if (named.data.processId) browserPids.push(named.data.processId);
    assert.equal(named.data.profileId, 'Profile 9');
    const namedClosed = await automation.request({ id: 'ylw-named-close', operation: 'close-window', handle: named.data.handle });
    assert.equal(namedClosed.Ok, true, namedClosed.Message);
    const result = await skills.execute('browser.open-public', { browser, profileId: 'Guest Profile', url }, { browserAutomationEnabled: true }, controller.signal);
    assert.equal(result.verified, true, result.message);
    console.log('Disposable Guest launch and URL verification passed.');
    if (result.data.processId) browserPids.push(result.data.processId);
    assert.equal(result.data.profileId, 'Guest Profile');
    const closed = await automation.request({ id: 'ylw-guest-close', operation: 'close-window', handle: result.data.handle });
    assert.equal(closed.Ok, true, closed.Message);
    console.log(`Isolated ${browser} named profile and Guest mode navigation verification and cleanup: passed`);
  } finally {
    clearTimeout(deadline); automation.dispose(); server.close(); process.env.LOCALAPPDATA = priorLocalAppData;
    for (const pid of browserPids) try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8_000 }); } catch { /* Browser may already have exited or exceeded the bounded cleanup wait. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
    try { fs.rmSync(localAppData, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); }
    catch (error) { if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error; console.warn('Browser retained a lock on its disposable smoke profile; cleanup is deferred to Windows.'); }
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
