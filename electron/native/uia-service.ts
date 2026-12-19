import { app } from 'electron';
import { existsSync } from 'node:fs';
import { execFile, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

export type UiAutomationOperation = 'foreground' | 'windows' | 'controls' | 'focus' | 'close-window' | 'invoke' | 'set-value' | 'scroll' | 'select-tab' | 'window-state';
export type UiAutomationTarget = { automationId?: string; name?: string; controlType?: 'button' | 'checkbox' | 'edit' | 'hyperlink' | 'listitem' | 'menuitem' | 'tabitem' | 'window' };
export type UiAutomationVerification = { target: UiAutomationTarget; name?: string; value?: string; selected?: boolean };
export type UiAutomationRequest = { id: string; operation: UiAutomationOperation; handle?: number; maxElements?: number; target?: UiAutomationTarget; text?: string; direction?: 'up' | 'down' | 'left' | 'right'; amount?: 'small' | 'large'; windowState?: 'minimize' | 'maximize' | 'normal'; verification?: UiAutomationVerification };
export type UiAutomationResponse = { Ok: boolean; Message: string; Data?: unknown };
export class UiAutomationService {
  private active = new Map<string, ChildProcess>();
  async request(input: unknown): Promise<UiAutomationResponse> {
    const request = validate(input); const executable = helperPath();
    if (!executable) throw new Error('Native UI Automation helper is unavailable.');
    return new Promise((resolve, reject) => {
      if (this.active.has(request.id)) return reject(new Error('A native automation request with this identifier is already active.'));
      const child = execFile(executable, { windowsHide: true, timeout: 10_000, maxBuffer: 1_048_576 }, (error, stdout) => {
        this.active.delete(request.id); if (error) return reject(new Error(`Native helper failed: ${error.message}`));
        try { const response = JSON.parse(stdout) as UiAutomationResponse; if (typeof response.Ok !== 'boolean' || typeof response.Message !== 'string') throw new Error('Invalid helper response.'); resolve(response); } catch (cause) { reject(cause); }
      });
      this.active.set(request.id, child); child.stdin?.end(JSON.stringify(request));
    });
  }
  cancel(id: unknown): boolean { if (typeof id !== 'string') return false; const child = this.active.get(id); if (!child) return false; child.kill(); this.active.delete(id); return true; }
  cancelAll(): void { this.active.forEach((child) => child.kill()); this.active.clear(); }
  status(): { available: boolean; activeRequests: number } { return { available: Boolean(helperPath()), activeRequests: this.active.size }; }
  dispose(): void { this.cancelAll(); }
}
function validate(value: unknown): UiAutomationRequest {
  if (!isObject(value)) throw new Error('Invalid UI Automation request.');
  const x = value;
  if (typeof x.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(x.id)) throw new Error('Invalid request identifier.');
  if (!['foreground', 'windows', 'controls', 'focus', 'close-window', 'invoke', 'set-value', 'scroll', 'select-tab', 'window-state'].includes(String(x.operation))) throw new Error('Unsupported UI Automation operation.');
  if (x.handle !== undefined && (!isSafePositiveInteger(x.handle))) throw new Error('Invalid window handle.');
  if (x.maxElements !== undefined && (!isSafePositiveInteger(x.maxElements) || x.maxElements > 200)) throw new Error('Invalid maximum control count.');
  const operation = x.operation as UiAutomationOperation;
  if (operation === 'close-window' && !isSafePositiveInteger(x.handle)) throw new Error('Window close requires an explicit handle.');
  const target = x.target === undefined ? undefined : validateTarget(x.target);
  if (['invoke', 'set-value', 'select-tab', 'window-state'].includes(operation) && !target) throw new Error('This operation requires a structured control target.');
  if (x.text !== undefined && (typeof x.text !== 'string' || x.text.length > 2_000)) throw new Error('Invalid text entry.');
  if (operation === 'set-value' && typeof x.text !== 'string') throw new Error('Text entry is required.');
  if (x.direction !== undefined && !['up', 'down', 'left', 'right'].includes(String(x.direction))) throw new Error('Invalid scroll direction.');
  if (x.amount !== undefined && !['small', 'large'].includes(String(x.amount))) throw new Error('Invalid scroll amount.');
  if (x.windowState !== undefined && !['minimize', 'maximize', 'normal'].includes(String(x.windowState))) throw new Error('Invalid window state.');
  if (operation === 'window-state' && x.windowState === undefined) throw new Error('A window state is required.');
  const verification = x.verification === undefined ? undefined : validateVerification(x.verification);
  return { id: x.id, operation, ...(typeof x.handle === 'number' ? { handle: x.handle } : {}), ...(typeof x.maxElements === 'number' ? { maxElements: x.maxElements } : {}), ...(target ? { target } : {}), ...(typeof x.text === 'string' ? { text: x.text } : {}), ...(x.direction ? { direction: x.direction as UiAutomationRequest['direction'] } : {}), ...(x.amount ? { amount: x.amount as UiAutomationRequest['amount'] } : {}), ...(x.windowState ? { windowState: x.windowState as UiAutomationRequest['windowState'] } : {}), ...(verification ? { verification } : {}) };
}
function validateTarget(value: unknown): UiAutomationTarget {
  if (!isObject(value)) throw new Error('Invalid control selector.');
  const automationId = shortText(value.automationId); const name = shortText(value.name); const controlType = value.controlType;
  if (!automationId && !name && controlType === undefined) throw new Error('A control selector must not be empty.');
  if (controlType !== undefined && !['button', 'checkbox', 'edit', 'hyperlink', 'listitem', 'menuitem', 'tabitem', 'window'].includes(String(controlType))) throw new Error('Unsupported control type.');
  return { ...(automationId ? { automationId } : {}), ...(name ? { name } : {}), ...(controlType ? { controlType: controlType as UiAutomationTarget['controlType'] } : {}) };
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
function helperPath(): string | undefined { const path = app.isPackaged ? join(process.resourcesPath, 'native', 'YlwUiAutomation.exe') : join(app.getAppPath(), 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe'); return existsSync(path) ? path : undefined; }
