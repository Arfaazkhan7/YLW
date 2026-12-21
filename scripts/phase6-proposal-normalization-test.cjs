const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { CloudBrain } = require('../dist-electron/ai/cloud-brain.js');
const { AiSecretStore } = require('../dist-electron/ai/secret-store.js');
const { SettingsStore } = require('../dist-electron/settings.js');
const { SafeToolRegistry } = require('../dist-electron/local/tool-registry.js');

(async () => {
  await app.whenReady();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-proposal-normalize-'));
  app.setPath('userData', userData);
  try {
    const brain = new CloudBrain(new SettingsStore(), new AiSecretStore());
    const responses = [
      JSON.stringify({ steps: [
        { toolId: 'file.create-folder', input: { path: 'YLW_TEST_WORKSPACE/quarterly-plan' }, verification: 'Folder exists.' },
        { toolId: 'document.create', input: { path: 'YLW_TEST_WORKSPACE/quarterly-plan/plan.xlsx', format: 'xlsx', content: { headers: ['Item', 'Amount'], rows: [['Hosting', 40], ['Design', 60], ['Total', null]], formulas: { B4: '=SUM(B2:B3)' } } }, verification: 'Workbook and formula exist.' },
        { toolId: 'file.copy', input: { source: 'YLW_TEST_WORKSPACE/quarterly-plan/plan.xlsx', destination: 'YLW_TEST_WORKSPACE/quarterly-plan/plan-copy.xlsx' }, verification: 'Copy matches.' },
      ] }),
      JSON.stringify({ coversGoal: true, missingOutcomes: [] }),
    ];
    brain.streamVireonix = async () => responses.shift();
    const goal = 'Create the quarterly-plan folder in YLW_TEST_WORKSPACE, build the workbook with the requested rows and total formula, and save an exact copy beside it.';
    const registry = new SafeToolRegistry().list().map(({ id, title, permission, risk }) => ({ id, title, permission, risk }));
    const proposal = await brain.proposeTask(goal, registry);
    assert.ok(proposal);
    assert.deepEqual(proposal.steps.map((step) => step.toolId), ['file.create-folder', 'document.create', 'file.copy']);
    const sheet = proposal.steps[1].input;
    assert.equal(sheet.title, 'plan');
    assert.deepEqual(sheet.rows, [['Item', 'Amount'], ['Hosting', 40], ['Design', 60], ['Total', null]]);
    assert.deepEqual(sheet.formulas, [{ cell: 'B4', formula: '=SUM(B2:B3)' }]);
    assert.equal(Object.hasOwn(sheet, 'content'), false);
    console.log('Structured proposal normalization and registry validation: passed');
  } finally { fs.rmSync(userData, { recursive: true, force: true }); app.quit(); }
})().catch((error) => { console.error(error); app.exit(1); });
