import type { LocalToolDefinition, Permission, PolicyDecision, ToolRisk } from './types';

type ToolInput = Record<string, unknown>;
type MockResult = { status: 'mocked'; toolId: string; message: string };

const object = (value: unknown): value is ToolInput => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const pathInput = (value: unknown): boolean => object(value) && text(value.path);
const appInput = (value: unknown): boolean => object(value) && text(value.application);
const urlInput = (value: unknown): boolean => object(value) && text(value.url) && /^https?:\/\//i.test(value.url as string);
const browserOpenInput = (value: unknown): boolean => object(value) && urlInput(value) && (value.browser === undefined || value.browser === 'chrome' || value.browser === 'edge') && (value.profileId === undefined || value.profileId === 'Default' || value.profileId === 'Guest Profile' || /^Profile [1-9][0-9]{0,2}$/.test(String(value.profileId)));
const browserInput = (value: unknown): boolean => object(value) && (value.browser === 'chrome' || value.browser === 'edge') && (value.handle === undefined || safeHandle(value.handle));
const browserTabInput = (value: unknown): boolean => browserInput(value) && text((value as ToolInput).titlePrefix) && String((value as ToolInput).titlePrefix).length <= 100;
const publicVideoText = (value: unknown): boolean => typeof value === 'string' && value.trim().length >= 2 && value.length <= 120 && !/[\\\r\n]/.test(value) && !/[a-zA-Z]:\//.test(value);
const pairInput = (value: unknown): boolean => object(value) && text(value.source) && text(value.destination);
const searchInput = (value: unknown): boolean => object(value) && text(value.root) && (value.query === undefined || text(value.query));
const notificationInput = (value: unknown): boolean => object(value) && text(value.title) && text(value.body);
const safeHandle = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const targetInput = (value: unknown): boolean => object(value) && (
  (text(value.automationId) && (value.automationId as string).length <= 256)
  || (text(value.name) && (value.name as string).length <= 256)
  || ['button', 'checkbox', 'edit', 'hyperlink', 'listitem', 'menuitem', 'tabitem', 'window'].includes(String(value.controlType))
);
const optionalHandle = (value: ToolInput): boolean => value.handle === undefined || safeHandle(value.handle);
const automationInspection = (value: unknown): boolean => object(value) && optionalHandle(value) && (value.maxElements === undefined || (safeHandle(value.maxElements) && (value.maxElements as number) <= 200));
const automationTarget = (value: unknown): boolean => object(value) && optionalHandle(value) && targetInput(value.target);
const automationValue = (value: unknown): boolean => automationTarget(value) && typeof (value as ToolInput).text === 'string' && ((value as ToolInput).text as string).length <= 2_000;
const automationScroll = (value: unknown): boolean => object(value) && optionalHandle(value) && (value.target === undefined || targetInput(value.target)) && (value.direction === undefined || ['up', 'down', 'left', 'right'].includes(String(value.direction))) && (value.amount === undefined || ['small', 'large'].includes(String(value.amount)));
const automationWindowState = (value: unknown): boolean => automationTarget(value) && ['minimize', 'maximize', 'normal'].includes(String((value as ToolInput).windowState));

const definitions: LocalToolDefinition[] = [
  tool('application.open', 'Open approved application', 'application-control', 'low', appInput),
  tool('application.discover', 'Discover registered or running applications', 'application-control', 'low', (value) => object(value)),
  tool('application.list-windows', 'List visible local windows', 'application-control', 'low', (value) => object(value)),
  tool('application.switch', 'Focus a unique approved application window', 'application-control', 'low', appInput),
  tool('application.close', 'Close an application', 'application-control', 'confirmation', appInput),
  tool('browser.open-public', 'Open public website', 'browser-automation', 'low', browserOpenInput),
  tool('browser.discover-profiles', 'List local Chrome and Edge profile identifiers', 'browser-automation', 'permission', (value) => object(value)),
  tool('browser.list-tabs', 'List accessible browser tabs', 'browser-automation', 'permission', browserInput),
  tool('browser.new-tab', 'Open a blank browser tab', 'browser-automation', 'permission', browserInput),
  tool('browser.navigate', 'Navigate an identified browser window to a public URL', 'browser-automation', 'permission', (value) => browserInput(value) && urlInput(value) && ((value as ToolInput).expectedTitle === undefined || (text((value as ToolInput).expectedTitle) && String((value as ToolInput).expectedTitle).length <= 100))),
  tool('browser.select-tab', 'Select a uniquely identified browser tab', 'browser-automation', 'permission', browserTabInput),
  tool('browser.close-tab', 'Close a uniquely identified browser tab', 'browser-automation', 'confirmation', browserTabInput),
  tool('browser.youtube-search', 'Search public YouTube results', 'browser-automation', 'permission', (value) => browserInput(value) && publicVideoText((value as ToolInput).query), 30_000),
  tool('browser.youtube-play-video', 'Open a uniquely identified public YouTube video', 'browser-automation', 'permission', (value) => browserInput(value) && publicVideoText((value as ToolInput).titlePrefix), 30_000),
  tool('browser.youtube-latest', 'Find and play the latest visible video from a unique public channel', 'browser-automation', 'permission', (value) => browserInput(value) && publicVideoText((value as ToolInput).channel), 60_000),
  tool('media.current', 'Read the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.play', 'Play the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.pause', 'Pause the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.toggle', 'Toggle the current Windows media session', 'media-awareness', 'permission', object),
  tool('file.search', 'Search approved directory', 'file-access', 'permission', searchInput),
  tool('file.read-selected', 'Read explicitly selected file', 'file-access', 'permission', pathInput),
  tool('file.create-folder', 'Create folder', 'file-access', 'permission', pathInput),
  tool('file.create-empty', 'Create empty file without overwrite', 'file-access', 'permission', pathInput),
  tool('file.open', 'Open approved file or folder', 'file-access', 'permission', pathInput),
  tool('file.copy', 'Copy file', 'file-access', 'permission', pairInput),
  tool('file.move', 'Move file', 'file-access', 'permission', pairInput),
  tool('file.rename', 'Rename file', 'file-access', 'permission', pairInput),
  tool('file.delete', 'Move approved item to recycle bin', 'file-access', 'confirmation', pathInput),
  tool('system.volume', 'Adjust volume', 'system-control', 'low', (value) => object(value) && typeof value.level === 'number' && value.level >= 0 && value.level <= 100),
  tool('system.info', 'Read local CPU and RAM information', 'system-control', 'low', (value) => object(value)),
  tool('notification.show', 'Show desktop notification', 'application-control', 'low', notificationInput),
  // Generic UI invocation and text entry can submit or alter data. They are
  // deliberately confirmation-gated even though the native helper validates
  // patterns and never accepts screen coordinates or shell commands.
  tool('automation.inspect-foreground', 'Inspect foreground window metadata', 'application-control', 'low', automationInspection),
  tool('automation.inspect-controls', 'Inspect accessible controls in a window', 'application-control', 'permission', automationInspection),
  tool('automation.focus-window', 'Focus an accessible window', 'application-control', 'low', (value) => object(value) && optionalHandle(value)),
  tool('automation.invoke', 'Invoke an identified accessible control', 'application-control', 'confirmation', automationTarget),
  tool('automation.set-value', 'Enter text into an identified non-sensitive control', 'application-control', 'confirmation', automationValue),
  tool('automation.scroll', 'Scroll an identified accessible control', 'application-control', 'low', automationScroll),
  tool('automation.select-tab', 'Select an identified accessible tab', 'application-control', 'low', automationTarget),
  tool('automation.window-state', 'Change an identified window state', 'application-control', 'low', automationWindowState),
  tool('system.sensitive', 'Sensitive system operation', 'system-control', 'confirmation', object),
  tool('reminder.create', 'Create local reminder', 'application-control', 'permission', (value) => object(value) && text(value.title) && typeof value.dueAt === 'number' && Number.isSafeInteger(value.dueAt)),
  tool('reminder.list', 'List local reminders', 'application-control', 'low', object),
  tool('reminder.edit', 'Edit local reminder', 'application-control', 'permission', (value) => object(value) && text(value.id) && text(value.title) && typeof value.dueAt === 'number' && Number.isSafeInteger(value.dueAt)),
  tool('reminder.cancel', 'Cancel local reminder', 'application-control', 'permission', (value) => object(value) && text(value.id)),
];

export class SafeToolRegistry {
  private readonly byId = new Map(definitions.map((definition) => [definition.id, definition]));
  get(id: unknown): LocalToolDefinition | undefined { return typeof id === 'string' ? this.byId.get(id) : undefined; }
  list(): LocalToolDefinition[] { return definitions.map((definition) => ({ ...definition })); }
  validate(id: unknown, input: unknown): { tool?: LocalToolDefinition; error?: string } {
    const toolDefinition = this.get(id);
    if (!toolDefinition) return { error: 'Unregistered tools cannot be requested.' };
    if (!toolDefinition.validateInput(input)) return { error: 'Tool input does not match the registered schema.' };
    return { tool: toolDefinition };
  }
  mock(id: string): MockResult { return { status: 'mocked', toolId: id, message: 'Phase 2 policy validation passed. No local operation was executed.' }; }
}

export const permissionFor = (tool: LocalToolDefinition): Permission => tool.permission;
export const riskFor = (tool: LocalToolDefinition): ToolRisk => tool.risk;
export const permitted = (tool: LocalToolDefinition, decision: PolicyDecision): boolean => decision.allowed && !decision.requiresConfirmation;

function tool(id: string, title: string, permission: Permission, risk: ToolRisk, validateInput: (value: unknown) => boolean, timeoutMs = 15_000): LocalToolDefinition {
  return { id, title, permission, risk, timeoutMs, cancellable: true, validateInput, validateResult: (value) => object(value) && value.status === 'mocked' };
}
