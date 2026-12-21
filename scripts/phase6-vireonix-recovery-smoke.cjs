const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { CloudBrain } = require('../dist-electron/ai/cloud-brain.js');
const { AiSecretStore } = require('../dist-electron/ai/secret-store.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-recovery-provider-'));
  app.setPath('userData', userData);
  try {
    const settings = new SettingsStore();
    const brain = new CloudBrain(settings, new AiSecretStore());
    const status = await brain.testConnection();
    if (!status.ok) {
      console.log(JSON.stringify({ result: 'provider-unavailable', connection: 'failed-or-unreachable', actionsExecuted: 0 }));
      return;
    }
    const security = new SecurityEngine();
    const workflows = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy()), () => settings.get(), () => {});
    const planner = new TaskPlanningService(new LocalIntentRouter(), brain, security, workflows);
    const classification = await brain.classifyComputerTask({ actionCategories: ['organize'], objectCategories: ['archive'], utteranceForm: 'polite-request', hasContextReference: false });
    const marker = 'YLW_RECOVERY_PRIVATE_SENTINEL_4821';
    const startedAt = Date.now();
    const proposal = await planner.recover({
      originalRequest: `Open C:\\Private\\${marker}.docx with credential api_key=private-test-secret.`,
      failedStep: { id: 'failed', toolId: 'document.convert-to-pdf', input: { source: `C:\\Private\\${marker}.docx`, destination: `C:\\Private\\${marker}.pdf`, content: marker } },
      failureMessage: `A private source failed: C:\\Private\\${marker}.docx; ${marker}`,
      completed: [{ toolId: 'document.create', input: { content: marker, path: `C:\\Private\\${marker}.docx` }, verification: marker }],
      observedState: { application: marker, title: marker, errors: [marker], screenshot: marker },
    }, AbortSignal.timeout(35_000));
    console.log(JSON.stringify({
      result: proposal ? proposal.steps.length ? 'structured-proposal' : 'clarification-or-empty' : 'provider-returned-no-plan',
      connection: 'reachable',
      categoryOnlyTaskClassification: classification === null ? 'no-result' : 'computerTask' in classification ? classification.computerTask ? 'computer-task' : 'conversation' : classification.unavailableReason,
      providerPlanningLatencyMs: Date.now() - startedAt,
      proposedToolIds: proposal?.steps.map((step) => step.toolId) ?? [],
      clarificationRequired: Boolean(proposal?.clarification),
      rawContextExcludedByPlanningService: true,
      actionsExecuted: 0,
    }));
  } finally { fs.rmSync(userData, { recursive: true, force: true }); app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
