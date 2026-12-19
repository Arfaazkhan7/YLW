const assert = require('node:assert/strict');
const { MediaMonitor } = require('../dist-electron/media/media-monitor.js');

(async () => {
  const settings = { mediaAwarenessEnabled: false };
  const events = [];
  let calls = 0;
  let state = { ok: true, available: true, application: 'Chrome', title: 'Fixture', status: 'Playing' };
  const monitor = new MediaMonitor({ request: async () => { calls += 1; return state; } }, () => settings, (event) => events.push(event));
  try {
    await monitor.poll();
    assert.equal(calls, 0, 'Media must not be inspected without permission.');
    settings.mediaAwarenessEnabled = true;
    await monitor.poll();
    assert.equal(events[0].kind, 'started');
    await monitor.poll();
    assert.equal(events.length, 1, 'An unchanged media session must not cause repeat comments.');
    state = { ...state, status: 'Paused' };
    await monitor.poll();
    assert.equal(events[1].kind, 'stopped');
    state = { ...state, title: 'Next Fixture', status: 'Playing' };
    await monitor.poll();
    assert.equal(events[2].kind, 'started');
    settings.mediaAwarenessEnabled = false;
    await monitor.poll();
    assert.equal(calls, 4, 'Polling must stop when permission is revoked.');
    console.log('Local media monitor permission, transition and duplicate suppression: passed');
  } finally { monitor.dispose(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
