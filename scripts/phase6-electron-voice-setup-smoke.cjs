const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { app } = require('electron');
const { SettingsStore } = require('../dist-electron/settings.js');
const { LocalRecognizer } = require('../dist-electron/voice/local-recognizer.js');

app.whenReady().then(() => {
  const executable = process.env.YLW_VOICE_EXECUTABLE;
  const model = process.env.YLW_VOICE_MODEL;
  const userData = process.env.YLW_USER_DATA;
  assert.equal(typeof userData, 'string');
  app.setPath('userData', userData);
  assert.equal(typeof executable, 'string'); assert.equal(typeof model, 'string');
  assert.equal(existsSync(executable), true, 'Selected whisper.cpp executable is missing.');
  assert.equal(existsSync(model), true, 'Selected Whisper model is missing.');
  const settings = new SettingsStore();
  settings.update({ whisperExecutablePath: executable, whisperModelPath: model, ...(process.env.YLW_ENABLE_MIC === 'true' ? { microphoneAccessEnabled: true } : {}) });
  const status = new LocalRecognizer().status(new SettingsStore().get());
  assert.deepEqual(status, { available: true, executableConfigured: true, modelConfigured: true, message: 'Local whisper.cpp is ready.' });
  console.log('Phase 6 Electron offline voice setup and persistence: passed');
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
