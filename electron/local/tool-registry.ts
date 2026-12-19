import type { LocalToolDefinition, Permission, PolicyDecision, ToolRisk } from './types';

type ToolInput = Record<string, unknown>;
type MockResult = { status: 'mocked'; toolId: string; message: string };

const object = (value: unknown): value is ToolInput => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const pathInput = (value: unknown): boolean => object(value) && text(value.path);
const appInput = (value: unknown): boolean => object(value) && text(value.application);
const urlInput = (value: unknown): boolean => object(value) && text(value.url) && /^https?:\/\//i.test(value.url as string);
const pairInput = (value: unknown): boolean => object(value) && text(value.source) && text(value.destination);
const searchInput = (value: unknown): boolean => object(value) && text(value.root) && (value.query === undefined || text(value.query));
const notificationInput = (value: unknown): boolean => object(value) && text(value.title) && text(value.body);

const definitions: LocalToolDefinition[] = [
  tool('application.open', 'Open approved application', 'application-control', 'low', appInput),
  tool('application.discover', 'Discover registered or running applications', 'application-control', 'low', (value) => object(value)),
  tool('application.close', 'Close an application', 'application-control', 'confirmation', appInput),
  tool('browser.open-public', 'Open public website', 'browser-automation', 'low', urlInput),
  tool('file.search', 'Search approved directory', 'file-access', 'permission', searchInput),
  tool('file.read-selected', 'Read explicitly selected file', 'file-access', 'permission', pathInput),
  tool('file.create-folder', 'Create folder', 'file-access', 'permission', pathInput),
  tool('file.copy', 'Copy file', 'file-access', 'permission', pairInput),
  tool('file.move', 'Move file', 'file-access', 'permission', pairInput),
  tool('file.rename', 'Rename file', 'file-access', 'permission', pairInput),
  tool('file.delete', 'Delete file', 'file-access', 'confirmation', pathInput),
  tool('system.volume', 'Adjust volume', 'system-control', 'low', (value) => object(value) && typeof value.level === 'number' && value.level >= 0 && value.level <= 100),
  tool('system.info', 'Read local CPU and RAM information', 'system-control', 'low', (value) => object(value)),
  tool('notification.show', 'Show desktop notification', 'application-control', 'low', notificationInput),
  tool('system.sensitive', 'Sensitive system operation', 'system-control', 'confirmation', object),
  tool('reminder.create', 'Create reminder', 'application-control', 'permission', (value) => object(value) && text(value.title)),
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

function tool(id: string, title: string, permission: Permission, risk: ToolRisk, validateInput: (value: unknown) => boolean): LocalToolDefinition {
  return { id, title, permission, risk, timeoutMs: 10_000, cancellable: true, validateInput, validateResult: (value) => object(value) && value.status === 'mocked' };
}
