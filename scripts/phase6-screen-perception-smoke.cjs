const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');
const { ScreenPerceptionService } = require('../dist-electron/tasks/screen-perception.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

const dataDir = path.join(os.tmpdir(), 'ylw-screen-perception-smoke');
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);

app.whenReady().then(async () => {
  let window;
  const service = new ScreenPerceptionService();
  let accessibilityCalls = 0;
  try {
    window = new BrowserWindow({ width: 1100, height: 700, show: true, alwaysOnTop: true, autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false } });
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><meta charset="utf-8"><style>body{font: bold 58px Arial;background:#fff;color:#000;padding:110px}</style><h1>YLW LOCAL OCR ACCEPTANCE</h1><p>Visual perception stays on this computer.</p>`));
    app.focus({ steal: true }); window.show(); window.focus(); window.moveTop();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const automation = { request: async () => { accessibilityCalls += 1; return { Ok: true, Data: {}, Message: '' }; } };
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, undefined, service);
    const router = new LocalIntentRouter();
    const denied = new WorkflowEngine(new SecurityEngine(), skills, () => ({ screenCaptureEnabled: false }), () => {});
    const deniedTask = denied.plan(router.route('please read what is on my screen'));
    assert.equal((await denied.execute(deniedTask.id)).status, 'failed');
    const workflow = new WorkflowEngine(new SecurityEngine(), skills, () => ({ screenCaptureEnabled: true, applicationControlEnabled: false }), () => {});
    const task = workflow.plan(router.route('please read what is on my screen'));
    const result = await workflow.execute(task.id);
    assert.equal(result.status, 'completed', result.message);
    const snapshot = result.state.currentComputerState.visual;
    assert.ok(snapshot.text.trim().length > 0, 'OCR did not recognize any visible screen text.');
    assert.equal(accessibilityCalls, 0, 'Screen capture must not bypass the separate application-control permission.');
    assert.equal(result.state.currentComputerState.accessibilityEnabled, false);
    assert.match(result.state.lastObservation.message, /Accessibility inspection is disabled/);
    console.log(JSON.stringify({ result: 'passed', permissionDeniedWhenOff: true, applicationControlBypassPrevented: true, confidence: Math.round(snapshot.confidence), recognizedCharacters: snapshot.text.length, displayBounds: snapshot.bounds, taskStatus: result.status }));
  } finally {
    await service.dispose();
    if (window && !window.isDestroyed()) window.destroy();
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
