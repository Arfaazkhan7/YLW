const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

app.whenReady().then(async () => {
  const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  try {
    const security = new SecurityEngine();
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation);
    const workflow = new WorkflowEngine(security, skills, () => ({ applicationControlEnabled: true }), () => {});
    const plan = workflow.planProposal({ steps: [{ toolId: 'system.open-settings', input: { page: 'display' }, verification: 'Windows Settings exposes the Display page.' }] }, 'Open Windows display settings and verify the visible page.');
    const result = await workflow.execute(plan.id);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.state.lastObservation?.verified, true);
    assert.equal(result.state.lastObservation?.data?.page, 'display');
    const handle = result.state.lastObservation?.data?.target?.handle;
    assert.ok(typeof handle === 'number', 'The Settings window handle is required for postcondition cleanup.');
    const closed = await automation.request({ id: 'ylw-close-settings-smoke', operation: 'close-window', handle });
    assert.equal(closed.Ok, true, closed.Message);
    console.log(JSON.stringify({ result: 'passed', page: 'display', accessiblePageLabelVerified: true, settingsWindowClosed: true }));
  } finally {
    automation.dispose();
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
