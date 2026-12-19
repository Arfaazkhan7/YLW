const assert = require('node:assert/strict');
const { app } = require('electron');
const { MediaSessionService } = require('../dist-electron/media/media-session.js');

app.whenReady().then(async () => {
  const media = new MediaSessionService();
  const stopped = new AbortController();
  stopped.abort();
  assert.match((await media.request('snapshot', stopped.signal)).message, /cancelled/i);
  const snapshot = await media.request('snapshot');
  assert.equal(typeof snapshot.available, 'boolean');
  assert.equal(typeof snapshot.ok, 'boolean');
  assert.equal(typeof snapshot.message, 'string');
  if (!snapshot.available) {
    assert.equal((await media.request('pause')).available, false);
    console.log('Windows media session IPC: passed; no active session, playback transition untested');
  } else {
    console.log(`Windows media session IPC: passed; active status ${snapshot.status}; playback transition not requested`);
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
