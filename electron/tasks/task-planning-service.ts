import type { SecurityEngine } from '../local/security-engine';
import type { LocalIntentRouter } from '../local/intent-router';
import type { LocalIntent } from '../local/types';
import type { CloudBrain, ComputerTaskSignal } from '../ai/cloud-brain';
import type { WorkflowEngine } from './workflow-engine';
import type { LocalTask, TaskProposal, TaskRecoveryContext } from './types';
import { basename, extname } from 'node:path';

/** Authoritative owner for routing, clarification, resumption and execution of YLW tasks. */
export class TaskOrchestrator {
  constructor(
    private readonly router: LocalIntentRouter,
    private readonly brain: Pick<CloudBrain, 'proposeTask' | 'understandTask' | 'classifyComputerTask'>,
    private readonly security: SecurityEngine,
    private readonly workflows: WorkflowEngine,
  ) {}

  async plan(input: unknown): Promise<LocalTask> {
    let intent = this.router.route(input);
    if (typeof input === 'string' && this.workflows.visualReasoningAvailable() && (requiresVisualUnderstanding(input, intent) || requiresExplicitVisualInteraction(input))) {
      return this.workflows.planVisualGoal(input);
    }
    if (intent.kind === 'unsupported') {
      if (typeof input === 'string' && !intent.cloudAllowed && this.workflows.visualReasoningAvailable()) return this.workflows.planVisualGoal(input);
      return this.workflows.plan(intent, typeof input === 'string' ? input : undefined);
    }
    if (typeof input === 'string') {
      const signal = categoryOnlySignal(input);
      const taskLike = signal && (signal.actionCategories.length > 0 || signal.utteranceForm === 'direct' || signal.utteranceForm === 'polite-request');
      const questionAboutComputerObject = !isConceptualQuestion(input) && signal?.utteranceForm === 'question' && signal.objectCategories.length > 0;
      if (signal && intent.cloudAllowed && (!isConceptualQuestion(input) || signal.actionCategories.length > 0) && (taskLike || questionAboutComputerObject)) {
        const classification = await this.brain.classifyComputerTask(signal);
        if (classification && 'computerTask' in classification && classification.computerTask) {
          const taskIntent = { kind: 'ambiguous-task' as const, confidence: .3, entities: {}, steps: [], cloudAllowed: false, clarification: 'I understood this as a computer-use request from its action/object categories, but the local planner could not safely resolve the target and outcome. Please describe what should be changed and where. No computer action was taken.' };
          return this.workflows.plan(taskIntent, input);
        }
        if (classification && 'computerTask' in classification && classification.computerTask === false && signal.utteranceForm === 'question') intent = { kind: 'conversation', confidence: .78, entities: {}, steps: [], cloudAllowed: true };
      }
    }
    // A high-confidence registered local interpretation is already safe and
    // specific. Avoid a slower provider proposal that can contradict it.
    if (typeof input === 'string' && !intent.cloudAllowed && intent.kind !== 'ambiguous-task' && intent.confidence >= .85 && !intent.clarification) {
      const direct = this.workflows.plan(intent, input);
      if (direct.status === 'unsupported' && this.workflows.visualReasoningAvailable() && !intent.clarification) return this.workflows.planVisualGoal(input);
      return direct;
    }
    if (typeof input === 'string' && !intent.cloudAllowed) {
      const proposal = await this.brain.proposeTask(input, this.tools());
      if (proposal) {
        const proposed = this.workflows.planProposal(proposal, input);
        if (proposed.status === 'queued' || proposed.status === 'awaiting-clarification' && intent.confidence < .7) return proposed;
      }
    }
    if (typeof input === 'string' && !intent.cloudAllowed && (intent.kind === 'ambiguous-task' || intent.confidence < .7)) {
      const understanding = await this.brain.understandTask(input);
      if (understanding?.normalizedRequest) {
        const interpreted = this.router.route(understanding.normalizedRequest);
        if (interpreted.confidence > intent.confidence && interpreted.kind !== 'conversation') intent = interpreted;
      }
      if (understanding?.clarification && (intent.kind === 'ambiguous-task' || intent.clarification)) {
        intent = { ...intent, kind: 'ambiguous-task', confidence: Math.min(intent.confidence, .3), steps: [], clarification: understanding.clarification };
      }
    }
    const planned = this.workflows.plan(intent, typeof input === 'string' ? input : undefined);
    if (planned.status === 'unsupported' && typeof input === 'string' && !intent.cloudAllowed && this.workflows.visualReasoningAvailable() && !intent.clarification) return this.workflows.planVisualGoal(input);
    return planned;
  }

  execute(id: unknown, confirmedStepId?: string): Promise<LocalTask> { return this.workflows.execute(id, confirmedStepId); }
  resume(id: unknown, choiceId: unknown): Promise<LocalTask> { return this.workflows.resume(id, choiceId); }
  get(id: unknown): LocalTask | undefined { return this.workflows.get(id); }
  cancel(id: unknown): boolean { return this.workflows.cancel(id); }
  cancelPending(id: unknown): boolean { return this.workflows.cancelPending(id); }
  cancelAll(): void { this.workflows.cancelAll(); }
  recordObserverContact(taskId: string, stepId: string, message?: string): boolean { return this.workflows.recordObserverContact(taskId, stepId, message); }
  updateStepInput(taskId: string, stepId: string, patch: Record<string, unknown>): boolean { return this.workflows.updateStepInput(taskId, stepId, patch); }
  revokeObserverContact(taskId: string, stepId: string, message: string): void { this.workflows.revokeObserverContact(taskId, stepId, message); }
  recordObserverSync(taskId: string, stepId: string, durationMs: number): void { this.workflows.recordObserverSync(taskId, stepId, durationMs); }
  recordObserverFailure(taskId: string, stepId: string, message: string): void { this.workflows.revokeObserverContact(taskId, stepId, message); }
  recordTrace(taskId: string, entry: Parameters<WorkflowEngine['recordTrace']>[1]): void { this.workflows.recordTrace(taskId, entry); }

  async clarify(id: unknown, answer: unknown): Promise<LocalTask> {
    if (typeof answer !== 'string' || answer.length > 4_000) throw new Error('Clarification must be a short text response.');
    const current = this.workflows.get(id);
    if (!current?.originalRequest) throw new Error('The original task request is unavailable.');
    if (current.adaptiveVisual && current.state.visualRun) return this.workflows.clarifyVisual(id, answer);
    const combined = `${current.originalRequest}\nClarification: ${answer}`;
    const proposal = await this.brain.proposeTask(combined, this.tools());
    if (proposal && (proposal.steps.length || proposal.clarification)) return this.workflows.clarifyProposal(id, answer, proposal);
    return this.workflows.clarify(id, answer, this.router.route(`${current.originalRequest} ${answer}`));
  }

  async recover(context: TaskRecoveryContext, signal: AbortSignal): Promise<TaskProposal | null> {
    if (signal.aborted) return null;
    if (context.failedStep.toolId === 'file.open') {
      const missingPath = context.failedStep.input.path;
      if (typeof missingPath === 'string' && missingPath.trim()) {
        const extension = extname(missingPath);
        const query = basename(missingPath, extension).slice(0, 120);
        if (query) return {
          localRecovery: true,
          steps: [
            { toolId: 'file.discover', input: { query, ...(extension ? { extension } : {}), select: true }, verification: 'Find an exact or similar file within the user-approved directories and ask the user to select a unique match.' },
            { toolId: 'file.open', input: { path: missingPath }, verification: 'Open only the path the user selected and verify its application window.' },
          ],
        };
      }
    }
    if (context.failedStep.toolId === 'browser.navigate') {
      const url = context.failedStep.input.url;
      const browser = context.failedStep.input.browser;
      if (typeof url === 'string' && /^https?:\/\//i.test(url) && (browser === 'chrome' || browser === 'edge')) {
        return { localRecovery: true, steps: [{
          toolId: 'browser.open-public',
          input: { url, browser, ...(typeof context.failedStep.input.profileId === 'string' ? { profileId: context.failedStep.input.profileId } : {}) },
          verification: 'Open the same requested public URL through the selected browser and verify the visible destination when accessibility is available.',
        }] };
      }
    }
    if (signal.aborted) return null;
    const outcome = recoveryOutcome(context.failedStep.toolId);
    const completed = [...new Set(context.completed.map((item) => recoveryOutcome(item.toolId)))].slice(0, 6);
    const failure = recoveryFailureCategory(context.failureMessage);
    const safeSummary = [
      'Provide a bounded alternative recovery plan for an existing Windows task.',
      `Remaining outcome category: ${outcome}.`,
      `Previously completed operation categories: ${completed.length ? completed.join(', ') : 'none'}.`,
      `Failure category: ${failure}.`,
      'The task target and all user data are deliberately omitted. Do not guess names, paths, content, URLs, applications, controls, permissions, or results. Prefer local discovery or observation tools that let the user choose. If a safe supported alternative cannot be specified without missing task details, return one short clarification and no actions.',
    ].join('\n');
    return this.brain.proposeTask(safeSummary, this.tools(), { signal, checkCoverage: false });
  }

  private tools(): Array<{ id: string; title: string; permission: string; risk: string }> {
    return this.security.tools.list().map(({ id, title, permission, risk }) => ({ id, title, permission, risk }));
  }
}
/** Compatibility export for existing internal smoke scripts; runtime IPC uses TaskOrchestrator. */
export { TaskOrchestrator as TaskPlanningService };
function requiresExplicitVisualInteraction(input: string): boolean {
  if (/\bfocus\s+(?:the\s+)?(?:current|active|foreground)(?:\s+foreground)?\s+window\b/i.test(input)) return false;
  const interaction = /\b(?:click|tap|press|select|focus|point|move\s+to|scroll|drag|interact\s+with)\b/i.test(input);
  const visibleTarget = /\b(?:screen|window|interface|control|button|icon|field|text\s*box|editor|editing\s+area|pane|menu|tab|list|canvas|dialog)\b/i.test(input);
  return interaction && visibleTarget;
}
function requiresVisualUnderstanding(input: string, intent: LocalIntent): boolean {
  if (/\bfocus\s+(?:the\s+)?(?:current|active|foreground)(?:\s+foreground)?\s+window\b/i.test(input)) return false;
  const namesCurrentSurface = /\b(?:current(?:ly)?|active|visible|shown|on (?:my|the) screen)\b/i.test(input);
  const namesSurface = /\b(?:screen|interface|window|controls?)\b/i.test(input);
  const asksToInspect = /\b(?:inspect|read|summari[sz]e|describe|interpret|assess|evaluate|infer|identify|compare|understand|determine|explain|tell me)\b/i.test(input);
  if ((intent.kind === 'conversation' || intent.kind === 'ambiguous-task') && namesCurrentSurface && namesSurface && asksToInspect) return true;
  if (intent.kind !== 'application-control') return false;
  const action = intent.entities.action ?? '';
  if (['capture-screen', 'inspect-screen', 'inspect-foreground', 'inspect-controls'].includes(action)) {
    if (/\b(?:summari[sz]e|describe|interpret|assess|evaluate|infer|identify|compare|understand|determine|explain)\b/i.test(input)) return true;
  }
  // A supported app launch can still be only the first part of the user's goal.
  // Route follow-on visible interactions through the adaptive planner so it
  // observes the launched app, grounds the target, and verifies the changed UI.
  return /\b(?:click|tap|press|type|enter|select|focus|scroll|drag|drop|draw|navigate)\b/i.test(input);
}
function isConceptualQuestion(input: string): boolean {
  const value = input.trim();
  return /^(?:(?:can|could|would|will)\s+(?:you|u)\s+)?(?:explain|describe|tell me)\s+(?:how|what|why)\b/i.test(value)
    || /^(?:how|what|why)\s+(?:does|do|is|are|can|could|would)\b/i.test(value);
}
function categoryOnlySignal(text: string): ComputerTaskSignal | undefined {
  const lower = text.toLowerCase();
  const actionRules: Array<[ComputerTaskSignal['actionCategories'][number], RegExp]> = [
    ['open', /\b(?:open|launch|start|bring up)\b/], ['close', /\b(?:close|quit|exit)\b/], ['create', /\b(?:create|make|build|generate|produce|write|draft)\b/],
    ['copy', /\b(?:copy|duplicate)\b/], ['move', /\b(?:move|relocate)\b/], ['rename', /\brename\b/], ['delete', /\b(?:delete|remove|clear)\b/],
    ['find', /\b(?:find|locate|discover)\b/], ['search', /\bsearch\b/], ['convert', /\b(?:convert|transform|export)\b/], ['download', /\bdownload\b/],
    ['install', /\binstall\b/], ['organize', /\b(?:organize|sort|tidy|arrange|bundle)\b/], ['configure', /\b(?:configure|set up|change|adjust)\b/],
    ['inspect', /\b(?:inspect|check|read|show|look at)\b/], ['update', /\b(?:update|upgrade|repair|fix)\b/], ['save', /\bsave\b/], ['play', /\b(?:play|resume)\b/],
    ['pause', /\bpause\b/], ['backup', /\b(?:backup|back up|sync)\b/],
  ];
  const objectRules: Array<[ComputerTaskSignal['objectCategories'][number], RegExp]> = [
    ['application', /\b(?:application|app|program|calculator|notepad)\b/], ['window', /\bwindow\b/], ['file', /\bfile\b/], ['folder', /\b(?:folder|directory)\b/],
    ['document', /\b(?:documents?|word|docx|pdf)\b/], ['spreadsheet', /\b(?:spreadsheets?|workbooks?|excel|xlsx|csv)\b/], ['presentation', /\b(?:presentations?|powerpoint|pptx|slides?)\b/],
    ['browser', /\b(?:browser|chrome|edge|tab)\b/], ['website', /\b(?:website|web site|url)\b/], ['software', /\b(?:software|installer|setup)\b/],
    ['settings', /\bsettings\b/], ['system', /\b(?:system|windows|pc|computer|desktop|network|wifi|storage)\b/], ['archive', /\b(?:archive|zip|compressed)\b/],
    ['media', /\b(?:media|music|video|audio|playback)\b/], ['reminder', /\breminder\b/],
  ];
  const actionCategories = actionRules.filter(([, pattern]) => pattern.test(lower)).map(([category]) => category).slice(0, 6);
  const objectCategories = objectRules.filter(([, pattern]) => pattern.test(lower)).map(([category]) => category).slice(0, 8);
  if (!actionCategories.length && !objectCategories.length) return undefined;
  const utteranceForm: ComputerTaskSignal['utteranceForm'] = /^(?:please|plz|open|launch|start|close|quit|create|make|build|find|search|move|copy|delete|remove|organize|sort|convert|download|install|save|update|repair|fix)\b/i.test(text.trim())
    ? 'direct'
    : /^(?:can|could|would|will)\s+(?:you|u)\b/i.test(text.trim()) ? 'polite-request'
      : /^(?:what|how|which|why|do|does|is|are|did|has|have)\b/i.test(text.trim()) ? 'question' : 'statement';
  return { actionCategories, objectCategories, utteranceForm, hasContextReference: /\b(?:it|this|that|them|same|previous|earlier)\b/i.test(text) };
}
function recoveryOutcome(toolId: string): string {
  if (/^(?:file|archive)\./.test(toolId)) return 'local file or archive operation';
  if (/^document\./.test(toolId)) return 'document operation';
  if (/^application\.open/.test(toolId)) return 'application launch';
  if (/^application\./.test(toolId)) return 'application or window operation';
  if (/^browser\./.test(toolId)) return 'browser operation';
  if (/^automation\./.test(toolId)) return 'accessible desktop interaction';
  if (/^system\./.test(toolId)) return 'Windows settings or system operation';
  if (/^media\./.test(toolId)) return 'media control';
  return 'registered local computer operation';
}
function recoveryFailureCategory(message: string): string {
  if (/not found|unavailable|no visible|missing/i.test(message)) return 'target unavailable';
  if (/permission|denied|blocked/i.test(message)) return 'permission or policy prevented the action';
  if (/network|http|connection/i.test(message)) return 'connection failure';
  if (/control|window|accessibility|uia/i.test(message)) return 'desktop control unavailable';
  return 'registered action failed without a verified partial result';
}
