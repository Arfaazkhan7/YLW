import { randomUUID } from 'node:crypto';
import type { AppSettings } from '../settings';
import type { SecurityEngine } from '../local/security-engine';
import type { LocalIntent } from '../local/types';
import type { LocalSkills } from './local-skills';
import type { LocalTask, TaskEvent, TaskStep } from './types';

export class WorkflowEngine {
  private readonly tasks = new Map<string, LocalTask>();
  private readonly controllers = new Map<string, AbortController>();
  constructor(private readonly security: SecurityEngine, private readonly skills: LocalSkills, private readonly settings: () => AppSettings, private readonly emit: (event: TaskEvent) => void) {}
  plan(intent: LocalIntent): LocalTask {
    const planned = intent.steps.map((part) => planStep({ ...intent, kind: part.kind, entities: part.entities }));
    const supported = planned.length > 0 && planned.every((step) => step !== undefined);
    const steps = supported ? planned as TaskStep[] : [];
    for (let index = 1; index < steps.length; index++) steps[index].dependsOn = [steps[index - 1].id];
    const now = Date.now(); const task: LocalTask = { id: randomUUID(), title: intent.kind, status: supported ? 'queued' : 'unsupported', steps, createdAt: now, updatedAt: now, message: supported ? `${steps.length} local step(s) queued.` : intent.clarification ?? 'At least one requested local step is unsupported; nothing was queued.' };
    this.tasks.set(task.id, task); this.event(task, 'task-queued', task.message); return snapshot(task);
  }
  async execute(id: unknown, confirmedStepId?: string): Promise<LocalTask> {
    const task = typeof id === 'string' ? this.tasks.get(id) : undefined; if (!task) throw new Error('Unknown task.');
    if (task.status !== 'queued' && task.status !== 'awaiting-confirmation') throw new Error('This task cannot be executed again.');
    if (this.controllers.has(task.id)) throw new Error('This task is already running.');
    const controller = new AbortController(); this.controllers.set(task.id, controller); task.status = 'running';
    let timedOut = false;
    try {
      for (const step of task.steps) {
        if (controller.signal.aborted) return this.cancelled(task, step);
        if (step.status === 'completed') continue;
        if (step.dependsOn?.some((dependency) => task.steps.find((candidate) => candidate.id === dependency)?.status !== 'completed')) return this.failed(task, step, 'A required previous step was not completed.');
        this.event(task, 'step-started', `Starting ${step.toolId}.`, step.id); step.status = 'running'; step.attempts += 1;
        const decision = this.security.evaluate(step.toolId, step.input, this.settings());
        this.event(task, 'action-requested', decision.reason, step.id);
        if (!decision.allowed) return this.failed(task, step, decision.reason);
        if (decision.requiresConfirmation && confirmedStepId !== step.id) { step.status = 'awaiting-confirmation'; task.status = 'awaiting-confirmation'; task.message = decision.reason; return snapshot(task); }
        const result = await withTimeout(this.skills.execute(step.toolId, step.input, this.settings(), controller.signal), this.security.tools.get(step.toolId)?.timeoutMs ?? 15_000, controller, () => { timedOut = true; });
        if (controller.signal.aborted) return this.cancelled(task, step);
        if (!result.verified && !result.partial) return this.failed(task, step, result.message);
        const target = targetDetails(result.data);
        if (target) {
          this.event(task, 'target-discovered', 'Accessible target discovered locally.', step.id, target.id);
          if (target.bounds) this.event(task, 'target-bounds-available', 'Accessible target bounds are available locally.', step.id, target.id, target.bounds);
        }
        step.status = 'completed'; this.event(task, 'action-executed', result.message, step.id);
        task.message = result.message;
        if (result.partial || !result.verified) { task.status = 'partial'; return snapshot(task); }
        this.event(task, 'result-verified', result.message, step.id);
        task.status = 'completed';
      }
      this.event(task, 'task-completed', task.message); return snapshot(task);
    } catch (error) { const activeStep = task.steps.find((step) => step.status === 'running'); return timedOut ? this.failed(task, activeStep, 'Task step timed out.') : controller.signal.aborted ? this.cancelled(task, activeStep) : this.failed(task, activeStep, error instanceof Error ? error.message : 'Task failed.'); }
    finally { this.controllers.delete(task.id); task.updatedAt = Date.now(); }
  }
  cancel(id: unknown): boolean { if (typeof id !== 'string') return false; const controller = this.controllers.get(id); if (!controller) return false; controller.abort(); return true; }
  cancelPending(id: unknown): boolean { const task = typeof id === 'string' ? this.tasks.get(id) : undefined; if (!task || (task.status !== 'queued' && task.status !== 'awaiting-confirmation')) return false; this.cancelled(task, task.steps.find((step) => step.status === 'awaiting-confirmation')); return true; }
  cancelAll(): void { this.controllers.forEach((controller) => controller.abort()); }
  get(id: unknown): LocalTask | undefined { return typeof id === 'string' ? this.tasks.get(id) && snapshot(this.tasks.get(id)!) : undefined; }
  private failed(task: LocalTask, step: TaskStep | undefined, message: string): LocalTask { if (step) step.status = 'failed'; const completed = task.steps.filter((item) => item.status === 'completed').length; task.status = completed ? 'partial' : 'failed'; task.message = completed ? `${completed} step(s) completed before failure: ${message}` : message; this.event(task, 'task-failed', task.message, step?.id); return snapshot(task); }
  private cancelled(task: LocalTask, step?: TaskStep): LocalTask { if (step) step.status = 'cancelled'; task.status = 'cancelled'; task.message = 'Task cancelled.'; this.event(task, 'task-cancelled', task.message, step?.id); return snapshot(task); }
  private event(task: LocalTask, type: TaskEvent['type'], message: string, stepId?: string, targetId?: string, bounds?: TaskEvent['bounds']): void { task.updatedAt = Date.now(); this.emit({ taskId: task.id, type, timestamp: task.updatedAt, stepId, message, targetId, bounds }); }
}
function planStep(intent: LocalIntent): TaskStep | undefined {
  const e = intent.entities; const action = e.action;
  let toolId: string | undefined; let input: Record<string, unknown> = {};
  if (intent.kind === 'application-control' && action === 'inspect-foreground') { toolId = 'automation.inspect-foreground'; }
  else if (intent.kind === 'application-control' && action === 'list-windows') { toolId = 'application.list-windows'; }
  else if (intent.kind === 'application-control' && action === 'inspect-controls') { toolId = 'automation.inspect-controls'; }
  else if (intent.kind === 'application-control' && action === 'focus-window') { toolId = 'automation.focus-window'; }
  else if (intent.kind === 'application-control' && (action === 'minimize' || action === 'maximize' || action === 'restore')) { toolId = 'automation.window-state'; input = { target: { controlType: 'window' }, windowState: action === 'restore' ? 'normal' : action }; }
  else if (intent.kind === 'application-control' && (action === 'close' || action === 'quit') && e.application) { toolId = 'application.close'; input = { application: e.application }; }
  else if (intent.kind === 'application-control' && action === 'switch' && e.application) { toolId = 'application.switch'; input = { application: e.application }; }
  else if (intent.kind === 'application-control' && e.application) { toolId = 'application.open'; input = { application: e.application }; }
  else if (intent.kind === 'browser-operation' && action === 'discover-profiles') { toolId = 'browser.discover-profiles'; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-search' && e.searchQuery) { toolId = 'browser.youtube-search'; input = { browser: e.browser ?? 'chrome', query: e.searchQuery }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-play-video' && e.videoTitle) { toolId = 'browser.youtube-play-video'; input = { browser: e.browser ?? 'chrome', titlePrefix: e.videoTitle }; }
  else if (intent.kind === 'browser-operation' && action === 'youtube-latest' && e.channelName) { toolId = 'browser.youtube-latest'; input = { browser: e.browser ?? 'chrome', channel: e.channelName }; }
  else if (intent.kind === 'browser-operation' && action === 'navigate' && e.browser && e.website) { toolId = 'browser.navigate'; input = { browser: e.browser, url: /^https?:\/\//i.test(e.website) ? e.website : `https://${e.website}`, ...(/^(?:https?:\/\/)?(?:www\.)?youtube\.com(?:\/|$)/i.test(e.website) ? { expectedTitle: 'YouTube' } : {}) }; }
  else if (intent.kind === 'browser-operation' && ['list-tabs', 'new-tab', 'select-tab', 'close-tab'].includes(action ?? '') && e.browser) {
    toolId = `browser.${action}`;
    input = { browser: e.browser, ...(e.tabTitlePrefix ? { titlePrefix: e.tabTitlePrefix } : {}) };
  }
  else if (intent.kind === 'browser-operation' && e.website) { toolId = 'browser.open-public'; input = { url: /^https?:\/\//i.test(e.website) ? e.website : `https://${e.website}`, ...(e.browser ? { browser: e.browser } : {}), ...(e.profileId ? { profileId: e.profileId } : {}) }; }
  else if (intent.kind === 'system-operation' && ['media-current', 'media-play', 'media-pause', 'media-toggle'].includes(action ?? '')) { toolId = `media.${action?.slice('media-'.length)}`; }
  else if (intent.kind === 'file-search' && e.folder) { toolId = 'file.search'; input = { root: e.folder, query: e.fileName ?? '' }; }
  else if (intent.kind === 'file-operation' && action === 'read' && e.fileName) { toolId = 'file.read-selected'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && (action === 'create' || action === 'create-folder') && e.fileName) { toolId = action === 'create-folder' ? 'file.create-folder' : 'file.create-empty'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && action === 'delete' && e.fileName) { toolId = 'file.delete'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && action === 'open' && e.fileName) { toolId = 'file.open'; input = { path: e.fileName }; }
  else if (intent.kind === 'file-operation' && ['copy', 'move', 'rename'].includes(action ?? '') && e.source && e.destination) { toolId = `file.${action}`; input = { source: e.source, destination: e.destination }; }
  else if (intent.kind === 'reminder' && action === 'list-reminders') { toolId = 'reminder.list'; }
  else if (intent.kind === 'reminder' && action === 'cancel-reminder' && e.reminderId) { toolId = 'reminder.cancel'; input = { id: e.reminderId }; }
  else if (intent.kind === 'reminder' && action === 'edit-reminder' && e.reminderId && e.reminderTitle && e.reminderDueAt) { toolId = 'reminder.edit'; input = { id: e.reminderId, title: e.reminderTitle, dueAt: Date.parse(e.reminderDueAt) }; }
  else if (intent.kind === 'reminder' && action === 'create-reminder' && e.reminderTitle && e.reminderDueAt) { toolId = 'reminder.create'; input = { title: e.reminderTitle, dueAt: Date.parse(e.reminderDueAt) }; }
  if (!toolId) return undefined;
  return { id: randomUUID(), toolId, input, attempts: 0, status: 'pending' };
}
function snapshot(task: LocalTask): LocalTask { return { ...task, steps: task.steps.map((step) => ({ ...step, input: { ...step.input } })) }; }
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
