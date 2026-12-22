import type { UiAutomationService, UiAutomationResponse } from '../native/uia-service';
import type { ScreenTextRegion } from '../tasks/screen-perception';

type RecordValue = Record<string, unknown>;
type EmbodiedAction = (actionId: string, input: RecordValue, action: () => Promise<boolean>, signal: AbortSignal, mayMovePointer?: boolean) => Promise<boolean>;
type LaunchResult = { ok: boolean; message: string };

/** Contacts a live Windows launcher, then hands launch and verification to the registered app handler. */
export class EmbodiedApplicationLauncher {
  private sequence = 0;

  constructor(
    private readonly automation: UiAutomationService,
    private readonly interact: EmbodiedAction,
    private readonly locateText?: (handle: number, text: string, signal: AbortSignal) => Promise<ScreenTextRegion | undefined>,
  ) {}

  async launch(application: string, taskId: string, signal: AbortSignal, executionMode: 'cursor' | 'automation' = 'automation'): Promise<LaunchResult> {
    const requested = application.trim();
    if (!requested) return { ok: false, message: 'An application name is required.' };
    const launcher = await this.findTaskbarLauncher(signal);
    if (!launcher) return { ok: false, message: 'Windows did not expose an enabled Start or Search control through UI Automation.' };
    const launcherActivation = await this.invoke(taskId, 'launcher', launcher, signal, executionMode);
    if (!launcherActivation.ok) return { ok: false, message: `The approved Windows launcher control could not be activated after Observer reached it.${launcherActivation.message ? ` Physical/UI Automation result: ${launcherActivation.message}` : ''}` };

    const search = await this.waitForControl(signal, (window, control) => isSearchSurface(window) && isSearchEdit(control), 1_800);
    if (signal.aborted) return { ok: false, message: 'Windows launcher contact was cancelled before the registered application handler ran.' };
    if (!search) {
      if (executionMode === 'automation') return { ok: true, message: `${launcherLabel(launcher.control)} was activated after Observer contact. Windows did not expose its Search field through UI Automation, so the registered application handler will launch and independently verify ${requested}.` };
      const searchAttempt = await this.launchThroughVisibleSearch(requested, taskId, signal);
      if (searchAttempt.ok || signal.aborted) return searchAttempt;
      const start = await this.findTaskbarLauncher(signal, 'start');
      if (!start) return { ok: false, message: `${searchAttempt.message} Cursor Mode also found no visible Start button to try as an alternate launcher.` };
      if (!await this.invoke(taskId, 'start-alternative', start, signal, 'cursor')) return { ok: false, message: `${searchAttempt.message} The visible Start button alternative could not be physically contacted.` };
      const startAttempt = await this.launchThroughVisibleSearch(requested, taskId, signal);
      return startAttempt.ok ? { ok: true, message: `Windows Search did not expose its first launcher surface. Cursor Mode then physically opened Start, entered ${requested} through the visible search surface, and verified its foreground window.` } : { ok: false, message: `${searchAttempt.message} The visible Start-menu alternative also failed: ${startAttempt.message}` };
    }
    const queryInput = controlInput(search.window, search.control);
    const entered = await this.interact(this.actionId(taskId, 'query'), queryInput, async () => {
      if (executionMode === 'cursor') {
        const target = queryInput.target as RecordValue;
        const name = stringValue(search.control.name ?? search.control.Name);
        const click = await this.request({ operation: 'click', ...queryInput, verification: { target, name } }, signal);
        if (!click.Ok) return false;
        const typed = await this.request({ operation: 'type-text', ...queryInput, text: requested, verification: { target, value: requested } }, signal);
        return typed.Ok;
      }
      const set = await this.request({ operation: 'set-value', ...queryInput, text: requested }, signal);
      if (!set.Ok) return false;
      const observed = await this.request({ operation: 'read-value', ...queryInput }, signal);
      const data = asRecord(observed.Data);
      return observed.Ok && String(data?.value ?? data?.Value ?? '') === requested;
    }, signal, executionMode === 'cursor');
    if (signal.aborted) return { ok: false, message: 'Windows Search entry was cancelled before the registered application handler ran.' };
    if (!entered) {
      if (executionMode === 'automation') return { ok: true, message: `Observer contacted ${launcherLabel(launcher.control)}, but Windows Search did not retain the application name. The registered application handler will launch and independently verify ${requested}.` };
      const start = await this.findTaskbarLauncher(signal, 'start');
      if (start && await this.invoke(taskId, 'start-after-search-entry-failure', start, signal, 'cursor')) {
        const alternate = await this.launchThroughVisibleSearch(requested, taskId, signal);
        if (alternate.ok || signal.aborted) return alternate;
        return { ok: false, message: `Cursor Mode could not enter ${requested} after contacting Windows Search. The visible Start-menu alternative also failed: ${alternate.message}` };
      }
      return { ok: false, message: `Cursor Mode could not enter ${requested} in the visible Windows Search field, and no visible Start alternative could be safely contacted; no direct launch fallback was used.` };
    }

    const result = await this.waitForControl(signal, (_window, control) => isApplicationResult(control, requested));
    if (signal.aborted) return { ok: false, message: 'Windows Search result discovery was cancelled before the registered application handler ran.' };
    if (!result) {
      if (executionMode === 'automation') return { ok: true, message: `Windows Search did not expose one unique accessible result for ${requested}; the registered application handler will launch and independently verify it after Observer contacted ${launcherLabel(launcher.control)}.` };
      const searchHandle = numberValue(search.window.handle ?? search.window.Handle);
      let submissionFailure = searchHandle ? 'Windows rejected Enter for the visible Search edit.' : 'The visible Search surface did not provide a valid window handle.';
      const submitted = searchHandle ? await this.interact(this.actionId(taskId, 'search-submit'), queryInput, async () => {
        const current = await this.windows(signal);
        if (!current.some((window) => numberValue(window.handle ?? window.Handle) === searchHandle && (window.foreground === true || window.Foreground === true))) {
          submissionFailure = 'The same Search window was not independently observed as foreground before Enter.';
          return false;
        }
        const response = await this.request({ operation: 'press-focused-enter', handle: searchHandle }, signal);
        if (!response.Ok) submissionFailure = response.Message;
        return response.Ok;
      }, signal, true) : false;
      if (!submitted || signal.aborted) {
        if (!signal.aborted && await this.waitForApplication(requested, signal, 20_000)) {
          return { ok: true, message: `Observer entered ${requested} in the visible Windows Search field; its foreground application window appeared and was independently verified after Search changed focus. No direct launch fallback was used.` };
        }
        return { ok: false, message: `Cursor Mode could not submit the visible Search query for ${requested}: ${submissionFailure}. Its foreground application window was not observed within the verification window; no direct launch fallback was used.` };
      }
      return await this.waitForApplication(requested, signal, 20_000)
        ? { ok: true, message: `Observer used the visible Windows Search field and keyboard Enter to open ${requested}; its foreground window was verified.` }
        : { ok: false, message: `Windows Search did not expose a matching result for ${requested}; the foreground application window was not verified and no direct launch fallback was used.` };
    }
    const resultActivation = await this.invoke(taskId, 'result', result, signal, executionMode, () => this.waitForApplication(requested, signal));
    if (!resultActivation.ok) {
      return { ok: false, message: `The ${requested} result was not activated and verified as a foreground application window.${resultActivation.message ? ` Physical/UI Automation result: ${resultActivation.message}` : ''}` };
    }
    return { ok: true, message: `Observer contacted ${launcherLabel(launcher.control)} and activated the unique Windows Search result for ${requested}; the registered application handler will independently verify the foreground window.` };
  }

  private async launchThroughVisibleSearch(
    requested: string,
    taskId: string,
    signal: AbortSignal,
  ): Promise<LaunchResult> {
    if (!this.locateText) return { ok: false, message: 'Cursor Mode could not ground Windows Search with local OCR; no direct application launch was attempted.' };
    const searchWindow = await this.waitForSearchWindow(signal, 2_500);
    const searchHandle = searchWindow ? numberValue(searchWindow.handle ?? searchWindow.Handle) : undefined;
    if (!searchHandle) return { ok: false, message: 'Cursor Mode opened Windows Search, but no visible Search window could be independently identified.' };
    const region = await this.locateText(searchHandle, 'search', signal);
    if (!region) return { ok: false, message: 'Cursor Mode could not uniquely ground the visible Search field with local OCR; no direct application launch was attempted.' };
    const input = { handle: searchHandle, ocrText: 'search' };
    const entered = await this.interact(this.actionId(taskId, 'search-field'), input, async () => {
      const fresh = await this.locateText?.(searchHandle, 'search', signal);
      if (!fresh || !sameBounds(fresh.physicalBounds, region.physicalBounds)) return false;
      const click = await this.request({ operation: 'click-point', handle: searchHandle, x: fresh.physicalBounds.x + fresh.physicalBounds.width / 2, y: fresh.physicalBounds.y + fresh.physicalBounds.height / 2 }, signal);
      if (!click.Ok) return false;
      const typed = await this.request({ operation: 'type-focused-text', handle: searchHandle, text: requested }, signal);
      return typed.Ok;
    }, signal, true);
    if (!entered || signal.aborted) return { ok: false, message: 'Cursor Mode could not enter and locally OCR-verify the requested application name in the visible Search field.' };
    let submissionFailure = 'The Search window could not be observed as the foreground surface.';
    const submitted = await this.interact(this.actionId(taskId, 'search-submit'), input, async () => {
      const current = await this.windows(signal);
      if (!current.some((window) => numberValue(window.handle ?? window.Handle) === searchHandle && (window.foreground === true || window.Foreground === true))) {
        submissionFailure = 'The same Search window was not independently observed as foreground before Enter.';
        return false;
      }
      const response = await this.request({ operation: 'press-focused-enter', handle: searchHandle }, signal);
      if (!response.Ok) submissionFailure = response.Message;
      return response.Ok;
    }, signal, true);
    if (!submitted || signal.aborted) {
      if (!signal.aborted && await this.waitForApplication(requested, signal)) {
        return { ok: true, message: `Observer physically clicked the OCR-grounded Windows Search field and entered ${requested}; its foreground application window then appeared and was independently verified, so no further Search submission was needed.` };
      }
      return { ok: false, message: `Cursor Mode entered the Search text but could not submit it through the visible focused edit: ${submissionFailure}` };
    }
    const opened = await this.waitForApplication(requested, signal);
    return opened
      ? { ok: true, message: `Observer physically clicked the OCR-grounded Windows Search field, entered ${requested} with keyboard input, submitted the visible search, and verified its foreground application window.` }
      : { ok: false, message: `The visible Windows Search query for ${requested} was submitted, but its foreground application window was not verified; no direct launch fallback was used.` };
  }

  private async findTaskbarLauncher(signal: AbortSignal, preferred: 'search' | 'start' = 'search'): Promise<{ window: RecordValue; control: RecordValue } | undefined> {
    const windows = await this.windows(signal);
    const bars = windows.filter((window) => ['Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(stringValue(window.className)));
    const primary = bars.find((window) => stringValue(window.className) === 'Shell_TrayWnd') ?? bars[0];
    const orderedBars = primary ? [primary, ...bars.filter((window) => window !== primary)] : bars;
    let startFallback: { window: RecordValue; control: RecordValue } | undefined;
    for (const window of orderedBars) {
      const controls = await this.controls(window, signal);
      const eligible = controls.filter((control) => isVisibleEnabled(control) && controlType(control) === 'button');
      const search = eligible.find((control) => automationId(control) === 'SearchButton')
        ?? eligible.find((control) => normalized(name(control)) === 'search');
      if (search && preferred === 'search') return { window, control: search };
      const start = eligible.find((control) => automationId(control) === 'StartButton')
        ?? eligible.find((control) => normalized(name(control)) === 'start');
      if (start && !startFallback) startFallback = { window, control: start };
    }
    return startFallback;
  }

  private async waitForControl(signal: AbortSignal, matches: (window: RecordValue, control: RecordValue) => boolean, timeoutMs = 7_000): Promise<{ window: RecordValue; control: RecordValue } | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (!signal.aborted && Date.now() < deadline) {
      const windows = await this.windows(signal);
      const candidates: Array<{ window: RecordValue; control: RecordValue }> = [];
      for (const window of windows) {
        if (!isSearchSurface(window)) continue;
        for (const control of await this.controls(window, signal)) {
          if (isVisibleEnabled(control) && matches(window, control)) candidates.push({ window, control });
        }
      }
      const exact = dedupe(candidates);
      if (exact.length === 1) return exact[0];
      if (exact.length > 1) {
        const foreground = exact.filter(({ window }) => window.foreground === true || window.Foreground === true);
        if (foreground.length === 1) return foreground[0];
        if (Date.now() + 1_000 >= deadline) return undefined;
      }
      await delay(120, signal);
    }
    return undefined;
  }

  private async waitForSearchWindow(signal: AbortSignal, timeoutMs: number): Promise<RecordValue | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (!signal.aborted && Date.now() < deadline) {
      const windows = await this.windows(signal);
      const candidates = windows.filter((window) => isSearchSurface(window) && !/shell_traywnd/i.test(stringValue(window.className ?? window.ClassName)));
      const foreground = candidates.filter((window) => window.foreground === true || window.Foreground === true);
      const selected = foreground.length === 1 ? foreground[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (selected) return selected;
      await delay(120, signal);
    }
    return undefined;
  }

  private async waitForApplication(application: string, signal: AbortSignal, timeoutMs = 8_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!signal.aborted && Date.now() < deadline) {
      const windows = await this.windows(signal);
      if (windows.some((window) => (window.foreground === true || window.Foreground === true) && applicationWindowMatches(window, application))) return true;
      await delay(180, signal);
    }
    return false;
  }

  private async invoke(taskId: string, suffix: string, value: { window: RecordValue; control: RecordValue }, signal: AbortSignal, executionMode: 'cursor' | 'automation', verifyAfter?: () => Promise<boolean>): Promise<{ ok: boolean; message?: string }> {
    const input = controlInput(value.window, value.control);
    const mayMovePointer = executionMode === 'cursor' || !isInvokePatternAvailable(value.control);
    let failureMessage: string | undefined;
    const ok = await this.interact(this.actionId(taskId, suffix), input, async () => {
      const target = input.target as RecordValue;
      const name = stringValue(value.control.name ?? value.control.Name);
      const operation = executionMode === 'cursor' ? 'click' : 'activate';
      const response = await this.request({ operation, ...input, ...(executionMode === 'cursor' ? { verification: { target, ...(name ? { name } : {}) } } : {}) }, signal);
      if (!response.Ok) { failureMessage = response.Message; return false; }
      if (verifyAfter && !await verifyAfter()) { failureMessage = 'The requested application did not become the independently observed foreground window.'; return false; }
      return true;
    }, signal, mayMovePointer);
    return { ok, ...(failureMessage ? { message: failureMessage } : {}) };
  }

  private actionId(taskId: string, suffix: string): string { return `${taskId}:${suffix}:${++this.sequence}`; }
  private async windows(signal: AbortSignal): Promise<RecordValue[]> {
    const response = await this.request({ operation: 'windows', maxElements: 200 }, signal);
    const windows = response.Ok && Array.isArray(response.Data) ? response.Data.filter(isRecord) : [];
    // Some Windows shell search surfaces (notably SearchHost) report as the
    // foreground window but are omitted from EnumWindows while hosted by the
    // shell. Include that independently observed foreground surface so Cursor
    // can ground its visible Search edit instead of treating the click as a
    // failed launch.
    const foreground = await this.request({ operation: 'foreground' }, signal);
    const active = foreground.Ok ? asRecord(foreground.Data) : undefined;
    const activeHandle = numberValue(active?.handle ?? active?.Handle);
    if (active && activeHandle && !windows.some((window) => numberValue(window.handle ?? window.Handle) === activeHandle)) windows.push({ ...active, foreground: true });
    return windows;
  }
  private async controls(window: RecordValue, signal: AbortSignal): Promise<RecordValue[]> {
    const handle = numberValue(window.handle ?? window.Handle);
    if (!handle) return [];
    const response = await this.request({ operation: 'controls', handle, maxElements: 200 }, signal);
    return response.Ok && Array.isArray(response.Data) ? response.Data.filter(isRecord) : [];
  }
  private async request(value: RecordValue, signal: AbortSignal): Promise<UiAutomationResponse> {
    const id = `launch-${Date.now()}-${++this.sequence}`;
    const cancel = () => this.automation.cancel(id);
    signal.addEventListener('abort', cancel, { once: true });
    try { return await this.automation.request({ id, ...value }); }
    finally { signal.removeEventListener('abort', cancel); }
  }
}

function controlInput(window: RecordValue, control: RecordValue): RecordValue {
  const selector: RecordValue = {};
  const id = automationId(control);
  const label = name(control);
  const type = controlType(control);
  if (id) selector.automationId = id;
  else if (label) selector.name = label;
  if (type) selector.controlType = type;
  const bounds = asRecord(control.bounds ?? control.Bounds);
  const x = numberValueCoordinate(bounds?.x ?? bounds?.X);
  const y = numberValueCoordinate(bounds?.y ?? bounds?.Y);
  const width = numberValueCoordinate(bounds?.width ?? bounds?.Width);
  const height = numberValueCoordinate(bounds?.height ?? bounds?.Height);
  const isTaskbar = ['Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(stringValue(window.className ?? window.ClassName));
  return {
    handle: numberValue(window.handle ?? window.Handle),
    target: selector,
    ...(x !== undefined && y !== undefined && width !== undefined && height !== undefined && width >= 2 && height >= 2
      ? { x: x + (isTaskbar ? Math.min(width - 1, Math.max(1, width * 0.9)) : width / 2), y: y + (isTaskbar ? Math.min(height - 1, Math.max(1, height * 0.12)) : height / 2) }
      : {}),
  };
}
function isSearchSurface(window: RecordValue): boolean {
  const label = `${stringValue(window.title ?? window.Title)} ${stringValue(window.process ?? window.Process)} ${stringValue(window.className ?? window.ClassName)}`.toLocaleLowerCase();
  return /shell_traywnd|search|startmenuexperiencehost|start menu|startmenu/.test(label);
}
function isSearchEdit(control: RecordValue): boolean {
  const label = `${name(control)} ${automationId(control)}`.toLocaleLowerCase();
  return controlType(control) === 'edit' && /search|query|find/.test(label);
}
function isApplicationResult(control: RecordValue, requested: string): boolean {
  if (!['button', 'listitem', 'hyperlink', 'menuitem'].includes(controlType(control))) return false;
  const label = normalized(name(control));
  const terms = applicationTerms(requested);
  if (!label || !terms.length || /web search|search the web|search online/.test(label)) return false;
  return terms.some((query) => label === query || label.startsWith(`${query} `) || label.startsWith(`${query} -`) || label.includes(` ${query}`))
    || applicationWindowMatches({ title: name(control) }, requested);
}
function applicationWindowMatches(window: RecordValue, requested: string): boolean {
  const terms = applicationTerms(requested);
  const title = normalized(stringValue(window.title ?? window.Title));
  const process = normalized(stringValue(window.process ?? window.Process).replace(/\.exe$/i, ''));
  if (!terms.length) return false;
  if (terms.some((query) => process === query || process.includes(query.replace(/\s+/g, '')))) return true;
  if (/^(?:chrome|msedge|firefox|opera|brave)$/.test(process)) return false;
  return terms.some((query) => title === query || title.includes(query));
}
function applicationTerms(requested: string): string[] {
  const query = normalized(requested);
  const aliases: Record<string, string[]> = {
    chrome: ['google chrome'], edge: ['microsoft edge', 'msedge'], msedge: ['microsoft edge', 'edge'],
    vscode: ['visual studio code', 'vs code', 'code'], 'vs code': ['visual studio code', 'vscode', 'code'],
    code: ['visual studio code', 'vscode', 'vs code'], calc: ['calculator', 'windows calculator'],
    calculator: ['windows calculator', 'calc'], excel: ['microsoft excel'], word: ['microsoft word'],
    powerpoint: ['microsoft powerpoint', 'power point'], 'power point': ['microsoft powerpoint', 'powerpoint'],
  };
  const settingsPages = new Set(['system', 'display', 'screen', 'sound', 'audio', 'network', 'internet', 'wifi', 'wi fi', 'wireless', 'bluetooth', 'apps', 'applications', 'storage', 'update', 'windows update', 'privacy']);
  return [...new Set([query, ...(aliases[query] ?? []).map(normalized), ...(settingsPages.has(query) ? ['settings'] : [])])].filter(Boolean);
}
function dedupe(values: Array<{ window: RecordValue; control: RecordValue }>): Array<{ window: RecordValue; control: RecordValue }> {
  const seen = new Set<string>();
  return values.filter(({ window, control }) => {
    const key = `${window.handle ?? window.Handle}:${automationId(control)}:${controlType(control)}:${name(control)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function name(value: RecordValue): string { return stringValue(value.name ?? value.Name); }
function automationId(value: RecordValue): string { return stringValue(value.automationId ?? value.AutomationId); }
function controlType(value: RecordValue): string { return stringValue(value.controlType ?? value.ControlType).split('.').pop()?.toLocaleLowerCase() ?? ''; }
function isVisibleEnabled(value: RecordValue): boolean { return (value.visible ?? value.Visible) === true && (value.enabled ?? value.Enabled) === true; }
function isInvokePatternAvailable(value: RecordValue): boolean { return (value.invokable ?? value.Invokable) === true; }
function launcherLabel(value: RecordValue): string { return `Windows ${name(value) || automationId(value) || 'launcher'}`; }
function numberValue(value: unknown): number | undefined { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined; }
function numberValueCoordinate(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }
function stringValue(value: unknown): string { return typeof value === 'string' ? value : ''; }
function normalized(value: string): string { return value.toLocaleLowerCase().replace(/\.(?:exe|lnk)$/i, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' '); }
function isRecord(value: unknown): value is RecordValue { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function sameBounds(left: ScreenTextRegion['physicalBounds'], right: ScreenTextRegion['physicalBounds']): boolean { return Math.abs(left.x - right.x) <= 2 && Math.abs(left.y - right.y) <= 2 && Math.abs(left.width - right.width) <= 2 && Math.abs(left.height - right.height) <= 2; }
function asRecord(value: unknown): RecordValue | undefined { return isRecord(value) ? value : undefined; }
function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(finish, milliseconds);
    const cancel = () => finish();
    function finish() { clearTimeout(timer); signal.removeEventListener('abort', cancel); resolve(); }
    signal.addEventListener('abort', cancel, { once: true });
  });
}
