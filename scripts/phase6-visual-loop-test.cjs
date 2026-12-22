const assert = require('node:assert/strict');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { TaskPlanningService } = require('../dist-electron/tasks/task-planning-service.js');

(async () => {
  const skills = new LocalSkills(new RestrictedFilesystemPolicy());
  const decisions = [
    { status: 'action', toolId: 'automation.inspect-foreground', input: {}, reason: 'Inspect the current foreground window.', verification: 'The foreground window is identified.' },
    { status: 'done', reason: 'The requested current-state inspection is verified.' },
  ];
  let decisionCount = 0;
  skills.visualReasoningAvailable = () => true;
  skills.decideVisualNext = async () => { decisionCount += 1; return decisions.shift(); };
  skills.execute = async () => ({ verified: true, message: 'Foreground application and window state observed.', data: { application: 'current foreground process', title: 'current foreground title' } });
  const settings = () => ({ applicationControlEnabled: true, screenCaptureEnabled: true, fileAccessEnabled: false, browserAutomationEnabled: false, mediaAwarenessEnabled: false, allowedDirectories: [] });
  const workflow = new WorkflowEngine(new SecurityEngine(), skills, settings, () => {});
  const task = workflow.planVisualGoal('Inspect the currently open application and report its visible window state.');
  const result = await workflow.execute(task.id);
  assert.equal(result.status, 'completed', result.message);
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].toolId, 'perception.capture-screen');
  assert.equal(result.state.verificationEvidence[0].verified, true);
  assert.equal(result.trace.some((entry) => entry.stage === 'verification' && entry.status === 'passed'), true);
  assert.equal(decisionCount, 2, 'A fresh visual decision must follow the executed action.');

  let budgetDecision = 0;
  const budgetSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  budgetSkills.visualReasoningAvailable = () => true;
  budgetSkills.decideVisualNext = async () => ({ status: 'action', toolId: 'automation.inspect-foreground', input: {}, reason: 'Inspect the latest state.', verification: 'The state was observed.', observationFingerprint: `state-${budgetDecision++}` });
  budgetSkills.execute = async () => ({ verified: true, message: 'Current foreground state observed.' });
  const budgetWorkflow = new WorkflowEngine(new SecurityEngine(), budgetSkills, () => ({ ...settings(), visualTaskActionBudget: 4 }), () => {});
  const budgetTask = budgetWorkflow.planVisualGoal('Inspect the current foreground interface.');
  const budgetResult = await budgetWorkflow.execute(budgetTask.id);
  assert.equal(budgetResult.status, 'partial');
  assert.equal(budgetResult.steps.length, 4);
  assert.match(budgetResult.message, /4-action safety budget/i);

  const stagnantSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  stagnantSkills.visualReasoningAvailable = () => true;
  stagnantSkills.decideVisualNext = async () => ({ status: 'action', toolId: 'automation.inspect-foreground', input: {}, reason: 'Inspect the same state.', verification: 'The state was observed.', observationFingerprint: 'unchanged-screen' });
  stagnantSkills.execute = async () => ({ verified: true, message: 'No interface change was detected.' });
  const stagnantWorkflow = new WorkflowEngine(new SecurityEngine(), stagnantSkills, settings, () => {});
  const stagnantTask = stagnantWorkflow.planVisualGoal('Inspect and report the current foreground interface.');
  const stagnantResult = await stagnantWorkflow.execute(stagnantTask.id);
  assert.equal(stagnantResult.status, 'partial');
  assert.match(stagnantResult.message, /same action was selected again/i);

  const disabled = new WorkflowEngine(new SecurityEngine(), skills, () => ({ ...settings(), screenCaptureEnabled: false }), () => {});
  const disabledTask = disabled.planVisualGoal('Inspect the current screen.');
  const blocked = await disabled.execute(disabledTask.id);
  assert.equal(blocked.status, 'awaiting-clarification');
  assert.match(blocked.message, /screen-capture is disabled/i);

  let computerClassificationCalls = 0;
  const semanticPlanner = new TaskPlanningService(new LocalIntentRouter(), { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => { computerClassificationCalls += 1; return { computerTask: true }; } }, new SecurityEngine(), workflow);
  const visuallyGrounded = await semanticPlanner.plan('Inspect the current screen and assess whether the active interface is waiting for input or showing a result.');
  assert.equal(visuallyGrounded.adaptiveVisual, true, 'Screen-level semantic interpretation should select the visual planner.');
  const cheapObservation = await semanticPlanner.plan('What application is currently in the foreground?');
  assert.equal(cheapObservation.adaptiveVisual, undefined, 'A simple registered foreground query should keep the cheaper UIA route.');
  const compoundAppTask = await semanticPlanner.plan('Open the installed text editor, then click its blank document area and verify that it is focused.');
  assert.equal(compoundAppTask.adaptiveVisual, true, 'A compound application goal with visible follow-on interaction should use the adaptive visual loop.');
  const simpleAppLaunch = await semanticPlanner.plan('Open Notepad.');
  assert.equal(simpleAppLaunch.adaptiveVisual, undefined, 'A plain application launch should keep the registered local launch route.');
  const foregroundQuestion = await semanticPlanner.plan('What application is currently in the foreground?');
  assert.equal(foregroundQuestion.status, 'queued', foregroundQuestion.message);
  assert.equal(foregroundQuestion.steps[0].toolId, 'automation.inspect-foreground');
  assert.equal(computerClassificationCalls, 0, 'A high-confidence local inspection route must not be replaced by an ambiguous model classification.');
  const visibleWindows = await semanticPlanner.plan('List the visible top-level windows.');
  assert.equal(visibleWindows.steps[0].toolId, 'application.list-windows');
  const systemInfo = await semanticPlanner.plan('Show system information.');
  assert.equal(systemInfo.steps[0].toolId, 'system.info');
  const mediaStatus = await semanticPlanner.plan('What is playing right now?');
  assert.equal(mediaStatus.steps[0].toolId, 'media.current');
  const screenReading = await semanticPlanner.plan('Read the text visible on the current screen.');
  assert.equal(screenReading.adaptiveVisual, undefined, 'Visible text extraction should use the registered local screen-capture handler directly.');
  assert.equal(screenReading.steps[0].toolId, 'perception.capture-screen');
  const focusedWindow = await semanticPlanner.plan('Focus the current foreground window.');
  assert.equal(focusedWindow.adaptiveVisual, undefined, 'The current foreground window is already focused, so this request uses read-only observation.');
  assert.equal(focusedWindow.steps[0].toolId, 'automation.inspect-foreground');

  const assessmentSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  assessmentSkills.visualReasoningAvailable = () => true;
  assessmentSkills.decideVisualNext = async () => ({ status: 'done', reason: 'The active interface appears to be waiting for input.' });
  assessmentSkills.execute = async () => ({ verified: true, message: 'A fresh local screen capture was verified.', data: { visual: { text: 'Message for YLW Send', confidence: 96 } } });
  const assessmentWorkflow = new WorkflowEngine(new SecurityEngine(), assessmentSkills, settings, () => {});
  const assessmentTask = assessmentWorkflow.planVisualGoal('Inspect the current screen and assess whether the active interface is waiting for input or showing a result.');
  const assessmentResult = await assessmentWorkflow.execute(assessmentTask.id);
  assert.equal(assessmentResult.status, 'partial', 'A captured screen and model done response cannot independently prove a requested semantic screen assessment.');
  assert.match(assessmentResult.message, /no independent result evidence/i);

  const noOcrSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  noOcrSkills.execute = async () => ({ verified: true, message: 'The primary screen was captured.', data: { visual: { text: ' ', confidence: 0 } } });
  const noOcrWorkflow = new WorkflowEngine(new SecurityEngine(), noOcrSkills, settings, () => {});
  const noOcrPlanner = new TaskPlanningService(new LocalIntentRouter(), { proposeTask: async () => null, understandTask: async () => null, classifyComputerTask: async () => undefined }, new SecurityEngine(), noOcrWorkflow);
  const noTextTask = await noOcrPlanner.plan('Read the text visible on the current screen.');
  const noTextResult = await noOcrWorkflow.execute(noTextTask.id);
  assert.equal(noTextResult.status, 'failed', 'A successful capture with no OCR text cannot prove a requested text read.');
  assert.match(noTextResult.message, /found no text to report/i);
  for (const request of ['Tell me a short, harmless joke.', 'What is the capital of Chile?']) {
    const conversational = await semanticPlanner.plan(request);
    assert.equal(conversational.status, 'unsupported', `${request}: conversational requests should continue through Vireonix chat.`);
    assert.equal(conversational.adaptiveVisual, undefined, `${request}: an unsupported chat reply must not be turned into a computer-use task.`);
  }

  const guardedActions = [
    { status: 'done', reason: 'The screen looks ready, but no requested click has been performed yet.' },
    { status: 'action', toolId: 'automation.click', input: { handle: 123, target: { name: 'View', controlType: 'button' }, verification: { target: { name: 'View', controlType: 'button' }, name: 'View' } }, reason: 'Open the visible menu.', verification: 'The menu is visible.' },
    { status: 'done', reason: 'The refreshed screen confirms the menu is visible.' },
  ];
  let guardedDecisionCount = 0;
  const guardedSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  guardedSkills.visualReasoningAvailable = () => true;
  guardedSkills.decideVisualNext = async () => { guardedDecisionCount += 1; return guardedActions.shift(); };
  guardedSkills.execute = async () => ({ verified: true, message: 'The menu was opened and its accessible state was verified.' });
  const guardedWorkflow = new WorkflowEngine(new SecurityEngine(), guardedSkills, settings, () => {});
  const guardedTask = guardedWorkflow.planVisualGoal('Click the visible View menu button and verify its options are visible. Do not choose an option.');
  let guardedResult = await guardedWorkflow.execute(guardedTask.id);
  if (guardedResult.status === 'awaiting-confirmation') {
    const pending = guardedResult.steps.find((step) => step.status === 'awaiting-confirmation');
    guardedWorkflow.recordObserverContact(guardedTask.id, pending.id);
    guardedResult = await guardedWorkflow.execute(guardedTask.id, pending.id);
  }
  assert.equal(guardedResult.status, 'completed', guardedResult.message);
  assert.equal(guardedResult.steps.filter((step) => step.toolId === 'automation.click' && step.status === 'completed').length, 1, JSON.stringify(guardedResult.steps));
  assert.equal(guardedDecisionCount, 3, 'The explicit interaction must be planned and the refreshed screen verified before completion.');

  const noClickSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  noClickSkills.visualReasoningAvailable = () => true;
  noClickSkills.decideVisualNext = async () => ({ status: 'done', reason: 'The screen was inspected.' });
  noClickSkills.execute = async (toolId) => ({ verified: toolId === 'perception.capture-screen', message: 'A fresh local screen capture was verified.' });
  const noClickWorkflow = new WorkflowEngine(new SecurityEngine(), noClickSkills, settings, () => {});
  const noClickTask = noClickWorkflow.planVisualGoal('Inspect the current screen. Do not click anything.');
  const noClickResult = await noClickWorkflow.execute(noClickTask.id);
  assert.equal(noClickResult.status, 'completed', 'Read-only visual assessment may complete only after the registered screen capture handler verifies the observation.');
  assert.equal(noClickResult.steps[0].toolId, 'perception.capture-screen');
  assert.equal(noClickResult.state.verificationEvidence[0].verified, true);

  let bypassHandlerCalls = 0;
  const bypassSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  bypassSkills.visualReasoningAvailable = () => true;
  bypassSkills.decideVisualNext = async () => ({ status: 'action', toolId: 'automation.click', input: { handle: 123, target: { name: 'View', controlType: 'button' }, verification: { target: { name: 'View', controlType: 'button' }, name: 'View' } }, reason: 'Open the visible menu.', verification: 'The menu is visible.' });
  bypassSkills.execute = async (toolId) => { if (toolId === 'automation.click') bypassHandlerCalls += 1; return { verified: true, message: 'Registered test action executed.' }; };
  const bypassWorkflow = new WorkflowEngine(new SecurityEngine(), bypassSkills, settings, () => {});
  const bypassTask = bypassWorkflow.planVisualGoal('Click the visible View menu button.');
  const bypassPrompt = await bypassWorkflow.execute(bypassTask.id);
  assert.equal(bypassPrompt.status, 'awaiting-confirmation');
  const bypassStep = bypassPrompt.steps.find((step) => step.status === 'awaiting-confirmation');
  const bypassResult = await bypassWorkflow.execute(bypassTask.id, bypassStep.id);
  assert.equal(bypassResult.status, 'partial', 'The verified screen capture is reported as partial when the requested UI action is blocked.');
  assert.equal(bypassHandlerCalls, 0, 'A confirmed UI action without an Observer contact receipt must not reach its handler.');
  assert.equal(bypassResult.trace.some((entry) => entry.stage === 'observer' && entry.status === 'blocked'), true);

  const rejectedSkills = new LocalSkills(new RestrictedFilesystemPolicy());
  rejectedSkills.visualReasoningAvailable = () => true;
  rejectedSkills.decideVisualNext = async () => ({ status: 'action', toolId: 'shell.exec', input: {}, reason: 'unsupported', verification: 'none' });
  rejectedSkills.execute = async () => ({ verified: true, message: 'A fresh screen capture was recorded.' });
  const hallucination = new WorkflowEngine(new SecurityEngine(), rejectedSkills, settings, () => {});
  const badTask = hallucination.planVisualGoal('Perform an unregistered operation.');
  const rejected = await hallucination.execute(badTask.id);
  assert.equal(rejected.status, 'partial');
  assert.match(rejected.message, /unregistered tool/i);
  console.log('Phase 6 visual loop: semantic visual routing, fresh next-action, configurable budget, no-progress stop, permission gate, and registry rejection passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
