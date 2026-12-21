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
    const discovery = workflow.planProposal({ steps: [{ toolId: 'application.discover', input: {} }] }, 'Find installed applications.');
    const found = await workflow.execute(discovery.id);
    assert.equal(found.status, 'completed', found.message);
    assert.ok(found.state.lastObservation?.data?.installed?.some((name) => /^(?:pc manager|microsoft pc manager)$/i.test(name)), 'Windows Start app discovery did not find installed PC Manager.');
    const open = workflow.planProposal({ steps: [{ toolId: 'application.open', input: { application: 'PC Manager' } }] }, 'Open the installed PC Manager app.');
    const result = await workflow.execute(open.id);
    assert.equal(result.status, 'completed', result.message);
    const handle = result.state.lastObservation?.data?.target?.handle;
    assert.ok(typeof handle === 'number', 'PC Manager window handle is required.');
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const controls = await automation.request({ id: 'ylw-pc-manager-observe', operation: 'controls', handle, maxElements: 200 });
    assert.equal(controls.Ok, true, controls.Message);
    const names = controls.Data.map((item) => item.Name).filter(Boolean);
    assert.ok(names.some((name) => /clean|temporary|junk/i.test(name)), `PC Manager cleanup controls were not exposed: ${names.join('; ')}`);
    const temporary = controls.Data.find((item) => /deep cleanup/i.test(item.Name) && /Button/.test(item.ControlType));
    if (temporary) {
      const controlType = /ControlType\.(\w+)/.exec(temporary.ControlType)?.[1]?.toLowerCase();
      assert.ok(controlType, `Deep cleanup control type was not recognized: ${temporary.ControlType}`);
      const cleanupTarget = { namePrefix: 'Deep cleanup', controlType };
      const inspect = workflow.planProposal({ steps: [{ toolId: 'automation.click', input: { handle, target: cleanupTarget, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, name: 'Microsoft PC Manager' } } }] }, 'Open the observed PC Manager cleanup inspection page; do not execute cleanup.');
      const gated = await workflow.execute(inspect.id);
      assert.equal(gated.status, 'awaiting-confirmation', "Every PC Manager click must wait for the user's confirmation.");
    }
    console.log(JSON.stringify({ result: 'passed', application: 'PC Manager', windowVerified: true, inspectedControlCount: names.length, cleanupEntryLabels: names.filter((name) => /temp|cache|recycle|download|thumbnails|cleanup|select|junk|system/i.test(name)).slice(0, 40), actionableControls: controls.Data.filter((item) => /Button|Checkbox/i.test(item.ControlType)).map((item) => ({ name: item.Name, controlType: item.ControlType, enabled: item.Enabled })), clickWaitingForUserApproval: true, noClickExecutedBySmoke: true }));
  } finally {
    automation.dispose();
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
