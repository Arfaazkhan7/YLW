import type { UiAutomationService, UiAutomationResponse } from '../native/uia-service';

type RecordValue = Record<string, unknown>;
type EmbodiedAction = (actionId: string, input: RecordValue, action: () => Promise<boolean>, signal: AbortSignal, mayMovePointer?: boolean) => Promise<boolean>;
type LaunchResult = { ok: boolean; message: string };

/** Runs an application launch through the live Windows Search/Start controls. */
export class EmbodiedApplicationLauncher {
  private sequence = 0;

  constructor(private readonly automation: UiAutomationService, private readonly interact: EmbodiedAction) {}

  async launch(application: string, taskId: string, signal: AbortSignal): Promise<LaunchResult> {
    const requested = application.trim();
    if (!requested) return { ok: false, message: 'An application name is required.' };
    const launcher = await this.findTaskbarLauncher(signal);
    if (!launcher) return { ok: false, message: 'Windows did not expose an enabled Start or Search control through UI Automation.' };
    if (!await this.invoke(taskId, 'launcher', launcher, signal)) return { ok: false, message: 'The approved Windows launcher control could not be activated after Observer reached it.' };

    const search = await this.waitForControl(signal, (window, control) => isSearchSurface(window) && isSearchEdit(control));
    if (!search) return { ok: false, message: 'The Windows Search text field did not appear after opening the launcher.' };
    const queryInput = controlInput(search.window, search.control);
    const entered = await this.interact(this.actionId(taskId, 'query'), queryInput, async () => {
      const set = await this.request({ operation: 'set-value', ...queryInput, text: requested }, signal);
      if (!set.Ok) return false;
      const observed = await this.request({ operation: 'read-value', ...queryInput }, signal);
      const data = asRecord(observed.Data);
      return observed.Ok && String(data?.value ?? data?.Value ?? '') === requested;
    }, signal, false);
    if (!entered) return { ok: false, message: 'Windows Search did not retain the requested application name.' };

    const result = await this.waitForControl(signal, (_window, control) => isApplicationResult(control, requested));
    if (!result) return { ok: false, message: `Windows Search did not expose one unique accessible result for ${requested}.` };
    if (!await this.invoke(taskId, 'result', result, signal, () => this.waitForApplication(requested, signal))) {
      return { ok: false, message: `The ${requested} result was not activated and verified as a foreground application window.` };
    }
    return { ok: true, message: `${requested} was launched from a discovered Windows Search result and its foreground application window was verified.` };
  }

  private async findTaskbarLauncher(signal: AbortSignal): Promise<{ window: RecordValue; control: RecordValue } | undefined> {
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
      if (search) return { window, control: search };
      const start = eligible.find((control) => automationId(control) === 'StartButton')
        ?? eligible.find((control) => normalized(name(control)) === 'start');
      if (start && !startFallback) startFallback = { window, control: start };
    }
    return startFallback;
  }

  private async waitForControl(signal: AbortSignal, matches: (window: RecordValue, control: RecordValue) => boolean): Promise<{ window: RecordValue; control: RecordValue } | undefined> {
    const deadline = Date.now() + 7_000;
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

  private async waitForApplication(application: string, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + 8_000;
    while (!signal.aborted && Date.now() < deadline) {
      const windows = await this.windows(signal);
      if (windows.some((window) => (window.foreground === true || window.Foreground === true) && applicationWindowMatches(window, application))) return true;
      await delay(180, signal);
    }
    return false;
  }

  private async invoke(taskId: string, suffix: string, value: { window: RecordValue; control: RecordValue }, signal: AbortSignal, verifyAfter?: () => Promise<boolean>): Promise<boolean> {
    const input = controlInput(value.window, value.control);
    const mayMovePointer = !isInvokePatternAvailable(value.control);
    return this.interact(this.actionId(taskId, suffix), input, async () => {
      const invoked = (await this.request({ operation: 'activate', ...input }, signal)).Ok;
      return invoked && (verifyAfter ? await verifyAfter() : true);
    }, signal, mayMovePointer);
  }

  private actionId(taskId: string, suffix: string): string { return `${taskId}:${suffix}:${++this.sequence}`; }
  private async windows(signal: AbortSignal): Promise<RecordValue[]> {
    const response = await this.request({ operation: 'windows', maxElements: 200 }, signal);
    return response.Ok && Array.isArray(response.Data) ? response.Data.filter(isRecord) : [];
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
  return { handle: numberValue(window.handle ?? window.Handle), target: selector };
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
  return [...new Set([query, ...(aliases[query] ?? []).map(normalized)])].filter(Boolean);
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
function numberValue(value: unknown): number | undefined { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined; }
function stringValue(value: unknown): string { return typeof value === 'string' ? value : ''; }
function normalized(value: string): string { return value.toLocaleLowerCase().replace(/\.(?:exe|lnk)$/i, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' '); }
function isRecord(value: unknown): value is RecordValue { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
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
