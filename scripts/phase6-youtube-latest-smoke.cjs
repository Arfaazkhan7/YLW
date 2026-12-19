const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { MediaSessionService } = require('../dist-electron/media/media-session.js');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const helper = path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
  const profile = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-youtube-latest-')));
  if (!profile.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe browser test profile path.');
  const server = http.createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>YLW YouTube Smoke Start</title>'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--mute-audio', '--new-window', `http://127.0.0.1:${server.address().port}/`], { windowsHide: false, stdio: 'ignore' });
  const automation = new UiAutomationService(helper);
  try {
    let window;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const windows = await automation.request({ id: `youtube-window-${attempt}`, operation: 'windows', maxElements: 200 });
      window = windows.Data?.find((entry) => entry.processId === browser.pid && entry.process === 'chrome' && entry.title.includes('YLW YouTube Smoke Start'));
      if (window) break;
    }
    assert.ok(window, 'Isolated Chrome test window was not accessible.');
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, new MediaSessionService());
    const result = await skills.execute('browser.youtube-latest', { browser: 'chrome', handle: window.handle, channel: 'OpenAI' }, { mediaAwarenessEnabled: true }, new AbortController().signal);
    if (!result.verified) {
      const address = await automation.request({ id: 'youtube-failed-address', operation: 'read-value', handle: window.handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } });
      const windows = await automation.request({ id: 'youtube-failed-windows', operation: 'windows', maxElements: 200 });
      const controls = await automation.request({ id: 'youtube-failed-controls', operation: 'controls', handle: window.handle, maxElements: 200 });
      console.error('YouTube diagnostic:', JSON.stringify({ address: address.Data?.value, title: windows.Data?.find((entry) => entry.handle === window.handle)?.title, result, controlCount: controls.Ok ? controls.Data.length : 0, channels: controls.Ok ? controls.Data.filter((entry) => entry.AutomationId === 'main-link').map((entry) => entry.Name.slice(0, 110)) : controls.Message, hints: controls.Ok ? controls.Data.filter((entry) => /OpenAI|channel|video-title/i.test(String(entry.Name))).slice(0, 15).map((entry) => `${entry.ControlType}:${entry.Name.slice(0, 75)}`) : [] }));
    }
    assert.equal(result.verified, true, result.message);
    assert.match(result.message, /YouTube playback verified/);
    const requested = await skills.execute('browser.youtube-play-video', { browser: 'chrome', handle: window.handle, titlePrefix: result.data.title }, { mediaAwarenessEnabled: true }, new AbortController().signal);
    assert.equal(requested.verified, true, requested.message);
    console.log(`Isolated signed-out YouTube latest-video and requested-title playback: passed (${result.data.title})`);
  } finally {
    automation.dispose();
    try { execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Already closed. */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    server.close();
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
