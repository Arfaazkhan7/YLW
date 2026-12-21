const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-local-semantic-'));
  let failed = false;
  app.setPath('userData', userData);
  try {
    const settings = new SettingsStore();
    settings.update({ applicationControlEnabled: true });
    const router = new LocalIntentRouter();
    const security = new SecurityEngine();
    const automation = new UiAutomationService(path.resolve(__dirname, '..', 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'));
    let directLaunchAttempts = 0;
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), automation, undefined, undefined, undefined, undefined, async () => { directLaunchAttempts += 1; return false; });
    const workflow = new WorkflowEngine(security, skills, () => settings.get(), () => {});
    const variations = [
      'Open the Calculator application.',
      'Opn the Calclator app plz.',
      'Can you bring up the calculator so I can do some sums?',
      'Start calc.',
      "I'd like to open up the Calculator for me.",
      'Could u plz start up calc?',
      'Would you mind launching the calculator?',
      'Run Calculator.',
      'I need you to run calc.',
    ];
    const outcomes = [];
    for (const originalRequest of variations) {
      const startedAt = Date.now();
      const intent = router.route(originalRequest);
      const routeLatencyMs = Date.now() - startedAt;
      const resolvedApplication = intent.entities.application?.toLowerCase();
      if (intent.kind !== 'application-control' || resolvedApplication !== 'calculator') {
        outcomes.push({ matched: false, kind: intent.kind, action: intent.entities.action, application: intent.entities.application, confidence: intent.confidence, routeLatencyMs });
        continue;
      }
      const task = workflow.plan(intent, originalRequest);
      const result = await workflow.execute(task.id);
      assert.equal(result.status, 'completed', result.message);
      assert.equal(result.state.verificationEvidence.every((item) => item.verified), true);
      outcomes.push({ matched: true, routeLatencyMs, verified: true });
    }
    console.log(JSON.stringify({ result: outcomes.every((item) => item.matched) ? 'passed' : 'partial', variations: outcomes.length, matched: outcomes.filter((item) => item.matched).length, directLaunchFailuresRecovered: directLaunchAttempts, outcomes }));
    if (!outcomes.every((item) => item.matched)) failed = true;
  } finally { fs.rmSync(userData, { recursive: true, force: true }); if (failed) app.exit(1); else if (app.isReady()) app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
