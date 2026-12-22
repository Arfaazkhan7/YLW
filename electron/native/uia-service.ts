import { app } from 'electron';
import { existsSync } from 'node:fs';
import { execFile, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

export type UiAutomationOperation = 'user-context' | 'foreground' | 'windows' | 'controls' | 'focus' | 'close-window' | 'invoke' | 'activate' | 'set-value' | 'type-text' | 'type-focused-text' | 'press-focused-enter' | 'read-value' | 'press-enter' | 'scroll' | 'scroll-into-view' | 'select-tab' | 'close-tab' | 'window-state' | 'move-pointer' | 'click' | 'click-point' | 'drag-drop' | 'key-chord';
export type UiAutomationTarget = { automationId?: string; name?: string; namePrefix?: string; controlType?: 'button' | 'checkbox' | 'document' | 'edit' | 'hyperlink' | 'listitem' | 'menuitem' | 'tabitem' | 'text' | 'window' };
export type UiAutomationVerification = { target: UiAutomationTarget; name?: string; value?: string; selected?: boolean };
export type UiAutomationRequest = { id: string; operation: UiAutomationOperation; handle?: number; maxElements?: number; target?: UiAutomationTarget; destinationTarget?: UiAutomationTarget; text?: string; x?: number; y?: number; keys?: string[]; direction?: 'up' | 'down' | 'left' | 'right'; amount?: 'small' | 'large'; windowState?: 'minimize' | 'maximize' | 'normal'; physical?: boolean; verification?: UiAutomationVerification };
export type UiAutomationResponse = { Ok: boolean; Message: string; Data?: unknown };
export class UiAutomationService {
  private active = new Map<string, ChildProcess>();
  private pending = new Set<string>();
  private cancelled = new Set<string>();
  constructor(private readonly executableOverride?: string) {}
  async request(input: unknown): Promise<UiAutomationResponse> {
    const request = validate(input); const executable = this.executableOverride ?? helperPath();
    if (!executable) throw new Error('Native UI Automation helper is unavailable.');
    if (this.pending.has(request.id)) throw new Error('A native automation request with this identifier is already active.');
    this.pending.add(request.id);
    try {
      let response = await this.runHelper(request, executable);
      for (let attempt = 0; attempt < 2 && retryableReadFailure(request.operation, response) && !this.cancelled.has(request.id); attempt += 1)
        response = await this.runHelper(request, executable);
      if (this.cancelled.has(request.id)) throw new Error('Native automation request cancelled.');
      return response;
    } finally { this.pending.delete(request.id); this.cancelled.delete(request.id); }
  }
  private runHelper(request: UiAutomationRequest, executable: string): Promise<UiAutomationResponse> {
    return new Promise((resolve, reject) => {
      if (this.cancelled.has(request.id)) return reject(new Error('Native automation request cancelled.'));
      const child = execFile(executable, { windowsHide: true, timeout: 10_000, maxBuffer: 1_048_576 }, (error, stdout) => {
        this.active.delete(request.id); if (error) return reject(new Error(`Native helper failed: ${error.message}`));
        try { const response = JSON.parse(stdout) as UiAutomationResponse; if (typeof response.Ok !== 'boolean' || typeof response.Message !== 'string') throw new Error('Invalid helper response.'); resolve(response); } catch (cause) { reject(cause); }
      });
      this.active.set(request.id, child); child.stdin?.end(JSON.stringify(request));
    });
  }
  cancel(id: unknown): boolean { if (typeof id !== 'string' || !this.pending.has(id)) return false; this.cancelled.add(id); this.active.get(id)?.kill(); return true; }
  cancelAll(): void { this.pending.forEach((id) => this.cancel(id)); }
  status(): { available: boolean; activeRequests: number } { return { available: Boolean(this.executableOverride ? existsSync(this.executableOverride) : helperPath()), activeRequests: this.pending.size }; }
  dispose(): void { this.cancelAll(); }
}
function retryableReadFailure(operation: UiAutomationOperation, response: UiAutomationResponse): boolean {
  if (response.Ok || !['foreground', 'windows', 'controls', 'read-value'].includes(operation)) return false;
  const data = isObject(response.Data) ? response.Data : {};
  const exceptions = Array.isArray(data.exceptions) ? data.exceptions : [];
  return exceptions.some((entry) => isObject(entry) && typeof entry.type === 'string' && /(?:DllNotFoundException|TypeInitializationException)$/.test(entry.type));
}
function validate(value: unknown): UiAutomationRequest {
  if (!isObject(value)) throw new Error('Invalid UI Automation request.');
  const x = value;
  if (typeof x.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(x.id)) throw new Error('Invalid request identifier.');
  if (!['user-context', 'foreground', 'windows', 'controls', 'focus', 'close-window', 'invoke', 'activate', 'set-value', 'type-text', 'type-focused-text', 'press-focused-enter', 'read-value', 'press-enter', 'scroll', 'scroll-into-view', 'select-tab', 'close-tab', 'window-state', 'move-pointer', 'click', 'click-point', 'drag-drop', 'key-chord'].includes(String(x.operation))) throw new Error('Unsupported UI Automation operation.');
  if (x.handle !== undefined && (!isSafePositiveInteger(x.handle))) throw new Error('Invalid window handle.');
  if (x.maxElements !== undefined && (!isSafePositiveInteger(x.maxElements) || x.maxElements > 200)) throw new Error('Invalid maximum control count.');
  const operation = x.operation as UiAutomationOperation;
  if (operation === 'close-window' && !isSafePositiveInteger(x.handle)) throw new Error('Window close requires an explicit handle.');
  const target = x.target === undefined ? undefined : validateTarget(x.target);
  if (['invoke', 'activate', 'set-value', 'type-text', 'read-value', 'press-enter', 'scroll-into-view', 'select-tab', 'close-tab', 'window-state', 'move-pointer', 'click', 'drag-drop', 'key-chord'].includes(operation) && !target) throw new Error('This operation requires a structured control target.');
  if (operation === 'press-enter' && !isSafePositiveInteger(x.handle)) throw new Error('Address entry requires an explicit browser handle.');
  if (['type-focused-text', 'press-focused-enter', 'click-point'].includes(operation) && !isSafePositiveInteger(x.handle)) throw new Error('Focused keyboard or pointer input requires an explicit window handle.');
  if (operation === 'click-point' && (![x.x, x.y].every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)))) throw new Error('A freshly observed screen point is required.');
  if (x.text !== undefined && (typeof x.text !== 'string' || x.text.length > 2_000)) throw new Error('Invalid text entry.');
  if (operation === 'set-value' && typeof x.text !== 'string') throw new Error('Text entry is required.');
  if (x.direction !== undefined && !['up', 'down', 'left', 'right'].includes(String(x.direction))) throw new Error('Invalid scroll direction.');
  if (x.amount !== undefined && !['small', 'large'].includes(String(x.amount))) throw new Error('Invalid scroll amount.');
  if (x.windowState !== undefined && !['minimize', 'maximize', 'normal'].includes(String(x.windowState))) throw new Error('Invalid window state.');
  if (operation === 'window-state' && x.windowState === undefined) throw new Error('A window state is required.');
  const verification = x.verification === undefined ? undefined : validateVerification(x.verification);
  if (operation === 'type-text' && (typeof x.text !== 'string' || x.text.length < 1 || x.text.length > 2_000 || !verification?.target || typeof verification.value !== 'string')) throw new Error('Keyboard text entry requires bounded text and a value postcondition.');
  if (operation === 'type-focused-text' && (typeof x.text !== 'string' || x.text.length < 1 || x.text.length > 2_000)) throw new Error('Focused keyboard text must be bounded and non-empty.');
  const destinationTarget = x.destinationTarget === undefined ? undefined : validateTarget(x.destinationTarget);
  if (operation === 'drag-drop' && !destinationTarget) throw new Error('Drag and drop requires a structured destination selector.');
  if ((operation === 'click' || operation === 'drag-drop') && !verification) throw new Error('Mouse actions require a structured post-action verification.');
  if (operation === 'key-chord' && (!verification || !Array.isArray(x.keys) || x.keys.length < 1 || x.keys.length > 4 || x.keys.some((key) => typeof key !== 'string' || !/^(?:CTRL|CONTROL|SHIFT|ALT|ENTER|TAB|ESC|SPACE|BACKSPACE|DELETE|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|[A-Z0-9]|F(?:[1-9]|1[0-2]))$/i.test(key)))) throw new Error('Keyboard chords require an allowed key sequence and structured verification.');
  return { id: x.id, operation, ...(typeof x.handle === 'number' ? { handle: x.handle } : {}), ...(typeof x.maxElements === 'number' ? { maxElements: x.maxElements } : {}), ...(target ? { target } : {}), ...(destinationTarget ? { destinationTarget } : {}), ...(typeof x.text === 'string' ? { text: x.text } : {}), ...(typeof x.x === 'number' ? { x: x.x } : {}), ...(typeof x.y === 'number' ? { y: x.y } : {}), ...(Array.isArray(x.keys) ? { keys: x.keys as string[] } : {}), ...(x.direction ? { direction: x.direction as UiAutomationRequest['direction'] } : {}), ...(x.amount ? { amount: x.amount as UiAutomationRequest['amount'] } : {}), ...(x.windowState ? { windowState: x.windowState as UiAutomationRequest['windowState'] } : {}), ...(typeof x.physical === 'boolean' ? { physical: x.physical } : {}), ...(verification ? { verification } : {}) };
}
function validateTarget(value: unknown): UiAutomationTarget {
  if (!isObject(value)) throw new Error('Invalid control selector.');
  const automationId = shortText(value.automationId); const name = shortText(value.name); const namePrefix = shortText(value.namePrefix); const controlType = value.controlType;
  if (!automationId && !name && !namePrefix && controlType === undefined) throw new Error('A control selector must not be empty.');
  if (controlType !== undefined && !['button', 'checkbox', 'document', 'edit', 'hyperlink', 'listitem', 'menuitem', 'tabitem', 'text', 'window'].includes(String(controlType))) throw new Error('Unsupported control type.');
  return { ...(automationId ? { automationId } : {}), ...(name ? { name } : {}), ...(namePrefix ? { namePrefix } : {}), ...(controlType ? { controlType: controlType as UiAutomationTarget['controlType'] } : {}) };
}
function validateVerification(value: unknown): UiAutomationVerification {
  if (!isObject(value)) throw new Error('Invalid verification request.');
  const target = validateTarget(value.target); const name = optionalShortText(value.name); const text = optionalShortText(value.value);
  if (value.selected !== undefined && typeof value.selected !== 'boolean') throw new Error('Invalid selection verification.');
  if (name === undefined && text === undefined && value.selected === undefined) throw new Error('Verification must specify an expected state.');
  return { target, ...(name !== undefined ? { name } : {}), ...(text !== undefined ? { value: text } : {}), ...(typeof value.selected === 'boolean' ? { selected: value.selected } : {}) };
}
function isObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function isSafePositiveInteger(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function shortText(value: unknown): string | undefined { return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined; }
function optionalShortText(value: unknown): string | undefined { if (value === undefined) return undefined; const text = shortText(value); if (!text) throw new Error('Invalid verification value.'); return text; }
function helperPath(): string | undefined { const path = app.isPackaged ? join(process.resourcesPath, 'native', 'YlwUiAutomation', 'YlwUiAutomation.exe') : join(app.getAppPath(), 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'); return existsSync(path) ? path : undefined; }
