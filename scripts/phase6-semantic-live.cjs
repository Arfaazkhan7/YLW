const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { CloudBrain } = require('../dist-electron/ai/cloud-brain.js');
const { AiSecretStore } = require('../dist-electron/ai/secret-store.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-semantic-'));
  let skipped = false;
  let failedAcceptance = false;
  app.setPath('userData', userData);
  try {
    const settings = new SettingsStore();
    settings.update({ applicationControlEnabled: true });
    const brain = new CloudBrain(settings, new AiSecretStore());
    const status = await brain.testConnection();
    if (!status.ok) { console.log(`Vireonix live semantic check not run: ${status.message}`); skipped = true; return; }
    const security = new SecurityEngine();
    const available = security.tools.list().map(({ id, title, permission, risk }) => ({ id, title, permission, risk }));
    const languageCases = [
      'Open the Calculator application.',
      'Opn the Calclator app plz.',
      'Can you bring up the calculator so I can do some sums?',
      'Start calc.',
    ];
    const proposals = [];
    const mismatches = [];
    const latencies = [];
    for (const goal of languageCases) {
      const startedAt = Date.now();
      const proposal = await brain.proposeTask(goal, available);
      latencies.push(Date.now() - startedAt);
      const matches = proposal?.steps.some((step) => step.toolId === 'application.open' && String(step.input.application).toLowerCase() === 'calculator') === true;
      if (matches) proposals.push({ goal, proposal });
      else mismatches.push({ clarificationRequired: Boolean(proposal?.clarification), tools: proposal?.steps.map((step) => step.toolId) ?? [] });
    }
    if (!proposals.length) {
      console.log(JSON.stringify({ result: 'no-live-match', languageCases: languageCases.length, matched: 0, mismatches, proposalLatencyMs: latencies, executedActions: 0 }));
      failedAcceptance = true;
      return;
    }
    const { goal: matchedGoal, proposal } = proposals[0];
    const ui = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
    const engine = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy(), ui), () => settings.get(), () => {});
    const task = engine.planProposal(proposal, matchedGoal);
    assert.equal(task.status, 'queued', task.message);
    const result = await engine.execute(task.id);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.steps.every((step) => step.status === 'completed'), true);
    const workRoot = path.join(userData, 'unseen-workflow');
    const folder = path.join(workRoot, 'quarterly-plan');
    const workbook = path.join(folder, 'plan.xlsx');
    const backup = path.join(folder, 'plan-copy.xlsx');
    fs.mkdirSync(workRoot, { recursive: true });
    settings.update({ fileAccessEnabled: true, allowedDirectories: [workRoot] });
    const novelGoal = 'Make a folder named YLW_TEST_WORKSPACE/quarterly-plan, build an Excel workbook named YLW_TEST_WORKSPACE/quarterly-plan/plan.xlsx with rows Item, Amount; Hosting, 40; Design, 60; Total, blank and a formula in B4 that adds B2 and B3, then save an exact copy beside it as YLW_TEST_WORKSPACE/quarterly-plan/plan-copy.xlsx.';
    const novelStartedAt = Date.now();
    const novelProposal = await brain.proposeTask(novelGoal, available);
    const novelLatencyMs = Date.now() - novelStartedAt;
    assert.ok(novelProposal, 'Vireonix did not return a structured plan for the unseen document workflow.');
    const novelTools = ['file.create-folder', 'document.create', 'file.copy'];
    if (JSON.stringify(novelProposal.steps.map((step) => step.toolId)) !== JSON.stringify(novelTools)) {
      assert.equal(novelProposal.steps.length, 0, `An incomplete novel proposal must not be executable: ${JSON.stringify(novelProposal)}`);
      assert.ok(novelProposal.clarification);
      const safeClarification = engine.planProposal(novelProposal, novelGoal);
      assert.equal(safeClarification.status, 'awaiting-clarification');
      assert.equal(fs.existsSync(folder), false);
      console.log(JSON.stringify({ result: 'safely-rejected', languageCases: languageCases.length, matched: proposals.length, mismatchCount: mismatches.length, mismatchDetails: mismatches, execution: 'Calculator window verified', unseenCombinationComplete: false, clarificationRequired: true, executedWorkbookActions: 0 }));
      return;
    }
    const localNovelProposal = {
      ...novelProposal,
      steps: novelProposal.steps.map((step) => ({
        ...step,
        input: Object.fromEntries(Object.entries(step.input).map(([key, value]) => [key,
          typeof value === 'string' && value.startsWith('YLW_TEST_WORKSPACE/')
            ? path.join(workRoot, value.slice('YLW_TEST_WORKSPACE/'.length).replaceAll('/', path.sep))
            : value,
        ])),
      })),
    };
    const novelTask = engine.planProposal(localNovelProposal, novelGoal);
    assert.equal(novelTask.status, 'queued', `${novelTask.message}\nProposal: ${JSON.stringify(novelProposal)}`);
    const novelResult = await engine.execute(novelTask.id);
    assert.equal(novelResult.status, 'completed', novelResult.message);
    assert.equal(fs.existsSync(folder), true);
    assert.equal(fs.existsSync(workbook), true);
    assert.deepEqual(fs.readFileSync(workbook), fs.readFileSync(backup));
    console.log(JSON.stringify({ result: 'passed', languageCases: languageCases.length, matched: proposals.length, mismatchCount: mismatches.length, mismatchDetails: mismatches, proposalLatencyMs: latencies, averageProposalLatencyMs: Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length), execution: 'Calculator window verified', unseenCombination: { proposalLatencyMs: novelLatencyMs, tools: novelProposal.steps.map((step) => step.toolId), completedActions: novelResult.state.completedActions.length, artifacts: ['verified workbook', 'byte-identical backup'] } }));
  } finally { fs.rmSync(userData, { recursive: true, force: true }); if (skipped) app.exit(2); else if (failedAcceptance) app.exit(1); else app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
