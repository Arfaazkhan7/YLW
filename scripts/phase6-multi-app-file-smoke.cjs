const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');

app.whenReady().then(async () => {
  let folder;
  const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  try {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ylw-multi-app-'));
    const file = path.join(folder, `ylw-${randomUUID()}-open-in-editor-smoke.txt`);
    const security = new SecurityEngine();
    const settings = { fileAccessEnabled: true, applicationControlEnabled: true, browserAutomationEnabled: false, mediaAwarenessEnabled: false, screenCaptureEnabled: false, allowedDirectories: [folder] };
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation);
    const workflow = new WorkflowEngine(security, skills, () => settings, () => {});
    const goal = `Create a disposable text file at "${file}" then open it in the installed text editor.`;
    const provider = { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => null };
    const planner = new TaskPlanningService(new LocalIntentRouter(), provider, security, workflow);
    const plan = await planner.plan(goal);
    assert.deepEqual(plan.steps.map((step) => step.toolId), ['file.create-empty', 'file.open'], JSON.stringify(plan));
    assert.equal(plan.steps[1].input.path, file, 'The follow-up pronoun must retain the exact approved disposable path.');
    const gated = await workflow.execute(plan.id);
    assert.equal(gated.status, 'awaiting-confirmation', gated.message);
    const pendingOpen = gated.steps.find((step) => step.status === 'awaiting-confirmation');
    assert.equal(pendingOpen?.toolId, 'file.open');
    const opened = await workflow.execute(plan.id, pendingOpen.id);
    assert.equal(opened.status, 'completed', opened.message);
    assert.equal(opened.state.completedActions.length, 2);
    assert.equal(opened.state.lastObservation?.verified, true);
    assert.ok(opened.state.lastObservation?.data?.target?.handle, 'The editor window handle was not verified.');
    console.log(JSON.stringify({ result: 'passed', applications: ['Windows file system', 'registered text editor'], workflowStepsVerified: 2, confirmationRequestedForFileOpen: true, editorWindowVerified: true, disposableFile: true }));
  } finally {
    automation.dispose();
    if (folder) await fs.rm(folder, { recursive: true, force: true });
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
