import type { AppSettings } from '../settings';
import type { UiAutomationService } from '../native/uia-service';

export type CompanionContextEvent =
  | { kind: 'active-application'; application: string }
  | { kind: 'welcome-back' }
  | { kind: 'break-suggestion'; activeMinutes: number };

const KNOWN_APPLICATIONS = new Map<string, string>([
  ['code', 'VS Code'], ['devenv', 'Visual Studio'], ['chrome', 'Chrome'], ['msedge', 'Edge'],
  ['notepad', 'Notepad'], ['notepad++', 'Notepad++'], ['excel', 'Excel'], ['winword', 'Word'],
]);

/** Samples process name and idle duration only; window titles and page content stay unread. */
export class CompanionContextMonitor {
  private timer?: NodeJS.Timeout;
  private running = false;
  private disposed = false;
  private lastSampleAt = 0;
  private activeSeconds = 0;
  private lastApplication = '';
  private lastCommentAt = 0;
  private lastBreakAt = 0;
  private wasInactive = false;

  constructor(
    private readonly automation: UiAutomationService,
    private readonly settings: () => AppSettings,
    private readonly emit: (event: CompanionContextEvent) => void,
  ) {}

  start(): void { this.schedule(30_000); }
  dispose(): void { this.disposed = true; if (this.timer) clearTimeout(this.timer); }
  refresh(): void { if (!this.running) this.schedule(0); }

  private schedule(delay: number): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.poll(); }, delay);
    this.timer.unref();
  }

  private async poll(): Promise<void> {
    if (this.disposed || this.running) return;
    const settings = this.settings();
    if (!settings.activeWindowAwarenessEnabled) {
      this.lastSampleAt = 0;
      this.activeSeconds = 0;
      this.lastApplication = '';
      this.wasInactive = false;
      this.schedule(30_000);
      return;
    }
    this.running = true;
    try {
      const result = await this.automation.request({ id: `context-${Date.now()}`, operation: 'user-context' });
      const value = record(result.Data);
      if (result.Ok && value && typeof value.ForegroundProcess === 'string' && typeof value.IdleSeconds === 'number') {
        this.consume(value.ForegroundProcess, value.IdleSeconds, Date.now());
      }
    } catch {
      // Awareness is advisory. A failed sample must not stop the companion.
    } finally {
      this.running = false;
      this.schedule(30_000);
    }
  }

  private consume(process: string, idleSeconds: number, now: number): void {
    const settings = this.settings();
    if (!settings.activeWindowAwarenessEnabled) {
      this.lastSampleAt = 0;
      this.activeSeconds = 0;
      this.lastApplication = '';
      this.wasInactive = false;
      return;
    }
    const appKey = process.toLowerCase();
    const application = KNOWN_APPLICATIONS.get(appKey);
    const activelyUsingPc = idleSeconds < 120 && appKey !== 'ylw';
    const elapsed = this.lastSampleAt ? Math.min(40, Math.max(0, (now - this.lastSampleAt) / 1000)) : 0;
    this.lastSampleAt = now;
    if (activelyUsingPc) {
      if (this.wasInactive) {
        if (settings.autonomousBehaviourEnabled && !settings.quietMode && !settings.focusModeEnabled) this.emit({ kind: 'welcome-back' });
        this.wasInactive = false;
      }
      this.activeSeconds += elapsed;
      if (application && appKey !== this.lastApplication) {
        const cooldown = settings.interactionFrequency === 'high' ? 15 : settings.interactionFrequency === 'normal' ? 30 : 60;
        if (settings.autonomousBehaviourEnabled && !settings.quietMode && !settings.focusModeEnabled && now - this.lastCommentAt >= cooldown * 60_000) {
          this.emit({ kind: 'active-application', application });
          this.lastCommentAt = now;
        }
      }
      this.lastApplication = appKey;
      const breakMinutes = settings.interactionFrequency === 'high' ? 30 : settings.interactionFrequency === 'normal' ? 45 : 60;
      if (settings.autonomousBehaviourEnabled && !settings.quietMode && !settings.focusModeEnabled
        && this.activeSeconds >= breakMinutes * 60 && now - this.lastBreakAt >= 45 * 60_000) {
        this.emit({ kind: 'break-suggestion', activeMinutes: Math.round(this.activeSeconds / 60) });
        this.lastBreakAt = now;
        this.activeSeconds = 0;
      }
    } else if (idleSeconds >= 120) {
      this.activeSeconds = Math.max(0, this.activeSeconds - elapsed);
      this.lastApplication = '';
      this.wasInactive = true;
    }
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
