import type { LocalToolDefinition, Permission, PolicyDecision, ToolRisk } from './types';

type ToolInput = Record<string, unknown>;
type MockResult = { status: 'mocked'; toolId: string; message: string };

const object = (value: unknown): value is ToolInput => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const pathInput = (value: unknown): boolean => object(value) && text(value.path);
const appInput = (value: unknown): boolean => object(value) && text(value.application);
const settingsPageInput = (value: unknown): boolean => object(value) && ['system', 'display', 'sound', 'network', 'wifi', 'bluetooth', 'apps', 'storage', 'windows-update', 'privacy'].includes(String(value.page));
const urlInput = (value: unknown): boolean => object(value) && text(value.url) && /^https?:\/\//i.test(value.url as string);
const browserOpenInput = (value: unknown): boolean => object(value) && urlInput(value) && (value.browser === undefined || value.browser === 'chrome' || value.browser === 'edge') && (value.profileId === undefined || (typeof value.profileId === 'string' && value.profileId.length <= 120 && !/[\\/:\u0000-\u001f]/.test(value.profileId)));
const browserInput = (value: unknown): boolean => object(value) && (value.browser === 'chrome' || value.browser === 'edge') && (value.handle === undefined || safeHandle(value.handle));
const browserTabInput = (value: unknown): boolean => browserInput(value) && text((value as ToolInput).titlePrefix) && String((value as ToolInput).titlePrefix).length <= 100;
const publicVideoText = (value: unknown): boolean => typeof value === 'string' && value.trim().length >= 2 && value.length <= 120 && !/[\\\r\n]/.test(value) && !/[a-zA-Z]:\//.test(value);
const pairInput = (value: unknown): boolean => object(value) && text(value.source) && text(value.destination);
const archiveExtractInput = (value: unknown): boolean => pairInput(value) && typeof (value as ToolInput).source === 'string' && /\.zip$/i.test((value as ToolInput).source as string);
const downloadInput = (value: unknown): boolean => object(value) && text(value.url) && /^https:\/\//i.test(value.url as string) && text(value.path) && (value.expectedSha256 === undefined || typeof value.expectedSha256 === 'string' && /^[a-f0-9]{64}$/i.test(value.expectedSha256));
const documentInput = (value: unknown): boolean => object(value) && ['docx', 'xlsx', 'pptx', 'pdf'].includes(String(value.format)) && text(value.path) && text(value.title) && String(value.title).length <= 180 && (value.content === undefined || typeof value.content === 'string' && value.content.length <= 100_000) && (value.rows === undefined || Array.isArray(value.rows) && value.rows.length <= 1_000 && value.rows.every((row) => Array.isArray(row) && row.length <= 50 && row.every((cell) => cell === null || typeof cell === 'string' && cell.length <= 10_000 || typeof cell === 'number' && Number.isFinite(cell) || typeof cell === 'boolean'))) && (value.formulas === undefined || Array.isArray(value.formulas) && value.formulas.length <= 500 && value.formulas.every((item) => object(item) && typeof item.cell === 'string' && /^[A-Z]{1,3}[1-9][0-9]{0,3}$/i.test(item.cell) && typeof item.formula === 'string' && item.formula.length <= 200 && /^[=A-Z0-9_$()+*/.,:-]+$/i.test(item.formula))) && (value.slides === undefined || Array.isArray(value.slides) && value.slides.length <= 40 && value.slides.every((slide) => object(slide) && text(slide.title) && typeof slide.title === 'string' && slide.title.length <= 180 && typeof slide.body === 'string' && slide.body.length <= 8_000));
const documentConvertInput = (value: unknown): boolean => object(value) && text(value.source) && text(value.destination) && /\.docx$/i.test(String(value.source)) && /\.pdf$/i.test(String(value.destination));
const searchInput = (value: unknown): boolean => object(value) && text(value.root) && (value.query === undefined || text(value.query));
const discoverFileInput = (value: unknown): boolean => object(value) && (value.query === undefined || typeof value.query === 'string' && value.query.length <= 120) && (value.extension === undefined || typeof value.extension === 'string' && /^\.[a-z0-9]{1,10}$/i.test(value.extension)) && (value.extensions === undefined || Array.isArray(value.extensions) && value.extensions.length > 0 && value.extensions.length <= 16 && value.extensions.every((extension) => typeof extension === 'string' && /^\.[a-z0-9]{1,10}$/i.test(extension))) && (value.latest === undefined || typeof value.latest === 'boolean') && (value.select === undefined || typeof value.select === 'boolean');
const notificationInput = (value: unknown): boolean => object(value) && text(value.title) && text(value.body);
const safeHandle = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const targetInput = (value: unknown): boolean => object(value) && (
  (text(value.automationId) && (value.automationId as string).length <= 256)
  || (text(value.name) && (value.name as string).length <= 256)
  || ['button', 'checkbox', 'edit', 'hyperlink', 'listitem', 'menuitem', 'tabitem', 'text', 'window'].includes(String(value.controlType))
);
const optionalHandle = (value: ToolInput): boolean => value.handle === undefined || safeHandle(value.handle);
const automationInspection = (value: unknown): boolean => object(value) && optionalHandle(value) && (value.maxElements === undefined || (safeHandle(value.maxElements) && (value.maxElements as number) <= 200));
const automationTarget = (value: unknown): boolean => object(value) && optionalHandle(value) && targetInput(value.target);
const automationValue = (value: unknown): boolean => automationTarget(value) && typeof (value as ToolInput).text === 'string' && ((value as ToolInput).text as string).length <= 2_000;
const automationScroll = (value: unknown): boolean => object(value) && optionalHandle(value) && (value.target === undefined || targetInput(value.target)) && (value.direction === undefined || ['up', 'down', 'left', 'right'].includes(String(value.direction))) && (value.amount === undefined || ['small', 'large'].includes(String(value.amount)));
const automationWindowState = (value: unknown): boolean => automationTarget(value) && ['minimize', 'maximize', 'normal'].includes(String((value as ToolInput).windowState));
const automationVerificationInput = (value: unknown): boolean => object(value) && targetInput(value.target) && (typeof value.name === 'string' && value.name.length <= 256 || typeof value.value === 'string' && value.value.length <= 256 || typeof value.selected === 'boolean');
const automationClick = (value: unknown): boolean => automationTarget(value) && automationVerificationInput((value as ToolInput).verification);
const automationDragDrop = (value: unknown): boolean => automationTarget(value) && targetInput((value as ToolInput).destinationTarget) && automationVerificationInput((value as ToolInput).verification);
const automationInvoke = (value: unknown): boolean => automationTarget(value) && automationVerificationInput((value as ToolInput).verification);
const automationKeyChord = (value: unknown): boolean => {
  if (!automationTarget(value) || !automationVerificationInput((value as ToolInput).verification) || !Array.isArray((value as ToolInput).keys)) return false;
  const keys = (value as ToolInput).keys as unknown[];
  if (keys.length < 1 || keys.length > 4 || !keys.every((key) => typeof key === 'string' && /^(?:CTRL|CONTROL|SHIFT|ALT|ENTER|TAB|ESC|SPACE|BACKSPACE|DELETE|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|[A-Z0-9]|F(?:[1-9]|1[0-2]))$/i.test(key))) return false;
  const modifiers = keys.slice(0, -1).map((key) => String(key).toUpperCase());
  if (modifiers.some((key) => !['CTRL', 'CONTROL', 'SHIFT', 'ALT'].includes(key)) || new Set(modifiers.map((key) => key === 'CONTROL' ? 'CTRL' : key)).size !== modifiers.length) return false;
  const terminal = String(keys.at(-1)).toUpperCase();
  return !['CTRL', 'CONTROL', 'SHIFT', 'ALT'].includes(terminal) && !(modifiers.includes('ALT') && terminal === 'TAB');
};

const inputSchemas: Record<string, string> = {
  'application.open': '{application:string}', 'application.open-project': '{path:string}', 'application.discover': '{}', 'application.list-windows': '{}',
  'perception.capture-screen': '{}', 'application.switch': '{application:string}', 'application.close': '{application:string}',
  'browser.open-public': '{url:http-or-https URL,browser?:chrome|edge,profileId?:safe profile name}', 'browser.discover-profiles': '{browser?:chrome|edge}',
  'browser.list-tabs': '{browser:chrome|edge,handle?:positive window handle}', 'browser.new-tab': '{browser:chrome|edge,handle?:positive window handle}',
  'browser.navigate': '{browser:chrome|edge,handle?:positive window handle,url:http-or-https URL,expectedTitle?:string}',
  'browser.select-tab': '{browser:chrome|edge,handle?:positive window handle,titlePrefix:string}', 'browser.close-tab': '{browser:chrome|edge,handle?:positive window handle,titlePrefix:string}',
  'browser.youtube-search': '{browser:chrome|edge,handle?:positive window handle,query:public search text}', 'browser.youtube-play-first': '{browser:chrome|edge,handle?:positive window handle}',
  'browser.youtube-play-video': '{browser:chrome|edge,handle?:positive window handle,titlePrefix:public video title}', 'browser.youtube-latest': '{browser:chrome|edge,handle?:positive window handle,channel:public channel name}',
  'media.current': '{}', 'media.play': '{}', 'media.pause': '{}', 'media.toggle': '{}',
  'file.search': '{root:approved directory,query?:string}', 'file.discover': '{query?:string,extension?:.ext,extensions?:string[],latest?:boolean,select?:boolean}',
  'file.read-selected': '{path:approved file path}', 'file.download': '{url:https URL,path:approved destination,expectedSha256?:64 hex chars}',
  'document.create': '{format:docx|xlsx|pptx|pdf,path:string,title:string,content?:string,rows?:Array<Array<string|number|boolean|null>>,formulas?:Array<{cell:A1-style reference,formula:string}>,slides?:Array<{title:string,body:string}>}',
  'document.convert-to-pdf': '{source:approved .docx path,destination:approved .pdf path}', 'file.create-folder': '{path:approved new folder path}',
  'archive.extract-zip': '{source:approved .zip path,destination:new approved folder path}',
  'file.create-empty': '{path:approved new file path}', 'file.open': '{path:approved file or folder path}', 'file.copy': '{source:approved file path,destination:new file path}',
  'file.move': '{source:approved file path,destination:new path}', 'file.rename': '{source:approved path,destination:new path}', 'file.delete': '{path:approved item path}',
  'system.volume': '{level:number 0..100}', 'system.info': '{}', 'system.open-settings': '{page:system|display|sound|network|wifi|bluetooth|apps|storage|windows-update|privacy}',
  'notification.show': '{title:string,body:string}', 'automation.inspect-foreground': '{handle?:positive window handle,maxElements?:1..200}',
  'automation.inspect-screen': '{handle?:positive window handle,maxElements?:1..200}', 'automation.inspect-controls': '{handle?:positive window handle,maxElements?:1..200}',
  'automation.focus-window': '{handle?:positive window handle}', 'automation.invoke': '{target:{automationId?:string,name?:string,controlType?:supported type},verification:{target,one of name|value|selected}}',
  'automation.set-value': '{target:{automationId?:string,name?:string,controlType?:supported type},text:string,verification:{target,one of name|value|selected}}',
  'automation.scroll': '{handle?:positive window handle,target?:accessible target,direction?:up|down|left|right,amount?:small|large}',
  'automation.select-tab': '{handle?:positive window handle,target:accessible target}', 'automation.window-state': '{handle?:positive window handle,target:accessible target,windowState:minimize|maximize|normal}',
  'automation.move-pointer': '{handle?:positive window handle,target:accessible target}',
  'automation.click': '{handle?:positive window handle,target:accessible target,verification:{target,one of name|value|selected}}',
  'automation.drag-drop': '{handle?:positive window handle,target:accessible target,destinationTarget:accessible target,verification:{target,one of name|value|selected}}',
  'automation.key-chord': '{handle?:positive window handle,target:accessible target,keys:1..4 allowed key names,verification:{target,one of name|value|selected}}',
  'system.sensitive': 'Blocked; never propose.', 'reminder.create': '{title:string,dueAt:epoch milliseconds,recurrence?:daily}', 'reminder.list': '{}',
  'reminder.edit': '{id:string,title:string,dueAt:epoch milliseconds,recurrence?:daily}', 'reminder.cancel': '{id?:string,title?:string}',
};

const definitions: LocalToolDefinition[] = [
  tool('application.open', 'Open approved application through Windows Search', 'application-control', 'confirmation', appInput),
  tool('application.open-project', 'Open an approved project in Visual Studio Code', 'application-control', 'low', pathInput),
  tool('application.discover', 'Discover registered or running applications', 'application-control', 'low', (value) => object(value)),
  tool('application.list-windows', 'List visible local windows', 'application-control', 'low', (value) => object(value)),
  tool('perception.capture-screen', 'Capture the authorized primary display once and run local English OCR', 'screen-capture', 'permission', (value) => object(value), 45_000),
  tool('application.switch', 'Focus a unique approved application window', 'application-control', 'low', appInput),
  tool('application.close', 'Close an application', 'application-control', 'confirmation', appInput),
  tool('browser.open-public', 'Open public website', 'browser-automation', 'low', browserOpenInput),
  tool('browser.discover-profiles', 'List local Chrome and Edge profile identifiers', 'browser-automation', 'permission', (value) => object(value)),
  tool('browser.list-tabs', 'List accessible browser tabs', 'browser-automation', 'permission', browserInput),
  tool('browser.new-tab', 'Open a blank browser tab', 'browser-automation', 'confirmation', browserInput),
  tool('browser.navigate', 'Navigate an identified browser window through its visible address bar', 'browser-automation', 'confirmation', (value) => browserInput(value) && urlInput(value) && ((value as ToolInput).expectedTitle === undefined || (text((value as ToolInput).expectedTitle) && String((value as ToolInput).expectedTitle).length <= 100))),
  tool('browser.select-tab', 'Select a uniquely identified browser tab', 'browser-automation', 'confirmation', browserTabInput),
  tool('browser.close-tab', 'Close a uniquely identified browser tab', 'browser-automation', 'confirmation', browserTabInput),
  tool('browser.youtube-search', 'Search public YouTube results through the visible browser address bar', 'browser-automation', 'confirmation', (value) => browserInput(value) && publicVideoText((value as ToolInput).query), 30_000),
  tool('browser.youtube-play-first', 'Play the first visible public YouTube search result through its accessible control', 'browser-automation', 'confirmation', browserInput, 30_000),
  tool('browser.youtube-play-video', 'Open a uniquely identified public YouTube video through its accessible control', 'browser-automation', 'confirmation', (value) => browserInput(value) && publicVideoText((value as ToolInput).titlePrefix), 30_000),
  tool('browser.youtube-latest', 'Find and play the latest visible video from a unique public channel', 'browser-automation', 'permission', (value) => browserInput(value) && publicVideoText((value as ToolInput).channel), 60_000),
  tool('media.current', 'Read the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.play', 'Play the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.pause', 'Pause the current Windows media session', 'media-awareness', 'permission', object),
  tool('media.toggle', 'Toggle the current Windows media session', 'media-awareness', 'permission', object),
  tool('file.search', 'Search approved directory', 'file-access', 'permission', searchInput),
  tool('file.discover', 'Find matching items in approved directories', 'file-access', 'permission', discoverFileInput, 20_000),
  tool('file.read-selected', 'Read explicitly selected file', 'file-access', 'permission', pathInput),
  tool('file.download', 'Download a public HTTPS file into an approved directory and verify its size and SHA-256', 'file-access', 'permission', downloadInput, 120_000),
  tool('document.create', 'Create and verify a formatted Word, Excel, PowerPoint, or PDF document', 'file-access', 'permission', documentInput, 30_000),
  tool('document.convert-to-pdf', 'Convert an approved Word document to PDF and verify extracted document text', 'file-access', 'permission', documentConvertInput, 30_000),
  tool('archive.extract-zip', 'Safely extract a bounded ZIP archive into a new approved folder', 'file-access', 'permission', archiveExtractInput, 30_000),
  tool('file.create-folder', 'Create folder', 'file-access', 'permission', pathInput),
  tool('file.create-empty', 'Create empty file without overwrite', 'file-access', 'permission', pathInput),
  tool('file.open', 'Open an approved file or folder after explicit confirmation', 'file-access', 'confirmation', pathInput),
  tool('file.copy', 'Copy file', 'file-access', 'permission', pairInput),
  tool('file.move', 'Move file', 'file-access', 'permission', pairInput),
  tool('file.rename', 'Rename file', 'file-access', 'permission', pairInput),
  tool('file.delete', 'Move approved item to recycle bin', 'file-access', 'confirmation', pathInput),
  tool('system.volume', 'Adjust volume', 'system-control', 'low', (value) => object(value) && typeof value.level === 'number' && value.level >= 0 && value.level <= 100),
  tool('system.info', 'Read local CPU and RAM information', 'system-control', 'low', (value) => object(value)),
  tool('system.open-settings', 'Open an approved Windows Settings page and verify its window', 'system-control', 'low', settingsPageInput),
  tool('notification.show', 'Show desktop notification', 'application-control', 'low', notificationInput),
  // Generic UI invocation and text entry can submit or alter data. They are
  // deliberately confirmation-gated even though the native helper validates
  // patterns and never accepts screen coordinates or shell commands.
  tool('automation.inspect-foreground', 'Inspect foreground window metadata', 'application-control', 'low', automationInspection),
  tool('automation.inspect-screen', 'Inspect accessible controls in the foreground window on explicit request', 'application-control', 'permission', automationInspection),
  tool('automation.inspect-controls', 'Inspect accessible controls in a window', 'application-control', 'permission', automationInspection),
  tool('automation.focus-window', 'Focus an accessible window', 'application-control', 'low', (value) => object(value) && optionalHandle(value)),
  tool('automation.invoke', 'Invoke an identified accessible control and verify the requested postcondition', 'application-control', 'confirmation', automationInvoke),
  tool('automation.set-value', 'Enter text into an identified non-sensitive control', 'application-control', 'confirmation', automationValue),
  tool('automation.scroll', 'Scroll an identified accessible control', 'application-control', 'confirmation', automationScroll),
  // Selecting an application tab can trigger a state-changing action just like
  // a mouse click, so it always receives its own confirmation.
  tool('automation.select-tab', 'Select an identified accessible tab', 'application-control', 'confirmation', automationTarget),
  tool('automation.window-state', 'Change an identified window state', 'application-control', 'confirmation', automationWindowState),
  tool('automation.move-pointer', 'Move the Windows pointer to the center of a freshly located accessible control', 'application-control', 'confirmation', automationTarget),
  tool('automation.click', 'Click a freshly located accessible control and verify the requested postcondition', 'application-control', 'confirmation', automationClick),
  tool('automation.drag-drop', 'Drag between freshly located accessible controls and verify the requested postcondition', 'application-control', 'confirmation', automationDragDrop),
  tool('automation.key-chord', 'Send an allowed keyboard chord within the observed foreground application and verify the requested postcondition', 'application-control', 'confirmation', automationKeyChord),
  tool('system.sensitive', 'Sensitive system operation', 'system-control', 'confirmation', object),
  tool('reminder.create', 'Create local reminder', 'application-control', 'permission', (value) => object(value) && text(value.title) && typeof value.dueAt === 'number' && Number.isSafeInteger(value.dueAt) && (value.recurrence === undefined || value.recurrence === 'daily')),
  tool('reminder.list', 'List local reminders', 'application-control', 'low', object),
  tool('reminder.edit', 'Edit local reminder', 'application-control', 'permission', (value) => object(value) && text(value.id) && text(value.title) && typeof value.dueAt === 'number' && Number.isSafeInteger(value.dueAt) && (value.recurrence === undefined || value.recurrence === 'daily')),
  tool('reminder.cancel', 'Cancel local reminder', 'application-control', 'permission', (value) => object(value) && (text(value.id) || text(value.title))),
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
  return { id, title, permission, risk, timeoutMs, cancellable: true, inputSchema: inputSchemas[id] ?? '{}', validateInput, validateResult: (value) => object(value) && value.status === 'mocked' };
}
