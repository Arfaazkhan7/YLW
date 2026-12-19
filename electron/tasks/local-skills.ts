import { Notification, shell } from 'electron';
import { copyFile, mkdir, open, readdir, readFile, rename, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpus, freemem, totalmem } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { RestrictedFilesystemPolicy } from '../local/filesystem-policy';
import type { AppSettings } from '../settings';
import type { SkillResult } from './types';
import type { UiAutomationRequest, UiAutomationService } from '../native/uia-service';
import { discoverBrowserProfiles, isSafeProfileId, type BrowserId } from './browser-profiles';
import type { ReminderStore } from './reminder-store';

const APPS: Record<string, { exe: string; paths?: string[] }> = {
  calculator: { exe: 'calc.exe' }, notepad: { exe: 'notepad.exe' }, explorer: { exe: 'explorer.exe' }, 'file explorer': { exe: 'explorer.exe' }, edge: { exe: 'msedge.exe' },
  chrome: { exe: 'chrome.exe', paths: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'] },
  vscode: { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] }, 'vs code': { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] },
};

export class LocalSkills {
  constructor(private readonly policy: RestrictedFilesystemPolicy, private readonly automation?: UiAutomationService, private readonly reminders?: ReminderStore) {}
  async execute(id: string, input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    if (id === 'application.open') return this.open(String(input.application), signal);
    if (id === 'application.discover') return this.discover();
    if (id === 'application.list-windows') return this.listWindows(signal);
    if (id === 'application.switch' || id === 'application.close') return this.windowAction(String(input.application), id === 'application.close', signal);
    if (id === 'browser.open-public') return this.url(String(input.url), input.browser, input.profileId, signal);
    if (id === 'browser.discover-profiles') return this.browserProfiles(signal);
    if (id === 'reminder.list') { const reminders = this.reminders?.list() ?? []; return { verified: Boolean(this.reminders), message: reminders.length ? `Active reminders: ${reminders.map((item) => `${item.title} (${item.id}, ${new Date(item.dueAt).toLocaleString()})`).join('; ')}` : 'No active reminders.', data: { reminders } }; }
    if (id === 'reminder.create') { if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' }; const reminder = this.reminders.create(input.title, input.dueAt); return { verified: true, message: `Reminder set for ${new Date(reminder.dueAt).toLocaleString()}: ${reminder.title}.`, data: { reminder } }; }
    if (id === 'reminder.edit') { if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' }; const reminder = this.reminders.edit(input.id, input.title, input.dueAt); return { verified: true, message: `Reminder updated for ${new Date(reminder.dueAt).toLocaleString()}: ${reminder.title}.`, data: { reminder } }; }
    if (id === 'reminder.cancel') { if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' }; const cancelled = this.reminders.cancel(input.id); return { verified: cancelled, message: cancelled ? 'Reminder cancelled.' : 'That pending reminder was not found.' }; }
    if (id === 'file.search') return this.search(String(input.root), String(input.query ?? ''), settings, signal);
    if (id === 'file.read-selected') return this.read(String(input.path), settings, signal);
    if (id === 'file.create-folder') return this.folder(String(input.path), settings);
    if (id === 'file.create-empty') return this.createEmpty(String(input.path), settings);
    if (id === 'file.open') return this.openFile(String(input.path), settings);
    if (id === 'file.delete') return this.deleteFile(String(input.path), settings, signal);
    if (id === 'file.copy' || id === 'file.move' || id === 'file.rename') return this.transfer(String(input.source), String(input.destination), settings, id !== 'file.copy');
    if (id === 'system.info') return { verified: true, message: 'Local system information collected.', data: { cpu: cpus().map(({ model, speed }) => ({ model, speed })), totalMemory: totalmem(), freeMemory: freemem() } };
    if (id === 'notification.show') { new Notification({ title: String(input.title), body: String(input.body) }).show(); return { verified: true, message: 'Desktop notification displayed.' }; }
    if (id.startsWith('automation.')) return this.runAutomation(id, input, signal);
    return { verified: false, message: 'This registered skill is not executable in Phase 3.' };
  }
  private async runAutomation(id: string, input: Record<string, unknown>, signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is not available in this build.' };
    const requestId = `uia-${randomUUID()}`;
    const operation = id === 'automation.inspect-foreground' ? 'foreground'
      : id === 'automation.inspect-controls' ? 'controls'
        : id === 'automation.focus-window' ? 'focus'
          : id === 'automation.invoke' ? 'invoke'
            : id === 'automation.set-value' ? 'set-value'
              : id === 'automation.scroll' ? 'scroll'
                : id === 'automation.select-tab' ? 'select-tab'
                  : id === 'automation.window-state' ? 'window-state' : undefined;
    if (!operation) return { verified: false, message: 'This UI Automation skill is not registered.' };
    const request: UiAutomationRequest = { id: requestId, operation, ...(input as Omit<UiAutomationRequest, 'id' | 'operation'>) };
    const cancel = () => this.automation?.cancel(requestId);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) throw new Error('Task cancelled.');
      const result = await this.automation.request(request);
      return { verified: result.Ok, message: result.Message, ...(isRecord(result.Data) ? { data: result.Data } : {}) };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  private async discover(): Promise<SkillResult> { const installed = Object.entries(APPS).filter(([, app]) => !app.paths || app.paths.some(existsSync)).map(([name]) => name); return { verified: true, message: `Found ${installed.length} registered applications.`, data: { installed } }; }
  private async listWindows(signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is unavailable.' };
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 100 }, signal);
    const windows = Array.isArray(result.Data) ? result.Data.filter(isWindowRecord) : [];
    const summary = windows.slice(0, 10).map((window) => `${window.process}: ${window.title.slice(0, 100)}`).join('; ');
    return { verified: result.Ok, message: result.Ok ? `Found ${windows.length} visible top-level window(s). ${summary}${windows.length > 10 ? `; and ${windows.length - 10} more.` : ''}` : result.Message, data: { windows } };
  }
  private async windowAction(request: string, close: boolean, signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is unavailable.' };
    const app = APPS[request.trim().toLowerCase()];
    if (!app) return { verified: false, message: 'That application is not allow-listed for window control.' };
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
    if (!result.Ok || !Array.isArray(result.Data)) return { verified: false, message: result.Message };
    const expected = app.exe.replace(/\.exe$/i, '').toLowerCase();
    const matches = result.Data.filter(isWindowRecord).filter((window) => window.process.toLowerCase() === expected);
    if (!matches.length) return { verified: false, message: `${request} has no visible window to ${close ? 'close' : 'switch to'}.` };
    if (matches.length !== 1) return { verified: false, message: `${request} has ${matches.length} visible windows. Select one in Windows before retrying.` };
    const target = matches[0];
    const acted = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: close ? 'close-window' : 'focus', handle: target.handle }, signal);
    return { verified: acted.Ok, message: acted.Ok ? `${request} window ${close ? 'closed' : 'focused'} and verified.` : acted.Message, data: { target: { handle: target.handle, bounds: target.bounds } } };
  }
  private async nativeRequest(request: UiAutomationRequest, signal: AbortSignal) {
    if (!this.automation) throw new Error('Native UI Automation is unavailable.');
    if (signal.aborted) throw new Error('Task cancelled.');
    const cancel = () => this.automation?.cancel(request.id);
    signal.addEventListener('abort', cancel, { once: true });
    try { return await this.automation.request(request); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  private async open(request: string, signal: AbortSignal): Promise<SkillResult> { const app = APPS[request.trim().toLowerCase()]; if (!app) return { verified: false, message: 'That application is not allow-listed.' }; if (signal.aborted) throw new Error('Cancelled.'); const exe = app.paths?.find(existsSync) ?? app.exe; const started = await new Promise<boolean>((done) => { const child = execFile(exe, [], { windowsHide: true }); child.once('spawn', () => done(true)); child.once('error', () => done(false)); }); return started ? { verified: true, message: `${request} launched.` } : { verified: false, message: `${request} could not be launched.` }; }
  private async browserProfiles(signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    const profiles = await discoverBrowserProfiles();
    return { verified: true, message: profiles.length ? `Local browser profiles: ${profiles.map((profile) => `${profile.browser} ${profile.profileId}`).join(', ')}.` : 'No supported local Chrome or Edge profiles were found.', data: { profiles } };
  }
  private async url(value: string, requestedBrowser: unknown, requestedProfile: unknown, signal: AbortSignal): Promise<SkillResult> {
    const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return { verified: false, message: 'Only HTTP(S) websites are supported.' };
    if (signal.aborted) throw new Error('Cancelled.');
    if (requestedBrowser === undefined) { await shell.openExternal(url.toString()); return { verified: false, partial: true, message: 'The URL was handed to the default browser; page load was not verified.' }; }
    if (requestedBrowser !== 'chrome' && requestedBrowser !== 'edge') return { verified: false, message: 'Only Chrome or Edge may be selected explicitly.' };
    const browser = requestedBrowser as BrowserId;
    const profiles = await discoverBrowserProfiles();
    if (requestedProfile !== undefined && (!isSafeProfileId(requestedProfile) || !profiles.some((profile) => profile.browser === browser && profile.profileId === requestedProfile))) return { verified: false, message: 'The requested local browser profile is unavailable.' };
    const registered = APPS[browser]; const executable = registered.paths?.find(existsSync) ?? registered.exe;
    const args = [requestedProfile ? `--profile-directory=${requestedProfile}` : '', url.toString()].filter(Boolean);
    const started = await new Promise<boolean>((done) => { const child = execFile(executable, args, { windowsHide: true }); child.once('spawn', () => done(true)); child.once('error', () => done(false)); });
    return started ? { verified: false, partial: true, message: `${browser === 'edge' ? 'Edge' : 'Chrome'} was asked to open the public URL; page load was not verified.` } : { verified: false, message: `${browser === 'edge' ? 'Edge' : 'Chrome'} could not be started.` };
  }
  private async search(root: string, query: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(root, settings.allowedDirectories, 'search'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; const results: string[] = []; await scan(allowed.canonicalPath, query.toLowerCase(), signal, results, 0); return { verified: true, message: `Found ${results.length} local result(s).`, data: { results } }; }
  private async read(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (!['.txt', '.md', '.json', '.csv', '.log'].includes(extname(allowed.canonicalPath).toLowerCase())) return { verified: false, message: 'Only approved text formats may be read.' }; if (signal.aborted) throw new Error('Cancelled.'); const info = await stat(allowed.canonicalPath); if (info.size > 1_000_000) return { verified: false, message: 'File exceeds the 1 MB read limit.' }; return { verified: true, message: `Read ${basename(allowed.canonicalPath)} locally.`, data: { content: await readFile(allowed.canonicalPath, 'utf8') } }; }
  private async folder(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'create'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; await mkdir(allowed.canonicalPath); return { verified: existsSync(allowed.canonicalPath), message: `Created ${basename(allowed.canonicalPath)}.` }; }
  private async createEmpty(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'create'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; const handle = await open(allowed.canonicalPath, 'wx'); await handle.close(); return { verified: existsSync(allowed.canonicalPath), message: `Created ${basename(allowed.canonicalPath)} without overwriting another file.` }; }
  private async openFile(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (!existsSync(allowed.canonicalPath)) return { verified: false, message: 'The requested file or folder was not found.' }; const error = await shell.openPath(allowed.canonicalPath); return error ? { verified: false, message: error } : { verified: false, partial: true, message: 'The approved item was handed to Windows; the target application opening it was not verified.' }; }
  private async deleteFile(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'delete'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (signal.aborted) throw new Error('Cancelled.'); await shell.trashItem(allowed.canonicalPath); return { verified: !existsSync(allowed.canonicalPath), message: `Moved ${basename(allowed.canonicalPath)} to the recycle bin.` }; }
  private async transfer(source: string, destination: string, settings: AppSettings, move: boolean): Promise<SkillResult> { const from = this.policy.evaluate(source, settings.allowedDirectories, 'read'); const to = this.policy.evaluate(destination, settings.allowedDirectories, 'copy'); if (!from.allowed || !from.canonicalPath) return { verified: false, message: from.reason }; if (!to.allowed || !to.canonicalPath) return { verified: false, message: to.reason }; if (existsSync(to.canonicalPath)) return { verified: false, message: 'Destination exists; overwrite is blocked.' }; if (move) await rename(from.canonicalPath, to.canonicalPath); else await copyFile(from.canonicalPath, to.canonicalPath); return { verified: existsSync(to.canonicalPath), message: `${move ? 'Moved' : 'Copied'} ${basename(to.canonicalPath)}.` }; }
}
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function isWindowRecord(value: unknown): value is { handle: number; process: string; title: string; bounds: { X: number; Y: number; Width: number; Height: number } } {
  if (!isRecord(value) || !isRecord(value.bounds)) return false;
  const bounds = value.bounds;
  return typeof value.handle === 'number' && Number.isSafeInteger(value.handle) && value.handle > 0 && typeof value.process === 'string' && typeof value.title === 'string' && ['X', 'Y', 'Width', 'Height'].every((key) => typeof bounds[key] === 'number' && Number.isFinite(bounds[key]));
}
async function scan(root: string, needle: string, signal: AbortSignal, results: string[], depth: number): Promise<void> { if (depth > 5 || results.length >= 100 || signal.aborted) return; for (const entry of await readdir(root, { withFileTypes: true })) { if (signal.aborted) throw new Error('Cancelled.'); const next = join(root, entry.name); if (entry.isSymbolicLink()) continue; if (entry.isDirectory()) await scan(next, needle, signal, results, depth + 1); else if (!needle || entry.name.toLowerCase().includes(needle)) results.push(next); if (results.length >= 100) break; } }
