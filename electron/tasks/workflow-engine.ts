import { randomUUID } from 'node:crypto';
import type { AppSettings } from '../settings';
import type { SecurityEngine } from '../local/security-engine';
import type { LocalIntent } from '../local/types';
import type { LocalSkills } from './local-skills';
import type { LocalTask, TaskChoice, TaskEvent, TaskProposal, TaskRecoveryContext, TaskStep, TaskTraceEntry } from './types';

type RecoveryPlanner = (context: TaskRecoveryContext, signal: AbortSignal) => Promise<TaskProposal | null>;
const VISUAL_TASK_MAX_RUNTIME_MS = 12 * 60_000;
const VISUAL_TASK_HARD_ACTION_CAP = 24;

export class WorkflowEngine {
  private readonly tasks = new Map<string, LocalTask>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly recoveryControllers = new Map<string, AbortController>();
  private readonly cancellationRequests = new Set<string>();
  private readonly observerReceipts = new Set<string>();
  constructor(private readonly security: SecurityEngine, private readonly skills: LocalSkills, private readonly settings: () => AppSettings, private readonly emit: (event: TaskEvent) => void, private readonly recoveryPlanner?: RecoveryPlanner) {}
  plan(intent: LocalIntent, originalRequest?: string): LocalTask {
    const planned = intent.steps.map((part) => {
      const step = planStep({ ...intent, kind: part.kind, entities: part.entities });
      // A profile lookup used only to choose a profile for a later browser
      // action must pause for a selection. A standalone request to list
      // profiles should return its results without opening a selection gate.
      if (step?.toolId === 'browser.discover-profiles' && intent.steps.length > 1) step.input.select = true;
      return step;
    });
    if (intent.kind === 'file-operation' && ['open-matching', 'open-latest'].includes(intent.entities.action ?? '') && planned.length === 1 && planned[0]) {
      planned.push({ id: randomUUID(), toolId: 'file.open', input: { path: '' }, attempts: 0, status: 'pending' });
    }
    if (intent.kind === 'file-operation' && intent.entities.action === 'open-project' && planned.length === 1 && planned[0]) {
      planned.push({ id: randomUUID(), toolId: 'application.open-project', input: { path: '' }, attempts: 0, status: 'pending' });
    }
    const needsClarification = intent.kind === 'ambiguous-task' || intent.kind === 'unsupported' && Boolean(intent.clarification) || (Boolean(intent.clarification) && intent.confidence < .7);
    const supported = planned.length > 0 && planned.every((step) => step !== undefined);
    const steps = supported && !needsClarification ? planned as TaskStep[] : [];
    for (let index = 1; index < steps.length; index++) steps[index].dependsOn = [steps[index - 1].id];
    const now = Date.now(); const task: LocalTask = { id: randomUUID(), title: intent.kind, originalRequest, status: needsClarification ? 'awaiting-clarification' : supported ? 'queued' : 'unsupported', steps, trace: [], state: { plannedActions: steps.map((step) => ({ stepId: step.id, toolId: step.toolId, status: step.status })), completedActions: [], remainingActions: steps.map((step) => step.id), requiredPermissions: [...new Set(steps.map((step) => this.security.tools.get(step.toolId)?.permission).filter((permission): permission is NonNullable<typeof permission> => Boolean(permission)))], verificationCriteria: steps.map((step) => `Verify the result of ${step.toolId} using its execution handler.`), recoveryObservations: [], recoveryAttempts: [], ...(needsClarification ? { pendingClarification: intent.clarification ?? 'Please clarify the requested task.' } : {}) }, createdAt: now, updatedAt: now, message: needsClarification ? intent.clarification ?? 'Please clarify the requested task.' : supported ? `${steps.length} local step(s) queued.` : intent.clarification ?? 'At least one requested local step is unsupported; nothing was queued.' };
    this.tasks.set(task.id, task); this.event(task, 'task-queued', task.message); return snapshot(task);
  }
  planProposal(proposal: TaskProposal, originalRequest: string): LocalTask {
    const steps: TaskStep[] = [];
    let validationError: string | undefined;
    for (const candidate of proposal.steps) {
      const checked = this.security.tools.validate(candidate.toolId, candidate.input);
      if (!checked.tool) { validationError = `The structured proposal was rejected: ${checked.error}`; break; }
      steps.push({ id: randomUUID(), toolId: checked.tool.id, input: { ...candidate.input }, attempts: 0, status: 'pending', ...(steps.length ? { dependsOn: [steps[steps.length - 1].id] } : {}) });
    }
    if (validationError) steps.length = 0;
    const clarification = validationError ?? proposal.clarification;
    const waiting = Boolean(proposal.clarification) && !steps.length && !validationError;
    const now = Date.now();
    const task: LocalTask = { id: randomUUID(), title: 'computer-task', originalRequest, status: waiting ? 'awaiting-clarification' : steps.length ? 'queued' : 'unsupported', steps, trace: [], state: { plannedActions: steps.map((step) => ({ stepId: step.id, toolId: step.toolId, status: step.status })), completedActions: [], remainingActions: steps.map((step) => step.id), requiredPermissions: [...new Set(steps.map((step) => this.security.tools.get(step.toolId)?.permission).filter((permission): permission is NonNullable<typeof permission> => Boolean(permission)))], verificationCriteria: steps.map((step, index) => proposal.steps[index]?.verification || `Verify the observed result of ${step.toolId}.`), recoveryObservations: [], recoveryAttempts: [], ...(waiting ? { pendingClarification: proposal.clarification } : {}) }, createdAt: now, updatedAt: now, message: waiting ? proposal.clarification! : steps.length ? `A ${steps.length}-step local action plan is ready.` : validationError ?? 'The request has no validated supported action.' };
    this.tasks.set(task.id, task); this.event(task, 'task-queued', task.message); return snapshot(task);
  }
  planVisualGoal(originalRequest: string): LocalTask {
    const now = Date.now();
    const budget = Math.max(4, Math.min(VISUAL_TASK_HARD_ACTION_CAP, Math.round(this.settings().visualTaskActionBudget || 12)));
    const capture: TaskStep = { id: randomUUID(), toolId: 'perception.capture-screen', input: {}, attempts: 0, status: 'pending' };
    const task: LocalTask = { id: randomUUID(), title: 'visual-computer-task', originalRequest, adaptiveVisual: true, status: 'queued', steps: [capture], trace: [], state: { visualRun: { actionBudget: budget, startedAt: now, progressCount: 0, noProgressRepeats: 0, observedFingerprints: [], selectedActions: [] }, plannedActions: [{ stepId: capture.id, toolId: capture.toolId, status: capture.status }], completedActions: [], remainingActions: [capture.id], requiredPermissions: ['screen-capture', 'application-control'], verificationCriteria: ['Capture the current display through the registered screen-perception handler, then independently verify each selected action and the requested outcome.'], recoveryObservations: [], recoveryAttempts: [] }, createdAt: now, updatedAt: now, message: `Adaptive visual task ready with a ${budget}-action safety budget.` };
    this.tasks.set(task.id, task); this.event(task, 'task-queued', task.message); return snapshot(task);
  }
  visualReasoningAvailable(): boolean { return typeof this.skills.visualReasoningAvailable === 'function' && this.skills.visualReasoningAvailable(); }
  recordTrace(taskId: string, entry: Omit<TaskTraceEntry, 'timestamp'> & { timestamp?: number }): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    task.trace.push({ ...entry, timestamp: entry.timestamp ?? Date.now() });
    if (task.trace.length > 256) task.trace.splice(0, task.trace.length - 256);
    task.updatedAt = Date.now();
  }
  recordObserverContact(taskId: string, stepId: string, message = 'Observer reached and contacted the freshly identified UI target.'): boolean {
    const task = this.tasks.get(taskId);
    const step = task?.steps.find((candidate) => candidate.id === stepId);
    if (!task || !step) return false;
    this.observerReceipts.add(`${taskId}:${stepId}`);
    this.recordTrace(taskId, { stage: 'observer', status: 'passed', stepId, toolId: step.toolId, message });
    return true;
  }
  updateStepInput(taskId: string, stepId: string, patch: Record<string, unknown>): boolean {
    const task = this.tasks.get(taskId);
    const step = task?.steps.find((candidate) => candidate.id === stepId);
    if (!task || !step || task.status !== 'awaiting-observer' || step.status !== 'awaiting-observer') return false;
    Object.assign(step.input, patch);
    task.updatedAt = Date.now();
    return true;
  }
  revokeObserverContact(taskId: string, stepId: string, message: string): void {
    this.observerReceipts.delete(`${taskId}:${stepId}`);
    this.recordTrace(taskId, { stage: 'observer', status: 'failed', stepId, toolId: this.tasks.get(taskId)?.steps.find((step) => step.id === stepId)?.toolId, message });
  }
  recordObserverSync(taskId: string, stepId: string, durationMs: number): void {
    const task = this.tasks.get(taskId);
    const step = task?.adaptiveVisual ? task.steps.find((candidate) => candidate.id === stepId) : undefined;
    if (!task?.adaptiveVisual || !step || !Number.isFinite(durationMs) || durationMs < 0) return;
    task.state.visualActionMetrics ??= [];
    let metric = task.state.visualActionMetrics.find((item) => item.stepId === stepId);
    if (!metric) { metric = { stepId, toolId: step.toolId, observerSyncMs: [] }; task.state.visualActionMetrics.push(metric); }
    metric.observerSyncMs ??= [];
    metric.observerSyncMs.push(Math.round(durationMs));
  }
  async execute(id: unknown, confirmedStepId?: string): Promise<LocalTask> {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined; if (!task) throw new Error('Unknown task.');
    if (task.status !== 'queued' && task.status !== 'awaiting-confirmation' && task.status !== 'awaiting-observer') throw new Error('This task cannot be executed again.');
    if (this.controllers.has(task.id)) throw new Error('This task is already running.');
    const controller = new AbortController(); this.controllers.set(task.id, controller); task.status = 'running';
    let timedOut = false;
    try {
      if (task.adaptiveVisual && task.steps[0]?.toolId === 'perception.capture-screen') {
        const screenPermission = this.security.evaluate('perception.capture-screen', {}, this.settings());
        if (!screenPermission.allowed || screenPermission.requiresConfirmation) {
          task.status = 'awaiting-clarification'; task.state.pendingClarification = screenPermission.reason; task.message = screenPermission.reason;
          this.recordTrace(task.id, { stage: 'permission', status: 'blocked', stepId: task.steps[0].id, toolId: task.steps[0].toolId, message: screenPermission.reason });
          return snapshot(task);
        }
      }
      if (task.adaptiveVisual && task.steps.length === 0) {
        const next = await this.appendVisualStep(task, controller.signal);
        if (next === 'done') return this.completeVisualGoal(task);
        if (next === 'clarify') return snapshot(task);
        if (next === 'unavailable') return this.failed(task, undefined, task.message);
      }
      for (let stepIndex = 0; stepIndex < task.steps.length; stepIndex += 1) {
        const step = task.steps[stepIndex];
        if (controller.signal.aborted) return this.cancelled(task, step);
        if (step.status === 'completed') continue;
        if (step.dependsOn?.some((dependency) => task.steps.find((candidate) => candidate.id === dependency)?.status !== 'completed')) return this.failed(task, step, 'A required previous step was not completed.');
        this.event(task, 'step-started', `Starting ${step.toolId}.`, step.id); step.status = 'running'; step.attempts += 1; this.syncState(task);
        const decision = this.security.evaluate(step.toolId, step.input, this.settings(), { originalRequest: task.originalRequest, stepIndex, stepCount: task.steps.length });
        this.event(task, 'action-requested', decision.reason, step.id);
        this.recordTrace(task.id, { stage: 'permission', status: !decision.allowed ? 'blocked' : decision.requiresConfirmation && confirmedStepId !== step.id ? 'waiting' : 'passed', stepId: step.id, toolId: step.toolId, message: decision.reason });
        if (!decision.allowed) return this.failed(task, step, decision.reason);
        if (decision.requiresConfirmation && confirmedStepId !== step.id) { step.status = 'awaiting-confirmation'; task.status = 'awaiting-confirmation'; task.message = decision.reason; this.syncState(task); return snapshot(task); }
        if (requiresObserverContact(step.toolId)) {
          const receipt = `${task.id}:${step.id}`;
          if (!this.observerReceipts.delete(receipt)) {
            step.status = 'awaiting-observer'; task.status = 'awaiting-observer';
            task.message = 'Observer must contact the freshly identified visible target before this action can execute.';
            this.recordTrace(task.id, { stage: 'observer', status: 'waiting', stepId: step.id, toolId: step.toolId, message: task.message });
            this.syncState(task);
            return snapshot(task);
          }
        }
        const executionStartedAt = Date.now();
        this.recordTrace(task.id, { stage: 'execution', status: 'started', stepId: step.id, toolId: step.toolId, message: 'Permission passed; invoking the registered local handler.' });
        const result = await withTimeout(this.skills.execute(step.toolId, step.input, this.settings(), controller.signal), this.security.tools.get(step.toolId)?.timeoutMs ?? 15_000, controller, () => { timedOut = true; });
        if (task.adaptiveVisual && step.toolId !== 'perception.capture-screen') {
          task.state.visualActionMetrics ??= [];
          let metric = task.state.visualActionMetrics.find((item) => item.stepId === step.id);
          if (!metric) { metric = { stepId: step.id, toolId: step.toolId }; task.state.visualActionMetrics.push(metric); }
          metric.executionMs = Date.now() - executionStartedAt;
          metric.verified = result.verified && !result.partial;
        }
        if (controller.signal.aborted) return this.cancelled(task, step);
        if (!task.adaptiveVisual && step.toolId === 'perception.capture-screen' && requestsScreenText(task.originalRequest) && !capturedOcrText(result.data)) {
          const message = 'The screen was captured, but local OCR found no text to report. The requested text read was not verified.';
          this.recordTrace(task.id, { stage: 'verification', status: 'failed', stepId: step.id, toolId: step.toolId, message });
          return this.failed(task, step, message);
        }
        task.state.lastObservation = { stepId: step.id, verified: result.verified, partial: Boolean(result.partial), message: result.message, ...(result.data ? { data: result.data } : {}) };
        task.state.verificationEvidence ??= [];
        task.state.verificationEvidence.push({ stepId: step.id, verified: result.verified && !result.partial, message: result.message, observedAt: Date.now(), ...(result.data ? { data: result.data } : {}) });
        task.state.currentComputerState = { ...(result.data ?? {}), observationMessage: result.message, verified: result.verified, observedAt: Date.now(), afterStepId: step.id };
        if (!result.verified && !result.partial) {
          this.recordTrace(task.id, { stage: 'execution', status: 'failed', stepId: step.id, toolId: step.toolId, message: result.message });
          this.recordTrace(task.id, { stage: 'verification', status: 'failed', stepId: step.id, toolId: step.toolId, message: 'The local handler returned no verified postcondition.' });
          const recovery = await this.refreshAfterUiFailure(task, step, controller.signal);
          if (controller.signal.aborted) return this.cancelled(task, step);
        if (task.adaptiveVisual && step.toolId !== 'perception.capture-screen') {
            step.status = 'failed'; this.syncState(task);
            const next = await this.appendVisualStep(task, controller.signal);
            if (next === 'action') { stepIndex = task.steps.length - 2; continue; }
            if (next === 'done') return this.completeVisualGoal(task);
            if (next === 'clarify') return snapshot(task);
            return this.failed(task, step, recovery ? `${result.message} Refreshed UI state: ${recovery}` : result.message);
          }
          if (await this.replanAfterFailure(task, step, result.message, controller.signal)) { stepIndex -= 1; continue; }
          return this.failed(task, step, recovery ? `${result.message} Refreshed UI state: ${recovery}` : result.message);
        }
        const target = targetDetails(result.data);
        if (target) {
          this.event(task, 'target-discovered', 'Accessible target discovered locally.', step.id, target.id);
          if (target.bounds) this.event(task, 'target-bounds-available', 'Accessible target bounds are available locally.', step.id, target.id, target.bounds);
        }
        step.status = 'completed'; this.syncState(task); this.event(task, 'action-executed', result.message, step.id);
        this.recordTrace(task.id, { stage: 'execution', status: 'passed', stepId: step.id, toolId: step.toolId, message: result.message });
        this.recordTrace(task.id, { stage: 'verification', status: 'passed', stepId: step.id, toolId: step.toolId, message: 'Registered handler evidence recorded for this step.' });
        task.message = result.message;
        if (result.choices?.length) {
          const selectionCompletesTask = result.choices.every((choice) => choice.target?.completeOnSelect === true);
          if (!selectionCompletesTask && !task.steps.some((candidate) => candidate.status === 'pending')) step.status = 'pending';
          task.choices = result.choices; task.status = 'awaiting-selection'; task.message = result.message; task.updatedAt = Date.now(); return snapshot(task);
        }
        if (result.partial || !result.verified) {
          const recovery = await this.refreshAfterUiFailure(task, step, controller.signal);
          if (controller.signal.aborted) return this.cancelled(task, step);
          if (task.adaptiveVisual) {
            step.status = 'failed'; this.syncState(task);
            const next = await this.appendVisualStep(task, controller.signal);
            if (next === 'action') { stepIndex = task.steps.length - 2; continue; }
            if (next === 'done') return this.completeVisualGoal(task);
            if (next === 'clarify') return snapshot(task);
          }
          task.message = recovery ? `${result.message} Refreshed UI state: ${recovery}` : result.message; task.status = 'partial'; return snapshot(task);
        }
        this.event(task, 'result-verified', result.message, step.id);
        task.status = 'completed';
        if (task.adaptiveVisual && !task.steps.some((candidate) => candidate.status === 'pending' || candidate.status === 'awaiting-confirmation')) {
          const next = await this.appendVisualStep(task, controller.signal);
          if (next === 'done') return this.completeVisualGoal(task);
          if (next === 'clarify') return snapshot(task);
          if (next === 'unavailable') return this.failed(task, undefined, task.message);
        }
      }
      const verification = this.verifyGoal(task);
      if (!verification.verified) return this.failed(task, undefined, verification.message);
      task.message = verification.message;
      this.event(task, 'task-completed', task.message); return snapshot(task);
    } catch (error) {
      const activeStep = task.steps.find((step) => step.status === 'running');
      if (timedOut) {
        const recovery = activeStep ? await this.refreshAfterUiFailure(task, activeStep, new AbortController().signal, task.id) : undefined;
        if (this.cancellationRequests.has(task.id)) return this.cancelled(task, activeStep);
        return this.failed(task, activeStep, recovery ? `Task step timed out. Refreshed UI state: ${recovery}` : 'Task step timed out.');
      }
      if (controller.signal.aborted) return this.cancelled(task, activeStep);
      const message = error instanceof Error ? error.message : 'Task failed.';
      const recovery = activeStep ? await this.refreshAfterUiFailure(task, activeStep, controller.signal) : undefined;
      return this.failed(task, activeStep, recovery ? `${message} Refreshed UI state: ${recovery}` : message);
    }
    finally { this.controllers.delete(task.id); this.recoveryControllers.delete(task.id); this.cancellationRequests.delete(task.id); task.updatedAt = Date.now(); }
  }
  private async appendVisualStep(task: LocalTask, signal: AbortSignal): Promise<'action' | 'done' | 'clarify' | 'unavailable'> {
    if (!task.originalRequest || signal.aborted) { task.status = 'cancelled'; task.message = 'Visual task cancelled.'; return 'unavailable'; }
    const run = task.state.visualRun ?? (task.state.visualRun = { actionBudget: Math.max(4, Math.min(VISUAL_TASK_HARD_ACTION_CAP, Math.round(this.settings().visualTaskActionBudget || 12))), startedAt: Date.now(), progressCount: 0, noProgressRepeats: 0, observedFingerprints: [], selectedActions: [] });
    if (Date.now() - run.startedAt >= VISUAL_TASK_MAX_RUNTIME_MS) { task.message = 'The visual task reached its 12-minute runtime bound before goal verification.'; return 'unavailable'; }
    if (task.steps.length >= run.actionBudget) { task.message = `The configured ${run.actionBudget}-action safety budget was reached before goal verification. Start a new task to continue from the current screen.`; return 'unavailable'; }
    const screenPermission = this.security.evaluate('perception.capture-screen', {}, this.settings());
    const controlPermission = this.security.evaluate('automation.inspect-screen', {}, this.settings());
    if (!screenPermission.allowed || screenPermission.requiresConfirmation || !controlPermission.allowed) {
      task.status = 'awaiting-clarification'; task.state.pendingClarification = !screenPermission.allowed || screenPermission.requiresConfirmation ? screenPermission.reason : controlPermission.reason;
      task.message = task.state.pendingClarification; return 'clarify';
    }
    let decision;
    try { decision = await this.skills.decideVisualNext(task.originalRequest, task.steps.map((step) => `${step.status} ${step.toolId}: ${task.state.verificationEvidence?.find((item) => item.stepId === step.id)?.message ?? JSON.stringify(step.input)}`), signal); }
    catch (error) { task.message = error instanceof Error ? error.message : 'Local visual reasoning failed.'; return 'unavailable'; }
    let prematureDoneRejected = false;
    const explicitUiInteraction = containsExplicitUiInteraction(task.originalRequest);
    const verifiedUiInteraction = task.steps.some((step) => step.status === 'completed' && isVerifiedInteractiveTool(step.toolId));
    if (decision.status === 'done' && explicitUiInteraction && !verifiedUiInteraction) {
      prematureDoneRejected = true;
      const continuationGoal = [
        task.originalRequest,
        'Completion guard: the request explicitly includes a visible UI interaction, and no interactive UI action has been executed and verified yet.',
        'Do not return done based only on the current screenshot. Select one safe action for the explicit interaction using a currently visible, enabled accessibility control and a registered interactive automation tool. If the target cannot be identified safely, ask one concise clarification.',
      ].join('\n\n');
      try {
        decision = await this.skills.decideVisualNext(continuationGoal, [
          ...task.steps.map((step) => `${step.status} ${step.toolId}: ${task.state.verificationEvidence?.find((item) => item.stepId === step.id)?.message ?? JSON.stringify(step.input)}`),
          'Premature completion was rejected because the explicit UI interaction has not been executed and verified.',
        ], signal);
      } catch (error) {
        task.message = error instanceof Error ? error.message : 'Local visual reasoning failed while checking the requested interaction.';
        return 'unavailable';
      }
      if (decision.status !== 'action') {
        const question = decision.status === 'clarify'
          ? decision.question
          : 'YLW could not identify a safe visible control for the requested interaction. Please clarify the target or ask YLW to continue after placing that control on screen.';
        task.status = 'awaiting-clarification'; task.state.pendingClarification = question;
        task.state.visualDecisionTrace ??= [];
        task.state.visualDecisionTrace.push({ observedAt: Date.now(), status: decision.status, ...(decision.observationFingerprint ? { observationFingerprint: decision.observationFingerprint } : {}), ...(typeof decision.captureMs === 'number' ? { captureMs: decision.captureMs } : {}), ...(typeof decision.inferenceMs === 'number' ? { inferenceMs: decision.inferenceMs } : {}), ...(typeof decision.cacheHit === 'boolean' ? { cacheHit: decision.cacheHit } : {}), reason: 'Premature done was rejected; the explicit UI interaction remains unverified.' });
        task.message = question;
        return 'clarify';
      }
    }
    task.state.currentComputerState = { observedAt: Date.now(), application: 'local foreground window', reasoning: decision.status === 'done' ? decision.reason : decision.status === 'clarify' ? decision.question : decision.reason, source: 'local SmolVLM2 visual reasoning and Windows UI Automation' };
    task.state.visualDecisionTrace ??= [];
    if (prematureDoneRejected) task.state.visualDecisionTrace.push({ observedAt: Date.now(), status: 'done', reason: 'Premature done was rejected because an explicit visible UI interaction was still unverified.' });
    const fingerprint = decision.observationFingerprint;
    if (fingerprint && run.observedFingerprints.at(-1) !== fingerprint) run.progressCount += 1;
    if (fingerprint) { run.observedFingerprints.push(fingerprint); if (run.observedFingerprints.length > 32) run.observedFingerprints.shift(); }
    const actionKey = decision.status === 'action' ? JSON.stringify([decision.toolId, decision.targetId ?? '', decision.input]) : '';
    const repeatedAction = Boolean(actionKey && run.selectedActions.includes(`${fingerprint}:${actionKey}`));
    run.noProgressRepeats = repeatedAction ? run.noProgressRepeats + 1 : 0;
    if (decision.status === 'action' && fingerprint) run.selectedActions.push(`${fingerprint}:${actionKey}`);
    if (run.noProgressRepeats >= 1) { task.message = 'Visual progress stopped: the same action was selected again for an unchanged freshly observed screen. No further action was taken.'; return 'unavailable'; }
    task.state.visualDecisionTrace.push({ observedAt: Date.now(), status: decision.status, ...(decision.status === 'action' ? { toolId: decision.toolId, ...(decision.targetId ? { targetId: decision.targetId } : {}), ...(decision.targetBounds ? { bounds: decision.targetBounds } : {}) } : {}), ...(fingerprint ? { observationFingerprint: fingerprint } : {}), ...(typeof decision.captureMs === 'number' ? { captureMs: decision.captureMs } : {}), ...(typeof decision.inferenceMs === 'number' ? { inferenceMs: decision.inferenceMs } : {}), ...(typeof decision.cacheHit === 'boolean' ? { cacheHit: decision.cacheHit } : {}), reason: decision.status === 'clarify' ? decision.question : decision.reason });
    if (decision.status === 'done') {
      const evidence = task.state.verificationEvidence ?? [];
      const verifiedSteps = task.steps.filter((step) => step.status === 'completed' && evidence.some((item) => item.stepId === step.id && item.verified));
      if (requiresIndependentVisualAssessment(task.originalRequest) && !task.steps.some((step) => step.toolId !== 'perception.capture-screen' && step.status === 'completed' && evidence.some((item) => item.stepId === step.id && item.verified))) {
        task.message = 'The screen capture was verified, but the requested semantic outcome has no independent result evidence. The visual model’s done response is not proof of the requested result.';
        this.recordTrace(task.id, { stage: 'verification', status: 'blocked', message: task.message });
        return 'unavailable';
      }
      if (!verifiedSteps.length) {
        task.message = 'The visual model proposed completion, but no executed action has independent handler evidence. The task remains unverified.';
        this.recordTrace(task.id, { stage: 'verification', status: 'blocked', toolId: undefined, message: task.message });
        return 'unavailable';
      }
      task.state.pendingClarification = undefined; task.message = decision.reason; return 'done';
    }
    if (decision.status === 'clarify') { task.status = 'awaiting-clarification'; task.state.pendingClarification = decision.question; task.message = decision.question; return 'clarify'; }
    const checked = this.security.tools.validate(decision.toolId, decision.input);
    if (!checked.tool) { task.message = `The visual proposal was rejected by local schema validation: ${checked.error}`; return 'unavailable'; }
    const policy = this.security.evaluate(decision.toolId, decision.input, this.settings(), { originalRequest: task.originalRequest, stepCount: task.steps.length + 1 });
    if (!policy.allowed) { task.message = policy.reason; return 'unavailable'; }
    const previousVerified = [...task.steps].reverse().find((candidate) => candidate.status === 'completed');
    const step: TaskStep = { id: randomUUID(), toolId: decision.toolId, input: { ...decision.input }, attempts: 0, status: 'pending', ...(previousVerified ? { dependsOn: [previousVerified.id] } : {}) };
    task.steps.push(step); task.state.verificationCriteria.push(decision.verification); task.state.requiredPermissions = [...new Set([...task.state.requiredPermissions, checked.tool.permission])];
    task.status = 'queued'; task.message = `Observed the current screen and selected ${decision.toolId}: ${decision.reason}`;
    this.syncState(task); this.event(task, 'task-queued', task.message, step.id);
    return 'action';
  }
  private completeVisualGoal(task: LocalTask): LocalTask {
    const result = this.verifyGoal(task);
    if (!result.verified) return this.failed(task, undefined, result.message);
    const reportedOutcome = task.message.trim();
    task.status = 'completed'; task.message = `Visual outcome: ${reportedOutcome} ${result.message}`; this.event(task, 'task-completed', task.message); return snapshot(task);
  }
  async resume(id: unknown, choiceId: unknown): Promise<LocalTask> {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined;
    if (!task || task.status !== 'awaiting-selection' || typeof choiceId !== 'string') throw new Error('This task is not waiting for a valid selection.');
    const choice = task.choices?.find((item) => item.id === choiceId);
    if (!choice) throw new Error('That option is no longer available.');
    const next = task.steps.find((step) => step.status === 'pending');
    if (!next && choice.target?.completeOnSelect === true) {
      task.selectedTarget = choice; task.choices = undefined;
      const verification = this.verifyGoal(task);
      if (!verification.verified) return this.failed(task, undefined, verification.message);
      task.status = 'completed'; task.message = `${verification.message} Selected ${choice.label}${choice.description ? ` (${choice.description})` : ''}.`;
      this.event(task, 'task-completed', task.message); return snapshot(task);
    }
    if (!next) return this.failed(task, undefined, 'The pending task has no remaining action.');
    task.selectedTarget = choice; task.choices = undefined;
    Object.assign(next.input, choice.target ?? { profileId: choice.id });
    task.status = 'resuming';
    // execute accepts queued tasks; completed discovery remains completed and is skipped.
    task.status = 'queued';
    return this.execute(task.id);
  }
  clarify(id: unknown, answer: unknown, intent: LocalIntent): LocalTask {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined;
    if (!task || task.status !== 'awaiting-clarification' || typeof answer !== 'string' || !answer.trim()) throw new Error('This task is not waiting for clarification.');
    if (task.adaptiveVisual && task.state.visualRun) return this.clarifyVisual(id, answer);
    const replanned = this.plan(intent, `${task.originalRequest ?? ''}\nClarification: ${answer.trim()}`);
    this.tasks.delete(replanned.id);
    task.title = replanned.title; task.originalRequest = replanned.originalRequest; task.status = replanned.status; task.steps = replanned.steps; task.state = replanned.state; task.choices = replanned.choices; task.selectedTarget = undefined;
    task.message = replanned.message; task.updatedAt = Date.now();
    this.event(task, 'task-queued', task.message);
    return snapshot(task);
  }
  clarifyVisual(id: unknown, answer: unknown): LocalTask {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined;
    if (!task || task.status !== 'awaiting-clarification' || !task.adaptiveVisual || !task.state.visualRun || typeof answer !== 'string' || !answer.trim()) throw new Error('This adaptive visual task is not waiting for clarification.');
    task.originalRequest = `${task.originalRequest ?? ''}\nUser clarification: ${answer.trim()}`;
    task.state.pendingClarification = undefined;
    task.status = 'queued';
    task.message = 'Fresh screen observation will resume the adaptive visual task.';
    task.updatedAt = Date.now();
    this.event(task, 'task-queued', task.message);
    return snapshot(task);
  }
  clarifyProposal(id: unknown, answer: unknown, proposal: TaskProposal): LocalTask {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined;
    if (!task || task.status !== 'awaiting-clarification' || typeof answer !== 'string' || !answer.trim()) throw new Error('This task is not waiting for clarification.');
    const replanned = this.planProposal(proposal, `${task.originalRequest ?? ''}\nClarification: ${answer.trim()}`);
    this.tasks.delete(replanned.id);
    task.title = replanned.title; task.originalRequest = replanned.originalRequest; task.status = replanned.status; task.steps = replanned.steps; task.state = replanned.state; task.choices = undefined; task.selectedTarget = undefined; task.message = replanned.message; task.updatedAt = Date.now();
    this.event(task, 'task-queued', task.message); return snapshot(task);
  }
  cancel(id: unknown): boolean {
    if (typeof id !== 'string') return false;
    const controller = this.controllers.get(id);
    const recovery = this.recoveryControllers.get(id);
    if (!controller && !recovery) return false;
    this.cancellationRequests.add(id);
    controller?.abort();
    recovery?.abort();
    return true;
  }
  cancelPending(id: unknown): boolean { const task = typeof id === 'string' ? this.tasks.get(id) : undefined; if (!task || !['queued', 'awaiting-confirmation', 'awaiting-observer', 'awaiting-selection', 'awaiting-clarification', 'partial'].includes(task.status)) return false; this.cancelled(task, task.steps.find((step) => step.status === 'awaiting-confirmation' || step.status === 'awaiting-observer')); task.choices = undefined; return true; }
  cancelAll(): void { this.controllers.forEach((controller, id) => { this.cancellationRequests.add(id); controller.abort(); }); this.recoveryControllers.forEach((controller) => controller.abort()); }
  get(id: unknown): LocalTask | undefined { return typeof id === 'string' ? this.tasks.get(id) && snapshot(this.tasks.get(id)!) : undefined; }
  private syncState(task: LocalTask): void { task.state.plannedActions = task.steps.map((step) => ({ stepId: step.id, toolId: step.toolId, status: step.status })); task.state.completedActions = task.steps.filter((step) => step.status === 'completed').map((step) => step.id); task.state.remainingActions = task.steps.filter((step) => step.status === 'pending' || step.status === 'awaiting-confirmation' || step.status === 'awaiting-observer' || step.status === 'running').map((step) => step.id); }
  private async replanAfterFailure(task: LocalTask, failedStep: TaskStep, failureMessage: string, signal: AbortSignal): Promise<boolean> {
    if (!this.recoveryPlanner || task.state.recoveryAttempts.length || signal.aborted || !task.originalRequest) return false;
    const completed = task.steps.filter((step) => step.status === 'completed' && task.state.verificationEvidence?.some((evidence) => evidence.stepId === step.id && evidence.verified)).map((step) => ({ toolId: step.toolId, input: { ...step.input }, verification: task.state.verificationEvidence?.find((evidence) => evidence.stepId === step.id)?.message ?? 'Verified by the local action handler.' }));
    const observedState = [...task.state.recoveryObservations].reverse().find((item) => item.afterStepId === failedStep.id && item.status === 'observed')?.state;
    const context: TaskRecoveryContext = { originalRequest: task.originalRequest, failedStep: { id: failedStep.id, toolId: failedStep.toolId, input: { ...failedStep.input } }, failureMessage, completed, ...(observedState ? { observedState: { ...observedState } } : {}) };
    const record = (status: 'accepted' | 'rejected' | 'unavailable', toolIds: string[], message: string) => task.state.recoveryAttempts.push({ afterStepId: failedStep.id, status, toolIds, message, observedAt: Date.now() });
    try {
      const proposal = await this.recoveryPlanner(context, signal);
      if (signal.aborted) return false;
      if (!proposal || !proposal.steps.length || proposal.steps.length > 3 || proposal.clarification) { record('unavailable', [], proposal?.clarification || 'No safe alternative action plan was returned.'); return false; }
      const validated: TaskStep[] = [];
      const seen = new Set<string>();
      for (const candidate of proposal.steps) {
        const wasPlanned = task.steps.some((step) => step.toolId === candidate.toolId && JSON.stringify(step.input) === JSON.stringify(candidate.input));
        if (!proposal.localRecovery && !wasPlanned && !safeRecoveryDiscovery(candidate.toolId, candidate.input, task.steps)) { record('rejected', [], `The alternative plan proposed an ungrounded action: ${candidate.toolId}.`); return false; }
        const deferredFileReopen = failedStep.toolId === 'file.open' && candidate.toolId === 'file.open'
          && validated.some((step) => step.toolId === 'file.discover' && step.input.select === true)
          && candidate.input.path === failedStep.input.path;
        if (candidate.toolId === failedStep.toolId && !deferredFileReopen) { record('rejected', [], 'The alternative plan repeated the failed tool without an intervening user-selected target.'); return false; }
        const checked = this.security.tools.validate(candidate.toolId, candidate.input);
        if (!checked.tool) { record('rejected', [], `The alternative plan failed local schema validation: ${checked.error}`); return false; }
        const signature = `${checked.tool.id}:${JSON.stringify(candidate.input)}`;
        if (seen.has(signature) || completed.some((item) => item.toolId === checked.tool!.id && JSON.stringify(item.input) === JSON.stringify(candidate.input))) { record('rejected', [], 'The alternative plan repeated an action already completed.'); return false; }
        seen.add(signature);
        validated.push({ id: randomUUID(), toolId: checked.tool.id, input: { ...candidate.input }, attempts: 0, status: 'pending' });
      }
      const preservesOriginalOutcome = proposal.localRecovery && (
        failedStep.toolId === 'file.open' && validated.some((step) => step.toolId === 'file.open')
        || failedStep.toolId === 'browser.navigate' && validated.some((step) => step.toolId === 'browser.open-public' && step.input.url === failedStep.input.url && step.input.browser === failedStep.input.browser)
      )
        || validated.some((candidate) => task.steps.some((original) => original.id !== failedStep.id && original.toolId === candidate.toolId && JSON.stringify(original.input) === JSON.stringify(candidate.input)));
      if (!preservesOriginalOutcome) { record('rejected', validated.map((step) => step.toolId), 'The alternative plan did not preserve a locally grounded action for the original requested outcome.'); return false; }
      const failedIndex = task.steps.findIndex((step) => step.id === failedStep.id);
      if (failedIndex < 0) { record('rejected', [], 'The failed action is no longer part of the active task.'); return false; }
      const prior = task.steps.slice(0, failedIndex);
      for (let index = 0; index < validated.length; index += 1) validated[index].dependsOn = index ? [validated[index - 1].id] : prior.length ? [prior[prior.length - 1].id] : undefined;
      task.steps.splice(failedIndex, task.steps.length - failedIndex, ...validated);
      task.state.verificationCriteria = [...task.state.verificationCriteria.slice(0, failedIndex), ...validated.map((step, index) => proposal.steps[index].verification || `Verify the observed result of ${step.toolId}.`)];
      record('accepted', validated.map((step) => step.toolId), 'A bounded alternative plan passed local tool-schema validation; each action remains subject to normal permissions and confirmation.');
      task.message = `The failed action was replaced with ${validated.length} locally validated alternative step(s).`;
      this.syncState(task);
      this.event(task, 'task-queued', task.message, validated[0]?.id);
      return true;
    } catch (error) {
      if (!signal.aborted) record('unavailable', [], error instanceof Error ? error.message : 'Alternative planning failed.');
      return false;
    }
  }
  private verifyGoal(task: LocalTask): { verified: boolean; message: string } {
    const evidence = task.state.verificationEvidence ?? [];
    const missing = task.steps.filter((step) => step.status !== 'completed' || !evidence.some((item) => item.stepId === step.id && item.verified));
    if (!task.steps.length || missing.length) return { verified: false, message: 'The requested goal is not verified: one or more planned actions lack successful result evidence.' };
    return { verified: true, message: `Goal verified: all ${task.steps.length} planned action(s) have successful result evidence.` };
  }
  private async refreshAfterUiFailure(task: LocalTask, step: TaskStep, signal: AbortSignal, taskId?: string): Promise<string | undefined> {
    if (!step.toolId.startsWith('automation.') || ['automation.inspect-screen', 'automation.inspect-controls', 'automation.inspect-foreground'].includes(step.toolId) || signal.aborted) return undefined;
    const policy = this.security.evaluate('automation.inspect-screen', {}, this.settings());
    if (!policy.allowed || policy.requiresConfirmation) { task.state.recoveryObservations.push({ afterStepId: step.id, status: 'blocked', message: policy.reason }); return undefined; }
    const recoveryController = new AbortController();
    if (taskId) this.recoveryControllers.set(taskId, recoveryController);
    const cancelRecovery = () => recoveryController.abort();
    signal.addEventListener('abort', cancelRecovery, { once: true });
    try {
      const observed = await withTimeout(this.skills.execute('automation.inspect-screen', {}, this.settings(), recoveryController.signal), 8_000, recoveryController, () => {});
      const observation = { afterStepId: step.id, status: observed.verified ? 'observed' as const : 'failed' as const, message: observed.message, ...(observed.data ? { state: observed.data } : {}) };
      task.state.recoveryObservations.push(observation);
      if (!observed.verified) return undefined;
      if (observed.data) task.state.currentComputerState = { ...observed.data, observedAt: Date.now(), afterStepId: step.id, recoveryRefresh: true };
      const state = observed.data;
      const errors = state && Array.isArray(state.errors) ? state.errors.filter((item) => typeof item === 'string').slice(0, 3) : [];
      const dialogs = state && Array.isArray(state.dialogs) ? state.dialogs.filter((item) => typeof item === 'string').slice(0, 2) : [];
      return [state?.application, state?.title, dialogs.length ? `dialog ${dialogs.join(', ')}` : undefined, errors.length ? `UI message ${errors.join(', ')}` : undefined].filter((item) => typeof item === 'string' && item).join('; ') || 'a fresh accessibility snapshot is available';
    } catch (error) { const cancelled = signal.aborted || recoveryController.signal.aborted; task.state.recoveryObservations.push({ afterStepId: step.id, status: cancelled ? 'blocked' : 'failed', message: cancelled ? 'Task cancelled during recovery observation.' : error instanceof Error ? error.message : 'State refresh failed.' }); return undefined; }
    finally { signal.removeEventListener('abort', cancelRecovery); if (taskId && this.recoveryControllers.get(taskId) === recoveryController) this.recoveryControllers.delete(taskId); }
  }
  private failed(task: LocalTask, step: TaskStep | undefined, message: string): LocalTask {
    if (step) step.status = 'failed';
    this.syncState(task);
    const completed = task.steps.filter((item) => item.status === 'completed').length;
    task.status = completed ? 'partial' : 'failed';
    task.message = completed ? `${completed} step(s) completed before failure: ${message}` : message;
    const stage: TaskTraceEntry['stage'] = step ? 'execution' : 'verification';
    if (!task.trace.some((entry) => entry.stage === stage && entry.status === 'failed' && entry.stepId === step?.id && entry.message === message)) this.recordTrace(task.id, { stage, status: 'failed', ...(step ? { stepId: step.id, toolId: step.toolId } : {}), message });
    this.event(task, 'task-failed', task.message, step?.id);
    return snapshot(task);
  }
  private cancelled(task: LocalTask, step?: TaskStep): LocalTask { if (step) step.status = 'cancelled'; this.syncState(task); task.status = 'cancelled'; task.message = 'Task cancelled.'; this.event(task, 'task-cancelled', task.message, step?.id); return snapshot(task); }
  private event(task: LocalTask, type: TaskEvent['type'], message: string, stepId?: string, targetId?: string, bounds?: TaskEvent['bounds']): void {
    task.updatedAt = Date.now();
    if (type === 'task-queued' && task.trace.length === 0) this.recordTrace(task.id, { stage: 'planning', status: task.status === 'unsupported' ? 'failed' : task.status === 'awaiting-clarification' ? 'waiting' : 'passed', message });
    if (type === 'task-completed') this.recordTrace(task.id, { stage: 'task', status: 'passed', stepId, message });
    if (type === 'task-failed') this.recordTrace(task.id, { stage: 'task', status: 'failed', stepId, message });
    if (type === 'task-cancelled') this.recordTrace(task.id, { stage: 'task', status: 'blocked', stepId, message });
    this.emit({ taskId: task.id, type, timestamp: task.updatedAt, stepId, message, targetId, bounds });
  }
}
function requiresObserverContact(toolId: string): boolean {
  return toolId.startsWith('automation.') && !['automation.inspect-foreground', 'automation.inspect-screen', 'automation.inspect-controls'].includes(toolId)
    || ['application.open', 'application.switch', 'application.close', 'application.open-project', 'browser.open-public', 'browser.navigate', 'browser.new-tab', 'browser.select-tab', 'browser.close-tab', 'browser.youtube-search', 'browser.youtube-play-first', 'browser.youtube-play-video', 'browser.youtube-latest', 'system.open-settings', 'file.open'].includes(toolId);
}
function requestsScreenText(request?: string): boolean {
  return Boolean(request && /\b(?:read|transcribe|extract|quote)\b.*\b(?:text|words?)\b.*\b(?:visible|shown|current|screen|display)\b/i.test(request));
}
function capturedOcrText(data?: Record<string, unknown>): string {
  const visual = data?.visual;
  return visual && typeof visual === 'object' && !Array.isArray(visual) && typeof (visual as Record<string, unknown>).text === 'string'
    ? ((visual as Record<string, unknown>).text as string).trim()
    : '';
}
function requiresIndependentVisualAssessment(request?: string): boolean {
  return Boolean(request && /\b(?:assess|determine|evaluate|infer|classify|decide|identify)\b/i.test(request) && /\b(?:screen|interface|window|result|input)\b/i.test(request));
}
function planStep(intent: LocalIntent): TaskStep | undefined {
  const e = intent.entities; const action = e.action;
  let toolId: string | undefined; let input: Record<string, unknown> = {};
  if (intent.kind === 'file-operation' && action === 'open-project') { toolId = 'file.discover'; input = { ...(e.fileName ? { query: e.fileName } : {}), select: true }; }
  else if (intent.kind === 'application-control' && action === 'discover-applications') { toolId = 'application.discover'; }
  else if (intent.kind === 'application-control' && action === 'inspect-foreground') { toolId = 'automation.inspect-foreground'; }
  else if (intent.kind === 'application-control' && action === 'inspect-screen') { toolId = 'automation.inspect-screen'; }
  else if (intent.kind === 'application-control' && action === 'capture-screen') { toolId = 'perception.capture-screen'; }
  else if (intent.kind === 'application-control' && action === 'list-windows') { toolId = 'application.list-windows'; }
  else if (intent.kind === 'application-control' && action === 'inspect-controls') { toolId = 'automation.inspect-controls'; }
  else if (intent.kind === 'application-control' && (action === 'focus-window' || action === 'switch') && e.application) { toolId = 'automation.window-state'; input = { application: e.application, target: { controlType: 'window' }, windowState: 'normal' }; }
  else if (intent.kind === 'application-control' && (action === 'minimize' || action === 'maximize' || action === 'restore')) { toolId = 'automation.window-state'; input = { ...(e.application ? { application: e.application } : {}), target: { controlType: 'window' }, windowState: action === 'restore' ? 'normal' : action }; }
  else if (intent.kind === 'application-control' && (action === 'close' || action === 'quit') && e.application) { toolId = 'application.close'; input = { application: e.application }; }
  else if (intent.kind === 'application-control' && e.application) { toolId = 'application.open'; input = { application: e.application }; }
  else if (intent.kind === 'browser-operation' && action === 'discover-profiles') { toolId = 'browser.discover-profiles'; input = { ...(e.browser ? { browser: e.browser } : {}) }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-search' && e.searchQuery) { toolId = 'browser.youtube-search'; input = { browser: e.browser ?? 'chrome', query: e.searchQuery }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-play-first') { toolId = 'browser.youtube-play-first'; input = { browser: e.browser ?? 'chrome' }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-play-video' && e.videoTitle) { toolId = 'browser.youtube-play-video'; input = { browser: e.browser ?? 'chrome', titlePrefix: e.videoTitle }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-latest' && e.channelName) { toolId = 'browser.youtube-latest'; input = { browser: e.browser ?? 'chrome', channel: e.channelName }; }
  else if (intent.kind === 'browser-operation' && action === 'navigate' && e.browser && e.website) { toolId = e.profileId ? 'browser.open-public' : 'browser.navigate'; input = { browser: e.browser, ...(e.profileId ? { profileId: e.profileId } : {}), url: /^https?:\/\//i.test(e.website) ? e.website : `https://${e.website}`, ...(/^(?:https?:\/\/)?(?:www\.)?youtube\.com(?:\/|$)/i.test(e.website) ? { expectedTitle: 'YouTube' } : {}) }; }
  else if (intent.kind === 'browser-operation' && ['list-tabs', 'new-tab', 'select-tab', 'close-tab'].includes(action ?? '') && e.browser) {
    toolId = `browser.${action}`;
    input = { browser: e.browser, ...(e.tabTitlePrefix ? { titlePrefix: e.tabTitlePrefix } : {}) };
  }
  else if (intent.kind === 'browser-operation' && e.website) { toolId = 'browser.open-public'; input = { url: /^https?:\/\//i.test(e.website) ? e.website : `https://${e.website}`, ...(e.browser ? { browser: e.browser } : {}), ...(e.profileId ? { profileId: e.profileId } : {}) }; }
  else if (intent.kind === 'system-operation' && action === 'system-info') { toolId = 'system.info'; }
  else if (intent.kind === 'system-operation' && ['media-current', 'media-play', 'media-pause', 'media-toggle'].includes(action ?? '')) { toolId = `media.${action?.slice('media-'.length)}`; }
  else if (intent.kind === 'system-operation' && action === 'open-settings' && e.settingsPage) { toolId = 'system.open-settings'; input = { page: e.settingsPage }; }
  else if (intent.kind === 'file-search' && e.folder) { toolId = 'file.search'; input = { root: e.folder, query: e.fileName ?? '' }; }
  else if (intent.kind === 'file-search') { toolId = 'file.discover'; input = { ...(e.fileName ? { query: e.fileName } : {}), ...fileTypeFilter(e.fileType), ...(action === 'latest' ? { latest: true } : {}) }; }
  else if (intent.kind === 'file-operation' && ['open-matching', 'open-latest'].includes(action ?? '')) { toolId = 'file.discover'; input = { ...(e.fileName ? { query: e.fileName } : {}), ...fileTypeFilter(e.fileType), latest: action === 'open-latest', select: true }; }
  else if (intent.kind === 'file-operation' && action === 'read' && e.fileName) { toolId = 'file.read-selected'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && action === 'extract-archive' && e.source && e.destination) { toolId = 'archive.extract-zip'; input = { source: e.source, destination: e.destination }; }
  else if (intent.kind === 'file-operation' && action === 'create-document' && e.fileName && e.documentFormat && e.documentTitle) { toolId = 'document.create'; input = { path: e.fileName, format: e.documentFormat, title: e.documentTitle, ...(e.documentContent !== undefined ? { content: e.documentContent } : {}), ...(e.documentRows ? { rows: e.documentRows } : {}), ...(e.documentFormulas ? { formulas: e.documentFormulas } : {}), ...(e.documentSlides ? { slides: e.documentSlides } : {}) }; }
  else if (intent.kind === 'file-operation' && action === 'convert-to-pdf' && e.source && e.destination) { toolId = 'document.convert-to-pdf'; input = { source: e.source, destination: e.destination }; }
  else if (intent.kind === 'file-operation' && action === 'download' && e.downloadUrl && e.fileName) { toolId = 'file.download'; input = { url: e.downloadUrl, path: e.fileName }; }
  else if (intent.kind === 'file-operation' && (action === 'create' || action === 'create-folder') && e.fileName) { toolId = action === 'create-folder' ? 'file.create-folder' : 'file.create-empty'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && action === 'delete' && e.fileName) { toolId = 'file.delete'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && action === 'open' && e.fileName) { toolId = 'file.open'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && ['copy', 'move', 'rename'].includes(action ?? '') && e.source && e.destination) { toolId = `file.${action}`; input = { source: e.source, destination: e.destination }; }
  else if (intent.kind === 'reminder' && action === 'list-reminders') { toolId = 'reminder.list'; }
  else if (intent.kind === 'reminder' && action === 'cancel-reminder' && (e.reminderId || e.reminderQuery)) { toolId = 'reminder.cancel'; input = e.reminderId ? { id: e.reminderId } : { title: e.reminderQuery }; }
  else if (intent.kind === 'reminder' && action === 'edit-reminder' && e.reminderId && e.reminderTitle && e.reminderDueAt) { toolId = 'reminder.edit'; input = { id: e.reminderId, title: e.reminderTitle, dueAt: Date.parse(e.reminderDueAt), ...(e.reminderRecurrence ? { recurrence: e.reminderRecurrence } : {}) }; }
  else if (intent.kind === 'reminder' && action === 'create-reminder' && e.reminderTitle && e.reminderDueAt) { toolId = 'reminder.create'; input = { title: e.reminderTitle, dueAt: Date.parse(e.reminderDueAt), ...(e.reminderRecurrence ? { recurrence: e.reminderRecurrence } : {}) }; }
  if (!toolId) return undefined;
  return { id: randomUUID(), toolId, input, attempts: 0, status: 'pending' };
}
function containsExplicitUiInteraction(request?: string): boolean {
  if (!request) return false;
  const affirmative = request.replace(/\b(?:do\s+not|don't|never|without)\b[^.!?]*(?:[.!?]|$)/gi, ' ');
  return /\b(?:click|tap|press|type|select|focus|scroll|drag|drop|draw|navigate)\b/i.test(affirmative);
}
function isVerifiedInteractiveTool(toolId: string): boolean {
  return /^automation\.(?:click|invoke|activate|set-value|key-chord|select-tab|close-tab|scroll|drag-drop)$/.test(toolId);
}
function snapshot(task: LocalTask): LocalTask { return { ...task, trace: task.trace.map((entry) => ({ ...entry })), state: { ...task.state, ...(task.state.currentComputerState ? { currentComputerState: { ...task.state.currentComputerState } } : {}), plannedActions: task.state.plannedActions.map((action) => ({ ...action })), completedActions: [...task.state.completedActions], remainingActions: [...task.state.remainingActions], requiredPermissions: [...task.state.requiredPermissions], verificationCriteria: [...task.state.verificationCriteria], recoveryObservations: task.state.recoveryObservations.map((observation) => ({ ...observation, ...(observation.state ? { state: { ...observation.state } } : {}) })), recoveryAttempts: task.state.recoveryAttempts.map((attempt) => ({ ...attempt, toolIds: [...attempt.toolIds] })), ...(task.state.lastObservation ? { lastObservation: { ...task.state.lastObservation, ...(task.state.lastObservation.data ? { data: { ...task.state.lastObservation.data } } : {}) } } : {}) }, steps: task.steps.map((step) => ({ ...step, input: { ...step.input } })) }; }
function fileTypeFilter(fileType?: string): Record<string, unknown> {
  if (!fileType) return {};
  const grouped: Record<string, string[]> = { pptx: ['.pptx', '.ppt'], xlsx: ['.xlsx', '.xls', '.csv'], document: ['.pdf', '.doc', '.docx', '.rtf', '.odt', '.txt'], image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'], video: ['.mp4', '.mov', '.mkv', '.webm'], audio: ['.mp3', '.wav', '.m4a', '.flac', '.ogg'] };
  return grouped[fileType] ? { extensions: grouped[fileType] } : { extension: `.${fileType}` };
}
function safeRecoveryDiscovery(toolId: string, input: Record<string, unknown>, planned: TaskStep[]): boolean {
  if (toolId === 'application.discover' || toolId === 'application.list-windows' || toolId === 'system.info') return Object.keys(input).length === 0;
  if (toolId === 'browser.discover-profiles') return Object.keys(input).every((key) => key === 'browser' || key === 'select') && (input.browser === undefined || input.browser === 'chrome' || input.browser === 'edge') && (input.select === undefined || typeof input.select === 'boolean');
  if (toolId === 'file.discover') {
    const allowed = new Set(['query', 'extension', 'extensions', 'latest', 'select']);
    if (Object.keys(input).some((key) => !allowed.has(key))) return false;
    const knownStrings = new Set(planned.flatMap((step) => Object.values(step.input).filter((value): value is string => typeof value === 'string')));
    return (input.query === undefined || typeof input.query === 'string' && knownStrings.has(input.query))
      && (input.extension === undefined || typeof input.extension === 'string' && /^\.[a-z0-9]{1,10}$/i.test(input.extension))
      && (input.extensions === undefined || Array.isArray(input.extensions) && input.extensions.every((extension) => typeof extension === 'string' && /^\.[a-z0-9]{1,10}$/i.test(extension)))
      && (input.latest === undefined || typeof input.latest === 'boolean') && (input.select === undefined || typeof input.select === 'boolean');
  }
  if (toolId === 'automation.inspect-foreground' || toolId === 'automation.inspect-controls' || toolId === 'automation.inspect-screen') {
    return Object.keys(input).every((key) => key === 'handle' || key === 'maxElements')
      && (input.handle === undefined || typeof input.handle === 'number' && planned.some((step) => Object.values(step.input).includes(input.handle)))
      && (input.maxElements === undefined || typeof input.maxElements === 'number' && Number.isInteger(input.maxElements) && input.maxElements >= 1 && input.maxElements <= 200);
  }
  return false;
}
function targetDetails(data: unknown): { id: string; bounds?: NonNullable<TaskEvent['bounds']> } | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const value = data as Record<string, unknown>;
  const candidate = (value.target && typeof value.target === 'object' ? value.target : value) as Record<string, unknown>;
  const id = typeof candidate.automationId === 'string' && candidate.automationId || typeof candidate.handle === 'number' && String(candidate.handle);
  if (!id) return undefined;
  const rawBounds = candidate.bounds;
  if (!rawBounds || typeof rawBounds !== 'object' || Array.isArray(rawBounds)) return { id };
  const b = rawBounds as Record<string, unknown>;
  const x = numberAt(b, 'x', 'X'); const y = numberAt(b, 'y', 'Y'); const width = numberAt(b, 'width', 'Width'); const height = numberAt(b, 'height', 'Height');
  return [x, y, width, height].every((entry) => typeof entry === 'number' && Number.isFinite(entry)) ? { id, bounds: { x: x!, y: y!, width: width!, height: height! } } : { id };
}
function numberAt(value: Record<string, unknown>, lower: string, upper: string): number | undefined { const candidate = value[lower] ?? value[upper]; return typeof candidate === 'number' ? candidate : undefined; }
function withTimeout<T>(work: Promise<T>, ms: number, controller: AbortController, onTimeout: () => void): Promise<T> { return new Promise((resolve, reject) => { const signal = controller.signal; const timer = setTimeout(() => { onTimeout(); controller.abort(); reject(new Error('Task step timed out.')); }, ms); const cancel = () => { clearTimeout(timer); reject(new Error('Task cancelled.')); }; signal.addEventListener('abort', cancel, { once: true }); work.then((value) => { clearTimeout(timer); signal.removeEventListener('abort', cancel); resolve(value); }, (error) => { clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(error); }); }); }
