const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { LocalVisionService } = require('../dist-electron/ai/local-vision.js');
const { SafeToolRegistry } = require('../dist-electron/local/tool-registry.js');
const { ScreenPerceptionService } = require('../dist-electron/tasks/screen-perception.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');

const root = path.resolve(__dirname, '..');
const modelDirectory = path.join(root, '.local-models', 'smolvlm2-500m');
const runtimeDirectory = path.join(root, '.local-models', 'runtime');

app.whenReady().then(async () => {
  app.setPath('userData', path.join(app.getPath('appData'), 'YLW-Development'));
  const perception = new ScreenPerceptionService();
  const automation = new UiAutomationService(path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  const settings = new SettingsStore().get();
  assert.equal(settings.screenCaptureEnabled, true, 'Enable screen capture in YLW Privacy & safety before live vision validation.');
  assert.equal(settings.applicationControlEnabled, true, 'Enable application control in YLW Privacy & safety before UI Automation validation.');
  const registry = new SafeToolRegistry();
  const vision = new LocalVisionService(modelDirectory, runtimeDirectory, registry.list().filter((tool) => tool.id !== 'system.sensitive').map(({ id, title, permission, risk, inputSchema }) => ({ id, title, permission, risk, inputSchema })));
  const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, undefined, perception, undefined, undefined, vision);
  try {
    const captureStarted = Date.now();
    const decision = await skills.decideVisualNext('Inspect the currently visible desktop and report whether it is readable. Do not interact with controls.', [], new AbortController().signal);
    assert.ok(['action', 'done', 'clarify'].includes(decision.status));
    const coldTotalMs = Date.now() - captureStarted;
    const warmStarted = Date.now();
    const warmDecision = await skills.decideVisualNext('Inspect the currently visible desktop and report whether it is readable. Do not interact with controls.', [], new AbortController().signal);
    const warmInferenceMs = Date.now() - warmStarted;
    assert.ok(['action', 'done', 'clarify'].includes(warmDecision.status));
    console.log(JSON.stringify({ result: 'passed', source: 'two fresh primary-screen captures and foreground UI Automation observations', captureMs: decision.captureMs, coldTotalMs, coldInferenceMs: decision.inferenceMs, serverStartupMs: vision.diagnostics().serverStartupMs, warmCaptureMs: warmDecision.captureMs, warmInferenceMs: warmDecision.inferenceMs, cacheHit: warmDecision.cacheHit, observationSame: decision.observationFingerprint === warmDecision.observationFingerprint, decisions: [decision.status, warmDecision.status], model: 'SmolVLM2-500M-Video-Instruct Q8_0 (local llama.cpp CPU)' }));
  } finally {
    await vision.dispose();
    automation.dispose();
    await perception.dispose();
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
