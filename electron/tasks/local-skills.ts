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
import type { MediaSessionService, MediaAction } from '../media/media-session';

const APPS: Record<string, { exe: string; paths?: string[] }> = {
  calculator: { exe: 'calc.exe' }, notepad: { exe: 'notepad.exe' }, explorer: { exe: 'explorer.exe' }, 'file explorer': { exe: 'explorer.exe' }, edge: { exe: 'msedge.exe' },
  chrome: { exe: 'chrome.exe', paths: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'] },
  vscode: { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] }, 'vs code': { exe: 'Code.exe', paths: ['C:\\Program Files\\Microsoft VS Code\\Code.exe'] },
};

export class LocalSkills {
  constructor(private readonly policy: RestrictedFilesystemPolicy, private readonly automation?: UiAutomationService, private readonly reminders?: ReminderStore, private readonly media?: MediaSessionService) {}
  async execute(id: string, input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    if (signal.aborted) throw new Error('Cancelled.');
    if (id === 'application.open') return this.open(String(input.application), signal);
    if (id === 'application.discover') return this.discover();
    if (id === 'application.list-windows') return this.listWindows(signal);
    if (id === 'application.switch' || id === 'application.close') return this.windowAction(String(input.application), id === 'application.close', signal);
    if (id === 'browser.open-public') return this.url(String(input.url), input.browser, input.profileId, signal);
    if (id === 'browser.discover-profiles') return this.browserProfiles(signal);
    if (id === 'browser.navigate') return this.navigateBrowser(input, signal);
    if (id === 'browser.youtube-search') return this.youtubeSearch(input, signal);
    if (id === 'browser.youtube-play-video') return this.youtubePlayVideo(input, settings, signal);
    if (id === 'browser.youtube-latest') return this.youtubeLatest(input, settings, signal);
    if (id === 'browser.list-tabs' || id === 'browser.new-tab' || id === 'browser.select-tab' || id === 'browser.close-tab') return this.browserTabAction(id, input, signal);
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
  private async browserTabAction(id: string, input: Record<string, unknown>, signal: AbortSignal): Promise<SkillResult> {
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
      const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'invoke', handle, target: { namePrefix: 'New Tab', controlType: 'button' } }, signal);
      if (!result.Ok) return { verified: false, message: result.Message };
      const after = await this.listBrowserTabs(handle, signal);
      const priorCount = Array.isArray(before.data?.tabs) ? before.data.tabs.length : 0;
      const currentCount = Array.isArray(after.data?.tabs) ? after.data.tabs.length : 0;
      return { verified: after.verified && currentCount > priorCount, message: after.verified && currentCount > priorCount ? 'New browser tab opened and verified.' : 'New tab was invoked, but an additional tab was not observed.' };
    }
    const titlePrefix = typeof input.titlePrefix === 'string' ? input.titlePrefix.trim() : '';
    if (!titlePrefix || titlePrefix.length > 100) return { verified: false, message: 'Provide a tab title prefix of 1 to 100 characters.' };
    const operation = id === 'browser.select-tab' ? 'select-tab' : 'close-tab';
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation, handle, target: { namePrefix: titlePrefix, controlType: 'tabitem' } }, signal);
    return { verified: result.Ok, message: result.Message };
  }
  private async navigateBrowser(input: Record<string, unknown>, signal: AbortSignal): Promise<SkillResult> {
    if (!this.automation) return { verified: false, message: 'Native browser accessibility is unavailable.' };
    if (input.browser !== 'chrome' && input.browser !== 'edge') return { verified: false, message: 'Choose Chrome or Edge.' };
    let destination: URL;
    try { destination = new URL(String(input.url)); } catch { return { verified: false, message: 'Invalid website URL.' }; }
    if (!['http:', 'https:'].includes(destination.protocol)) return { verified: false, message: 'Only public HTTP(S) URLs are supported.' };
    const selected = await this.browserWindow(input.browser, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    const handle = selected.handle;
    const target = { namePrefix: 'Address and search bar', controlType: 'edit' as const };
    const entered = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'set-value', handle, target, text: destination.toString() }, signal);
    if (!entered.Ok) return { verified: false, message: entered.Message };
    const submitted = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'press-enter', handle, target }, signal);
    if (!submitted.Ok) return { verified: false, message: submitted.Message };
    for (let attempt = 0; attempt < 16; attempt += 1) {
      if (signal.aborted) throw new Error('Task cancelled.');
      await new Promise((resolve) => setTimeout(resolve, 200));
      const windows = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
      const current = Array.isArray(windows.Data) ? windows.Data.filter(isWindowRecord).find((window) => window.handle === handle) : undefined;
      if (!current || current.title === selected.title) continue;
      const address = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'read-value', handle, target }, signal);
      if (address.Ok && isRecord(address.Data) && typeof address.Data.value === 'string' && sameVisibleAddress(address.Data.value, destination)) {
        const expectedTitle = typeof input.expectedTitle === 'string' ? input.expectedTitle.trim() : '';
        if (expectedTitle && current.title.toLowerCase().includes(expectedTitle.toLowerCase()))
          return { verified: true, message: `Browser navigation to ${destination.hostname} verified by the address bar and expected page title.` };
        return { verified: false, partial: true, message: `The browser address changed to ${destination.hostname}, but the expected page title was not verified.` };
      }
    }
    return { verified: false, partial: true, message: 'Navigation was requested, but the browser address and changed page title could not both be verified.' };
  }
  private async youtubeSearch(input: Record<string, unknown>, signal: AbortSignal): Promise<SkillResult> {
    const query = String(input.query ?? '').trim();
    if (!query || query.length > 120) return { verified: false, message: 'Provide a short public YouTube search query.' };
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const navigated = await this.navigateBrowser({ browser: input.browser, handle: input.handle, url, expectedTitle: 'YouTube' }, signal);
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
    const search = await this.youtubeSearch({ browser: input.browser, handle: input.handle, query: titlePrefix }, signal);
    if (!search.verified) return search;
    const selected = await this.browserWindow(input.browser as BrowserId, input.handle, signal);
    if (!selected.handle) return { verified: false, message: selected.error ?? 'Browser window unavailable.' };
    let matches: AccessibleControl[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const controls = await this.browserControls(selected.handle, signal);
      matches = (controls ?? []).filter((item) => item.ControlType === 'ControlType.Hyperlink' && item.AutomationId === 'video-title' && item.Name.toLowerCase().startsWith(titlePrefix.toLowerCase()));
      if (matches.length) break;
      await delay(400, signal);
    }
    if (matches.length !== 1) return { verified: false, partial: true, message: matches.length ? 'Multiple video titles match. Please give a longer title.' : 'No visible video title matched. Please refine the request.' };
    return this.playAccessibleVideo(input.browser as BrowserId, selected.handle, matches[0].Name, settings, signal);
  }
  private async youtubeLatest(input: Record<string, unknown>, settings: AppSettings, signal: AbortSignal): Promise<SkillResult> {
    const channelName = String(input.channel ?? '').trim();
    const search = await this.youtubeSearch({ browser: input.browser, handle: input.handle, query: channelName }, signal);
    if (!search.verified) return search;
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
    const scrolled = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'scroll-into-view', handle, target }, signal);
    if (!scrolled.Ok) return { verified: false, message: scrolled.Message };
    const opened = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'invoke', handle, target }, signal);
    if (!opened.Ok) return { verified: false, message: opened.Message };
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
  private async browserWindow(browser: BrowserId, requestedHandle: unknown, signal: AbortSignal): Promise<{ handle?: number; title?: string; error?: string }> {
    const result = await this.nativeRequest({ id: `uia-${randomUUID()}`, operation: 'windows', maxElements: 200 }, signal);
    if (!result.Ok || !Array.isArray(result.Data)) return { error: result.Message };
    const expected = browser === 'chrome' ? 'chrome' : 'msedge';
    const matches = result.Data.filter(isWindowRecord).filter((window) => window.process.toLowerCase() === expected && (requestedHandle === undefined || window.handle === requestedHandle));
    if (!matches.length) return { error: `No visible ${browser} window was found.` };
    if (matches.length !== 1) return { error: `${browser} has ${matches.length} visible windows. Select one before continuing.` };
    return { handle: matches[0].handle, title: matches[0].title };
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
type AccessibleControl = { Name: string; AutomationId: string; ControlType: string };
function isAccessibleControl(value: unknown): value is AccessibleControl {
  return isRecord(value) && typeof value.Name === 'string' && typeof value.AutomationId === 'string' && typeof value.ControlType === 'string';
}
function accessibleChannelName(label: string): string { return label.split(/\s+@|•/)[0].replace(/\s+Verified$/i, '').trim(); }
function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('Task cancelled.'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    const cancel = () => { clearTimeout(timer); reject(new Error('Task cancelled.')); };
    signal.addEventListener('abort', cancel, { once: true });
  });
}
function isWindowRecord(value: unknown): value is { handle: number; process: string; title: string; bounds: { X: number; Y: number; Width: number; Height: number } } {
  if (!isRecord(value) || !isRecord(value.bounds)) return false;
  const bounds = value.bounds;
  return typeof value.handle === 'number' && Number.isSafeInteger(value.handle) && value.handle > 0 && typeof value.process === 'string' && typeof value.title === 'string' && ['X', 'Y', 'Width', 'Height'].every((key) => typeof bounds[key] === 'number' && Number.isFinite(bounds[key]));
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
