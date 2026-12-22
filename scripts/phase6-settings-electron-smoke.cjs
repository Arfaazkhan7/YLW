const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { SettingsStore } = require('../dist-electron/settings.js');

app.whenReady().then(() => {
  const temporaryRoot = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-settings-smoke-')));
  const allowedRoot = path.resolve(os.tmpdir()) + path.sep;
  if (!temporaryRoot.startsWith(allowedRoot)) throw new Error('Unsafe temporary test path.');
  const originalUserData = app.getPath('userData');
  try {
    app.setPath('userData', temporaryRoot);
    const settings = new SettingsStore();
    assert.equal(settings.get().geminiBackupEnabled, false);
    assert.equal(settings.get().visualTaskActionBudget, 12, 'The default visual task budget is bounded.');
    settings.update({ geminiBackupEnabled: true });
    assert.equal(new SettingsStore().get().geminiBackupEnabled, true);
    settings.update({ geminiBackupEnabled: false });
    assert.equal(new SettingsStore().get().geminiBackupEnabled, false);
    settings.update({ visualTaskActionBudget: 17 });
    assert.equal(new SettingsStore().get().visualTaskActionBudget, 17);
    settings.update({ visualTaskActionBudget: 99 });
    assert.equal(new SettingsStore().get().visualTaskActionBudget, 24, 'The configurable visual budget has a fixed hard safety cap.');
    settings.update({ visualTaskActionBudget: 1 });
    assert.equal(new SettingsStore().get().visualTaskActionBudget, 4, 'The visual budget cannot be set below the safe minimum.');
    settings.update({ watchTogetherEnabled: true });
    assert.equal(new SettingsStore().get().watchTogetherEnabled, false, 'Watch together requires media permission.');
    settings.update({ mediaAwarenessEnabled: true, watchTogetherEnabled: true });
    assert.equal(new SettingsStore().get().watchTogetherEnabled, true);
    settings.update({ mediaAwarenessEnabled: false });
    assert.equal(new SettingsStore().get().watchTogetherEnabled, false);
    fs.writeFileSync(path.join(temporaryRoot, 'ylw-settings.json'), JSON.stringify({ schemaVersion: 6, aiProvider: 'gemini', geminiBackupEnabled: true }));
    assert.equal(new SettingsStore().get().geminiBackupEnabled, false);
    console.log('Settings backup consent persistence and legacy migration: passed');
  } finally {
    app.setPath('userData', originalUserData);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
