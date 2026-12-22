const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { OutboundPrivacyGuard } = require('../dist-electron/ai/privacy-guard.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-local-recovery-'));
  try {
    const matchingFile = path.join(root, 'roadmap-final.txt');
    const missingFile = path.join(root, 'roadmap.txt');
    fs.writeFileSync(matchingFile, 'Disposable recovery fixture.');
    const settings = { fileAccessEnabled: true, allowedDirectories: [root] };
    const security = new SecurityEngine();
    const router = new LocalIntentRouter();
    let planning;
    const workflows = new WorkflowEngine(security, new LocalSkills(new RestrictedFilesystemPolicy()), () => settings, () => {}, (context, signal) => planning.recover(context, signal));
    planning = new TaskPlanningService(router, { proposeTask: async () => null, understandTask: async () => null }, security, workflows);
    const task = workflows.planProposal({ steps: [{ toolId: 'file.open', input: { path: missingFile }, verification: 'Open the requested file.' }] }, `Open "${missingFile}".`);
    assert.equal(task.steps[0].toolId, 'file.open');
    const gated = await workflows.execute(task.id);
    assert.equal(gated.status, 'awaiting-confirmation');
    const failed = await workflows.execute(task.id, task.steps[0].id);
    assert.equal(failed.status, 'awaiting-selection', `${failed.message} ${JSON.stringify(failed.state.recoveryAttempts)}`);
    assert.equal(failed.state.recoveryAttempts.length, 1);
    assert.equal(failed.state.recoveryAttempts[0].status, 'accepted');
    assert.deepEqual(failed.steps.map((step) => step.toolId), ['file.discover', 'file.open']);
    assert.equal(failed.choices.length, 1);
    assert.equal(path.basename(failed.choices[0].target.path), path.basename(matchingFile));
    assert.equal(fs.readFileSync(failed.choices[0].target.path, 'utf8'), 'Disposable recovery fixture.');
    const selected = await workflows.resume(task.id, failed.choices[0].id);
    assert.equal(selected.status, 'awaiting-confirmation');
    assert.equal(path.basename(selected.steps[1].input.path), path.basename(matchingFile));
    assert.equal(selected.state.recoveryAttempts.length, 1);

    let sentSummary = '';
    let providerCalls = 0;
    let passedSignal;
    let passedOptions;
    const privacyBrain = { proposeTask: async (summary, _tools, options) => {
      providerCalls += 1;
      sentSummary = summary;
      passedSignal = options.signal;
      passedOptions = options;
      return { steps: [{ toolId: 'application.discover', input: {} }] };
    }, understandTask: async () => null };
    const privacyPlanning = new TaskPlanningService(router, privacyBrain, security, workflows);
    const abort = new AbortController();
    const publicUrl = 'https://example.test/quarterly';
    const browserFallback = await privacyPlanning.recover({
      originalRequest: 'Open the requested page.',
      failedStep: { id: 'browser-failure', toolId: 'browser.navigate', input: { browser: 'chrome', url: publicUrl } },
      failureMessage: 'No visible browser window was found.', completed: [],
    }, abort.signal);
    assert.equal(browserFallback.localRecovery, true);
    assert.equal(browserFallback.steps[0].toolId, 'browser.open-public');
    assert.equal(browserFallback.steps[0].input.url, publicUrl);
    assert.equal(providerCalls, 0);
    const secret = 'private-customer-4821';
    await privacyPlanning.recover({
      originalRequest: `Open "C:\\Private\\${secret}.xlsx"; api_key=sk-hidden-example-value`,
      failedStep: { id: 'failure', toolId: 'document.convert-to-pdf', input: { source: `C:\\Private\\${secret}.docx`, destination: `C:\\Private\\${secret}.pdf` } },
      failureMessage: `Denied for C:\\Private\\${secret}.docx and private content.`,
      completed: [{ toolId: 'file.read-selected', input: { path: `C:\\Private\\${secret}.docx`, content: secret }, verification: secret }],
      observedState: { application: secret, title: secret, errors: [secret], screenshot: secret },
    }, abort.signal);
    new OutboundPrivacyGuard().prepare('Recovery summary test.', sentSummary, []);
    assert.equal(sentSummary.includes(secret), false);
    assert.equal(sentSummary.includes('C:\\'), false);
    assert.equal(sentSummary.includes('api_key'), false);
    assert.equal(passedSignal, abort.signal);
    assert.equal(passedOptions.checkCoverage, false);

    let receivedCategories;
    let unexpectedRawProposalCalls = 0;
    let classifyAsTask = true;
    const categoryBrain = {
      classifyComputerTask: async (signal) => { receivedCategories = signal; return { computerTask: classifyAsTask }; },
      proposeTask: async () => { unexpectedRawProposalCalls += 1; return null; },
      understandTask: async () => null,
    };
    const categoryPlanning = new TaskPlanningService(router, categoryBrain, security, workflows);
    const categoryTask = await categoryPlanning.plan(`Could you bundle ${secret} reports into a yearly archive?`);
    assert.equal(categoryTask.status, 'awaiting-clarification', `${categoryTask.message}; signal=${JSON.stringify(receivedCategories)}; rawProposalCalls=${unexpectedRawProposalCalls}`);
    assert.deepEqual(receivedCategories.actionCategories, ['organize']);
    assert.deepEqual(receivedCategories.objectCategories, ['archive']);
    assert.equal(JSON.stringify(receivedCategories).includes(secret), false);
    assert.equal(JSON.stringify(receivedCategories).includes('reports'), false);
    assert.equal(unexpectedRawProposalCalls, 0);
    classifyAsTask = false;
    const conversational = await categoryPlanning.plan('How do I organize spreadsheets?');
    assert.equal(conversational.status, 'unsupported');
    assert.equal(conversational.title, 'conversation');
    assert.deepEqual(receivedCategories.actionCategories, ['organize']);
    assert.deepEqual(receivedCategories.objectCategories, ['spreadsheet']);
    assert.equal(unexpectedRawProposalCalls, 0);

    const unsafeRecovery = new WorkflowEngine(security, { execute: async (tool) => tool === 'automation.inspect-screen'
      ? { verified: true, message: 'Refreshed.' }
      : { verified: false, message: 'No side effect; control unavailable.' } }, () => ({ applicationControlEnabled: true, fileAccessEnabled: true, allowedDirectories: [root] }), () => {}, async () => ({ steps: [{ toolId: 'file.delete', input: { path: matchingFile } }] }));
    const unsafePlan = unsafeRecovery.plan(router.route('maximize the current window'), 'maximize the current window');
    const unsafeApproval = await unsafeRecovery.execute(unsafePlan.id);
    assert.equal(unsafeApproval.status, 'awaiting-confirmation');
    unsafeRecovery.recordObserverContact(unsafePlan.id, unsafePlan.steps[0].id);
    const unsafeFailed = await unsafeRecovery.execute(unsafePlan.id, unsafePlan.steps[0].id);
    assert.equal(unsafeFailed.status, 'failed');
    assert.equal(unsafeFailed.state.recoveryAttempts[0].status, 'rejected');
    assert.equal(fs.existsSync(matchingFile), true);

    const observationOnly = new WorkflowEngine(security, { execute: async (tool) => tool === 'automation.inspect-screen'
      ? { verified: true, message: 'Refreshed.' }
      : { verified: false, message: 'No side effect; control unavailable.' } }, () => ({ applicationControlEnabled: true }), () => {}, async () => ({ steps: [{ toolId: 'application.discover', input: {} }] }));
    const observationPlan = observationOnly.plan(router.route('maximize the current window'), 'maximize the current window');
    const observationApproval = await observationOnly.execute(observationPlan.id);
    assert.equal(observationApproval.status, 'awaiting-confirmation');
    observationOnly.recordObserverContact(observationPlan.id, observationPlan.steps[0].id);
    const observationFailed = await observationOnly.execute(observationPlan.id, observationPlan.steps[0].id);
    assert.equal(observationFailed.status, 'failed');
    assert.match(observationFailed.state.recoveryAttempts[0].message, /did not preserve/);
    console.log(JSON.stringify({ result: 'passed', originalFailureObserved: true, approvedRootSearchPerformed: true, candidatePresentedForSelection: true, selectedPathRequiresNewConfirmation: true, sameUrlBrowserFallbackPlannedLocally: true, categoryOnlyTaskSignal: true, originalWordingAndSentinelOmitted: true, nonTaskChatRoutePreserved: true, noApplicationWasOpened: true, cloudFallbackSummarySanitized: true, providerAbortBounded: true, ungroundedDestructivePlanRejected: true, observationOnlyPlanCannotClaimGoalSuccess: true }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
