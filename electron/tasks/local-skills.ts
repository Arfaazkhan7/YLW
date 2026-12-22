import { Notification, shell } from 'electron';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpus, freemem, totalmem } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { unzipSync } from 'fflate';
import type { RestrictedFilesystemPolicy } from '../local/filesystem-policy';
import type { AppSettings } from '../settings';
import type { SkillResult } from './types';
import type { UiAutomationRequest, UiAutomationService } from '../native/uia-service';
import { discoverBrowserProfiles, isSafeProfileId, matchBrowserProfiles, type BrowserId } from './browser-profiles';
import type { ReminderStore } from './reminder-store';
import type { MediaSessionService, MediaAction } from '../media/media-session';
import { createDocument, type DocumentInput } from './document-factory';
import type { ScreenPerceptionService } from './screen-perception';
import type { LocalVisionService, VisionDecision } from '../ai/local-vision';

const APPS: Record<string, { exe: string; paths?: string[] }> = {
  calculator: { exe: 'calc.exe' }, notepad: { exe: 'notepad.exe' }, explorer: { exe: 'explorer.exe' }, 'file explorer': { exe: 'explorer.exe' }, edge: { exe: 'msedge.exe', paths: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'] },
  chrome: { exe: 'chrome.exe', paths: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'] },
  vscode: { exe: 'Code.exe', paths: [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe', 'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe'] }, 'vs code': { exe: 'Code.exe', paths: [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe', 'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe'] },
};

export class LocalSkills {
  constructor(
    private readonly policy: RestrictedFilesystemPolicy,
    private readonly automation?: UiAutomationService,
    private readonly reminders?: ReminderStore,
    private readonly media?: MediaSessionService,
    private readonly perception?: ScreenPerceptionService,
    private readonly browserProfileRoots?: Partial<Record<BrowserId, string>>,
    private readonly launchExecutable: (executable: string, args: string[]) => Promise<boolean> = startProcess,
    private readonly localVision?: LocalVisionService,
  ) {}
  visualReasoningAvailable(): boolean { return Boolean(this.localVision?.isAvailable() && this.automation && this.perception); }
  async decideVisualNext(goal: string, priorActions: string[], signal: AbortSignal): Promise<VisionDecision> {
    if (!this.localVision || !this.automation || !this.perception) throw new Error('Local visual reasoning is unavailable.');
    const captureStarted = Date.now();
    let image;
    let active: Record<string, unknown> | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = await this.nativeRequest({ id: `vision-${randomUUID()}`, operation: 'foreground' }, signal);
      if (!before.Ok || !isRecord(before.Data) || typeof before.Data.handle !== 'number') throw new Error('The foreground window could not be included in local visual reasoning.');
      const needsTextExtraction = /\b(?:read|transcribe|extract\s+(?:the\s+)?text|quote|copy\s+(?:the\s+)?text|what\s+does\s+.{0,80}\s+say)\b/i.test(goal);
      const captured = await this.perception.inspectForReasoning(signal, needsTextExtraction);
      const after = await this.nativeRequest({ id: `vision-${randomUUID()}`, operation: 'foreground' }, signal);
      if (!after.Ok || !isRecord(after.Data) || typeof after.Data.handle !== 'number') throw new Error('The foreground window could not be verified after the fresh local screen capture.');
      if (before.Data.handle === after.Data.handle) { image = captured; active = after.Data; break; }
    }
    if (!image || !active) throw new Error('The foreground window changed during both fresh observation attempts; no visual decision was made.');
    const controlsResponse = await this.nativeRequest({ id: `vision-${randomUUID()}`, operation: 'controls', handle: active.handle as number, maxElements: 160 }, signal);
    if (!controlsResponse.Ok) throw new Error(controlsResponse.Message || 'The current UI accessibility tree could not be observed.');
    const confirmedForeground = await this.nativeRequest({ id: `vision-${randomUUID()}`, operation: 'foreground' }, signal);
    if (!confirmedForeground.Ok || !isRecord(confirmedForeground.Data) || confirmedForeground.Data.handle !== active.handle) throw new Error('The foreground window changed before the screen and accessibility observations could be unified.');
    const controls = (Array.isArray(controlsResponse.Data) ? controlsResponse.Data : []).filter(isRecord).map((item, index) => {
      const rectangle = isRecord(item.bounds) ? item.bounds : isRecord(item.Bounds) ? item.Bounds : {};
      const bounds = { x: Number(rectangle.x ?? rectangle.X), y: Number(rectangle.y ?? rectangle.Y), width: Number(rectangle.width ?? rectangle.Width), height: Number(rectangle.height ?? rectangle.Height) };
      return { id: `control-${index}`, label: String(item.name ?? item.Name ?? '').trim().slice(0, 160), role: String(item.controlType ?? item.ControlType ?? ''), bounds,
        enabled: (item.enabled ?? item.Enabled) !== false, visible: (item.visible ?? item.Visible) !== false,
        actions: [(item.invokable ?? item.Invokable) === true ? 'invoke' : '', (item.scrollable ?? item.Scrollable) === true ? 'scroll' : ''].filter(Boolean) };
    }).filter((item) => item.label && Number.isFinite(item.bounds.x) && Number.isFinite(item.bounds.y) && item.bounds.width > 0 && item.bounds.height > 0);
    const captureMs = Date.now() - captureStarted;
    const decision = await this.localVision.decide(goal, { application: String(active.process ?? ''), title: String(active.title ?? ''), windowHandle: active.handle as number, display: image.bounds, imageBase64: image.imageBase64, ocrText: image.text, controls }, priorActions, signal);
    if (decision.status !== 'action' && isExplicitEditorClick(goal)) {
      const editorTargets = controls.filter((control) => control.enabled && control.visible
        && /ControlType\.(?:Document|Edit)$/i.test(control.role)
        && /(?:editor|editing area|text|input|document)/i.test(control.label));
      if (editorTargets.length === 1) {
        const target = editorTargets[0];
        const controlType = /\.Document$/i.test(target.role) ? 'document' : 'edit';
        const selector = { name: target.label, controlType };
        return {
          status: 'action', toolId: 'automation.click', targetId: target.id, targetBounds: target.bounds,
          input: { handle: active.handle as number, target: selector, verification: { target: selector, name: target.label } },
          reason: 'The request explicitly asks to click an editing area, and exactly one enabled visible editor control is present in the fresh foreground accessibility tree.',
          verification: `Verify the same editor control remains available after clicking: ${target.label}.`,
          observationFingerprint: decision.observationFingerprint, inferenceMs: decision.inferenceMs, cacheHit: decision.cacheHit,
          captureMs,
        };
      }
    }
    return { ...decision, captureMs };
  }
  async execute(id: string, input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    if (id === 'application.open') return this.open(String(input.application), signal, input.shortcut, settings.executionMode);
    if (id === 'application.open-project') return this.openProject(String(input.path), settings, signal);
    if (id === 'application.discover') return this.discover();
    if (id === 'application.list-windows') return this.listWindows(signal);
    if (id === 'application.switch' || id === 'application.close') return this.windowAction(String(input.application), id === 'application.close', input.handle, settings.executionMode, signal);
    if (id === 'browser.open-public') return this.url(String(input.url), input.browser, input.profileId, signal);
    if (id === 'browser.discover-profiles') return this.browserProfiles(input, signal);
    if (id === 'browser.navigate') return this.navigateBrowser(input, settings, signal);
    if (id === 'browser.youtube-search') return this.youtubeSearch(input, settings, signal);
    if (id === 'browser.youtube-play-first') return this.youtubePlayFirst(input, settings, signal);
    if (id === 'browser.youtube-play-video') return this.youtubePlayVideo(input, settings, signal);
    if (id === 'browser.youtube-latest') return this.youtubeLatest(input, settings, signal);
    if (id === 'browser.list-tabs' || id === 'browser.new-tab' || id === 'browser.select-tab' || id === 'browser.close-tab') return this.browserTabAction(id, input, settings.executionMode, signal);
    if (id === 'media.current' || id === 'media.play' || id === 'media.pause' || id === 'media.toggle') {
      if (!this.media) return { verified: false, message: 'Local Windows media support is unavailable.' };
      const action: MediaAction = id === 'media.current' ? 'snapshot' : id.slice('media.'.length) as MediaAction;
      const result = await this.media.request(action, signal);
      const description = [result.application, result.title].filter(Boolean).join(': ');
      const message = result.ok && result.available
        ? `${description || 'Media session'} is ${result.status ?? 'active'}.`
        : result.message;
      return { verified: result.ok && (result.available || action === 'snapshot'), message, data: result.available ? { application: result.application, title: result.title, artist: result.artist, status: result.status } : undefined };
    }
    if (id === 'reminder.list') { const reminders = this.reminders?.list() ?? []; return { verified: Boolean(this.reminders), message: reminders.length ? `Active reminders: ${reminders.map((item) => `${item.title}${item.recurrence === 'daily' ? ' (daily)' : ''} (${item.id}, ${new Date(item.dueAt).toLocaleString()})`).join('; ')}` : 'No active reminders.', data: { reminders } }; }
    if (id === 'reminder.create') { if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' }; const reminder = this.reminders.create(input.title, input.dueAt, input.recurrence); return { verified: true, message: `${reminder.recurrence === 'daily' ? 'Daily reminder' : 'Reminder'} set for ${new Date(reminder.dueAt).toLocaleString()}: ${reminder.title}.`, data: { reminder } }; }
    if (id === 'reminder.edit') { if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' }; const reminder = this.reminders.edit(input.id, input.title, input.dueAt, input.recurrence); return { verified: true, message: `Reminder updated for ${new Date(reminder.dueAt).toLocaleString()}: ${reminder.title}.`, data: { reminder } }; }
    if (id === 'reminder.cancel') {
      if (!this.reminders) return { verified: false, message: 'Local reminder storage is unavailable.' };
      if (typeof input.id === 'string') {
        const cancelled = this.reminders.cancel(input.id); return { verified: cancelled, message: cancelled ? 'Reminder cancelled.' : 'That pending reminder was not found.' };
      }
      if (typeof input.title === 'string') {
        const query = input.title.toLocaleLowerCase();
        const matches = this.reminders.list().filter((item) => item.title.toLocaleLowerCase().includes(query));
        if (matches.length > 1) return { verified: true, message: `More than one reminder matches “${input.title}”. Choose which one to cancel.`, choices: matches.map((item) => ({ id: item.id, label: item.title, description: new Date(item.dueAt).toLocaleString(), target: { id: item.id } })) };
        if (!matches.length) return { verified: false, message: `No active reminder matches “${input.title}”.` };
        return { verified: this.reminders.cancel(matches[0].id), message: `Reminder cancelled: ${matches[0].title}.` };
      }
      const cancelled = this.reminders.cancel(input.id); return { verified: cancelled, message: cancelled ? 'Reminder cancelled.' : 'That pending reminder was not found.' };
    }
    if (id === 'file.search') return this.search(String(input.root), String(input.query ?? ''), settings, signal);
    if (id === 'file.discover') return this.discoverFiles(input, settings, signal);
    if (id === 'file.read-selected') return this.read(String(input.path), settings, signal);
    if (id === 'file.download') return this.download(String(input.url), String(input.path), typeof input.expectedSha256 === 'string' ? input.expectedSha256 : undefined, settings, signal);
    if (id === 'document.create') return this.createDocument(input, settings, signal);
    if (id === 'document.convert-to-pdf') return this.convertDocumentToPdf(String(input.source), String(input.destination), settings, signal);
    if (id === 'archive.extract-zip') return this.extractZip(String(input.source), String(input.destination), settings, signal);
    if (id === 'perception.capture-screen') {
      if (!settings.screenCaptureEnabled) return { verified: false, message: 'Screen capture is disabled in Privacy Dashboard.' };
      if (!this.perception) return { verified: false, message: 'Local screen perception is unavailable in this build.' };
      const visual = await this.perception.inspect(signal);
      const accessible = this.automation && settings.applicationControlEnabled
        ? await this.execute('automation.inspect-screen', {}, settings, signal)
        : undefined;
      const accessibilityNote = this.automation && !settings.applicationControlEnabled ? ' Accessibility inspection is disabled in Privacy Dashboard.' : '';
      return { verified: true, message: `Primary screen captured once and processed with local English OCR${visual.text ? ` (confidence ${Math.round(visual.confidence)}%)` : ' (no text recognized)'}. Pixels and recognized text stay local. OCR is textual evidence, not complete visual understanding.${accessibilityNote}`, data: { visual, accessibilityEnabled: Boolean(accessible?.verified), ...(accessible?.data ? { accessibility: accessible.data } : {}) } };
    }
    if (id === 'file.create-folder') return this.folder(String(input.path), settings);
    if (id === 'file.create-empty') return this.createEmpty(String(input.path), settings);
    if (id === 'file.open') return this.openFile(String(input.path), settings, signal);
    if (id === 'file.delete') return this.deleteFile(String(input.path), settings, signal);
    if (id === 'file.copy' || id === 'file.move' || id === 'file.rename') return this.transfer(String(input.source), String(input.destination), settings, id !== 'file.copy');
    if (id === 'system.info') return { verified: true, message: 'Local system information collected.', data: { cpu: cpus().map(({ model, speed }) => ({ model, speed })), totalMemory: totalmem(), freeMemory: freemem() } };
    if (id === 'system.open-settings') return this.openSettingsPage(String(input.page), settings, signal);
    if (id === 'notification.show') { new Notification({ title: String(input.title), body: String(input.body) }).show(); return { verified: true, message: 'Desktop notification displayed.' }; }
    if (id.startsWith('automation.')) return this.runAutomation(id, input, settings, signal);
    return { verified: false, message: 'This registered skill is not executable in Phase 3.' };
  }
  private async runAutomation(id: string, input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is not available in this build.' };
    if (id === 'automation.inspect-screen') {
      const foreground = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'foreground' }, signal);
      if (!foreground.Ok || !isRecord(foreground.Data) || typeof foreground.Data.handle !== 'number') return { verified: false, message: foreground.Message || 'The active window could not be identified.' };
      const window = foreground.Data;
      const controls = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle: window.handle as number, maxElements: 120 }, signal);
      if (!controls.Ok) return { verified: false, partial: true, message: `I identified ${String(window.process ?? 'the foreground application')}${window.title ? ` — ${String(window.title)}` : ''}, but accessible screen controls were unavailable: ${controls.Message}` };
      const items = (Array.isArray(controls.Data) ? controls.Data : []).filter(isRecord).map((item) => ({ name: String(item.name ?? item.Name ?? '').trim(), automationId: String(item.automationId ?? item.AutomationId ?? ''), controlType: String(item.controlType ?? item.ControlType ?? ''), bounds: item.bounds ?? item.Bounds, visible: (item.visible ?? item.Visible) !== false, enabled: (item.enabled ?? item.Enabled) !== false, scrollable: (item.scrollable ?? item.Scrollable) === true, invokable: (item.invokable ?? item.Invokable) === true }));
      const visible = items.filter((item) => item.visible && item.name);
      const visibleNames = visible.map((item) => item.name).filter((name, index, all) => all.indexOf(name) === index).slice(0, 20);
      const app = String(window.process ?? 'Unknown application');
      const title = typeof window.title === 'string' ? window.title : '';
      const dialogs = [window].filter((item) => /dialog|message|alert|installer|setup/i.test(String(item.title ?? ''))).map((item) => String(item.title));
      const menus = visible.filter((item) => /Menu(Item)?$/i.test(item.controlType)).map((item) => item.name).slice(0, 12);
      const scrollableControls = visible.filter((item) => item.scrollable && item.name).map((item) => item.name).slice(0, 12);
      const invokableControls = visible.filter((item) => item.invokable && item.name).map((item) => item.name).slice(0, 16);
      const progressIndicators = visible.filter((item) => /ProgressBar/i.test(item.controlType) || /\b\d{1,3}%\b|progress|loading|please wait|installing|downloading/i.test(item.name)).map((item) => item.name).slice(0, 12);
      const errors = visible.filter((item) => /\b(error|failed|failure|invalid|denied|cannot|could not|unsuccessful|retry|required)\b/i.test(item.name)).map((item) => item.name).slice(0, 12);
      const state = { application: app, title, handle: window.handle, bounds: window.bounds, controlCount: visible.length, controls: visible.slice(0, 80), dialogs, menus, scrollableControls, invokableControls, progressIndicators, errors };
      const summary = [visibleNames.length ? `Accessible controls: ${visibleNames.join('; ')}.` : 'No named controls were exposed to Windows accessibility.', scrollableControls.length ? `Scrollable controls: ${scrollableControls.join('; ')}.` : '', invokableControls.length ? `Invokable controls: ${invokableControls.join('; ')}.` : '', dialogs.length ? `Dialog: ${dialogs.join('; ')}.` : '', errors.length ? `Possible UI errors: ${errors.join('; ')}.` : '', progressIndicators.length ? `Progress state: ${progressIndicators.join('; ')}.` : '', menus.length ? `Menu items: ${menus.join('; ')}.` : ''].filter(Boolean).join(' ');
      return { verified: true, message: `Active screen: ${app}${title ? ` — ${title}` : ''}. ${summary} This state comes from Windows accessibility metadata; image and video pixels are not analyzed.`, data: state };
    }
    const requestId = `uia-${randomUUID()}`;
    let operation: UiAutomationRequest['operation'] | undefined = id === 'automation.inspect-foreground' ? 'foreground'
      : id === 'automation.inspect-controls' ? 'controls'
        : id === 'automation.focus-window' ? 'focus'
      : id === 'automation.invoke' ? 'activate'
            : id === 'automation.set-value' ? 'set-value'
              : id === 'automation.scroll' ? 'scroll'
                : id === 'automation.select-tab' ? 'select-tab'
                  : id === 'automation.window-state' ? 'window-state' : undefined;
    if (settings.executionMode === 'cursor') {
      if (id === 'automation.invoke' || id === 'automation.select-tab') operation = 'click';
      else if (id === 'automation.focus-window') { operation = 'window-state'; input.windowState = 'normal'; }
    }
    const mappedOperation = id === 'automation.move-pointer' ? 'move-pointer' : id === 'automation.click' ? 'click' : id === 'automation.drag-drop' ? 'drag-drop' : id === 'automation.key-chord' ? 'key-chord' : operation;
    if (!mappedOperation) return { verified: false, message: 'This UI Automation skill is not registered.' };
    const requestInput = { ...input } as Omit<UiAutomationRequest, 'id' | 'operation'>;
    if (settings.executionMode === 'cursor' && id === 'automation.set-value') {
      const handle = requestInput.handle;
      if (typeof handle !== 'number' || !requestInput.target || typeof requestInput.text !== 'string' || !requestInput.text.length || requestInput.text.length > 2_000)
        return { verified: false, message: 'Cursor Mode needs a fresh visible edit target and bounded non-empty text before it can type.' };
      const observed = await this.findObservedControl(handle, requestInput.target, signal);
      const name = observed ? String(observed.name ?? observed.Name ?? '') : '';
      if (!observed || !name || (observed.enabled ?? observed.Enabled) !== true || (observed.visible ?? observed.Visible) !== true)
        return { verified: false, message: 'Cursor Mode could not uniquely observe an enabled visible edit control; no text was entered.' };
      const target: UiAutomationRequest['target'] = { ...requestInput.target, name, controlType: 'edit' };
      const clicked = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'click', handle, target, verification: { target, name } }, signal);
      if (!clicked.Ok) return { verified: false, message: `Cursor Mode could not physically focus the requested edit control: ${clicked.Message}` };
      const typed = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'type-focused-text', handle, text: requestInput.text }, signal);
      if (!typed.Ok) return { verified: false, partial: true, message: `Cursor Mode sent no verified text result: ${typed.Message}` };
      const read = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target }, signal);
      const value = isRecord(read.Data) ? read.Data.value ?? read.Data.Value : undefined;
      return { verified: read.Ok && value === requestInput.text, message: read.Ok && value === requestInput.text ? 'Cursor Mode physically clicked the observed edit, entered the text with keyboard input, and verified the exact retained value.' : 'Cursor Mode sent keyboard input, but the exact requested value was not observed afterward.', ...(isRecord(read.Data) ? { data: read.Data } : {}) };
    }
    if (settings.executionMode === 'cursor' && id === 'automation.select-tab' && requestInput.target) {
      requestInput.verification = { target: requestInput.target, selected: true };
    }
    if (settings.executionMode === 'cursor' && (id === 'automation.window-state' || id === 'automation.focus-window' || id === 'automation.scroll')) requestInput.physical = true;
    const request: UiAutomationRequest = { id: requestId, operation: mappedOperation, ...requestInput };
    const cancel = () => this.automation?.cancel(requestId);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) throw new Error('Task cancelled.');
      const result = await this.automation.request(request);
      if (id === 'automation.invoke' && result.Ok && (!isRecord(result.Data) || result.Data.verified !== 'postcondition')) return { verified: false, partial: true, message: 'The accessible control invocation was sent, but the requested application postcondition was not verified.' };
      return { verified: result.Ok, message: result.Message, ...(isRecord(result.Data) ? { data: result.Data } : {}) };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  private async findObservedControl(handle: number, target: NonNullable<UiAutomationRequest['target']>, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const controls = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle, maxElements: 200 }, signal);
    if (!controls.Ok || !Array.isArray(controls.Data)) return undefined;
    const matches = controls.Data.filter(isRecord).filter((control) => {
      const name = String(control.name ?? control.Name ?? '');
      const automationId = String(control.automationId ?? control.AutomationId ?? '');
      const type = String(control.controlType ?? control.ControlType ?? '').split('.').pop()?.toLocaleLowerCase();
      return (!target.name || target.name === name) && (!target.namePrefix || name.toLocaleLowerCase().startsWith(target.namePrefix.toLocaleLowerCase()))
        && (!target.automationId || target.automationId === automationId) && (!target.controlType || target.controlType === type);
    });
    return matches.length === 1 ? matches[0] : undefined;
  }
  private async discover(): Promise<SkillResult> {
    const shortcuts = await installedStartMenuShortcuts();
    const names = new Map<string, { label: string; shortcut: string }>();
    for (const [name, app] of Object.entries(APPS)) if (!app.paths || app.paths.some(existsSync)) names.set(name.toLocaleLowerCase(), { label: name, shortcut: '' });
    for (const item of shortcuts) if (!names.has(item.label.toLocaleLowerCase())) names.set(item.label.toLocaleLowerCase(), item);
    for (const item of await installedWindowsApps()) if (!names.has(item.label.toLocaleLowerCase())) names.set(item.label.toLocaleLowerCase(), item);
    const installed = [...names.values()].sort((a, b) => a.label.localeCompare(b.label));
    return { verified: true, message: `Found ${installed.length} installed applications: ${installed.slice(0, 40).map((item) => item.label).join('; ')}${installed.length > 40 ? `; and ${installed.length - 40} more` : ''}.`, data: { installed: installed.map((item) => item.label) } };
  }
  private async listWindows(signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is unavailable.' };
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 100 }, signal);
    const windows = Array.isArray(result.Data) ? result.Data.filter(isWindowRecord) : [];
    const summary = windows.slice(0, 10).map((window) => `${window.process}: ${window.title.slice(0, 100)}`).join('; ');
    return { verified: result.Ok, message: result.Ok ? `Found ${windows.length} visible top-level window(s). ${summary}${windows.length > 10 ? `; and ${windows.length - 10} more.` : ''}` : result.Message, data: { windows } };
  }
  private async windowAction(request: string, close: boolean, requestedHandle: unknown, executionMode: AppSettings['executionMode'], signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native UI Automation is unavailable.' };
    const app = APPS[request.trim().toLowerCase()];
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
    if (!result.Ok || !Array.isArray(result.Data)) return { verified: false, message: result.Message };
    const expected = app?.exe.replace(/\.exe$/i, '').toLowerCase();
    const normalized = request.trim().toLocaleLowerCase();
    const allMatches = result.Data.filter(isWindowRecord).filter((window) => (expected
      ? window.process.toLowerCase() === expected || window.title.toLocaleLowerCase().includes(normalized)
      : window.process.toLocaleLowerCase().includes(normalized) || window.title.toLocaleLowerCase().includes(normalized))
      && (typeof requestedHandle !== 'number' || window.handle === requestedHandle));
    const foregroundMatches = allMatches.filter((window) => window.foreground === true);
    const matches = foregroundMatches.length === 1 ? foregroundMatches : allMatches;
    if (!matches.length) return { verified: false, message: `${request} has no visible window to ${close ? 'close' : 'switch to'}.` };
    if (matches.length !== 1) return { verified: true, message: `${request} has ${matches.length} visible windows. Choose one to continue.`, choices: matches.map((window) => ({ id: String(window.handle), label: window.title || request, description: `${window.process} window`, target: { handle: window.handle } })) };
    const target = matches[0];
    const acted = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: close ? 'close-window' : executionMode === 'cursor' ? 'window-state' : 'focus', handle: target.handle, ...(!close && executionMode === 'cursor' ? { target: { controlType: 'window' as const }, windowState: 'normal' as const, physical: true } : {}), ...(close && executionMode === 'cursor' ? { physical: true } : {}) }, signal);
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
  private async open(request: string, signal: AbortSignal, requestedShortcut: unknown, executionMode: AppSettings['executionMode']): Promise<SkillResult> {
    const normalized = request.trim().toLocaleLowerCase();
    const app = APPS[normalized];
    if (signal.aborted) throw new Error('Cancelled.');
    if (this.automation) {
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const expectedProcess = app?.exe.replace(/\.exe$/i, '').toLocaleLowerCase();
      const compactRequest = normalized.replace(/[^a-z0-9]/g, '');
      const foreground = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((window) => {
        if (!window.foreground) return false;
        const process = window.process.toLocaleLowerCase().replace(/\.exe$/i, '');
        const title = window.title.toLocaleLowerCase();
        // Packaged Windows apps commonly surface through ApplicationFrameHost
        // instead of their registered executable (for example, Calculator).
        // Accept the independently observed foreground title as identity
        // evidence alongside the registered process name.
        return (expectedProcess ? process === expectedProcess : process.replace(/[^a-z0-9]/g, '').includes(compactRequest))
          || title === normalized || title.includes(normalized);
      });
      if (foreground) return { verified: true, message: `${request} is open in the foreground and its application window was verified.`, data: { target: { handle: foreground.handle, bounds: foreground.bounds, process: foreground.process, title: foreground.title } } };
    }
    if (executionMode === 'cursor') return { verified: false, message: `Cursor Mode did not find ${request} in the foreground after the visible launcher interaction; no process, shortcut, or app-identity launch fallback was used.` };
    if (app) {
      const exe = app.paths?.find(existsSync) ?? app.exe;
      const started = await this.launchExecutable(exe, []);
      if (started) {
        if (!this.automation) return { verified: false, partial: true, message: `${request} was launched, but application-window verification is unavailable.` };
        const expected = app.exe.replace(/\.exe$/i, '').toLocaleLowerCase();
        for (let attempt = 0; attempt < 16; attempt += 1) {
          if (signal.aborted) throw new Error('Task cancelled.');
          await delay(250, signal);
          const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
          const window = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((item) => item.process.toLocaleLowerCase() === expected || item.title.toLocaleLowerCase().includes(normalized));
          if (window) return { verified: true, message: `${request} opened and its window was verified.`, data: { target: { handle: window.handle, bounds: window.bounds } } };
        }
        return { verified: false, partial: true, message: `${request} was launched, but its application window was not verified.` };
      }
      // A registered executable can be missing while the app remains installed
      // under a Start Menu shortcut or packaged Windows app identity. Continue
      // discovery and try that structured Windows launch route before failing.
    }
    const installed = await installedStartMenuShortcuts();
    const matches = installed.filter((item) => item.label.toLocaleLowerCase() === normalized);
    const modernApps = matches.length ? [] : (await installedWindowsApps()).filter((item) => item.label.toLocaleLowerCase() === normalized);
    if (!matches.length && modernApps.length) return this.openWindowsApp(request, modernApps, requestedShortcut, signal);
    if (!matches.length) return { verified: false, message: `No installed Start Menu application named ${request} was found.` };
    if (matches.length > 1 && typeof requestedShortcut !== 'string') return { verified: true, message: `More than one installed application matches ${request}. Choose one to continue.`, choices: matches.map((item, index) => ({ id: `${item.label}:${index}`, label: item.label, description: item.shortcut, target: { shortcut: item.shortcut } })) };
    const selected = matches.find((item) => typeof requestedShortcut === 'string' ? item.shortcut === requestedShortcut : true);
    if (!selected) return { verified: false, message: 'The selected application shortcut is no longer available.' };
    const before = this.automation ? await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal) : undefined;
    const error = await shell.openPath(selected.shortcut);
    if (error) return { verified: false, message: `Windows could not open ${request}: ${error}` };
    if (!this.automation) return { verified: false, partial: true, message: `${request} was handed to Windows. Application-window verification is unavailable.` };
    const previous = new Set((Array.isArray(before?.Data) ? before.Data : []).filter(isWindowRecord).map((window) => window.handle));
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (signal.aborted) throw new Error('Task cancelled.');
      await delay(250, signal);
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const found = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((window) => !previous.has(window.handle) && window.title.toLocaleLowerCase().includes(selected.label.toLocaleLowerCase()));
      if (found) return { verified: true, message: `${request} opened and its window was verified.`, data: { target: { handle: found.handle, bounds: found.bounds } } };
    }
    return { verified: false, partial: true, message: `${request} was handed to Windows, but a matching application window was not verified.` };
  }
  private async openWindowsApp(request: string, matches: Array<{ label: string; appId: string }>, requestedAppId: unknown, signal: AbortSignal): Promise<SkillResult> {
    const selected = matches.length > 1 && typeof requestedAppId !== 'string' ? undefined : matches.find((item) => requestedAppId === undefined || requestedAppId === item.appId);
    if (!selected) return { verified: true, message: `Choose which installed ${request} app to open.`, choices: matches.map((item) => ({ id: item.appId, label: item.label, description: item.appId, target: { shortcut: item.appId } })) };
    if (!/^[A-Za-z0-9_.! -]{1,240}$/.test(selected.appId)) return { verified: false, message: 'Windows returned an invalid installed-app identifier.' };
    const before = this.automation ? await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal) : undefined;
    const existing = (Array.isArray(before?.Data) ? before.Data : []).filter(isWindowRecord).filter((item) => item.title.toLocaleLowerCase().includes(request.toLocaleLowerCase()) || item.process.toLocaleLowerCase().includes(request.toLocaleLowerCase()));
    if (existing.length === 1) {
      const focused = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'focus', handle: existing[0].handle }, signal);
      if (focused.Ok) return { verified: true, message: `${request} was already open and its existing window was focused.`, data: { appId: selected.appId, target: { handle: existing[0].handle, bounds: existing[0].bounds, process: existing[0].process, title: existing[0].title }, existing: true } };
    }
    const started = await new Promise<boolean>((done) => { const child = execFile('explorer.exe', [`shell:AppsFolder\\${selected.appId}`], { windowsHide: true }); child.once('spawn', () => done(true)); child.once('error', () => done(false)); });
    if (!started) return { verified: false, message: `${request} could not be launched through its installed Windows app identity.` };
    if (!this.automation) return { verified: false, partial: true, message: `${request} was launched, but its application window could not be verified.` };
    const previous = new Set((Array.isArray(before?.Data) ? before.Data : []).filter(isWindowRecord).map((window) => window.handle));
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (signal.aborted) throw new Error('Cancelled.');
      await delay(250, signal);
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const window = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((item) => (item.title.toLocaleLowerCase().includes(request.toLocaleLowerCase()) || item.process.toLocaleLowerCase().includes(request.toLocaleLowerCase())) && (!previous.has(item.handle) || item.foreground === true));
      if (window) return { verified: true, message: `${request} opened and its new Windows app window was verified.`, data: { appId: selected.appId, target: { handle: window.handle, bounds: window.bounds, process: window.process, title: window.title } } };
    }
    return { verified: false, partial: true, message: `${request} was handed to Windows, but its new application window was not verified.` };
  }
  private async openProject(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (!settings.fileAccessEnabled) return { verified: false, message: 'File access is disabled in Privacy Dashboard.' };
    const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read');
    if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason };
    if (!existsSync(allowed.canonicalPath) || !(await stat(allowed.canonicalPath)).isDirectory()) return { verified: false, message: 'The selected project folder is unavailable.' };
    if (signal.aborted) throw new Error('Task cancelled.');
    const executable = APPS.vscode.paths?.find(existsSync) ?? APPS.vscode.exe;
    const started = await new Promise<boolean>((done) => { const child = execFile(executable, [allowed.canonicalPath!], { windowsHide: true }); child.once('spawn', () => done(true)); child.once('error', () => done(false)); });
    if (!started) return { verified: false, message: 'Visual Studio Code could not be started.' };
    if (!this.automation) return { verified: false, partial: true, message: 'The project was handed to Visual Studio Code; its project window was not verified.' };
    const projectName = basename(allowed.canonicalPath).toLocaleLowerCase();
    for (let attempt = 0; attempt < 16; attempt += 1) {
      if (signal.aborted) throw new Error('Task cancelled.');
      await delay(250, signal);
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const window = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((item) => (item.process.toLocaleLowerCase() === 'code' || item.title.toLocaleLowerCase().includes('visual studio code')) && item.title.toLocaleLowerCase().includes(projectName));
      if (window) return { verified: true, message: `Project ${basename(allowed.canonicalPath)} opened in Visual Studio Code and its window was verified.`, data: { target: { handle: window.handle, bounds: window.bounds } } };
    }
    return { verified: false, partial: true, message: `The project was handed to Visual Studio Code, but its ${basename(allowed.canonicalPath)} window was not verified.` };
  }
  private async browserProfiles(input: Record<string, unknown>, signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    const requestedBrowser = input.browser === 'chrome' || input.browser === 'edge' ? input.browser : undefined;
    const profiles = (await discoverBrowserProfiles()).filter((profile) => !requestedBrowser || profile.browser === requestedBrowser);
    const choices = input.select === true ? profiles.map((profile) => ({ id: profile.profileId, label: profile.displayName ?? profile.profileId, description: `${profile.browser === 'chrome' ? 'Chrome' : 'Edge'} profile (${profile.profileId})`, target: { profileId: profile.profileId } })) : [];
    const message = profiles.length
      ? input.select === true
        ? 'Choose a browser profile to continue.'
        : `Found ${profiles.length} browser profile${profiles.length === 1 ? '' : 's'}: ${profiles.map((profile) => `${profile.displayName ?? profile.profileId} (${profile.browser === 'chrome' ? 'Chrome' : 'Edge'})`).join('; ')}.`
      : 'No supported local Chrome or Edge profiles were found.';
    return { verified: true, message, data: { profiles }, ...(choices.length ? { choices } : {}) };
  }
  private async browserTabAction(id: string, input: Record<string, unknown>, executionMode: AppSettings['executionMode'], signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native browser accessibility is unavailable.' };
    const browser = input.browser;
    if (browser !== 'chrome' && browser !== 'edge') return { verified: false, message: 'Choose Chrome or Edge.' };
    const selected = await this.browserWindow(browser, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    const handle = selected.handle;
    if (id === 'browser.list-tabs') return this.listBrowserTabs(handle, signal);
    if (id === 'browser.new-tab') {
      const before = await this.listBrowserTabs(handle, signal);
      if (!before.verified) return before;
      const target = { namePrefix: 'New Tab', controlType: 'button' as const };
      const observedTarget = executionMode === 'cursor' ? await this.findObservedControl(handle, target, signal) : undefined;
      const observedName = observedTarget ? String(observedTarget.name ?? observedTarget.Name ?? '') : '';
      if (executionMode === 'cursor' && !observedName) return { verified: false, message: 'Cursor Mode could not uniquely observe the visible New Tab control; no programmatic activation was used.' };
      const exactTarget = executionMode === 'cursor' ? { name: observedName, controlType: 'button' as const } : target;
      const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: executionMode === 'cursor' ? 'click' : 'invoke', handle, target: exactTarget, ...(executionMode === 'cursor' ? { verification: { target: exactTarget, name: observedName } } : {}) }, signal);
      if (!result.Ok) return { verified: false, message: result.Message };
      const after = await this.listBrowserTabs(handle, signal);
      const priorCount = Array.isArray(before.data?.tabs) ? before.data.tabs.length : 0;
      const currentCount = Array.isArray(after.data?.tabs) ? after.data.tabs.length : 0;
      return { verified: after.verified && currentCount > priorCount, message: after.verified && currentCount > priorCount ? 'New browser tab opened and verified.' : 'New tab was invoked, but an additional tab was not observed.' };
    }
    const titlePrefix = typeof input.titlePrefix === 'string' ? input.titlePrefix.trim() : '';
    if (!titlePrefix || titlePrefix.length > 100) return { verified: false, message: 'Provide a tab title prefix of 1 to 100 characters.' };
    const target = { namePrefix: titlePrefix, controlType: 'tabitem' as const };
    const operation = id === 'browser.select-tab' ? executionMode === 'cursor' ? 'click' : 'select-tab' : 'close-tab';
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation, handle, target, ...(executionMode === 'cursor' && id === 'browser.select-tab' ? { verification: { target, selected: true } } : {}), ...(executionMode === 'cursor' && id === 'browser.close-tab' ? { physical: true } : {}) }, signal);
    return { verified: result.Ok, message: result.Message };
  }
  private async navigateBrowser(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native browser accessibility is unavailable.' };
    if (input.browser !== 'chrome' && input.browser !== 'edge') return { verified: false, message: 'Choose Chrome or Edge.' };
    let destination: URL;
    try { destination = new URL(String(input.url)); } catch { return { verified: false, message: 'Invalid website URL.' }; }
    if (!['http:', 'https:'].includes(destination.protocol)) return { verified: false, message: 'Only public HTTP(S) URLs are supported.' };
    const selected = await this.browserWindow(input.browser, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    const handle = selected.handle;
    const target = { namePrefix: 'Address and search bar', controlType: 'edit' as const };
    const alreadyVisible = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target }, signal);
    const currentAddress = isRecord(alreadyVisible.Data) ? alreadyVisible.Data.value : undefined;
    const requestedTitle = typeof input.expectedTitle === 'string' ? input.expectedTitle.trim().toLocaleLowerCase() : '';
    if (alreadyVisible.Ok && typeof currentAddress === 'string' && sameVisibleAddress(currentAddress, destination)) {
      if (!requestedTitle) return { verified: true, message: `The visible browser address already matches ${destination.hostname}.`, data: { browser: input.browser, handle, url: destination.toString() } };
      for (let attempt = 0; attempt < 16; attempt += 1) {
        if (signal.aborted) throw new Error('Task cancelled.');
        const current = await this.browserWindow(input.browser, handle, signal);
        if (current.title?.toLocaleLowerCase().includes(requestedTitle)) return { verified: true, message: `The visible browser address and expected ${requestedTitle} page title are verified.`, data: { browser: input.browser, handle, url: destination.toString() } };
        await delay(200, signal);
      }
      return { verified: false, partial: true, message: `The address matches ${destination.hostname}, but the expected page title was not verified.` };
    }
    if (settings.executionMode === 'cursor') {
      const observed = await this.findObservedControl(handle, target, signal);
      const name = observed ? String(observed.name ?? observed.Name ?? '') : '';
      if (!observed || !name || (observed.visible ?? observed.Visible) !== true || (observed.enabled ?? observed.Enabled) !== true) return { verified: false, message: 'Cursor Mode could not uniquely observe the visible browser address field; no direct value assignment was used.' };
      const exactTarget = { name, controlType: 'edit' as const };
      const clicked = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'click', handle, target: exactTarget, verification: { target: exactTarget, name } }, signal);
      if (!clicked.Ok) return { verified: false, message: `Cursor Mode could not physically click the browser address field: ${clicked.Message}` };
      const typed = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'type-focused-text', handle, text: destination.toString() }, signal);
      if (!typed.Ok) return { verified: false, message: `Cursor Mode could not enter the destination with keyboard input: ${typed.Message}` };
      const observedValue = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target: exactTarget }, signal);
      const value = isRecord(observedValue.Data) ? observedValue.Data.value ?? observedValue.Data.Value : undefined;
      if (!observedValue.Ok || value !== destination.toString()) return { verified: false, message: 'Cursor Mode entered the address with keyboard input, but the exact address was not retained.' };
      const submitted = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'press-focused-enter', handle }, signal);
      if (!submitted.Ok) return { verified: false, message: submitted.Message };
    } else {
      const entered = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'set-value', handle, target, text: destination.toString() }, signal);
      if (!entered.Ok) return { verified: false, message: entered.Message };
      const submitted = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'press-enter', handle, target }, signal);
      if (!submitted.Ok) return { verified: false, message: submitted.Message };
    }
    for (let attempt = 0; attempt < 16; attempt += 1) {
      if (signal.aborted) throw new Error('Task cancelled.');
      await new Promise((resolve) => setTimeout(resolve, 200));
      const windows = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const current = Array.isArray(windows.Data) ? windows.Data.filter(isWindowRecord).find((window) => window.handle === handle) : undefined;
      if (!current) continue;
      const address = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target }, signal);
      if (address.Ok && isRecord(address.Data) && typeof address.Data.value === 'string' && sameVisibleAddress(address.Data.value, destination)) {
        const expectedTitle = typeof input.expectedTitle === 'string' ? input.expectedTitle.trim() : '';
        if (expectedTitle && current.title.toLowerCase().includes(expectedTitle.toLowerCase()))
          return { verified: true, message: `Browser navigation to ${destination.hostname} verified by the address bar and expected page title.` };
        if (current.title !== selected.title) return { verified: false, partial: true, message: `The browser address changed to ${destination.hostname}, but the expected page title was not verified.` };
      }
    }
    return { verified: false, partial: true, message: 'Navigation was requested, but the browser address and changed page title could not both be verified.' };
  }
  private async youtubeSearch(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const query = String(input.query ?? '').trim();
    if (!query || query.length > 120) return { verified: false, message: 'Provide a short public YouTube search query.' };
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const selectedBeforeSearch = await this.browserWindow(input.browser as BrowserId, input.handle, signal);
    const alreadyOnSearch = selectedBeforeSearch.handle ? await this.currentYouTubeSearchMatches(selectedBeforeSearch.handle, query, signal) : false;
    const navigated = alreadyOnSearch
      ? { verified: true, message: 'The requested YouTube search results are already open in the identified browser window.' }
      : await this.navigateBrowser({ browser: input.browser, handle: input.handle, url, expectedTitle: 'YouTube' }, settings, signal);
    if (!navigated.verified) return navigated;
    const selected = await this.browserWindow(input.browser as BrowserId, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    const controls = await this.browserControls(selected.handle, signal);
    if (!controls) return { verified: false, partial: true, message: 'YouTube opened, but accessible search results were unavailable.' };
    const videos = controls.filter((item) => item.ControlType === 'ControlType.Hyperlink' && item.AutomationId === 'video-title').map((item) => item.Name).slice(0, 5);
    return { verified: true, message: videos.length ? `YouTube results for ${query}: ${videos.join('; ')}.` : `YouTube search opened for ${query}; no video titles were accessible in the first results.`, data: { videos } };
  }
  private async youtubePlayVideo(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const titlePrefix = String(input.titlePrefix ?? '').trim();
    const search = await this.youtubeSearch({ browser: input.browser, handle: input.handle, query: titlePrefix }, settings, signal);
    if (!search.verified) return search;
    const selected = await this.browserWindow(input.browser as BrowserId, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    let matches: AccessibleControl[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const controls = await this.browserControls(selected.handle, signal);
      matches = (controls ?? []).filter((item) => item.ControlType === 'ControlType.Hyperlink' && item.AutomationId === 'video-title' && item.Visible === true && item.Enabled === true && item.Name.toLowerCase().startsWith(titlePrefix.toLowerCase()));
      if (matches.length) break;
      await delay(400, signal);
    }
    if (matches.length !== 1) return { verified: false, partial: true, message: matches.length ? 'Multiple video titles match. Please give a longer title.' : 'No visible video title matched. Please refine the request.' };
    return this.playAccessibleVideo(input.browser as BrowserId, selected.handle, matches[0].Name, settings, signal);
  }
  private async youtubePlayFirst(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const selected = await this.browserWindow(input.browser as BrowserId, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const controls = await this.browserControls(selected.handle, signal);
      const firstVideo = controls?.find((item) => item.ControlType === 'ControlType.Hyperlink' && item.AutomationId === 'video-title' && item.Visible === true && item.Enabled === true && item.Name.trim());
      if (firstVideo) {
        const result = await this.playAccessibleVideo(input.browser as BrowserId, selected.handle, firstVideo.Name, settings, signal);
        if (result.verified) result.message = `Played the first visible YouTube result: ${firstVideo.Name}.`;
        return result;
      }
      await delay(350, signal);
    }
    return { verified: false, partial: true, message: 'YouTube is open, but no accessible video result is visible yet. Search for a title or channel first.' };
  }
  private async youtubeLatest(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const channelName = String(input.channel ?? '').trim();
    const search = await this.youtubeSearch({ browser: input.browser, handle: input.handle, query: channelName }, settings, signal);
    if (!search.verified) return search;
    if (settings.executionMode === 'cursor') return { verified: false, message: 'Cursor Mode completed the visible channel search, but this action needs a second Observer contact at the channel and sorting controls. No controls were activated; select Automation Mode explicitly to continue.' };
    const browser = input.browser as BrowserId;
    const selected = await this.browserWindow(browser, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    const handle = selected.handle;
    let matches: AccessibleControl[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const controls = await this.browserControls(handle, signal);
      matches = (controls ?? []).filter((item) => item.ControlType === 'ControlType.Hyperlink' && (item.AutomationId === 'main-link' || /@\S+.*(?:subscribers?|videos?)/i.test(item.Name)) && accessibleChannelName(item.Name).toLowerCase() === channelName.toLowerCase());
      if (matches.length) break;
      await delay(300, signal);
    }
    if (matches.length !== 1) return { verified: false, partial: true, message: matches.length ? 'Multiple matching channels are visible. Please specify a unique channel.' : `No exact accessible channel named ${channelName} was found.` };
    const channel = matches[0];
    const channelPrefix = channel.Name.split('•')[0].slice(0, 100).trim();
    const opened = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'invoke', handle, target: { ...(channel.AutomationId ? { automationId: channel.AutomationId } : {}), namePrefix: channelPrefix, controlType: 'hyperlink' } }, signal);
    if (!opened.Ok) return { verified: false, message: `Channel selection failed: ${opened.Message}` };
    if (!await this.waitForAddress(handle, (url) => /youtube\.com$/i.test(url.hostname) && /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+)/i.test(url.pathname), signal))
      return { verified: false, partial: true, message: 'The channel was invoked, but its YouTube page was not verified.' };
    let videosVerified = false;
    let videosMessage = 'The requested Videos tab was unavailable.';
    for (let attempt = 0; attempt < 3 && !videosVerified; attempt += 1) {
      const videos = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'select-tab', handle, target: { name: 'Videos', controlType: 'tabitem' } }, signal);
      videosMessage = videos.Message;
      // Chromium can navigate asynchronously while SelectionItem.IsSelected
      // is still false. The /videos address is the required postcondition.
      videosVerified = await this.waitForAddress(handle, (url) => /youtube\.com$/i.test(url.hostname) && /\/videos\/?$/i.test(url.pathname), signal, 12);
    }
    if (!videosVerified) return { verified: false, partial: true, message: `The channel Videos tab was not verified: ${videosMessage}` };
    const latest = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'select-tab', handle, target: { name: 'Latest', controlType: 'tabitem' } }, signal);
    if (!latest.Ok) return { verified: false, partial: true, message: `The channel Latest sort was not verified: ${latest.Message}` };
    let firstVideo: AccessibleControl | undefined;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const controls = await this.browserControls(handle, signal);
      const latestIndex = controls?.findIndex((item) => item.ControlType === 'ControlType.TabItem' && item.Name === 'Latest') ?? -1;
      firstVideo = latestIndex >= 0 ? controls?.slice(latestIndex + 1).find((item) => item.ControlType === 'ControlType.Hyperlink' && /\b(?:minute|second|hour)s?\b/i.test(item.Name)) : undefined;
      if (firstVideo) break;
      await delay(300, signal);
    }
    if (!firstVideo) return { verified: false, partial: true, message: 'Latest was selected, but no first video link was accessible.' };
    return this.playAccessibleVideo(browser, handle, firstVideo.Name, settings, signal);
  }
  private async playAccessibleVideo(browser: BrowserId, handle: number, name: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const target = { name, controlType: 'hyperlink' as const };
    if (settings.executionMode === 'cursor') {
      const observed = await this.findObservedControl(handle, target, signal);
      const rawBounds = observed?.bounds ?? observed?.Bounds;
      const bounds = isRecord(rawBounds) ? rawBounds : undefined;
      const x = bounds?.x ?? bounds?.X; const y = bounds?.y ?? bounds?.Y; const width = bounds?.width ?? bounds?.Width; const height = bounds?.height ?? bounds?.Height;
      if (!observed || (observed.visible ?? observed.Visible) !== true || ![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)) || (width as number) <= 0 || (height as number) <= 0)
        return { verified: false, message: 'Cursor Mode could not ground a visible video link with current screen bounds; it did not invoke or scroll the result programmatically.' };
      const opened = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'click-point', handle, x: (x as number) + (width as number) / 2, y: (y as number) + (height as number) / 2 }, signal);
      if (!opened.Ok) return { verified: false, message: opened.Message };
    } else {
      const scrolled = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'scroll-into-view', handle, target }, signal);
      if (!scrolled.Ok) return { verified: false, message: scrolled.Message };
      const opened = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'invoke', handle, target }, signal);
      if (!opened.Ok) return { verified: false, message: opened.Message };
    }
    if (!await this.waitForAddress(handle, (url) => /youtube\.com$/i.test(url.hostname) && url.pathname === '/watch' && Boolean(url.searchParams.get('v')), signal))
      return { verified: false, partial: true, message: 'The video link was invoked, but a YouTube watch page was not verified.' };
    if (!settings.mediaAwarenessEnabled || !this.media) return { verified: false, partial: true, message: 'The YouTube watch page opened; enable Local media awareness to verify playback.' };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const state = await this.media.request('snapshot', signal);
      if (state.ok && state.available && state.status === 'Playing' && (browser === 'chrome' ? /chrome/i : /edge/i).test(state.application ?? '') && state.title && name.toLowerCase().startsWith(state.title.toLowerCase()))
        return { verified: true, message: `YouTube playback verified for ${state.title}.`, data: { title: state.title, application: state.application, status: state.status } };
      await delay(400, signal);
    }
    return { verified: false, partial: true, message: 'The YouTube watch page opened, but matching media playback was not verified.' };
  }
  private async currentYouTubeSearchMatches(handle: number, query: string, signal: AbortSignal): Promise<boolean> {
    const address = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } }, signal);
    if (!address.Ok || !isRecord(address.Data) || typeof address.Data.value !== 'string') return false;
    try {
      const url = new URL(/^https?:\/\//i.test(address.Data.value) ? address.Data.value : `https://${address.Data.value}`);
      return /(^|\.)youtube\.com$/i.test(url.hostname) && url.pathname === '/results' && url.searchParams.get('search_query')?.trim().toLocaleLowerCase() === query.trim().toLocaleLowerCase();
    } catch { return false; }
  }
  private async browserControls(handle: number, signal: AbortSignal): Promise<AccessibleControl[] | undefined> {
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle, maxElements: 200 }, signal);
    return result.Ok && Array.isArray(result.Data) ? result.Data.filter(isAccessibleControl) : undefined;
  }
  private async waitForAddress(handle: number, expected: (url: URL) => boolean, signal: AbortSignal, attempts = 24): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const address = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } }, signal);
      if (address.Ok && isRecord(address.Data) && typeof address.Data.value === 'string') {
        try { if (expected(new URL(/^https?:\/\//i.test(address.Data.value) ? address.Data.value : `https://${address.Data.value}`))) return true; }
        catch { /* Browser may still be navigating. */ }
      }
      await delay(250, signal);
    }
    return false;
  }
  private async browserWindow(browser: BrowserId, requestedHandle: unknown, signal: AbortSignal): Promise<{ handle?: number; title?: string; processId?: number; error?: string }> {
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
    if (!result.Ok || !Array.isArray(result.Data)) return { error: result.Message };
    const expected = browser === 'chrome' ? 'chrome' : 'msedge';
    const matches = result.Data.filter(isWindowRecord).filter((window) => window.process.toLowerCase() === expected && (requestedHandle === undefined || window.handle === requestedHandle));
    if (!matches.length) return { error: `No visible ${browser} window was found.` };
    const foreground = matches.filter((window) => window.foreground === true);
    const selected = matches.length === 1 ? matches[0] : foreground.length === 1 ? foreground[0] : undefined;
    if (!selected) return { error: `${browser} has ${matches.length} visible windows and no unique foreground window. Select one before continuing.` };
    return { handle: selected.handle, title: selected.title, processId: selected.processId };
  }
  private async listBrowserTabs(handle: number, signal: AbortSignal): Promise<SkillResult & { data?: { tabs: string[] } }> {
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle, maxElements: 200 }, signal);
    if (!result.Ok || !Array.isArray(result.Data)) return { verified: false, message: result.Message };
    const tabs = result.Data.filter((value): value is Record<string, unknown> => isRecord(value) && value.ControlType === 'ControlType.TabItem' && typeof value.Name === 'string').map((value) => String(value.Name));
    return { verified: true, message: tabs.length ? `Browser tabs: ${tabs.join('; ')}.` : 'No accessible browser tabs were found.', data: { tabs } };
  }
  private async url(value: string, requestedBrowser: unknown, requestedProfile: unknown, signal: AbortSignal): Promise<SkillResult> {
    const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return { verified: false, message: 'Only HTTP(S) websites are supported.' };
    if (signal.aborted) throw new Error('Cancelled.');
    if (requestedBrowser === undefined) { await shell.openExternal(url.toString()); return { verified: false, partial: true, message: 'The URL was handed to the default browser; page load was not verified.' }; }
    if (requestedBrowser !== 'chrome' && requestedBrowser !== 'edge') return { verified: false, message: 'Only Chrome or Edge may be selected explicitly.' };
    const browser = requestedBrowser as BrowserId;
    const profiles = (await discoverBrowserProfiles(undefined, this.browserProfileRoots)).filter((profile) => profile.browser === browser);
    let profileId: string | undefined;
    if (requestedProfile !== undefined) {
      if (typeof requestedProfile !== 'string') return { verified: false, message: 'The requested local browser profile is unavailable.' };
      const matches = matchBrowserProfiles(profiles, requestedProfile);
      if (matches.length !== 1 || !isSafeProfileId(matches[0]?.profileId)) return { verified: false, message: matches.length > 1 ? 'More than one local profile has that display name. Select the profile from the available choices.' : 'The requested local browser profile is unavailable.' };
      profileId = matches[0].profileId;
    }
    const registered = APPS[browser]; const executable = registered.paths?.find(existsSync) ?? registered.exe;
    const isolatedRoot = this.browserProfileRoots?.[browser];
    const args = [isolatedRoot ? `--user-data-dir=${isolatedRoot}` : '', '--no-first-run', '--no-default-browser-check', '--new-window', profileId === 'Guest Profile' ? '--guest' : profileId ? `--profile-directory=${profileId}` : '', url.toString()].filter(Boolean);
    const launched = await new Promise<{ pid?: number } | undefined>((done) => { const child = execFile(executable, args, { windowsHide: true }); child.once('spawn', () => done({ pid: child.pid })); child.once('error', () => done(undefined)); });
    if (!launched) return { verified: false, message: `${browser === 'edge' ? 'Edge' : 'Chrome'} could not be started.` };
    if (!this.automation) return { verified: false, partial: true, message: `${browser} was launched with the requested URL, but native verification is unavailable.` };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const selected = await this.browserWindow(browser, undefined, signal);
      if (selected.handle && await this.waitForAddress(selected.handle, (current) => current.hostname.toLowerCase() === url.hostname.toLowerCase(), signal, 1)) return { verified: true, message: `${browser === 'edge' ? 'Edge' : 'Chrome'} opened ${url.hostname} in ${profileId ?? 'the selected profile'}.`, data: { browser, profileId, handle: selected.handle, processId: selected.processId ?? launched.pid, url: url.toString() } };
      await delay(250, signal);
    }
    return { verified: false, partial: true, message: `${browser} was launched, but navigation to ${url.hostname} was not verified.` };
  }
  private async openSettingsPage(page: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const pages: Record<string, string> = { system: 'about', display: 'display', sound: 'sound', network: 'network-status', wifi: 'network-wifi', bluetooth: 'bluetooth', apps: 'appsfeatures', storage: 'storagesense', 'windows-update': 'windowsupdate', privacy: 'privacy' };
    const labels: Record<string, RegExp> = { system: /about|system/i, display: /display/i, sound: /sound/i, network: /network|internet/i, wifi: /wi[- ]?fi/i, bluetooth: /bluetooth/i, apps: /apps|installed apps/i, storage: /storage/i, 'windows-update': /windows update/i, privacy: /privacy/i };
    const uri = pages[page];
    if (!uri) return { verified: false, message: 'That Windows Settings page is not in the approved page list.' };
    if (signal.aborted) throw new Error('Cancelled.');
    if (settings.executionMode === 'cursor') {
      if (!this.automation) return { verified: false, message: `Cursor Mode did not open ${page} Settings because accessible page verification is unavailable.` };
      for (let attempt = 0; attempt < 16; attempt += 1) {
        if (signal.aborted) throw new Error('Cancelled.');
        await delay(200, signal);
        const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
        const window = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((item) => item.foreground && (/settings/i.test(item.process) || /settings/i.test(item.title)));
        if (!window) continue;
        const controls = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle: window.handle, maxElements: 200 }, signal);
        const names = (Array.isArray(controls.Data) ? controls.Data : []).filter(isRecord).map((item) => String(item.name ?? item.Name ?? '')).filter(Boolean);
        if (labels[page].test(window.title) || names.some((name) => labels[page].test(name))) return { verified: true, message: `Cursor Mode opened ${page} through visible Windows Search and independently observed the requested Settings page.`, data: { page, target: { handle: window.handle, bounds: window.bounds, process: window.process, title: window.title }, observedLabels: names.filter((name) => labels[page].test(name)).slice(0, 12) } };
      }
      return { verified: false, message: `Cursor Mode did not observe the requested ${page} Settings page after visible Windows Search; no Settings URI or background launch fallback was used.` };
    }
    try { await shell.openExternal(`ms-settings:${uri}`); }
    catch { return { verified: false, message: `Windows did not open the ${page} Settings page.` }; }
    if (!this.automation) return { verified: false, partial: true, message: `Windows was asked to open ${page} Settings, but the Settings window could not be verified.` };
    for (let attempt = 0; attempt < 16; attempt += 1) {
      if (signal.aborted) throw new Error('Cancelled.');
      await delay(250, signal);
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const window = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((item) => /^(?:SystemSettings|System Settings)$/i.test(item.process) || /settings/i.test(item.title) && /^(?:SystemSettings|ApplicationFrameHost|explorer)$/i.test(item.process));
      if (window) {
        const controls = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'controls', handle: window.handle, maxElements: 200 }, signal);
        const names = (Array.isArray(controls.Data) ? controls.Data : []).filter(isRecord).map((item) => String(item.name ?? item.Name ?? '')).filter(Boolean);
        if (labels[page].test(window.title) || names.some((name) => labels[page].test(name))) return { verified: true, message: `Windows Settings opened and accessible page text verified for ${page}.`, data: { page, target: { handle: window.handle, bounds: window.bounds, process: window.process, title: window.title }, observedLabels: names.filter((name) => labels[page].test(name)).slice(0, 12) } };
      }
    }
    return { verified: false, partial: true, message: `The ${page} Settings page was requested, but its application window was not verified.` };
  }
  private async discoverFiles(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const query = typeof input.query === 'string' ? input.query.trim().toLocaleLowerCase() : '';
    const normalizedQuery = normalizeSearchText(query);
    const extension = typeof input.extension === 'string' ? input.extension.toLocaleLowerCase() : '';
    const extensions = Array.isArray(input.extensions) ? input.extensions.filter((item): item is string => typeof item === 'string').map((item) => item.toLocaleLowerCase()) : extension ? [extension] : [];
    if (!settings.fileAccessEnabled) return { verified: false, message: 'File access is disabled in Privacy Dashboard.' };
    if (!settings.allowedDirectories.length) return { verified: false, message: 'Approve a folder in Privacy Dashboard before searching local files.' };
    const results: string[] = [];
    for (const root of settings.allowedDirectories) {
      if (signal.aborted) throw new Error('Task cancelled.');
      const allowed = this.policy.evaluate(root, settings.allowedDirectories, 'search');
      if (!allowed.allowed || !allowed.canonicalPath) continue;
      results.push(allowed.canonicalPath);
      try { await scanItems(allowed.canonicalPath, signal, results, 0); } catch { /* Ignore unreadable approved subfolders and continue within approved roots. */ }
    }
    let matches = [...new Set(results)].filter((file) => (!normalizedQuery || normalizeSearchText(basename(file)).includes(normalizedQuery)) && (!extensions.length || extensions.includes(extname(file).toLocaleLowerCase())));
    const dated = await Promise.all(matches.map(async (file) => { try { return { file, modified: (await stat(file)).mtimeMs }; } catch { return { file, modified: 0 }; } }));
    dated.sort((a, b) => b.modified - a.modified || a.file.localeCompare(b.file));
    matches = dated.slice(0, 100).map((item) => item.file);
    if (input.latest === true) matches = matches.slice(0, 1);
    if (!matches.length) return { verified: input.select !== true, message: 'No matching items were found in approved folders.', data: { results: [] } };
    const choices = matches.map((file) => ({ id: file, label: basename(file), description: file, target: { path: file, ...(input.select === true ? {} : { completeOnSelect: true }) } }));
    const message = input.latest === true ? `Found the latest matching item: ${basename(matches[0])}.` : `Found ${matches.length} matching item(s) in approved folders.`;
    return { verified: true, message, data: { results: matches }, choices };
  }
  private async search(root: string, query: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(root, settings.allowedDirectories, 'search'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; const results: string[] = []; await scan(allowed.canonicalPath, query.toLowerCase(), signal, results, 0); return { verified: true, message: `Found ${results.length} local result(s).`, data: { results } }; }
  private async read(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (!['.txt', '.md', '.json', '.csv', '.log'].includes(extname(allowed.canonicalPath).toLowerCase())) return { verified: false, message: 'Only approved text formats may be read.' }; if (signal.aborted) throw new Error('Cancelled.'); const info = await stat(allowed.canonicalPath); if (info.size > 1_000_000) return { verified: false, message: 'File exceeds the 1 MB read limit.' }; return { verified: true, message: `Read ${basename(allowed.canonicalPath)} locally.`, data: { content: await readFile(allowed.canonicalPath, 'utf8') } }; }
  private async download(urlValue: string, pathValue: string, expectedHash: string | undefined, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    let source: URL;
    try { source = new URL(urlValue); } catch { return { verified: false, message: 'Provide a valid HTTPS download URL.' }; }
    if (source.protocol !== 'https:') return { verified: false, message: 'Only HTTPS downloads are supported.' };
    const destination = this.policy.evaluate(pathValue, settings.allowedDirectories, 'create');
    if (!destination.allowed || !destination.canonicalPath) return { verified: false, message: destination.reason };
    if (existsSync(destination.canonicalPath)) return { verified: false, message: 'The download destination already exists. Choose a new filename to prevent overwriting.' };
    const temporary = `${destination.canonicalPath}.${randomUUID()}.part`;
    let bytes = 0;
    const hasher = createHash('sha256');
    const limit = new Transform({ transform(chunk: Buffer, _encoding, callback) { bytes += chunk.length; if (bytes > 250 * 1024 * 1024) callback(new Error('Download exceeds the 250 MB safety limit.')); else { hasher.update(chunk); callback(null, chunk); } } });
    try {
      const response = await fetch(source, { signal, redirect: 'follow', headers: { 'user-agent': 'YLW-Desktop-Assistant/1.0' } });
      if (!response.ok || !response.body) return { verified: false, message: `Download server returned HTTP ${response.status}.` };
      if (new URL(response.url).protocol !== 'https:') return { verified: false, message: 'The download redirected away from HTTPS.' };
      const advertised = Number(response.headers.get('content-length'));
      if (Number.isFinite(advertised) && advertised > 250 * 1024 * 1024) return { verified: false, message: 'Download exceeds the 250 MB safety limit.' };
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), limit, createWriteStream(temporary, { flags: 'wx' }), { signal });
      const hash = hasher.digest('hex');
      if (expectedHash && hash.toLowerCase() !== expectedHash.toLowerCase()) return { verified: false, message: `Downloaded SHA-256 did not match the supplied checksum; the partial download was discarded.`, data: { expectedSha256: expectedHash, actualSha256: hash } };
      if (signal.aborted) throw new Error('Cancelled.');
      await copyFile(temporary, destination.canonicalPath, constants.COPYFILE_EXCL);
      const info = await stat(destination.canonicalPath);
      if (!info.isFile() || info.size !== bytes) { await rm(destination.canonicalPath, { force: true }); return { verified: false, message: 'Downloaded file size verification failed; the invalid destination was removed.' }; }
      return { verified: true, message: `Downloaded ${basename(destination.canonicalPath)} from ${source.hostname}; verified ${bytes} bytes and SHA-256 ${hash}.`, data: { path: destination.canonicalPath, source: source.toString(), finalUrl: response.url, size: bytes, sha256: hash, expectedSha256: expectedHash ?? null } };
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }
  private async createDocument(value: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const format = value.format;
    const extension = format === 'docx' ? '.docx' : format === 'xlsx' ? '.xlsx' : format === 'pptx' ? '.pptx' : format === 'pdf' ? '.pdf' : '';
    if (!extension || typeof value.title !== 'string' || typeof value.path !== 'string') return { verified: false, message: 'A supported document type, title, and destination are required.' };
    if (extname(value.path).toLowerCase() !== extension) return { verified: false, message: `The destination must end with ${extension}.` };
    const destination = this.policy.evaluate(value.path, settings.allowedDirectories, 'create');
    if (!destination.allowed || !destination.canonicalPath) return { verified: false, message: destination.reason };
    if (existsSync(destination.canonicalPath)) return { verified: false, message: 'The document destination already exists. Choose a new filename to prevent overwriting.' };
    if (signal.aborted) throw new Error('Cancelled.');
    const temporary = `${destination.canonicalPath}.${randomUUID()}.tmp`;
    try {
      const data = await createDocument(value as unknown as DocumentInput);
      if (signal.aborted) throw new Error('Cancelled.');
      await writeFile(temporary, data, { flag: 'wx' });
      const verified = verifyDocument(data, value as unknown as DocumentInput);
      if (!verified) return { verified: false, message: `Generated ${extension} failed its format and content integrity check.` };
      await copyFile(temporary, destination.canonicalPath, constants.COPYFILE_EXCL);
      const result = await stat(destination.canonicalPath);
      if (!result.isFile() || result.size !== data.length) { await rm(destination.canonicalPath, { force: true }); return { verified: false, message: 'Saved document size verification failed; the invalid destination was removed.' }; }
      const sha256 = createHash('sha256').update(data).digest('hex');
      return { verified: true, message: `Created and verified ${basename(destination.canonicalPath)} (${format}, ${result.size} bytes, SHA-256 ${sha256}).`, data: { path: destination.canonicalPath, format, title: value.title, size: result.size, sha256 } };
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }
  private async extractZip(sourcePath: string, destinationPath: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (!settings.fileAccessEnabled) return { verified: false, message: 'File access is disabled in Privacy Dashboard.' };
    const source = this.policy.evaluate(sourcePath, settings.allowedDirectories, 'read');
    const destination = this.policy.evaluate(destinationPath, settings.allowedDirectories, 'create');
    if (!source.allowed || !source.canonicalPath) return { verified: false, message: source.reason };
    if (!destination.allowed || !destination.canonicalPath) return { verified: false, message: destination.reason };
    if (existsSync(destination.canonicalPath)) return { verified: false, message: 'ZIP extraction requires a new destination folder and will not overwrite existing files.' };
    const archiveStat = await stat(source.canonicalPath);
    if (!archiveStat.isFile() || archiveStat.size > 64 * 1024 * 1024) return { verified: false, message: 'ZIP files must be regular files no larger than 64 MiB.' };
    if (signal.aborted) throw new Error('Task cancelled.');

    const input = await readFile(source.canonicalPath);
    const entries = new Map<string, { name: string; directory: boolean; size: number }>();
    const seen = new Set<string>();
    const seenFiles = new Set<string>();
    const parentsWithChildren = new Set<string>();
    let declaredBytes = 0;
    let count = 0;
    let archiveContents: Record<string, Uint8Array>;
    try {
      archiveContents = unzipSync(input, { filter: (item) => {
        count += 1;
        if (count > 10_000) throw new Error('The ZIP contains more than 10,000 entries.');
        if (item.compression !== 0 && item.compression !== 8) throw new Error('The ZIP contains an unsupported compression format.');
        if (!Number.isSafeInteger(item.originalSize) || item.originalSize < 0 || item.originalSize > 32 * 1024 * 1024) throw new Error('A ZIP entry exceeds the 32 MiB per-file limit.');
        if (!Number.isSafeInteger(item.size) || item.size < 0 || item.originalSize > 0 && (item.size === 0 || item.originalSize / item.size > 200)) throw new Error('A ZIP entry exceeds the safe expansion-ratio limit.');
        declaredBytes += item.originalSize;
        if (declaredBytes > 128 * 1024 * 1024) throw new Error('The ZIP exceeds the 128 MiB total extracted-size limit.');
        const mode = (item.attrs >>> 16) & 0xf000;
        if (mode !== 0 && mode !== 0x8000 && mode !== 0x4000) throw new Error('The ZIP contains a link or special filesystem entry.');
        const safe = safeArchiveRelativePath(item.name);
        if (!safe) throw new Error('The ZIP contains an unsafe or unsupported path. No files were extracted.');
        const key = safe.name.toLowerCase();
        if (seen.has(key)) throw new Error('The ZIP contains duplicate paths that collide on Windows. No files were extracted.');
        const segments = key.split('/');
        for (let index = 1; index < segments.length; index += 1) {
          if (seenFiles.has(segments.slice(0, index).join('/'))) throw new Error('The ZIP contains a file used as a folder path. No files were extracted.');
        }
        if (!safe.directory && parentsWithChildren.has(key)) throw new Error('The ZIP contains a folder path used as a file. No files were extracted.');
        seen.add(key);
        if (!safe.directory) seenFiles.add(key);
        for (let index = 1; index < segments.length; index += 1) parentsWithChildren.add(segments.slice(0, index).join('/'));
        entries.set(item.name, { name: safe.name, directory: safe.directory, size: item.originalSize });
        return true;
      } });
    } catch (error) {
      return { verified: false, message: error instanceof Error ? `ZIP validation failed: ${error.message}` : 'ZIP validation failed. No files were extracted.' };
    }
    if (signal.aborted) throw new Error('Task cancelled.');
    if (!count || Object.keys(archiveContents).length !== count) return { verified: false, message: 'The ZIP archive did not contain a complete, readable entry set.' };

    await mkdir(destination.canonicalPath, { recursive: false });
    let writtenFiles = 0;
    let writtenBytes = 0;
    try {
      for (const [archiveName, bytes] of Object.entries(archiveContents)) {
        if (signal.aborted) throw new Error('Task cancelled.');
        const info = entries.get(archiveName);
        if (!info) throw new Error('The ZIP entry list changed while extracting.');
        const outputPath = resolve(destination.canonicalPath, ...info.name.split('/'));
        const withinRoot = relative(destination.canonicalPath, outputPath);
        if (!withinRoot || withinRoot === '..' || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) throw new Error('The extracted path escaped the destination folder.');
        if (info.directory) {
          await mkdir(outputPath, { recursive: true });
          continue;
        }
        if (bytes.byteLength !== info.size) throw new Error(`The extracted size did not match for ${info.name}.`);
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(outputPath, bytes, { flag: 'wx' });
        const observed = await readFile(outputPath);
        const expectedHash = createHash('sha256').update(bytes).digest('hex');
        const observedHash = createHash('sha256').update(observed).digest('hex');
        if (observed.byteLength !== info.size || observedHash !== expectedHash) throw new Error(`The extracted file did not verify: ${info.name}.`);
        writtenFiles += 1;
        writtenBytes += observed.byteLength;
      }
    } catch (error) {
      return { verified: false, partial: true, message: `ZIP extraction stopped after ${writtenFiles} verified file(s); partial files may remain in the new destination folder. ${error instanceof Error ? error.message : 'Extraction failed.'}`, data: { destination: destination.canonicalPath, writtenFiles, writtenBytes, declaredEntries: count } };
    }
    return { verified: true, message: `Extracted ${writtenFiles} file(s) into a new approved folder and verified each file by size and SHA-256.`, data: { destination: destination.canonicalPath, files: writtenFiles, bytes: writtenBytes, entries: count, sha256Verified: true, archiveFormat: 'zip' } };
  }

  private async convertDocumentToPdf(sourcePath: string, destinationPath: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const source = this.policy.evaluate(sourcePath, settings.allowedDirectories, 'read');
    if (!source.allowed || !source.canonicalPath) return { verified: false, message: source.reason };
    const sourceInfo = await stat(source.canonicalPath);
    if (!sourceInfo.isFile() || sourceInfo.size > 50 * 1024 * 1024) return { verified: false, message: 'The selected Word file is unavailable or larger than the 50 MB conversion limit.' };
    let xmlContent: string;
    try { xmlContent = Buffer.from(unzipSync(await readFile(source.canonicalPath))['word/document.xml'] ?? []).toString('utf8'); }
    catch { return { verified: false, message: 'The source is not a readable DOCX package.' }; }
    if (!xmlContent) return { verified: false, message: 'The Word document has no readable body.' };
    const paragraphs = [...xmlContent.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)].map((match) => [...match[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((part) => decodeXml(part[1])).join('')).filter(Boolean);
    if (!paragraphs.length) return { verified: false, message: 'No readable text was found in the Word document.' };
    if (signal.aborted) throw new Error('Cancelled.');
    const title = paragraphs[0].slice(0, 180) || basename(source.canonicalPath, '.docx');
    const converted = await this.createDocument({ format: 'pdf', path: destinationPath, title, content: paragraphs.join('\n\n') }, settings, signal);
    if (!converted.verified) return converted;
    const pdf = await readFile(String(converted.data?.path));
    if (pdf.subarray(0, 5).toString() !== '%PDF-' || !pdf.subarray(-1024).toString().includes('%%EOF')) return { verified: false, partial: true, message: 'PDF conversion output failed its structural check.' };
    return { ...converted, message: `Converted ${basename(source.canonicalPath)} to ${basename(destinationPath)} from ${paragraphs.length} extracted source paragraphs and verified the PDF structure.`, data: { ...converted.data, source: source.canonicalPath, sourceSize: sourceInfo.size, paragraphs: paragraphs.length } };
  }
  private async folder(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'create'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; await mkdir(allowed.canonicalPath); return { verified: existsSync(allowed.canonicalPath), message: `Created ${basename(allowed.canonicalPath)}.` }; }
  private async createEmpty(value: string, settings: AppSettings): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'create'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; const handle = await open(allowed.canonicalPath, 'wx'); await handle.close(); return { verified: existsSync(allowed.canonicalPath), message: `Created ${basename(allowed.canonicalPath)} without overwriting another file.` }; }
  private async openFile(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'read');
    if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason };
    if (!existsSync(allowed.canonicalPath)) return { verified: false, message: 'The requested file or folder was not found.' };
    const before = this.automation ? await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal) : undefined;
    const base = basename(allowed.canonicalPath).toLocaleLowerCase();
    const visibleBefore = (Array.isArray(before?.Data) ? before.Data : []).filter(isWindowRecord).some((window) => window.title.toLocaleLowerCase().includes(base));
    const error = await shell.openPath(allowed.canonicalPath);
    if (error) return { verified: false, message: error };
    if (visibleBefore) return { verified: false, partial: true, message: `A window already shows a file named ${basename(allowed.canonicalPath)}, so its accessible title alone cannot verify that the requested path was opened.` };
    if (!this.automation) return { verified: false, partial: true, message: 'The approved item was handed to Windows; the target application opening it was not verified.' };
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (signal.aborted) throw new Error('Task cancelled.');
      await delay(250, signal);
      const current = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const opened = (Array.isArray(current.Data) ? current.Data : []).filter(isWindowRecord).find((window) => window.title.toLocaleLowerCase().includes(base));
      if (opened) return { verified: true, message: `${basename(allowed.canonicalPath)} opened and its window was verified.`, data: { target: { handle: opened.handle, bounds: opened.bounds } } };
    }
    return { verified: false, partial: true, message: 'The approved item was handed to Windows, but its application window was not verified.' };
  }
  private async deleteFile(value: string, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> { const allowed = this.policy.evaluate(value, settings.allowedDirectories, 'delete'); if (!allowed.allowed || !allowed.canonicalPath) return { verified: false, message: allowed.reason }; if (signal.aborted) throw new Error('Cancelled.'); await shell.trashItem(allowed.canonicalPath); return { verified: !existsSync(allowed.canonicalPath), message: `Moved ${basename(allowed.canonicalPath)} to the recycle bin.` }; }
  private async transfer(source: string, destination: string, settings: AppSettings, move: boolean): Promise<SkillResult> {
    const from = this.policy.evaluate(source, settings.allowedDirectories, 'read');
    const to = this.policy.evaluate(destination, settings.allowedDirectories, 'copy');
    if (!from.allowed || !from.canonicalPath) return { verified: false, message: from.reason };
    if (!to.allowed || !to.canonicalPath) return { verified: false, message: to.reason };
    if (existsSync(to.canonicalPath)) return { verified: false, message: 'Destination exists; overwrite is blocked.' };
    const sourceInfo = await stat(from.canonicalPath);
    if (!sourceInfo.isFile()) return { verified: false, message: 'Only regular files can be copied, moved, or renamed.' };
    const sourceHash = await hashFile(from.canonicalPath);
    if (move) await rename(from.canonicalPath, to.canonicalPath);
    else await copyFile(from.canonicalPath, to.canonicalPath, constants.COPYFILE_EXCL);
    let destinationInfo;
    try { destinationInfo = await stat(to.canonicalPath); }
    catch { return { verified: false, partial: true, message: `${move ? 'Moved' : 'Copied'} the item, but the destination could not be verified.` }; }
    const sourcePresent = existsSync(from.canonicalPath);
    const destinationHash = destinationInfo.isFile() ? await hashFile(to.canonicalPath) : '';
    const verified = destinationInfo.isFile() && destinationInfo.size === sourceInfo.size && destinationHash === sourceHash && (move ? !sourcePresent : sourcePresent);
    return { verified, partial: !verified, message: verified ? `${move ? 'Moved' : 'Copied'} ${basename(from.canonicalPath)} and verified destination size and SHA-256${move ? ' plus source removal' : ''}.` : `${move ? 'Move' : 'Copy'} destination verification failed; source and destination state were preserved for review.`, data: { source: from.canonicalPath, destination: to.canonicalPath, sourceSize: sourceInfo.size, destinationSize: destinationInfo.size, sourceSha256: sourceHash, destinationSha256: destinationHash, sourcePresentAfter: sourcePresent } };
  }
}
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function hashFile(value: string): Promise<string> { return new Promise((resolve, reject) => { const hash = createHash('sha256'); const stream = createReadStream(value); stream.on('data', (chunk) => hash.update(chunk)); stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex'))); }); }
function normalizeSearchText(value: string): string { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
type AccessibleControl = { Name: string; AutomationId: string; ControlType: string; Bounds?: Record<string, unknown>; Visible?: boolean; Enabled?: boolean; Scrollable?: boolean; Invokable?: boolean };
function isAccessibleControl(value: unknown): value is AccessibleControl {
  return isRecord(value) && typeof value.Name === 'string' && typeof value.AutomationId === 'string' && typeof value.ControlType === 'string' && (value.Bounds === undefined || isRecord(value.Bounds)) && (value.Visible === undefined || typeof value.Visible === 'boolean') && (value.Enabled === undefined || typeof value.Enabled === 'boolean') && (value.Scrollable === undefined || typeof value.Scrollable === 'boolean') && (value.Invokable === undefined || typeof value.Invokable === 'boolean');
}
function accessibleChannelName(label: string): string { return label.split(/\s+@|•/)[0].replace(/\s+Verified$/i, '').trim(); }
async function installedStartMenuShortcuts(): Promise<Array<{ label: string; shortcut: string }>> {
  const roots = [
    process.env.ProgramData ? join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    process.env.APPDATA ? join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
  ].filter(Boolean);
  const results: Array<{ label: string; shortcut: string }> = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 4 || results.length >= 2_000) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const shortcut = join(directory, entry.name);
      if (entry.isDirectory()) { await visit(shortcut, depth + 1); continue; }
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.lnk') continue;
      const label = entry.name.slice(0, -4).trim();
      if (!label || /^(?:uninstall|readme|help|documentation)$/i.test(label)) continue;
      results.push({ label, shortcut });
    }
  };
  for (const root of roots) await visit(root, 0);
  return results;
}
async function installedWindowsApps(): Promise<Array<{ label: string; shortcut: string; appId: string }>> {
  if (process.platform !== 'win32') return [];
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'], { windowsHide: true, timeout: 8_000, maxBuffer: 2_000_000 }, (error, stdout) => {
      if (error) return resolve([]);
      try {
        const parsed = JSON.parse(stdout.replace(/^\uFEFF/, '').trim()) as unknown;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        resolve(items.filter((item): item is { Name: string; AppID: string } => isRecord(item) && typeof item.Name === 'string' && item.Name.trim().length > 0 && typeof item.AppID === 'string' && /^[A-Za-z0-9_.! -]{1,240}$/.test(item.AppID)).map((item) => ({ label: item.Name.trim().slice(0, 160), shortcut: item.AppID, appId: item.AppID })));
      } catch { resolve([]); }
    });
  });
}
function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('Task cancelled.'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    const cancel = () => { clearTimeout(timer); reject(new Error('Task cancelled.')); };
    signal.addEventListener('abort', cancel, { once: true });
  });
}
function startProcess(executable: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = execFile(executable, args, { windowsHide: true });
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });
}
function safeArchiveRelativePath(value: string): { name: string; directory: boolean } | undefined {
  if (!value || value.length > 240 || /[\u0000-\u001f]/.test(value)) return undefined;
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.startsWith('//')) return undefined;
  const directory = normalized.endsWith('/');
  const segments = normalized.split('/');
  if (directory) segments.pop();
  if (!segments.length || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.length > 120 || /[<>:"|?*]/.test(segment) || /[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment))) return undefined;
  return { name: segments.join('/'), directory };
}
function isWindowRecord(value: unknown): value is { handle: number; process: string; title: string; processId?: number; foreground?: boolean; bounds: { X: number; Y: number; Width: number; Height: number } } {
  if (!isRecord(value) || !isRecord(value.bounds)) return false;
  const bounds = value.bounds;
  return typeof value.handle === 'number' && Number.isSafeInteger(value.handle) && value.handle > 0 && typeof value.process === 'string' && typeof value.title === 'string' && (value.processId === undefined || typeof value.processId === 'number' && Number.isSafeInteger(value.processId)) && ['X', 'Y', 'Width', 'Height'].every((key) => typeof bounds[key] === 'number' && Number.isFinite(bounds[key]));
}
function sameVisibleAddress(value: string, destination: URL): boolean {
  try {
    const visible = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    const visibleHost = visible.hostname.toLowerCase();
    const expectedHost = destination.hostname.toLowerCase();
    const sameHost = visibleHost === expectedHost || [visibleHost, expectedHost].every((host) => host === 'youtube.com' || host === 'www.youtube.com');
    return sameHost && visible.pathname.replace(/\/$/, '') === destination.pathname.replace(/\/$/, '') && visible.search === destination.search;
  } catch { return false; }
}
async function scan(root: string, needle: string, signal: AbortSignal, results: string[], depth: number): Promise<void> { if (depth > 5 || results.length >= 100 || signal.aborted) return; for (const entry of await readdir(root, { withFileTypes: true })) { if (signal.aborted) throw new Error('Cancelled.'); const next = join(root, entry.name); if (entry.isSymbolicLink()) continue; if (entry.isDirectory()) await scan(next, needle, signal, results, depth + 1); else if (!needle || entry.name.toLowerCase().includes(needle)) results.push(next); if (results.length >= 100) break; } }
async function scanItems(root: string, signal: AbortSignal, results: string[], depth: number): Promise<void> { if (depth > 5 || results.length >= 500 || signal.aborted) return; for (const entry of await readdir(root, { withFileTypes: true })) { if (signal.aborted) throw new Error('Cancelled.'); const next = join(root, entry.name); if (entry.isSymbolicLink()) continue; if (entry.isDirectory()) { results.push(next); await scanItems(next, signal, results, depth + 1); } else if (entry.isFile()) results.push(next); if (results.length >= 500) break; } }
function verifyDocument(data: Buffer, input: DocumentInput): boolean {
  try {
    if (input.format === 'pdf') return data.subarray(0, 5).toString() === '%PDF-' && data.subarray(-1024).toString().includes('%%EOF') && data.includes(Buffer.from(escapePdfLiteral(input.title)));
    const parts = unzipSync(data);
    if (input.format === 'docx') { const body = Buffer.from(parts['word/document.xml'] ?? []).toString('utf8'); return body.length > 100 && body.includes(escapeXml(input.title)) && (input.content ?? '').split(/\s+/).filter((part) => part.length > 3).every((part) => body.includes(escapeXml(part))); }
    if (input.format === 'xlsx') { const workbook = Buffer.from(parts['xl/workbook.xml'] ?? []).toString('utf8'); const sheet = Buffer.from(parts['xl/worksheets/sheet1.xml'] ?? []).toString('utf8'); return Boolean(workbook && sheet && workbook.includes(escapeXml(input.title)) && (input.rows ?? []).flat().filter((cell): cell is string => typeof cell === 'string' && cell.length > 2).every((cell) => sheet.includes(escapeXml(cell))) && (input.formulas ?? []).every((item) => sheet.includes(`<f>${escapeXml(item.formula.replace(/^=/, ''))}</f>`))); }
    if (input.format === 'pptx') { const slides = Object.keys(parts).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)); return slides.length > 0 && slides.every((name) => parts[name].byteLength > 100) && Buffer.from(parts['docProps/core.xml'] ?? []).toString('utf8').includes(escapeXml(input.title)) && (input.slides ?? []).every((item) => slides.some((name) => { const xml = Buffer.from(parts[name]).toString('utf8'); return xml.includes(escapeXml(item.title)) && (!item.body || xml.includes(escapeXml(item.body))); })); }
    return false;
  } catch { return false; }
}
function escapeXml(value: string): string { return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
function escapePdfLiteral(value: string): string { return value.replace(/([\\()])/g, '\\$1'); }
function decodeXml(value: string): string { return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); }
function isExplicitEditorClick(goal: string): boolean {
  return /\b(?:click|tap|focus|place|put)\b/i.test(goal)
    && /\b(?:editing\s+area|text\s+editor|editor|text\s+field|text\s*box|caret)\b/i.test(goal);
}
