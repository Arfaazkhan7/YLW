import type { AppSettings } from '../settings';
import type { ActivityRecord, LocalToolDefinition, PolicyContext, PolicyDecision, ToolRisk } from './types';
import { SafeToolRegistry } from './tool-registry';

/** Deny-by-default policy gate shared by every local executor. */
export class SecurityEngine {
  private readonly activity: ActivityRecord[] = [];
  private emergencyStopped = false;
  constructor(readonly tools = new SafeToolRegistry()) {}

  evaluate(toolId: unknown, input: unknown, settings: AppSettings, context: PolicyContext = {}): PolicyDecision {
    const checked = this.tools.validate(toolId, input);
    if (!checked.tool) return this.record(String(toolId ?? 'unknown'), 'denied', { allowed: false, requiresConfirmation: false, reason: checked.error ?? 'Tool denied.', risk: 'blocked' });
    const tool = checked.tool;
    if (this.emergencyStopped) return this.record(tool.id, 'stopped', { allowed: false, requiresConfirmation: false, reason: 'Emergency stop is active. No local tasks can run.', risk: 'blocked' });
    const risk = operationRisk(tool, input, context);
    if (risk === 'blocked') return this.record(tool.id, 'denied', { allowed: false, requiresConfirmation: false, reason: blockedReason(tool.id, input), risk });
    if (!permissionEnabled(tool, settings)) return this.record(tool.id, 'denied', { allowed: false, requiresConfirmation: false, reason: `${tool.permission} is disabled in Privacy Dashboard.`, risk });
    if (risk === 'confirmation') return this.record(tool.id, 'confirmation-required', { allowed: true, requiresConfirmation: true, reason: confirmationReason(tool.id, input, context), risk });
    return this.record(tool.id, 'allowed', { allowed: true, requiresConfirmation: false, reason: allowedReason(tool.id), risk });
  }

  runMock(toolId: unknown, input: unknown, settings: AppSettings): { decision: PolicyDecision; result?: unknown } {
    const decision = this.evaluate(toolId, input, settings);
    if (!decision.allowed || decision.requiresConfirmation || typeof toolId !== 'string') return { decision };
    const result = this.tools.mock(toolId);
    this.record(toolId, 'mocked', decision);
    return { decision, result };
  }

  emergencyStop(): void { this.emergencyStopped = true; this.record('emergency-stop', 'stopped', { allowed: false, requiresConfirmation: false, reason: 'All queued and active local automation was cancelled.', risk: 'blocked' }); }
  clearEmergencyStop(): void { this.emergencyStopped = false; }
  getActivity(): ActivityRecord[] { return this.activity.slice(-80); }
  private record(action: string, decision: ActivityRecord['decision'], value: PolicyDecision): PolicyDecision { this.activity.push({ timestamp: Date.now(), action: action.slice(0, 80), decision }); return value; }
}

function operationRisk(tool: LocalToolDefinition, input: unknown, context: PolicyContext): ToolRisk {
  if (tool.risk === 'blocked') return 'blocked';
  const value = isRecord(input) ? input : {};
  const request = typeof context.originalRequest === 'string' ? context.originalRequest.slice(0, 4_000) : '';
  const target = actionTargets(value).map(controlDescription).filter(Boolean).join(' ');

  if (tool.id === 'system.sensitive') return 'blocked';
  if (tool.id === 'application.open') return 'low';
  if (tool.id === 'browser.navigate') return isPublicHttpsUrl(value.url) ? 'low' : 'confirmation';
  if (['browser.new-tab', 'browser.select-tab', 'browser.youtube-search', 'browser.youtube-play-first', 'browser.youtube-play-video', 'browser.youtube-latest'].includes(tool.id)) return 'low';
  if (tool.id === 'browser.close-tab' || tool.id === 'application.close' || tool.id === 'file.delete') return 'confirmation';

  if (tool.id.startsWith('automation.')) {
    if (isCredentialTarget(target) || (tool.id === 'automation.set-value' && isCredentialTarget(request))) return 'blocked';
    if (hasSensitiveIntent(request) || hasSensitiveTarget(target)) return 'confirmation';
    return 'low';
  }

  return tool.risk;
}

function controlDescription(value: unknown): string {
  if (!isRecord(value)) return '';
  return [value.name, value.namePrefix, value.titlePrefix, value.automationId, value.controlType]
    .filter((part): part is string => typeof part === 'string').join(' ').slice(0, 600);
}

function actionTargets(input: Record<string, unknown>): unknown[] {
  const result = [input.target, input.destinationTarget];
  if (isRecord(input.verification)) result.push(input.verification.target);
  return result;
}

function stripNegatedRiskClauses(value: string): string {
  return value.replace(/\b(?:do\s+not|don't|never|without)\b[^.!?]*(?:[.!?]|$)/gi, ' ');
}

function hasSensitiveIntent(request: string): boolean {
  const affirmative = stripNegatedRiskClauses(request);
  return /\b(?:delete|remove|clear|wipe|erase|format|overwrite|replace\s+(?:the\s+)?existing|install|uninstall|send|publish|submit|purchase|buy|pay|transfer|approve|confirm|factory\s+reset)\b/i.test(affirmative)
    || /\b(?:read|open|export|share|send|copy|upload|download|access|show)\b.{0,80}\b(?:private|personal|medical|health|bank(?:ing)?|financial|billing|payment|contacts?|messages?|email|mailbox|account\s+data)\b/i.test(affirmative)
    || /\b(?:change|modify|disable|enable|turn\s+(?:off|on)|allow|deny|grant|revoke)\b.{0,80}\b(?:security|privacy|firewall|antivirus|defender|microphone|camera|location|account|permission|protection|encryption)\b/i.test(affirmative)
    || /\b(?:security|privacy|firewall|antivirus|defender|microphone|camera|location|account|permission|protection|encryption)\b.{0,80}\b(?:change|modify|disable|enable|turn\s+(?:off|on)|allow|deny|grant|revoke)\b/i.test(affirmative);
}

function hasSensitiveTarget(target: string): boolean {
  return /\b(?:delete|remove|clear|cleanup|clean\s+up|wipe|erase|format|overwrite|replace|install|uninstall|send|publish|submit|purchase|buy|pay|transfer|approve|confirm|factory\s+reset|password|credential|private|personal|medical|health|bank(?:ing)?|financial|billing|payment|contacts?|messages?|mailbox|security|privacy|firewall|antivirus|defender|microphone|camera|location|encryption)\b/i.test(target);
}

function isCredentialTarget(value: string): boolean {
  return /\b(?:password|passcode|pin|credential|security\s+code|one[- ]time\s+code|auth(?:entication)?\s+token|secret\s+key|recovery\s+phrase)\b/i.test(value);
}

function isPublicHttpsUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname.includes('.')) return false;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.test')) return false;
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.)/.test(host)) return false;
    const private172 = host.match(/^172\.(\d{1,3})\./);
    if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return false;
    return true;
  } catch { return false; }
}

function blockedReason(toolId: string, input: unknown): string {
  if (toolId === 'system.sensitive') return 'This sensitive system operation is not available through the task pipeline.';
  if (toolId.startsWith('automation.') && isRecord(input)) {
    const targets = actionTargets(input).map(controlDescription).join(' ');
    if (isCredentialTarget(targets)) return 'Credential and password controls are not available to automated interaction.';
    if (toolId === 'automation.set-value' && isCredentialTarget(controlDescription({ name: input.text }))) return 'Credential and password entry is blocked.';
  }
  return 'This operation is blocked by local security policy.';
}

function confirmationReason(toolId: string, input: unknown, context: PolicyContext): string {
  const targets = isRecord(input) ? actionTargets(input).map(controlDescription).filter(Boolean) : [];
  if (targets.length) return `The requested action may affect a sensitive control (${targets.join('; ')}). Confirm before it runs.`;
  if (context.originalRequest && hasSensitiveIntent(context.originalRequest)) return 'The requested workflow includes a sensitive or potentially irreversible operation. Confirm this action before it runs.';
  if (toolId === 'browser.navigate') return 'This destination is not a public HTTPS website. Confirm before navigating.';
  return 'This operation may change or discard user data. Confirm before it runs.';
}

function allowedReason(toolId: string): string {
  if (toolId === 'application.open') return 'Opening an application is low risk; application-control permission is enabled.';
  if (toolId === 'browser.navigate') return 'Public HTTPS navigation is low risk; browser permission is enabled.';
  if (toolId.startsWith('automation.')) return 'The user-authorized interaction targets a non-sensitive control; application-control permission is enabled.';
  return 'Allowed by local policy.';
}

function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

function permissionEnabled(tool: LocalToolDefinition, settings: AppSettings): boolean {
  if (tool.permission === 'file-access') return settings.fileAccessEnabled;
  if (tool.permission === 'browser-automation') return settings.browserAutomationEnabled;
  if (tool.permission === 'media-awareness') return settings.mediaAwarenessEnabled;
  if (tool.permission === 'application-control') return settings.applicationControlEnabled;
  if (tool.permission === 'screen-capture') return settings.screenCaptureEnabled;
  if (tool.permission === 'system-control') return settings.applicationControlEnabled;
  return false;
}
