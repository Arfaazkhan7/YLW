import type { AppSettings } from '../settings';
import type { ActivityRecord, LocalToolDefinition, PolicyDecision } from './types';
import { SafeToolRegistry } from './tool-registry';

/** Deny-by-default policy gate shared by every local executor. */
export class SecurityEngine {
  private readonly activity: ActivityRecord[] = [];
  private emergencyStopped = false;
  constructor(readonly tools = new SafeToolRegistry()) {}

  evaluate(toolId: unknown, input: unknown, settings: AppSettings): PolicyDecision {
    const checked = this.tools.validate(toolId, input);
    if (!checked.tool) return this.record(String(toolId ?? 'unknown'), 'denied', { allowed: false, requiresConfirmation: false, reason: checked.error ?? 'Tool denied.', risk: 'blocked' });
    const tool = checked.tool;
    if (this.emergencyStopped) return this.record(tool.id, 'stopped', { allowed: false, requiresConfirmation: false, reason: 'Emergency stop is active. No local tasks can run.', risk: 'blocked' });
    if (!permissionEnabled(tool, settings)) return this.record(tool.id, 'denied', { allowed: false, requiresConfirmation: false, reason: `${tool.permission} is disabled in Privacy Dashboard.`, risk: tool.risk });
    if (tool.risk === 'confirmation') return this.record(tool.id, 'confirmation-required', { allowed: true, requiresConfirmation: true, reason: 'This operation requires explicit confirmation.', risk: tool.risk });
    return this.record(tool.id, 'allowed', { allowed: true, requiresConfirmation: false, reason: 'Allowed by local policy.', risk: tool.risk });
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

function permissionEnabled(tool: LocalToolDefinition, settings: AppSettings): boolean {
  if (tool.permission === 'file-access') return settings.fileAccessEnabled;
  if (tool.permission === 'browser-automation') return settings.browserAutomationEnabled;
  if (tool.permission === 'media-awareness') return settings.mediaAwarenessEnabled;
  if (tool.permission === 'application-control') return settings.applicationControlEnabled;
  if (tool.permission === 'screen-capture') return settings.screenCaptureEnabled;
  if (tool.permission === 'system-control') return settings.applicationControlEnabled;
  return false;
}
