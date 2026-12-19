import { app } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';

export type MediaAction = 'snapshot' | 'play' | 'pause' | 'toggle';
export type MediaSessionResult = {
  ok: boolean;
  available: boolean;
  message: string;
  application?: string;
  title?: string;
  artist?: string;
  status?: string;
};

/** Queries Windows' current media session without inspecting browser content. */
export class MediaSessionService {
  async request(action: MediaAction, signal?: AbortSignal): Promise<MediaSessionResult> {
    if (!['snapshot', 'play', 'pause', 'toggle'].includes(action)) return { ok: false, available: false, message: 'Unsupported media action.' };
    if (signal?.aborted) return { ok: false, available: false, message: 'Media request cancelled.' };
    const script = app.isPackaged
      ? join(process.resourcesPath, 'assets', 'scripts', 'media-session.ps1')
      : join(__dirname, '..', '..', 'assets', 'scripts', 'media-session.ps1');
    return new Promise((resolve) => {
      const child = execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, action],
        { windowsHide: true, timeout: 8_000, maxBuffer: 32_768 }, (error, stdout) => {
          signal?.removeEventListener('abort', cancel);
          if (signal?.aborted) { resolve({ ok: false, available: false, message: 'Media request cancelled.' }); return; }
          if (error) { resolve({ ok: false, available: false, message: 'Windows media-session service is unavailable or timed out.' }); return; }
          try {
            const value: unknown = JSON.parse(stdout.trim());
            if (!isMediaResult(value)) throw new Error('Invalid media result.');
            resolve(value);
          } catch { resolve({ ok: false, available: false, message: 'Windows returned an invalid media-session result.' }); }
        });
      const cancel = () => child.kill();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }
}

function isMediaResult(value: unknown): value is MediaSessionResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return typeof result.ok === 'boolean' && typeof result.available === 'boolean'
    && typeof result.message === 'string' && result.message.length <= 500
    && ['application', 'title', 'artist', 'status'].every((key) => result[key] === undefined || typeof result[key] === 'string' && (result[key] as string).length <= 500);
}
