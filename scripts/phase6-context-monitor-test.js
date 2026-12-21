const assert = require('node:assert/strict');
const { CompanionContextMonitor } = require('../dist-electron/companion/context-monitor.js');

const events = [];
const settings = {
  activeWindowAwarenessEnabled: true,
  autonomousBehaviourEnabled: true,
  quietMode: false,
  focusModeEnabled: false,
  interactionFrequency: 'low',
};
const monitor = new CompanionContextMonitor({}, () => settings, (event) => events.push(event));

try {
  monitor.consume('Code', 0, 4_000_000);
  assert.deepEqual(events, [{ kind: 'active-application', application: 'VS Code' }]);
  monitor.consume('chrome', 0, 4_120_000);
  assert.equal(events.length, 1, 'Low interaction frequency should suppress rapid app comments.');
  settings.focusModeEnabled = true;
  monitor.consume('excel', 0, 8_000_000);
  assert.equal(events.length, 1, 'Focus mode should suppress app comments and break prompts.');
  settings.focusModeEnabled = false;
  settings.interactionFrequency = 'high';
  monitor.consume('chrome', 0, 8_200_000);
  assert.equal(events.at(-1).kind, 'active-application');
  monitor.activeSeconds = 29.4 * 60;
  monitor.lastApplication = 'chrome';
  monitor.consume('chrome', 0, 8_300_000);
  assert.deepEqual(events.at(-1), { kind: 'break-suggestion', activeMinutes: 30 });
  monitor.consume('chrome', 120, 8_340_000);
  monitor.consume('chrome', 0, 8_360_000);
  assert.deepEqual(events.at(-1), { kind: 'welcome-back' });
  settings.quietMode = true;
  monitor.consume('Code', 0, 8_370_000);
  assert.equal(events.length, 4, 'Quiet mode should suppress comments.');
  settings.quietMode = false;
  settings.activeWindowAwarenessEnabled = false;
  monitor.consume('chrome', 0, 8_400_000);
  assert.equal(events.length, 4);
  console.log('Local app awareness, frequency, focus mode and Quiet Mode: passed');
} finally { monitor.dispose(); }
