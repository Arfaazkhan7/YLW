import type { AppSettings } from '../settings';
import type { MediaSessionResult, MediaSessionService } from './media-session';

export type MediaChangeEvent = {
  kind: 'started' | 'stopped' | 'changed';
  application: string;
  title: string;
  status: string;
};

/** Conservative local sampling. Errors never become user-facing playback claims. */
export class MediaMonitor {
  private timer?: NodeJS.Timeout;
  private previous?: MediaSessionResult;
  private running = false;
  private disposed = false;
  constructor(private readonly service: MediaSessionService, private readonly settings: () => AppSettings, private readonly emit: (event: MediaChangeEvent) => void) {}

  start(): void { this.schedule(0); }
  refresh(): void { if (!this.running) this.schedule(0); }
  dispose(): void { this.disposed = true; if (this.timer) clearTimeout(this.timer); }

  private schedule(delay: number): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.poll(); }, delay);
    this.timer.unref();
  }

  private async poll(): Promise<void> {
    if (this.disposed || this.running) return;
    if (!this.settings().mediaAwarenessEnabled) {
      this.previous = undefined;
      this.schedule(30_000);
      return;
    }
    this.running = true;
    try {
      const current = await this.service.request('snapshot');
      if (current.ok) {
        if (this.settings().mediaAwarenessEnabled) this.compare(current);
        else this.previous = undefined;
      }
    } catch {
      // Local monitoring is advisory; a failed Windows session query must not
      // crash the companion or invent a playback transition.
    } finally {
      this.running = false;
      this.schedule(this.previous?.available ? 12_000 : 30_000);
    }
  }

  private compare(current: MediaSessionResult): void {
    const before = this.previous;
    const wasPlaying = before?.available && before.status === 'Playing';
    const isPlaying = current.available && current.status === 'Playing';
    let kind: MediaChangeEvent['kind'] | undefined;
    if (isPlaying && !wasPlaying) kind = 'started';
    else if (!isPlaying && wasPlaying) kind = 'stopped';
    else if (isPlaying && before?.title !== current.title) kind = 'changed';
    this.previous = current;
    if (kind) this.emit({ kind, application: (current.application ?? before?.application ?? '').slice(0, 100), title: (current.title ?? before?.title ?? '').slice(0, 180), status: current.status ?? 'Unavailable' });
  }
}
