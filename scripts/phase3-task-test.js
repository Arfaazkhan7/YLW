const assert = require('node:assert/strict');
const fs = require('node:fs');
const { unzipSync } = require('fflate');
const os = require('node:os');
const path = require('node:path');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SafeToolRegistry } = require('../dist-electron/local/tool-registry.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { accessibleControlConfirmation, isAccessibleControlAction } = require('../dist-electron/local/control-confirmation.js');
const { discoverBrowserProfiles, isSafeProfileId, matchBrowserProfiles } = require('../dist-electron/tasks/browser-profiles.js');

async function executeApproved(workflow, id) {
  let result = await workflow.execute(id);
  let confirmedStepId;
  while (result.status === 'awaiting-confirmation') {
    const step = result.steps.find((candidate) => candidate.status === 'awaiting-confirmation');
    assert.ok(step, 'A confirmed task must identify its pending step.');
    confirmedStepId = step.id;
    result = await workflow.execute(id, confirmedStepId);
  }
  while (result.status === 'awaiting-observer' || result.status === 'awaiting-confirmation') {
    const waitingStatus = result.status;
    const step = result.steps.find((candidate) => candidate.status === waitingStatus);
    assert.ok(step, 'A waiting task must identify its pending step.');
    if (waitingStatus === 'awaiting-confirmation') confirmedStepId = step.id;
    else workflow.recordObserverContact(id, step.id, 'Regression test supplied an explicit Observer contact receipt.');
    result = await workflow.execute(id, confirmedStepId);
  }
  return result;
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-phase3-'));
  const settings = { allowedDirectories: [root] };
  try {
    fs.writeFileSync(path.join(root, 'alpha.txt'), 'local only');
    fs.mkdirSync(path.join(root, 'machine-learning-project'));
    fs.writeFileSync(path.join(root, 'report-old.pdf'), 'old'); fs.writeFileSync(path.join(root, 'report-new.pdf'), 'new');
    fs.utimesSync(path.join(root, 'report-old.pdf'), new Date(1_000), new Date(1_000)); fs.utimesSync(path.join(root, 'report-new.pdf'), new Date(2_000), new Date(2_000));
    const skills = new LocalSkills(new RestrictedFilesystemPolicy());
    const controller = new AbortController();
    const discoveredLatest = await skills.execute('file.discover', { extension: '.pdf', latest: true, select: true }, { fileAccessEnabled: true, allowedDirectories: [root] }, new AbortController().signal);
    assert.equal(discoveredLatest.choices[0].label, 'report-new.pdf');
    assert.equal(path.basename(discoveredLatest.choices[0].target.path), 'report-new.pdf');
    const fuzzyFolder = await skills.execute('file.discover', { query: 'machine learning project', select: true }, { fileAccessEnabled: true, allowedDirectories: [root] }, new AbortController().signal);
    assert.equal(fuzzyFolder.choices[0].label, 'machine-learning-project');
    const search = await skills.execute('file.search', { root, query: 'alpha' }, settings, controller.signal);
    assert.equal(search.verified, true); assert.equal(search.data.results.length, 1);
    const read = await skills.execute('file.read-selected', { path: path.join(root, 'alpha.txt') }, settings, controller.signal);
    assert.equal(read.data.content, 'local only');
    const downloadIntent = new LocalIntentRouter().route(`download https://downloads.example.test/tool.exe to "${path.join(root, 'tool.exe')}"`);
    const downloadTask = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {}).plan(downloadIntent);
    assert.equal(downloadTask.steps[0].toolId, 'file.download');
    assert.equal(downloadTask.steps[0].input.url, 'https://downloads.example.test/tool.exe');
    assert.equal(downloadTask.steps[0].input.path, path.join(root, 'tool.exe'));
    const downloadRegistry = new SafeToolRegistry();
    assert.equal(Boolean(downloadRegistry.validate('file.download', { url: 'https://downloads.example.test/tool.exe', path: path.join(root, 'tool.exe') }).tool), true);
    assert.equal(Boolean(downloadRegistry.validate('file.download', { url: 'http://downloads.example.test/tool.exe', path: path.join(root, 'tool.exe') }).tool), false);
    assert.equal(Boolean(downloadRegistry.validate('perception.capture-screen', {}).tool), true);
    assert.equal(new SecurityEngine().evaluate('perception.capture-screen', {}, { screenCaptureEnabled: false }).allowed, false);
    assert.equal(new SecurityEngine().evaluate('perception.capture-screen', {}, { screenCaptureEnabled: true }).allowed, true);
    const screenTextIntent = new LocalIntentRouter().route('please read what is on my screen');
    assert.equal(new WorkflowEngine(new SecurityEngine(), skills, () => ({ screenCaptureEnabled: true }), () => {}).plan(screenTextIntent).steps[0].toolId, 'perception.capture-screen');
    const docs = [
      { format: 'docx', path: path.join(root, 'acceptance.docx'), title: 'Acceptance Report', content: 'A formatted document body.' },
      { format: 'xlsx', path: path.join(root, 'acceptance.xlsx'), title: 'Budget', rows: [['Item', 'Amount'], ['Rent', 1200], ['Food', 300], ['Total', null]], formulas: [{ cell: 'B4', formula: '=SUM(B2:B3)' }] },
      { format: 'pptx', path: path.join(root, 'acceptance.pptx'), title: 'Acceptance', slides: [{ title: 'Overview', body: 'First slide body.' }, { title: 'Results', body: 'Second slide body.' }] },
      { format: 'pdf', path: path.join(root, 'acceptance.pdf'), title: 'Acceptance PDF', content: 'A readable PDF body.' },
    ];
    const documentIntent = new LocalIntentRouter().route(`make a Word document called "Launch Plan" containing Product launch milestones at "${path.join(root, 'launch-plan.docx')}"`);
    const documentWorkflow = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const documentTask = documentWorkflow.plan(documentIntent);
    assert.equal(documentTask.steps[0].toolId, 'document.create');
    assert.equal(documentTask.steps[0].input.format, 'docx');
    assert.equal((await documentWorkflow.execute(documentTask.id)).status, 'completed');
    assert.ok(fs.existsSync(path.join(root, 'launch-plan.docx')));
    const sheetIntent = new LocalIntentRouter().route(`make an Excel spreadsheet called "Work Log" containing Person, Hours, Rate, Pay; Alice, 40, 25, =B2*C2; Bob, 30, 20, =B3*C3; Total, , , =SUM(D2:D3) at "${path.join(root, 'work-log.xlsx')}"`);
    const sheetWorkflow = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const sheetTask = sheetWorkflow.plan(sheetIntent);
    assert.equal(sheetTask.steps[0].toolId, 'document.create');
    assert.equal((await sheetWorkflow.execute(sheetTask.id)).status, 'completed');
    const workbookXml = Buffer.from(unzipSync(fs.readFileSync(path.join(root, 'work-log.xlsx')))['xl/worksheets/sheet1.xml']).toString('utf8');
    assert.match(workbookXml, /<f>B2\*C2<\/f>/);
    assert.match(workbookXml, /<f>SUM\(D2:D3\)<\/f>/);
    const composedFolder = path.join(root, 'composed-work');
    const composedFile = path.join(composedFolder, 'brief.docx');
    const composedCopy = path.join(composedFolder, 'brief-copy.docx');
    const composed = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const composedTask = composed.planProposal({ steps: [
      { toolId: 'file.create-folder', input: { path: composedFolder }, verification: 'The requested folder exists.' },
      { toolId: 'document.create', input: { format: 'docx', path: composedFile, title: 'Composed workflow', content: 'A new task combination.' }, verification: 'The DOCX contains the title and requested body.' },
      { toolId: 'file.copy', input: { source: composedFile, destination: composedCopy }, verification: 'The copy exists and matches the source.' },
    ] }, 'Create a folder, create a Word brief, then make a verified copy.');
    const composedResult = await composed.execute(composedTask.id);
    assert.equal(composedResult.status, 'completed', composedResult.message);
    assert.equal(composedResult.state.completedActions.length, 3);
    assert.deepEqual(fs.readFileSync(composedFile), fs.readFileSync(composedCopy));
    const perceived = await new LocalSkills(new RestrictedFilesystemPolicy(), { request: async (request) => request.operation === 'foreground'
      ? { Ok: true, Message: 'Foreground observed.', Data: { process: 'installer', title: 'Setup dialog', handle: 42, bounds: { x: 1, y: 2, width: 500, height: 400 } } }
      : { Ok: true, Message: 'Controls observed.', Data: [
        { name: 'Install progress 63%', controlType: 'ControlType.ProgressBar', visible: true, enabled: true },
        { name: 'Install failed. Retry required.', controlType: 'ControlType.Text', visible: true, enabled: true },
        { name: 'Next', controlType: 'ControlType.Button', visible: true, enabled: false },
      ] }, cancel: () => true }).execute('automation.inspect-screen', {}, { applicationControlEnabled: true }, new AbortController().signal);
    assert.equal(perceived.verified, true);
    assert.deepEqual(perceived.data.dialogs, ['Setup dialog']);
    assert.deepEqual(perceived.data.progressIndicators, ['Install progress 63%']);
    assert.deepEqual(perceived.data.errors, ['Install failed. Retry required.']);
    assert.equal(perceived.data.controls.find((control) => control.name === 'Next').enabled, false);
    const recovery = new WorkflowEngine(new SecurityEngine(), { execute: async (tool) => tool === 'automation.inspect-screen'
      ? { verified: true, message: 'UI refreshed.', data: { application: 'installer', title: 'Setup dialog', dialogs: ['Setup dialog'], errors: ['Install failed'] } }
      : { verified: false, message: 'The target control disappeared.' } }, () => ({ applicationControlEnabled: true }), () => {});
    const recoveryPlan = recovery.plan(new LocalIntentRouter().route('maximize the current window'));
    assert.equal((await recovery.execute(recoveryPlan.id)).status, 'awaiting-observer');
    recovery.recordObserverContact(recoveryPlan.id, recoveryPlan.steps[0].id);
    assert.equal((await recovery.execute(recoveryPlan.id, recoveryPlan.steps[0].id)).status, 'failed');
    const recoveredState = recovery.get(recoveryPlan.id).state;
    assert.equal(recoveredState.recoveryObservations[0].status, 'observed');
    assert.match(recovery.get(recoveryPlan.id).message, /Setup dialog/);
    assert.equal(recoveredState.remainingActions.length, 0);
    const thrownRecovery = new WorkflowEngine(new SecurityEngine(), { execute: async (tool) => tool === 'automation.inspect-screen'
      ? { verified: true, message: 'State refreshed after thrown native error.', data: { application: 'editor', title: 'Save As', dialogs: ['Save As'] } }
      : Promise.reject(new Error('Native automation failed unexpectedly.')) }, () => ({ applicationControlEnabled: true }), () => {});
    const thrownRecoveryPlan = thrownRecovery.plan(new LocalIntentRouter().route('maximize the current window'));
    assert.equal((await thrownRecovery.execute(thrownRecoveryPlan.id)).status, 'awaiting-observer');
    thrownRecovery.recordObserverContact(thrownRecoveryPlan.id, thrownRecoveryPlan.steps[0].id);
    const thrownRecoveryResult = await thrownRecovery.execute(thrownRecoveryPlan.id, thrownRecoveryPlan.steps[0].id);
    assert.equal(thrownRecoveryResult.status, 'failed');
    assert.match(thrownRecoveryResult.message, /Save As/);
    assert.equal(thrownRecoveryResult.state.recoveryObservations[0].status, 'observed');
    const timeoutSecurity = new SecurityEngine();
    timeoutSecurity.tools.get('automation.window-state').timeoutMs = 5;
    const timeoutRecovery = new WorkflowEngine(timeoutSecurity, { execute: async (tool) => tool === 'automation.inspect-screen'
      ? { verified: true, message: 'State refreshed after timeout.', data: { application: 'editor', title: 'Unexpected dialog', dialogs: ['Unexpected dialog'], errors: ['Operation timed out'] } }
      : new Promise(() => {}) }, () => ({ applicationControlEnabled: true }), () => {});
    const timeoutRecoveryPlan = timeoutRecovery.plan(new LocalIntentRouter().route('maximize the current window'));
    assert.equal((await timeoutRecovery.execute(timeoutRecoveryPlan.id)).status, 'awaiting-observer');
    timeoutRecovery.recordObserverContact(timeoutRecoveryPlan.id, timeoutRecoveryPlan.steps[0].id);
    const timeoutRecoveryResult = await timeoutRecovery.execute(timeoutRecoveryPlan.id, timeoutRecoveryPlan.steps[0].id);
    assert.equal(timeoutRecoveryResult.status, 'failed');
    assert.match(timeoutRecoveryResult.message, /Unexpected dialog/);
    assert.equal(timeoutRecoveryResult.state.recoveryObservations[0].status, 'observed');
    let timeoutRecoveryStarted;
    const timeoutRecoveryReady = new Promise((resolve) => { timeoutRecoveryStarted = resolve; });
    const cancellableTimeoutSecurity = new SecurityEngine();
    cancellableTimeoutSecurity.tools.get('automation.window-state').timeoutMs = 5;
    const cancellableTimeoutRecovery = new WorkflowEngine(cancellableTimeoutSecurity, { execute: async (tool) => {
      if (tool !== 'automation.inspect-screen') return new Promise(() => {});
      timeoutRecoveryStarted();
      return new Promise(() => {});
    } }, () => ({ applicationControlEnabled: true }), () => {});
    const cancellableTimeoutPlan = cancellableTimeoutRecovery.plan(new LocalIntentRouter().route('maximize the current window'));
    assert.equal((await cancellableTimeoutRecovery.execute(cancellableTimeoutPlan.id)).status, 'awaiting-observer');
    cancellableTimeoutRecovery.recordObserverContact(cancellableTimeoutPlan.id, cancellableTimeoutPlan.steps[0].id);
    const cancellableTimeoutRun = cancellableTimeoutRecovery.execute(cancellableTimeoutPlan.id, cancellableTimeoutPlan.steps[0].id);
    await timeoutRecoveryReady;
    assert.equal(cancellableTimeoutRecovery.cancel(cancellableTimeoutPlan.id), true);
    const cancelledTimeoutRecovery = await cancellableTimeoutRun;
    assert.equal(cancelledTimeoutRecovery.status, 'cancelled');
    assert.equal(cancelledTimeoutRecovery.state.recoveryObservations[0].status, 'blocked');
    let recoveryStarted;
    const recoveryReady = new Promise((resolve) => { recoveryStarted = resolve; });
    const cancelDuringRecovery = new WorkflowEngine(new SecurityEngine(), { execute: async (tool) => {
      if (tool !== 'automation.inspect-screen') return { verified: false, message: 'The target control disappeared.' };
      recoveryStarted();
      return new Promise(() => {});
    } }, () => ({ applicationControlEnabled: true }), () => {});
    const cancelRecoveryPlan = cancelDuringRecovery.plan(new LocalIntentRouter().route('maximize the current window'));
    assert.equal((await cancelDuringRecovery.execute(cancelRecoveryPlan.id)).status, 'awaiting-observer');
    cancelDuringRecovery.recordObserverContact(cancelRecoveryPlan.id, cancelRecoveryPlan.steps[0].id);
    const runningRecovery = cancelDuringRecovery.execute(cancelRecoveryPlan.id, cancelRecoveryPlan.steps[0].id);
    await recoveryReady;
    assert.equal(cancelDuringRecovery.cancel(cancelRecoveryPlan.id), true);
    assert.equal((await runningRecovery).status, 'cancelled');
    assert.equal(cancelDuringRecovery.get(cancelRecoveryPlan.id).state.recoveryObservations[0].status, 'blocked');
    const convertedPdf = path.join(root, 'launch-plan.pdf');
    const convertIntent = new LocalIntentRouter().route(`convert "${path.join(root, 'launch-plan.docx')}" to "${convertedPdf}"`);
    const convertWorkflow = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const convertTask = convertWorkflow.plan(convertIntent);
    assert.equal(convertTask.steps[0].toolId, 'document.convert-to-pdf');
    const conversion = await convertWorkflow.execute(convertTask.id);
    assert.equal(conversion.status, 'completed', conversion.message);
    assert.equal(fs.readFileSync(convertedPdf).subarray(0, 5).toString(), '%PDF-');
    for (const document of docs) {
      const made = await skills.execute('document.create', document, { fileAccessEnabled: true, allowedDirectories: [root] }, new AbortController().signal);
      assert.equal(made.verified, true, made.message);
      assert.ok(fs.statSync(document.path).size > 100);
      assert.equal(made.data.format, document.format);
      assert.equal(made.data.sha256.length, 64);
      const generated = fs.readFileSync(document.path);
      if (document.format === 'xlsx') {
        const packageParts = unzipSync(generated);
        const sheet = Buffer.from(packageParts['xl/worksheets/sheet1.xml']).toString('utf8');
        assert.match(sheet, /<f>SUM\(B2:B3\)<\/f>/);
        assert.match(Buffer.from(packageParts['xl/workbook.xml']).toString('utf8'), /fullCalcOnLoad="1"/);
      } else if (document.format === 'pptx') {
        const packageParts = unzipSync(generated);
        assert.ok(Object.keys(packageParts).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length === 2);
      } else if (document.format === 'pdf') assert.equal(generated.subarray(0, 5).toString(), '%PDF-');
      else assert.match(Buffer.from(unzipSync(generated)['word/document.xml']).toString('utf8'), /formatted document body/);
    }
    const copy = await skills.execute('file.copy', { source: path.join(root, 'alpha.txt'), destination: path.join(root, 'copy.txt') }, settings, controller.signal);
    assert.equal(copy.verified, true); assert.equal(fs.readFileSync(path.join(root, 'copy.txt'), 'utf8'), 'local only');
    const created = await skills.execute('file.create-empty', { path: path.join(root, 'new.txt') }, settings, controller.signal);
    assert.equal(created.verified, true); assert.equal(fs.statSync(path.join(root, 'new.txt')).size, 0);
    await assert.rejects(() => skills.execute('file.create-empty', { path: path.join(root, 'new.txt') }, settings, controller.signal));
    const policy = new RestrictedFilesystemPolicy();
    assert.equal(policy.evaluate(root, [root], 'delete').allowed, false);
    assert.equal(policy.evaluate(path.join(root, 'new.txt'), [root], 'delete').allowed, true);
    assert.equal(policy.evaluate(path.join(root, '..', 'outside.txt'), [root], 'delete').allowed, false);
    const fileIntent = new LocalIntentRouter().route('create file "D:\\Work\\notes.txt"');
    assert.equal(fileIntent.kind, 'file-operation');
    assert.equal(fileIntent.entities.fileName, 'D:\\Work\\notes.txt');
    const latestPdfIntent = new LocalIntentRouter().route('open my latest PDF');
    assert.equal(latestPdfIntent.entities.action, 'open-latest');
    assert.equal(latestPdfIntent.entities.fileType, 'pdf');
    const latestPdfWorkflow = new WorkflowEngine(new SecurityEngine(), { execute: async (tool, input) => tool === 'file.discover' ? { verified: true, message: 'Choose the latest PDF.', choices: [{ id: path.join(root, 'latest.pdf'), label: 'latest.pdf', target: { path: path.join(root, 'latest.pdf') } }] } : { verified: input.path === path.join(root, 'latest.pdf'), message: 'PDF opening verified.' } }, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const latestPdfPlan = latestPdfWorkflow.plan(latestPdfIntent);
    assert.deepEqual(latestPdfPlan.steps.map((step) => step.toolId), ['file.discover', 'file.open']);
    assert.equal((await latestPdfWorkflow.execute(latestPdfPlan.id)).status, 'awaiting-selection');
    const latestPdfConfirmation = await latestPdfWorkflow.resume(latestPdfPlan.id, path.join(root, 'latest.pdf'));
    assert.equal(latestPdfConfirmation.status, 'awaiting-confirmation');
    assert.equal(latestPdfWorkflow.recordObserverContact(latestPdfPlan.id, latestPdfPlan.steps[1].id), true, 'Opening a selected file requires a verified Observer receipt before the registered handler runs.');
    assert.equal((await latestPdfWorkflow.execute(latestPdfPlan.id, latestPdfPlan.steps[1].id)).status, 'completed');
    const presentationIntent = new LocalIntentRouter().route('find my presentation');
    assert.equal(presentationIntent.kind, 'file-search'); assert.equal(presentationIntent.entities.fileType, 'pptx');
    const approvedFolderReadme = new LocalIntentRouter().route('Find a README file in my approved folders.');
    assert.equal(approvedFolderReadme.kind, 'file-search');
    assert.equal(approvedFolderReadme.entities.fileName, 'README');
    assert.equal(approvedFolderReadme.entities.folder, undefined, 'Approved-directory language must not become a literal relative path.');
    const currentForegroundFocus = new LocalIntentRouter().route('Focus the current foreground window.');
    assert.equal(currentForegroundFocus.entities.action, 'inspect-foreground', 'The already-focused foreground window should be verified through read-only observation.');
    const browserConceptQuestion = new LocalIntentRouter().route('Can you explain how a web browser stores bookmarks?');
    assert.equal(browserConceptQuestion.kind, 'information', 'Conceptual browser questions must stay on YLW’s informational chat route.');
    const findPresentation = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'Found matching presentations.', choices: [{ id: 'one', label: 'project.pptx', description: 'D:\\Work\\project.pptx', target: { path: 'D:\\Work\\project.pptx', completeOnSelect: true } }] }) }, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const presentationTask = findPresentation.plan(presentationIntent);
    assert.equal((await findPresentation.execute(presentationTask.id)).status, 'awaiting-selection');
    const selectedPresentation = await findPresentation.resume(presentationTask.id, 'one');
    assert.equal(selectedPresentation.status, 'completed'); assert.equal(selectedPresentation.selectedTarget.id, 'one');
    const chainedFind = new WorkflowEngine(new SecurityEngine(), { execute: async (tool) => tool === 'file.discover' ? { verified: true, message: 'Found presentations.', choices: [{ id: 'one', label: 'deck.pptx', target: { path: 'D:\\deck.pptx', completeOnSelect: true } }] } : { verified: true, message: 'Calculator opened.' } }, () => ({ fileAccessEnabled: true, applicationControlEnabled: true, allowedDirectories: [root] }), () => {});
    const chainedFindTask = chainedFind.plan(new LocalIntentRouter().route('find my presentation then open calculator'));
    assert.equal((await chainedFind.execute(chainedFindTask.id)).status, 'awaiting-selection');
    const chainedFindApproval = await chainedFind.resume(chainedFindTask.id, 'one');
    assert.equal(chainedFindApproval.status, 'awaiting-observer', 'Opening an application uses the Observer launcher gate without an extra ordinary-action confirmation.');
    chainedFind.recordObserverContact(chainedFindTask.id, chainedFindTask.steps[1].id);
    assert.equal((await chainedFind.execute(chainedFindTask.id, chainedFindTask.steps[1].id)).status, 'completed');
    const sixActions = 'open calculator then open notepad then open explorer then open chrome then close chrome then open calculator';
    assert.equal(new LocalIntentRouter().route(sixActions).steps.length, 6, 'The complete supported six-step request must be retained.');
    const sevenActions = `${sixActions} then open notepad`;
    const sevenIntent = new LocalIntentRouter().route(sevenActions);
    assert.equal(sevenIntent.kind, 'unsupported', 'Requests beyond the local six-step bound must not be truncated.');
    assert.match(sevenIntent.clarification, /more than six separate actions/);
    let overLimitProviderCalls = 0;
    const overLimitWorkflow = new WorkflowEngine(new SecurityEngine(), { execute: async () => { throw new Error('No over-limit action may execute.'); } }, () => ({ applicationControlEnabled: true, browserAutomationEnabled: true }), () => {});
    const overLimitPlanner = new TaskPlanningService(new LocalIntentRouter(), { proposeTask: async () => { overLimitProviderCalls += 1; return null; }, understandTask: async () => null, classifyComputerTask: async () => null }, new SecurityEngine(), overLimitWorkflow);
    const overLimitTask = await overLimitPlanner.plan(sevenActions);
    assert.equal(overLimitTask.status, 'awaiting-clarification');
    assert.equal(overLimitProviderCalls, 0, 'The provider must not silently replace a task whose seventh action exceeded the bound.');
    let conceptualClassificationCalls = 0;
    const conceptualPlanner = new TaskPlanningService(new LocalIntentRouter(), { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => { conceptualClassificationCalls += 1; return { computerTask: true }; } }, new SecurityEngine(), overLimitWorkflow);
    const conceptualTask = await conceptualPlanner.plan('Can you explain how a web browser stores bookmarks?');
    assert.equal(conceptualTask.title, 'information');
    assert.equal(conceptualClassificationCalls, 0, 'Conceptual chat questions must bypass the computer-use classifier.');
    let currentFocusVisualPlans = 0;
    const currentFocusWorkflow = { visualReasoningAvailable: () => true, planVisualGoal: () => { currentFocusVisualPlans += 1; return { title: 'unexpected-visual-plan' }; }, plan: (intent) => ({ title: intent.kind, intent }) };
    const currentFocusPlanner = new TaskPlanningService(new LocalIntentRouter(), { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => null }, new SecurityEngine(), currentFocusWorkflow);
    const currentFocusTask = await currentFocusPlanner.plan('Focus the current foreground window.');
    assert.equal(currentFocusTask.title, 'application-control');
    assert.equal(currentFocusVisualPlans, 0, 'The current foreground window is verified through the read-only route, not the adaptive visual interaction loop.');
    const projectFolderIntent = new LocalIntentRouter().route('open my Downloads folder');
    assert.equal(projectFolderIntent.entities.action, 'open-matching'); assert.equal(projectFolderIntent.entities.fileName, 'Downloads');
    assert.deepEqual(new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'ok' }) }, () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {}).plan(projectFolderIntent).steps.map((step) => step.toolId), ['file.discover', 'file.open']);
    const vscodeProjectIntent = new LocalIntentRouter().route('open my YLW project in VS Code');
    assert.equal(vscodeProjectIntent.entities.action, 'open-project'); assert.equal(vscodeProjectIntent.entities.fileName, 'YLW');
    assert.deepEqual(new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'ok' }) }, () => ({ fileAccessEnabled: true, applicationControlEnabled: true, allowedDirectories: [root] }), () => {}).plan(vscodeProjectIntent).steps.map((step) => step.toolId), ['file.discover', 'application.open-project']);
    const windowPlan = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'ok' }) }, () => ({ applicationControlEnabled: true }), () => {}).plan(new LocalIntentRouter().route('maximize active window'));
    assert.equal(windowPlan.steps[0].toolId, 'automation.window-state');
    const windowRouter = new LocalIntentRouter();
    assert.equal(windowRouter.route('show installed applications').entities.action, 'discover-applications');
    assert.equal(windowRouter.route('list open windows').entities.action, 'list-windows');
    assert.equal(windowRouter.route('what windows are open').cloudAllowed, false);
    assert.equal(windowRouter.route('switch to notepad').entities.application, 'notepad');
    const windowWorkflow = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ applicationControlEnabled: true }), () => {});
    assert.equal(windowWorkflow.plan(windowRouter.route('list open windows')).steps[0].toolId, 'application.list-windows');
    assert.equal(windowWorkflow.plan(windowRouter.route('show installed applications')).steps[0].toolId, 'application.discover');
    const clarificationRouter = new LocalIntentRouter();
    const imperfectEnglish = [
      'Open the Calculator application.',
      'Opn the Calclator app plz.',
      'Can you bring up the calculator so I can do some sums?',
      'Start calc.',
      "I'd like to open up the Calculator for me.",
      'Could u plz start up calc?',
      'Would you mind launching the calculator?',
      'Run Calculator.',
      'I need you to run calc.',
    ].map((request) => new LocalIntentRouter().route(request));
    if (!imperfectEnglish.every((intent) => intent.kind === 'application-control' && intent.entities.action === 'open' && intent.entities.application?.toLowerCase() === 'calculator')) console.log('English routing diagnostics:', imperfectEnglish.map(({ kind, entities }) => ({ kind, action: entities.action, application: entities.application })));
    assert.deepEqual(imperfectEnglish.map((intent) => intent.entities.application?.toLowerCase()), Array(9).fill('calculator'));
    assert.equal(imperfectEnglish.every((intent) => intent.kind === 'application-control' && intent.entities.action === 'open'), true);
    const followUpRouter = new LocalIntentRouter();
    const followUpFilePath = path.join(root, 'context-follow-up.txt');
    const fileFollowUp = new WorkflowEngine(new SecurityEngine(), skills, () => ({ fileAccessEnabled: true, applicationControlEnabled: true, allowedDirectories: [root] }), () => {}).plan(followUpRouter.route(`create a text file at "${followUpFilePath}" then open it`));
    assert.deepEqual(fileFollowUp.steps.map((step) => step.toolId), ['file.create-empty', 'file.open']);
    assert.equal(fileFollowUp.steps[1].input.path, followUpFilePath, 'A file pronoun must resolve to the preceding created path.');
    const appFollowUp = followUpRouter.route('open calculator then close it');
    assert.equal(appFollowUp.steps[1].entities.application, 'calculator');
    assert.equal(appFollowUp.steps[1].entities.action, 'close');
    const conversationalFollowUpRouter = new LocalIntentRouter();
    conversationalFollowUpRouter.route('open calculator');
    const separateTurnFollowUp = conversationalFollowUpRouter.route('close it');
    assert.equal(separateTurnFollowUp.entities.application, 'calculator', 'A pronoun must not replace a remembered application target.');
    assert.equal(separateTurnFollowUp.entities.action, 'close');
    const fileReferenceRouter = new LocalIntentRouter();
    const rememberedFilePath = path.join(root, 'remembered-context.txt');
    fileReferenceRouter.route(`create a text file at "${rememberedFilePath}"`);
    const openRememberedFile = fileReferenceRouter.route('open it');
    assert.equal(openRememberedFile.kind, 'file-operation');
    assert.equal(openRememberedFile.entities.fileName, rememberedFilePath);
    assert.equal(openRememberedFile.entities.action, 'open');
    fileReferenceRouter.route(`create a text file at "${rememberedFilePath}"`);
    const questionAboutFile = fileReferenceRouter.route('what is it?');
    assert.ok(['conversation', 'information'].includes(questionAboutFile.kind), 'A descriptive question about the prior target must not be replayed as a computer action.');
    const clarificationEngine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'Calculator opened and verified.' }) }, () => ({ applicationControlEnabled: true }), () => {});
    const clarificationTask = clarificationEngine.plan({ kind: 'ambiguous-task', confidence: .3, entities: {}, steps: [{ kind: 'ambiguous-task', action: 'ambiguous-task', entities: {} }], cloudAllowed: false, clarification: 'Which application should I open?' }, 'Open the application');
    assert.equal(clarificationTask.status, 'awaiting-clarification');
    const clarified = clarificationEngine.clarify(clarificationTask.id, 'Calculator', clarificationRouter.route('open calculator'));
    assert.equal(clarified.id, clarificationTask.id);
    assert.equal(clarified.status, 'queued');
    assert.match(clarified.originalRequest, /Open the application[\s\S]*Clarification: Calculator/);
    const clarifiedApproval = await clarificationEngine.execute(clarificationTask.id);
    assert.equal(clarifiedApproval.status, 'awaiting-observer');
    clarificationEngine.recordObserverContact(clarificationTask.id, clarifiedApproval.steps[0].id);
    assert.equal((await clarificationEngine.execute(clarificationTask.id, clarifiedApproval.steps[0].id)).status, 'completed');
    const cancelledClarification = clarificationEngine.plan({ kind: 'ambiguous-task', confidence: .3, entities: {}, steps: [{ kind: 'ambiguous-task', action: 'ambiguous-task', entities: {} }], cloudAllowed: false, clarification: 'Which file?' }, 'Open my file');
    assert.equal(clarificationEngine.cancelPending(cancelledClarification.id), true);
    assert.equal(clarificationEngine.get(cancelledClarification.id).status, 'cancelled');
    const embodiedSwitch = windowWorkflow.plan(windowRouter.route('switch to notepad'));
    assert.equal(embodiedSwitch.steps[0].toolId, 'automation.window-state');
    assert.deepEqual(embodiedSwitch.steps[0].input, { application: 'notepad', target: { controlType: 'window' }, windowState: 'normal' });
    const dynamicAutomationCalls = [];
    const dynamicAutomation = { request: async (request) => { dynamicAutomationCalls.push(request); return request.operation === 'windows' ? { Ok: true, Data: [{ handle: 77, process: 'blender', title: 'Blender - Scene', bounds: { X: 1, Y: 2, Width: 3, Height: 4 } }] } : { Ok: true, Message: 'Focused.' }; } };
    const dynamicWindowSkills = new LocalSkills(new RestrictedFilesystemPolicy(), dynamicAutomation);
    const dynamicWindowResult = await dynamicWindowSkills.execute('application.switch', { application: 'Blender' }, { applicationControlEnabled: true }, new AbortController().signal);
    assert.equal(dynamicWindowResult.verified, true);
    assert.equal(dynamicAutomationCalls[1].handle, 77);
    const activationRequests = [];
    const activationSkills = new LocalSkills(new RestrictedFilesystemPolicy(), { request: async (request) => { activationRequests.push(request); return { Ok: true, Message: 'Activated and postcondition verified.', Data: { verified: 'postcondition' } }; } });
    const activationResult = await activationSkills.execute('automation.invoke', { handle: 77, target: { automationId: 'apply', controlType: 'button' }, verification: { target: { name: 'Settings' }, name: 'Applied' } }, { applicationControlEnabled: true }, new AbortController().signal);
    assert.equal(activationResult.verified, true);
    assert.equal(activationRequests[0].operation, 'activate', 'Confirmed generic invocations must use the safe UIA activation path for buttons without InvokePattern.');
    assert.equal(activationRequests[0].verification.name, 'Applied');
    let chosenWindow;
    const windowSelectionFlow = new WorkflowEngine(new SecurityEngine(), { execute: async (_tool, input) => {
      if (typeof input.handle !== 'number') return { verified: true, message: 'Select a visible window.', choices: [{ id: '42', label: 'Notepad — notes.txt', description: 'notepad window', target: { handle: 42 } }, { id: '43', label: 'Notepad — todo.txt', description: 'notepad window', target: { handle: 43 } }] };
      chosenWindow = input.handle; return { verified: true, message: 'Selected window focused.' };
    } }, () => ({ applicationControlEnabled: true }), () => {});
    const windowSelectionTask = windowSelectionFlow.plan(windowRouter.route('switch to notepad'));
    assert.equal((await windowSelectionFlow.execute(windowSelectionTask.id)).status, 'awaiting-observer');
    windowSelectionFlow.recordObserverContact(windowSelectionTask.id, windowSelectionTask.steps[0].id);
    assert.equal((await windowSelectionFlow.execute(windowSelectionTask.id, windowSelectionTask.steps[0].id)).status, 'awaiting-selection');
    const selectedWindowApproval = await windowSelectionFlow.resume(windowSelectionTask.id, '43');
    assert.equal(selectedWindowApproval.status, 'awaiting-observer');
    windowSelectionFlow.recordObserverContact(windowSelectionTask.id, windowSelectionTask.steps[0].id);
    assert.equal((await windowSelectionFlow.execute(windowSelectionTask.id, windowSelectionTask.steps[0].id)).status, 'completed');
    assert.equal(chosenWindow, 43);
    const closePlan = windowWorkflow.plan(windowRouter.route('close notepad'));
    assert.equal(closePlan.steps[0].toolId, 'application.close');
    assert.equal((await windowWorkflow.execute(closePlan.id)).status, 'awaiting-confirmation');
    windowWorkflow.recordObserverContact(closePlan.id, closePlan.steps[0].id);
    assert.equal((await windowWorkflow.execute(closePlan.id, closePlan.steps[0].id)).status, 'completed');
    const doubleClose = windowWorkflow.plan(windowRouter.route('close notepad then close calculator'));
    assert.equal((await windowWorkflow.execute(doubleClose.id)).status, 'awaiting-confirmation');
    windowWorkflow.recordObserverContact(doubleClose.id, doubleClose.steps[0].id);
    const afterFirstApproval = await windowWorkflow.execute(doubleClose.id, doubleClose.steps[0].id);
    assert.equal(afterFirstApproval.status, 'awaiting-confirmation');
    assert.equal(afterFirstApproval.steps[1].status, 'awaiting-confirmation');
    windowWorkflow.recordObserverContact(doubleClose.id, doubleClose.steps[1].id);
    assert.equal((await windowWorkflow.execute(doubleClose.id, doubleClose.steps[1].id)).status, 'completed');
    const switchIntent = windowRouter.route('switch to calculator');
    const switchPlan = windowWorkflow.plan(switchIntent);
    assert.equal(switchIntent.kind, 'application-control');
    assert.equal(switchPlan.steps[0].toolId, 'automation.window-state');
    assert.deepEqual(switchPlan.steps[0].input, { application: 'calculator', target: { controlType: 'window' }, windowState: 'normal' });
    const controlRegistry = new SafeToolRegistry();
    assert.equal(isAccessibleControlAction('automation.select-tab'), true);
    assert.equal(isAccessibleControlAction('automation.scroll'), true);
    assert.equal(isAccessibleControlAction('automation.window-state'), true);
    assert.equal(isAccessibleControlAction('automation.move-pointer'), true);
    const pcManagerPrompt = accessibleControlConfirmation('automation.click', { target: { namePrefix: 'Deep cleanup' }, verification: { target: { name: 'Microsoft PC Manager' } } });
    assert.match(pcManagerPrompt, /PC Manager actions can delete important files/);
    assert.match(pcManagerPrompt, /control "Deep cleanup" in "Microsoft PC Manager"/);
    assert.match(pcManagerPrompt, /Approve this action only\. YLW will ask you again before every later PC Manager control action/);
    const pcManagerProcessPrompt = accessibleControlConfirmation('automation.invoke', { target: { name: 'Run cleanup' }, verification: { target: { process: 'PCManager.exe' } } });
    assert.match(pcManagerProcessPrompt, /PC Manager actions can delete important files/);
    assert.match(pcManagerProcessPrompt, /in PC Manager/);
    const visibleControlActions = ['automation.click', 'automation.invoke', 'automation.select-tab', 'automation.set-value', 'automation.drag-drop', 'automation.key-chord', 'automation.scroll', 'automation.window-state', 'automation.move-pointer'];
    for (const toolId of visibleControlActions) {
      assert.equal(isAccessibleControlAction(toolId), true, `${toolId} must use the permission-checked Observer interaction path.`);
      assert.match(accessibleControlConfirmation(toolId, { target: { name: 'Continue' }, verification: { target: { name: 'Microsoft PC Manager' } } }), /Approve this action only/);
    }
    const confirmationInputs = {
      'automation.click': { target: { name: 'Continue', controlType: 'button' }, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, name: 'Done' } },
      'automation.invoke': { target: { name: 'Continue', controlType: 'button' }, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, name: 'Done' } },
      'automation.select-tab': { target: { name: 'General', controlType: 'tabitem' }, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, selected: true } },
      'automation.set-value': { target: { name: 'Search', controlType: 'edit' }, text: 'safe query', verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, value: 'safe query' } },
      'automation.drag-drop': { target: { name: 'File', controlType: 'listitem' }, destinationTarget: { name: 'Folder', controlType: 'listitem' }, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, name: 'Moved' } },
      'automation.key-chord': { target: { name: 'Search', controlType: 'edit' }, keys: ['ENTER'], verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, value: 'done' } },
      'automation.scroll': { target: { name: 'Document list', controlType: 'listitem' }, direction: 'down' },
      'automation.window-state': { application: 'Microsoft PC Manager', target: { controlType: 'window' }, windowState: 'normal' },
      'automation.move-pointer': { target: { name: 'Help', controlType: 'button' } },
    };
    for (const toolId of visibleControlActions) {
      assert.equal(new SecurityEngine(controlRegistry).evaluate(toolId, confirmationInputs[toolId], { applicationControlEnabled: true }).requiresConfirmation, false, `${toolId} should use the enabled permission for an ordinary target.`);
    }
    assert.equal(new SecurityEngine(controlRegistry).evaluate('application.open', { application: 'unlisted ordinary utility' }, { applicationControlEnabled: true }).requiresConfirmation, false, 'Ordinary app launch is authorized without an application-name allowlist.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.navigate', { browser: 'chrome', url: 'https://example.com' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Public HTTPS navigation uses the enabled browser permission.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.youtube-search', { browser: 'chrome', query: 'public video query' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Public search uses the enabled browser permission.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.youtube-play-first', { browser: 'chrome' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Public media playback uses the enabled browser permission.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.youtube-play-video', { browser: 'chrome', titlePrefix: 'Public video' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Public media selection uses the enabled browser permission.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.new-tab', { browser: 'chrome' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Opening a browser tab uses the enabled browser permission.');
    assert.equal(new SecurityEngine(controlRegistry).evaluate('browser.select-tab', { browser: 'chrome', titlePrefix: 'Public page' }, { browserAutomationEnabled: true }).requiresConfirmation, false, 'Selecting an ordinary browser tab uses the enabled browser permission.');
    const tabSelectionGate = new SecurityEngine(controlRegistry).evaluate('automation.select-tab', { target: { name: 'Cleanup', controlType: 'tabitem' } }, { applicationControlEnabled: true });
    assert.equal(tabSelectionGate.requiresConfirmation, true, 'Selecting a PC Manager page must require its own confirmation.');
    let pcManagerControlActions = 0;
    const pcManagerClickFlow = new WorkflowEngine(new SecurityEngine(controlRegistry), { execute: async () => { pcManagerControlActions += 1; return { verified: true, message: 'Control action executed.' }; } }, () => ({ applicationControlEnabled: true }), () => {});
    const pcManagerClick = (name) => ({ toolId: 'automation.click', input: { target: { namePrefix: name, controlType: 'button' }, verification: { target: { name: 'Microsoft PC Manager', controlType: 'window' }, name: 'Microsoft PC Manager' } } });
    const pcManagerPlan = pcManagerClickFlow.planProposal({ steps: [pcManagerClick('Deep cleanup'), pcManagerClick('Custom cleanup')] }, 'Inspect PC Manager cleanup choices.');
    assert.equal((await pcManagerClickFlow.execute(pcManagerPlan.id)).status, 'awaiting-confirmation');
    assert.equal(pcManagerControlActions, 0, 'The first PC Manager click must not execute before confirmation.');
    const pcManagerApproved = await pcManagerClickFlow.execute(pcManagerPlan.id, pcManagerPlan.steps[0].id);
    assert.equal(pcManagerApproved.status, 'awaiting-observer', 'Confirmation alone cannot execute a visible control before Observer contact.');
    assert.equal(pcManagerControlActions, 0, 'No click may run while its Observer contact receipt is missing.');
    pcManagerClickFlow.recordObserverContact(pcManagerPlan.id, pcManagerPlan.steps[0].id);
    const afterFirstClickApproval = await pcManagerClickFlow.execute(pcManagerPlan.id, pcManagerPlan.steps[0].id);
    assert.equal(afterFirstClickApproval.status, 'awaiting-confirmation', 'A separate confirmation is required before the next PC Manager click.');
    assert.equal(afterFirstClickApproval.steps[1].status, 'awaiting-confirmation');
    assert.equal(pcManagerControlActions, 1, 'Only the individually approved PC Manager click may execute; the next remains gated.');
    const afterSecondApproval = await pcManagerClickFlow.execute(pcManagerPlan.id, pcManagerPlan.steps[1].id);
    assert.equal(afterSecondApproval.status, 'awaiting-observer');
    assert.equal(pcManagerControlActions, 1, 'Second sensitive click waits for its own Observer contact too.');
    pcManagerClickFlow.recordObserverContact(pcManagerPlan.id, pcManagerPlan.steps[1].id);
    assert.equal((await pcManagerClickFlow.execute(pcManagerPlan.id, pcManagerPlan.steps[1].id)).status, 'completed');
    assert.equal(pcManagerControlActions, 2);
    const blocked = await skills.execute('file.read-selected', { path: path.join(root, '..', 'outside.txt') }, settings, controller.signal);
    assert.equal(blocked.verified, false);
    assert.equal(new SafeToolRegistry().validate('shell.exec', {}).tool, undefined);
    const registry = new SafeToolRegistry();
    assert.equal(registry.validate('browser.open-public', { url: 'https://example.com', browser: 'chrome', profileId: '../Default' }).tool, undefined);
    assert.equal(registry.validate('browser.open-public', { url: 'file:///private', browser: 'chrome' }).tool, undefined);
    assert.equal(isSafeProfileId('Profile 3'), true);
    assert.equal(isSafeProfileId('../Profile 3'), false);
    const browserIntent = new LocalIntentRouter().route('Open youtube.com in Chrome profile 3');
    assert.equal(browserIntent.kind, 'browser-operation');
    assert.equal(browserIntent.entities.browser, 'chrome');
    assert.equal(browserIntent.entities.profileId, 'Profile 3');
    const namedProfileIntent = new LocalIntentRouter().route('Open Arfa profile in Chrome and open YouTube');
    assert.equal(namedProfileIntent.entities.profileId, 'Arfa');
    assert.equal(new SafeToolRegistry().validate('browser.open-public', { url: 'https://youtube.com', browser: 'chrome', profileId: 'Arfa' }).tool?.id, 'browser.open-public');
    assert.equal(new SafeToolRegistry().validate('browser.open-public', { url: 'https://youtube.com', browser: 'chrome', profileId: '..\\Local State' }).tool, undefined);
    const namedProfilePlan = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ browserAutomationEnabled: true }), () => {}).plan(namedProfileIntent);
    assert.equal(namedProfilePlan.steps[0].toolId, 'browser.open-public');
    assert.equal(namedProfilePlan.steps[0].input.profileId, 'Arfa');
    const combinedBrowserIntent = new LocalIntentRouter().route('Open Chrome and open YouTube');
    const combinedBrowserPlan = new WorkflowEngine(new SecurityEngine(), { execute: async (_tool, input) => ({ verified: true, message: String(input.application ?? input.url) }) }, () => ({ applicationControlEnabled: true, browserAutomationEnabled: true }), () => {}).plan(combinedBrowserIntent);
    assert.deepEqual(combinedBrowserPlan.steps.map((step) => step.toolId), ['browser.discover-profiles', 'browser.open-public']);
    assert.equal(combinedBrowserPlan.steps[1].input.url, 'https://youtube.com');
    assert.equal(combinedBrowserPlan.steps[0].input.browser, 'chrome');
    assert.equal(combinedBrowserPlan.steps[0].input.select, true, 'Profile discovery must wait for selection when it feeds a later browser action.');
    const browserListPlan = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'Found 1 browser profile: Personal (Chrome).', data: { profiles: [{ profileId: 'Default', browser: 'chrome' }] } }) }, () => ({ browserAutomationEnabled: true }), () => {}).plan(new LocalIntentRouter().route('Show my browser profiles'), 'Show my browser profiles');
    assert.equal(browserListPlan.steps[0].toolId, 'browser.discover-profiles');
    assert.equal(browserListPlan.steps[0].input.select, undefined, 'A standalone profile-list request must return results without asking for selection.');
    assert.ok(new SafeToolRegistry().validate('browser.discover-profiles', { browser: 'chrome', select: true }).tool, 'The explicit chained-task profile-selection flag must pass the registered tool schema.');
    const profileLifecycleCalls = [];
    const profileLifecycle = new WorkflowEngine(new SecurityEngine(), { execute: async (tool, input) => {
      profileLifecycleCalls.push({ tool, ...input });
      return tool === 'browser.discover-profiles'
        ? { verified: true, message: 'Choose a Chrome profile.', choices: [{ id: 'Default', label: 'Personal', description: 'Chrome profile' }] }
        : { verified: true, message: `Opened ${input.url} with ${input.profileId}.` };
    } }, () => ({ browserAutomationEnabled: true }), () => {});
    const profileTask = profileLifecycle.plan(combinedBrowserIntent, 'Open Chrome and open YouTube');
    const waitingForProfile = await profileLifecycle.execute(profileTask.id);
    assert.equal(waitingForProfile.status, 'awaiting-selection');
    assert.equal(waitingForProfile.originalRequest, 'Open Chrome and open YouTube');
    assert.equal(waitingForProfile.choices[0].label, 'Personal');
    const resumedProfileTask = await profileLifecycle.resume(profileTask.id, 'Default');
    assert.equal(resumedProfileTask.status, 'awaiting-observer', 'Launching a browser profile requires Observer contact before opening the public destination.');
    profileLifecycle.recordObserverContact(profileTask.id, resumedProfileTask.steps[1].id);
    const observedProfileTask = await profileLifecycle.execute(profileTask.id, resumedProfileTask.steps[1].id);
    assert.equal(observedProfileTask.status, 'completed');
    assert.deepEqual(profileLifecycleCalls.map((call) => call.tool), ['browser.discover-profiles', 'browser.open-public']);
    assert.equal(profileLifecycleCalls[1].profileId, 'Default');
    const cancelProfileTask = profileLifecycle.plan(combinedBrowserIntent);
    assert.equal((await profileLifecycle.execute(cancelProfileTask.id)).status, 'awaiting-selection');
    assert.equal(profileLifecycle.cancelPending(cancelProfileTask.id), true);
    assert.equal(profileLifecycle.get(cancelProfileTask.id).status, 'cancelled');
    const combinedBrowserThen = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ applicationControlEnabled: true, browserAutomationEnabled: true }), () => {}).plan(new LocalIntentRouter().route('Open Chrome and then open YouTube'));
    assert.deepEqual(combinedBrowserThen.steps.map((step) => step.toolId), ['browser.discover-profiles', 'browser.open-public']);
    const tabRouter = new LocalIntentRouter();
    assert.equal(tabRouter.route('list Chrome tabs').entities.action, 'list-tabs');
    assert.equal(tabRouter.route('open new Chrome tab').entities.action, 'new-tab');
    assert.equal(tabRouter.route('navigate Chrome to example.com').entities.action, 'navigate');
    assert.equal(tabRouter.route('switch to Chrome tab YLW').entities.tabTitlePrefix, 'YLW');
    const closeTabIntent = tabRouter.route('close Chrome tab New Tab');
    assert.equal(closeTabIntent.entities.tabTitlePrefix, 'New Tab');
    assert.equal(closeTabIntent.cloudAllowed, false);
    const tabRegistry = new SafeToolRegistry();
    assert.ok(tabRegistry.validate('browser.close-tab', { browser: 'chrome', titlePrefix: 'New Tab' }).tool);
    assert.equal(tabRegistry.validate('browser.close-tab', { browser: 'chrome' }).tool, undefined);
    const tabEngine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ browserAutomationEnabled: true }), () => {});
    const closeTabPlan = tabEngine.plan(closeTabIntent);
    assert.equal(closeTabPlan.steps[0].toolId, 'browser.close-tab');
    assert.equal((await tabEngine.execute(closeTabPlan.id)).status, 'awaiting-confirmation');
    const mediaRouter = new LocalIntentRouter();
    const mediaIntent = mediaRouter.route("what's playing");
    assert.equal(mediaIntent.cloudAllowed, false);
    const mediaEngine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'observed' }) }, () => ({ mediaAwarenessEnabled: false }), () => {});
    const deniedMedia = mediaEngine.plan(mediaIntent);
    assert.equal(deniedMedia.steps[0].toolId, 'media.current');
    assert.equal((await mediaEngine.execute(deniedMedia.id)).status, 'failed');
    assert.equal(mediaRouter.route('pause media').entities.action, 'media-pause');
    assert.equal(mediaRouter.route('resume media').entities.action, 'media-play');
    assert.equal(new SafeToolRegistry().validate('media.pause', {}).tool?.permission, 'media-awareness');
    const youtubeRouter = new LocalIntentRouter();
    const latestYoutube = youtubeRouter.route('play the latest video from OpenAI on YouTube in Chrome');
    assert.equal(latestYoutube.cloudAllowed, false);
    assert.equal(latestYoutube.entities.channelName, 'OpenAI');
    assert.equal(tabEngine.plan(latestYoutube).steps[0].toolId, 'browser.youtube-latest');
    const videoYoutube = youtubeRouter.route('play GPT-Live 1.2 on YouTube');
    assert.equal(videoYoutube.entities.videoTitle, 'GPT-Live 1.2');
    assert.equal(tabEngine.plan(videoYoutube).steps[0].toolId, 'browser.youtube-play-video');
    assert.equal(youtubeRouter.route('search YouTube for OpenAI').entities.searchQuery, 'OpenAI');
    assert.equal(youtubeRouter.route('search yeah tube').entities.searchQuery, 'yeah tube');
    const compoundYoutube = youtubeRouter.route('open youtube in chrome and search for yeah tube and play the latest video');
    assert.deepEqual(tabEngine.plan(compoundYoutube).steps.map((step) => step.toolId), ['browser.navigate', 'browser.youtube-search', 'browser.youtube-play-first']);
    const screenIntent = youtubeRouter.route('what is on screen');
    assert.equal(screenIntent.entities.action, 'capture-screen');
    assert.equal(tabEngine.plan(screenIntent).steps[0].toolId, 'perception.capture-screen');
    const screenRequests = [];
    const screenSkills = new LocalSkills({}, { request: async (request) => {
      screenRequests.push(request);
      return request.operation === 'foreground'
        ? { Ok: true, Message: 'Foreground window read.', Data: { handle: 123, process: 'chrome', title: 'YouTube' } }
        : { Ok: true, Message: 'Accessible controls read.', Data: [{ Name: 'Search', Visible: true }, { Name: 'Play', Visible: true }] };
    } });
    const screenSummary = await screenSkills.execute('automation.inspect-screen', {}, {}, new AbortController().signal);
    assert.match(screenSummary.message, /chrome — YouTube/);
    assert.match(screenSummary.message, /Search; Play/);
    assert.deepEqual(screenRequests.map((request) => request.operation), ['foreground', 'controls']);
    assert.equal(new SafeToolRegistry().validate('browser.youtube-search', { browser: 'chrome', query: 'C:\\private\\file.txt' }).tool, undefined);
    const browserRoot = path.join(root, 'Google', 'Chrome', 'User Data');
    fs.mkdirSync(path.join(browserRoot, 'Default'), { recursive: true });
    fs.mkdirSync(path.join(browserRoot, 'Profile 2'), { recursive: true });
    fs.mkdirSync(path.join(browserRoot, 'Not a profile'), { recursive: true });
    fs.mkdirSync(path.join(browserRoot, 'Work Profile'), { recursive: true });
    fs.writeFileSync(path.join(browserRoot, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Work Profile': { name: 'YLW Work' } } } }));
    fs.mkdirSync(path.join(root, 'Microsoft', 'Edge', 'User Data', 'Default'), { recursive: true });
    assert.deepEqual(await discoverBrowserProfiles(root), [
      { browser: 'chrome', profileId: 'Default' },
      { browser: 'chrome', profileId: 'Guest Profile', displayName: 'Guest' },
      { browser: 'chrome', profileId: 'Profile 2' },
      { browser: 'chrome', profileId: 'Work Profile', displayName: 'YLW Work' },
      { browser: 'edge', profileId: 'Default' },
      { browser: 'edge', profileId: 'Guest Profile', displayName: 'Guest' },
    ]);
    assert.equal(matchBrowserProfiles([{ browser: 'chrome', profileId: 'Profile 24', displayName: 'Arfa' }], 'arfa')[0].profileId, 'Profile 24');
    assert.equal(matchBrowserProfiles([{ browser: 'chrome', profileId: 'Profile 24', displayName: 'Arfa' }], 'Arfah')[0].profileId, 'Profile 24');
    assert.equal(matchBrowserProfiles([{ browser: 'chrome', profileId: 'Profile 1', displayName: 'Work' }, { browser: 'chrome', profileId: 'Profile 2', displayName: 'Work' }], 'work').length, 2);
    assert.deepEqual((await discoverBrowserProfiles(root)).filter((profile) => profile.browser === 'edge').map((profile) => profile.profileId), ['Default', 'Guest Profile']);
    let calls = 0;
    const workflow = new WorkflowEngine(new SecurityEngine(), {
      execute: async () => { calls += 1; return { verified: true, message: 'Observed.' }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const planned = workflow.plan(new LocalIntentRouter().route('inspect active window'));
    assert.equal(planned.state.plannedActions.length, 1);
    assert.equal(planned.state.remainingActions.length, 1);
    assert.ok(planned.state.requiredPermissions.includes('application-control'));
    assert.equal((await workflow.execute(planned.id)).status, 'completed');
    const observedTask = workflow.get(planned.id);
    assert.equal(observedTask.state.completedActions.length, 1);
    assert.equal(observedTask.state.remainingActions.length, 0);
    assert.equal(observedTask.state.lastObservation.verified, true);
    assert.equal(observedTask.state.verificationEvidence.length, 1);
    assert.equal(observedTask.state.verificationEvidence[0].verified, true);
    assert.match(observedTask.message, /^Goal verified:/);
    assert.ok(observedTask.state.currentComputerState);
    const structuredPlan = workflow.planProposal({ steps: [{ toolId: 'system.info', input: {}, verification: 'Read an observed CPU and memory snapshot.' }] }, 'Summarize my system resources');
    assert.equal(structuredPlan.status, 'queued');
    assert.equal(structuredPlan.steps[0].toolId, 'system.info');
    const rejectedProposal = workflow.planProposal({ steps: [{ toolId: 'system.run-shell', input: { command: 'whoami' } }] }, 'Run a command');
    assert.equal(rejectedProposal.status, 'unsupported');
    assert.equal(rejectedProposal.steps.length, 0);
    await assert.rejects(() => workflow.execute(planned.id), /cannot be executed again/);
    assert.equal(calls, 1);
    const multiCalls = [];
    const multi = new WorkflowEngine(new SecurityEngine(), {
      execute: async (tool, input) => { multiCalls.push({ tool, application: input.application }); return { verified: true, message: `${input.application} launched.` }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const multiPlan = multi.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    assert.equal(multiPlan.steps.length, 2);
    assert.deepEqual(multiPlan.steps[1].dependsOn, [multiPlan.steps[0].id]);
    const multiResult = await executeApproved(multi, multiPlan.id);
    assert.equal(multiResult.status, 'completed');
    assert.deepEqual(multiCalls.map((item) => item.application), ['calculator', 'notepad']);
    const partial = new WorkflowEngine(new SecurityEngine(), {
      execute: async (_tool, input) => input.application === 'notepad' ? { verified: false, message: 'Notepad unavailable.' } : { verified: true, message: 'Calculator launched.' },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const partialPlan = partial.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    const partialResult = await executeApproved(partial, partialPlan.id);
    assert.equal(partialResult.status, 'partial');
    assert.equal(partial.get(partialPlan.id).state.completedActions.length, 1);
    assert.equal(partial.get(partialPlan.id).state.remainingActions.length, 0);
    let blockedFollowupCalls = 0;
    const unverified = new WorkflowEngine(new SecurityEngine(), {
      execute: async () => { blockedFollowupCalls += 1; return { verified: false, partial: true, message: 'Request sent; outcome unknown.' }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const unverifiedPlan = unverified.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    const unverifiedApproval = await unverified.execute(unverifiedPlan.id);
    assert.equal(unverifiedApproval.status, 'awaiting-observer');
    unverified.recordObserverContact(unverifiedPlan.id, unverifiedApproval.steps[0].id);
    assert.equal((await unverified.execute(unverifiedPlan.id, unverifiedApproval.steps[0].id)).status, 'partial');
    assert.equal(blockedFollowupCalls, 1);
    const cancelling = new WorkflowEngine(new SecurityEngine(), {
      execute: (_id, _input, _settings, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
    }, () => ({ applicationControlEnabled: true }), () => {});
    const pending = cancelling.plan(new LocalIntentRouter().route('inspect active window'));
    const running = cancelling.execute(pending.id);
    assert.equal(cancelling.cancel(pending.id), true);
    assert.equal((await running).status, 'cancelled');
    console.log('Phase 3 local task regression: passed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
