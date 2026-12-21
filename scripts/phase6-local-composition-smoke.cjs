const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-composition-'));
  app.setPath('userData', userData);
  try {
    const settings = new SettingsStore();
    settings.update({ fileAccessEnabled: true, allowedDirectories: [userData] });
    const root = path.join(userData, 'quarterly-review');
    const workbook = path.join(root, 'plan.xlsx');
    const copy = path.join(root, 'plan-copy.xlsx');
    const goal = `Could you plz make a folder at "${root}", then build an Excel workbook named "Quarterly Plan" containing Item, Amount; Hosting, 40; Design, 60; Total, =SUM(B2:B3) at "${workbook}", and duplicate "${workbook}" to "${copy}"?`;
    const intent = new LocalIntentRouter().route(goal);
    const security = new SecurityEngine();
    const engine = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy()), () => settings.get(), () => {});
    const provider = { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => null };
    const planner = new TaskPlanningService(new LocalIntentRouter(), provider, security, engine);
    const task = await planner.plan(goal);
    assert.equal(task.originalRequest, goal);
    assert.equal(task.steps.map((step) => step.toolId).join(','), 'file.create-folder,document.create,file.copy', JSON.stringify({ kind: intent.kind, entities: intent.entities, intentSteps: intent.steps, steps: task.steps }));
    const result = await engine.execute(task.id);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.state.verificationEvidence.length, 3);
    assert.equal(result.state.verificationEvidence.every((evidence) => evidence.verified), true);
    assert.deepEqual(fs.readFileSync(workbook), fs.readFileSync(copy));
    console.log(JSON.stringify({ result: 'passed', actions: result.state.completedActions.length, evidence: result.state.verificationEvidence.length, workbookAndCopyMatch: true }));
  } finally { fs.rmSync(userData, { recursive: true, force: true }); app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
