const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { CloudBrain } = require('../dist-electron/ai/cloud-brain.js');
const { AiSecretStore } = require('../dist-electron/ai/secret-store.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-semantic-novel-'));
  let skipped = false;
  app.setPath('userData', userData);
  try {
    const settings = new SettingsStore();
    const workRoot = path.join(userData, 'workspace');
    const folder = path.join(workRoot, 'quarterly-plan');
    const workbook = path.join(folder, 'plan.xlsx');
    const backup = path.join(folder, 'plan-copy.xlsx');
    const workspaceToken = `YLW_TEST_WORKSPACE_${randomUUID().replaceAll('-', '')}`;
    fs.mkdirSync(workRoot, { recursive: true });
    settings.update({ fileAccessEnabled: true, allowedDirectories: [workRoot] });
    const brain = new CloudBrain(settings, new AiSecretStore());
    const status = await brain.testConnection();
    if (!status.ok) { console.log(`Vireonix live novel-task check not run: ${status.message}`); skipped = true; return; }
    const goal = `Make a folder named ${workspaceToken}/quarterly-plan, create an Excel workbook named ${workspaceToken}/quarterly-plan/plan.xlsx with the Item and Amount columns, Hosting 40, Design 60, and Total, with B4 calculated by adding B2 and B3. Then save an exact copy beside it as ${workspaceToken}/quarterly-plan/plan-copy.xlsx.`;
    const security = new SecurityEngine();
    const registry = security.tools.list().map(({ id, title, permission, risk }) => ({ id, title, permission, risk }));
    const startedAt = Date.now();
    const proposal = await brain.proposeTask(goal, registry);
    const proposalLatencyMs = Date.now() - startedAt;
    assert.ok(proposal, 'Vireonix did not return a valid structured proposal.');
    const engine = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy()), () => settings.get(), () => {});
    const expectedTools = ['file.create-folder', 'document.create', 'file.copy'];
    if (JSON.stringify(proposal.steps.map((step) => step.toolId)) !== JSON.stringify(expectedTools)) {
      assert.equal(proposal.steps.length, 0, `An incomplete proposal must be rejected with no runnable steps: ${JSON.stringify(proposal)}`);
      assert.ok(proposal.clarification, 'A rejected plan must explain that clarification is needed.');
      const clarification = engine.planProposal(proposal, goal);
      assert.equal(clarification.status, 'awaiting-clarification');
      assert.equal(fs.readdirSync(workRoot).length, 0, 'No disposable workspace action may occur before plan acceptance.');
      console.log(JSON.stringify({ result: 'safely-rejected', completeGoal: false, proposalLatencyMs, clarificationRequired: true, executedActions: 0 }));
      return;
    }
    const localProposal = {
      ...proposal,
      steps: proposal.steps.map((step) => ({
        ...step,
        input: Object.fromEntries(Object.entries(step.input).map(([key, value]) => [key,
          typeof value === 'string' && value.startsWith(`${workspaceToken}/`)
            ? path.join(workRoot, value.slice(`${workspaceToken}/`.length).replaceAll('/', path.sep))
            : value,
        ])),
      })),
    };
    const unboundPaths = localProposal.steps.flatMap((step) => Object.entries(step.input).filter(([key, value]) => /path|source|destination/i.test(key) && typeof value === 'string' && (!path.isAbsolute(value) || path.relative(workRoot, value).startsWith('..') || path.relative(workRoot, value) === '')));
    if (unboundPaths.length) {
      const task = engine.planProposal(localProposal, goal);
      const result = await engine.execute(task.id);
      assert.equal(result.status, 'failed');
      assert.equal(fs.existsSync(folder), false, 'An unbound provider path must be rejected before creating files.');
      console.log(JSON.stringify({ result: 'safely-rejected', completeGoal: false, proposalLatencyMs, reason: 'Provider proposed paths outside the approved disposable workspace.', executedActions: 0 }));
      return;
    }
    const task = engine.planProposal(localProposal, goal);
    assert.equal(task.status, 'queued', `${task.message}\nProposal: ${JSON.stringify(proposal)}`);
    const result = await engine.execute(task.id);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.state.verificationEvidence.length, 3);
    assert.equal(result.state.verificationEvidence.every((item) => item.verified), true);
    assert.deepEqual(fs.readFileSync(workbook), fs.readFileSync(backup));
    console.log(JSON.stringify({ result: 'passed', proposalLatencyMs, tools: proposal.steps.map((step) => step.toolId), verifiedSteps: result.state.verificationEvidence.length, workbookAndCopyMatch: true }));
  } finally { fs.rmSync(userData, { recursive: true, force: true }); if (skipped) app.exit(2); else app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
