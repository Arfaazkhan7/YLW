const assert = require('node:assert/strict');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');

let currentUrl = 'https://www.youtube.com/results?search_query=target%20video';
const calls = [];
const title = 'Target Video - Official Channel';
const controls = [{
  Name: title,
  AutomationId: 'video-title',
  ControlType: 'ControlType.Hyperlink',
  Visible: true,
  Enabled: true,
  Invokable: true,
}];
const automation = {
  async request(request) {
    calls.push(request);
    if (request.operation === 'windows') return { Ok: true, Message: 'window', Data: [{ handle: 91, process: 'chrome', title: 'YouTube', foreground: true, bounds: { X: 0, Y: 0, Width: 1200, Height: 800 } }] };
    if (request.operation === 'read-value') return { Ok: true, Message: 'address', Data: { value: currentUrl } };
    if (request.operation === 'controls') return { Ok: true, Message: 'controls', Data: controls };
    if (request.operation === 'scroll-into-view') return { Ok: true, Message: 'already visible' };
    if (request.operation === 'invoke') {
      currentUrl = 'https://www.youtube.com/watch?v=disposable-video-id';
      return { Ok: true, Message: 'opened' };
    }
    return { Ok: false, Message: `Unexpected UIA operation: ${request.operation}` };
  },
};
const media = { async request(action) {
  assert.equal(action, 'snapshot');
  return { ok: true, available: true, status: 'Playing', application: 'Google Chrome', title };
} };

(async () => {
  const skill = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, media);
  const result = await skill.execute('browser.youtube-play-video', { browser: 'chrome', handle: 91, titlePrefix: 'Target Video' }, { mediaAwarenessEnabled: true }, new AbortController().signal);
  assert.equal(result.verified, true, result.message);
  assert.equal(calls.filter((request) => request.operation === 'set-value').length, 0, 'An already open matching results page must not be searched again.');
  assert.equal(calls.filter((request) => request.operation === 'press-enter').length, 0, 'An already open matching results page must not be submitted again.');
  assert.equal(calls.filter((request) => request.operation === 'invoke').length, 1, 'The selected video must be invoked once after the caller’s contact handshake.');
  assert.match(result.message, /playback verified/i);
  console.log('Embodied YouTube playback skill: passed (reused current search, one result invocation, watch URL and media state verified).');
})().catch((error) => { console.error(error); process.exitCode = 1; });
