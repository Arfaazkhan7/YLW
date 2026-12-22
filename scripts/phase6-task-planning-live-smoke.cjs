const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { CloudBrain } = require('../dist-electron/ai/cloud-brain.js');
const { AiSecretStore } = require('../dist-electron/ai/secret-store.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { SettingsStore } = require('../dist-electron/settings.js');

(async () => {
  const userData = process.argv[2];
  if (!userData || !path.isAbsolute(userData) || !path.basename(userData).startsWith('ylw-electron-smoke-')) throw new Error('A disposable Electron test-data directory is required.');
  app.setPath('userData', userData);
  await app.whenReady();
  const settings = new SettingsStore();
  settings.update({ applicationControlEnabled: true });
  const brain = new CloudBrain(settings, new AiSecretStore());
  const security = new SecurityEngine();
  const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
  const workflows = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy(), automation), () => settings.get(), () => {});
  const planner = new TaskPlanningService(new LocalIntentRouter(), brain, security, workflows);
  try {
    const cases = [
      { request: 'Open the Calculator application.', application: 'calculator' },
      { request: 'Opn the Calclator app plz.', application: 'calculator' },
      { request: 'Can you bring up the calculator so I can do some sums?', application: 'calculator' },
      { request: 'Start calc.', application: 'calculator' },
      { request: 'Could u please open the calculater app for me?', application: 'calculator' },
      { request: 'Would you mind opening notepd?', application: 'notepad' },
      { request: 'Kindly launch the file exploror application.', application: 'file explorer' },
    ];
    const tasks = [];
    const latencies = [];
    for (const item of cases) {
      const started = Date.now();
      const task = await planner.plan(item.request);
      latencies.push(Date.now() - started);
      assert.equal(task.status, 'queued', `${item.request}: ${task.status}: ${task.message}`);
      assert.equal(task.steps.length, 1, `${item.request}: ${JSON.stringify(task.steps)}`);
      assert.equal(task.steps[0].toolId, 'application.open');
      assert.equal(task.steps[0].input.application.toLowerCase(), item.application, `${item.request}: ${JSON.stringify(task.steps[0].input)}`);
      tasks.push({ title: task.title, step: task.steps[0].toolId, application: task.steps[0].input.application });
    }
    const executionTask = await planner.plan('Please open the Calculator app.');
    let result = await workflows.execute(executionTask.id);
    assert.equal(result.status, 'awaiting-confirmation', 'A visible application launch must not execute before approval and Observer contact.');
    workflows.recordObserverContact(executionTask.id, result.steps[0].id, 'Smoke test supplied an explicit Observer contact receipt.');
    result = await workflows.execute(executionTask.id, result.steps[0].id);
    assert.equal(result.status, 'completed', result.message);
    assert.match(result.message, /Goal verified/);
    console.log(JSON.stringify({ result: 'passed', integratedPlanningCases: cases.length, routedToExpectedApplication: tasks.length, applicationTargets: tasks.map((task) => task.application), meanPlanningLatencyMs: Math.round(latencies.reduce((sum, item) => sum + item, 0) / latencies.length), execution: 'Calculator window verified through native UI Automation', finalStatus: result.status }));
  } finally {
    automation.dispose();
    app.quit();
  }
})().catch((error) => { console.error(error); app.exit(1); });
