import { Notification, shell } from 'electron';
import { copyFile, mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { cpus, freemem, totalmem } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { RestrictedFilesystemPolicy } from '../local/filesystem-policy';
import type { AppSettings } from '../settings';
import type { SkillResult } from './types';

const APPS: Record<string, { exe: string; paths?: string[] }> = {
  calculator: { exe: 'calc.exe' }, notepad: { exe: 'notepad.exe' }, explorer: { exe: 'explorer.exe' }, 'file explorer': { exe: 'explorer.exe' }, edge: { exe: 'msedge.exe' },
  chrome: { exe: 'chrome.exe', paths: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'] },
  vscode: { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] }, 'vs code': { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] },
};

export class LocalSkills {
  constructor(private readonly policy: RestrictedFilesystemPolicy) {}
  async execute(id: string, input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    if (id === 'application.open') return this.open(String(input.application), signal);
    if (id === 'application.discover') return this.discover();
    if (id === 'browser.open-public') return this.url(String(input.url));
    if (id === 'file.search') return this.search(String(input.root), String(input.query ?? ''), settings, signal);
    if (id === 'file.read-selected') return this.read(String(input.path), settings, signal);
    if (id === 'file.create-folder') return this.folder(String(input.path), settings);
    if (id === 'file.copy' || id === 'file.move' || id === 'file.rename') return this.transfer(String(input.source), String(input.destination), settings, id !== 'file.copy');
    if (id === 'system.info') return { verified: true, message: 'Local system information collected.', data: { cpu: cpus().map(({ model, speed }) => ({ model, speed })), totalMemory: totalmem(), freeMemory: freemem() } };
    if (id === 'notification.show') { new Notification({ title: String(input.title), body: String(input.body) }).show(); return { verified: true, message: 'Desktop notification displayed.' }; }
    return { verified: false, message: 'This registered skill is not executable in Phase 3.' };
  }
  private async discover(): Promise<SkillResult> { const installed = Object.entries(APPS).filter(([, app]) => !app.paths || app.paths.some(existsSync)).map(([name]) => name); return { verified: true, message: `Found ${installed.length} registered applications.`, data: { installed } }; }
  private async open(request: string, signal: AbortSignal): Promise<SkillResult> { const app = APPS[request.trim().toLowerCase()]; if (!app) return { verified: false, message: 'That application is not allow-listed.' }; if (signal.aborted) throw new Error('Cancelled.'); const exe = app.paths?.find(existsSync) ?? app.exe; const started = await new Promise<boolean>((done) => { const child = execFile(exe, [], { windowsHide: true }); child.once('spawn', () => done(true)); child.once('error', () => done(false)); }); return started ? { verified: true, message: `${request} launched.` } : { verified: false, message: `${request} could not be launched.` }; }
  private async url(value: string): Promise<SkillResult> { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return { verified: false, message: 'Only HTTP(S) websites are supported.' }; await shell.openExternal(url.toString()); return { verified: false, partial: true, message: 'The URL was handed to the default browser; page load was not verified.' }; }
  private async search(root: string, query: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(root, settings.allowedDirectories, 'search'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; const results: string[] = []; await scan(allowed.canonicalPath, query.toLowerCase(), signal, results, 0); return { verified: true, message: `Found ${results.length} local result(s).`, data: { results } }; }
  private async read(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (!['.txt', '.md', '.json', '.csv', '.log'].includes(extname(allowed.canonicalPath).toLowerCase())) return { verified: false, message: 'Only approved text formats may be read.' }; if (signal.aborted) throw new Error('Cancelled.'); const info = await stat(allowed.canonicalPath); if (info.size > 1_000_000) return { verified: false, message: 'File exceeds the 1 MB read limit.' }; return { verified: true, message: `Read ${basename(allowed.canonicalPath)} locally.`, data: { content: await readFile(allowed.canonicalPath, 'utf8') } }; }
  private async folder(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'create'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; await mkdir(allowed.canonicalPath); return { verified: existsSync(allowed.canonicalPath), message: `Created ${basename(allowed.canonicalPath)}.` }; }
  private async transfer(source: string, destination: string, settings: AppSettings, move: boolean): Promise<SkillResult> { const from = this.policy.evaluate(source, settings.allowedDirectories, 'read'); const to = this.policy.evaluate(destination, settings.allowedDirectories, 'copy'); if (!from.allowed || !from.canonicalPath) return { verified: false, message: from.reason }; if (!to.allowed || !to.canonicalPath) return { verified: false, message: to.reason }; if (existsSync(to.canonicalPath)) return { verified: false, message: 'Destination exists; overwrite is blocked.' }; if (move) await rename(from.canonicalPath, to.canonicalPath); else await copyFile(from.canonicalPath, to.canonicalPath); return { verified: existsSync(to.canonicalPath), message: `${move ? 'Moved' : 'Copied'} ${basename(to.canonicalPath)}.` }; }
}
async function scan(root: string, needle: string, signal: AbortSignal, results: string[], depth: number): Promise<void> { if (depth > 5 || results.length >= 100 || signal.aborted) return; for (const entry of await readdir(root, { withFileTypes: true })) { if (signal.aborted) throw new Error('Cancelled.'); const next = join(root, entry.name); if (entry.isSymbolicLink()) continue; if (entry.isDirectory()) await scan(next, needle, signal, results, depth + 1); else if (!needle || entry.name.toLowerCase().includes(needle)) results.push(next); if (results.length >= 100) break; } }
