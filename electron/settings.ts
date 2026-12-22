import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type AvatarKind = 'observer' | 'vrm';
export type AiProvider = 'vireonix';
export type YlwPersonality = 'friendly' | 'playful' | 'focused';
export type ExecutionMode = 'cursor' | 'automation';

export interface AppSettings {
  schemaVersion: 10;
  avatarKind: AvatarKind;
  avatarPath?: string;
  clickThrough: boolean;
  autonomousWalking: boolean;
  mouseFollow: boolean;
  mouseFollowSpeed: number;
  mouseFollowDistance: number;
  aiProvider: AiProvider;
  aiModel: string;
  geminiBackupEnabled: boolean;
  geminiModel: string;
  personality: YlwPersonality;
  conversationHistoryEnabled: boolean;
  longTermMemoryEnabled: boolean;
  fileAccessEnabled: boolean;
  browserAutomationEnabled: boolean;
  mediaAwarenessEnabled: boolean;
  watchTogetherEnabled: boolean;
  activeWindowAwarenessEnabled: boolean;
  focusModeEnabled: boolean;
  interactionFrequency: 'low' | 'normal' | 'high';
  applicationControlEnabled: boolean;
  executionMode: ExecutionMode;
  screenCaptureEnabled: boolean;
  visualTaskActionBudget: number;
  microphoneAccessEnabled: boolean;
  allowedDirectories: string[];
  localActivityHistoryEnabled: boolean;
  confirmationPreference: 'always' | 'summary';
  speechEnabled: boolean;
  speechVoiceUri?: string;
  speechRate: number;
  speechVolume: number;
  speechMuted: boolean;
  autonomousBehaviourEnabled: boolean;
  quietMode: boolean;
  humourFrequency: 'low' | 'normal' | 'high';
  pushToTalkShortcut: string;
  whisperExecutablePath?: string;
  whisperModelPath?: string;
  avatarScale: number;
  startWithWindows: boolean;
  lastBounds?: { x: number; y: number; width: number; height: number };
  lastAvatarPosition?: { x: number; y: number };
}

const defaults: AppSettings = {
  schemaVersion: 10,
  avatarKind: 'observer',
  clickThrough: false,
  autonomousWalking: true,
  mouseFollow: false,
  mouseFollowSpeed: 92,
  mouseFollowDistance: 155,
  // Vireonix currently exposes one public routed model. No local model is
  // bundled, downloaded, or started by YLW.
  aiProvider: 'vireonix',
  aiModel: 'auto',
  geminiBackupEnabled: false,
  geminiModel: 'gemini-2.5-flash',
  personality: 'friendly',
  conversationHistoryEnabled: true,
  longTermMemoryEnabled: false,
  fileAccessEnabled: false,
  browserAutomationEnabled: false,
  mediaAwarenessEnabled: false,
  watchTogetherEnabled: false,
  activeWindowAwarenessEnabled: false,
  focusModeEnabled: false,
  interactionFrequency: 'low',
  applicationControlEnabled: false,
  executionMode: 'cursor',
  screenCaptureEnabled: false,
  visualTaskActionBudget: 12,
  microphoneAccessEnabled: false,
  allowedDirectories: [],
  localActivityHistoryEnabled: true,
  confirmationPreference: 'always',
  speechEnabled: true,
  speechRate: 1,
  speechVolume: 0.85,
  speechMuted: false,
  autonomousBehaviourEnabled: true,
  quietMode: false,
  humourFrequency: 'normal',
  pushToTalkShortcut: 'CommandOrControl+Shift+Space',
  whisperExecutablePath: findVoiceExecutable(),
  whisperModelPath: findVoiceModel(),
  avatarScale: 1,
  startWithWindows: false,
};

function findVoiceExecutable(): string | undefined {
  const root = process.env.LOCALAPPDATA;
  if (!root) return undefined;
  const candidates = [join(root, 'YLW', 'voice', 'Release', 'whisper-cli.exe'), join(root, 'YLW', 'voice', 'whisper-cli.exe')];
  return candidates.find((path) => existsSync(path));
}

function findVoiceModel(): string | undefined {
  const path = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'YLW', 'voice', 'ggml-base.bin') : '';
  return path && existsSync(path) ? path : undefined;
}

/** Deliberately tiny JSON store: no cloud sync and no third-party telemetry. */
export class SettingsStore {
  private readonly filePath: string;
  private value: AppSettings;

  constructor() {
    this.filePath = join(app.getPath('userData'), 'ylw-settings.json');
    this.value = this.read();
  }

  get(): AppSettings {
    return {
      ...this.value,
      lastBounds: this.value.lastBounds && { ...this.value.lastBounds },
      lastAvatarPosition: this.value.lastAvatarPosition && { ...this.value.lastAvatarPosition },
    };
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const next: AppSettings = {
      ...this.value,
      ...patch,
      schemaVersion: 10,
    };

    next.avatarScale = clamp(Number(next.avatarScale) || 1, 0.7, 1.35);
    next.clickThrough = Boolean(next.clickThrough);
    next.autonomousWalking = Boolean(next.autonomousWalking);
    next.mouseFollow = Boolean(next.mouseFollow);
    next.mouseFollowSpeed = clamp(Number(next.mouseFollowSpeed) || defaults.mouseFollowSpeed, 45, 180);
    next.mouseFollowDistance = clamp(Number(next.mouseFollowDistance) || defaults.mouseFollowDistance, 90, 260);
    next.aiProvider = 'vireonix';
    next.aiModel = 'auto';
    next.geminiBackupEnabled = Boolean(next.geminiBackupEnabled);
    next.geminiModel = sanitiseModelName(next.geminiModel, defaults.geminiModel);
    next.personality = next.personality === 'playful' || next.personality === 'focused' ? next.personality : 'friendly';
    next.conversationHistoryEnabled = Boolean(next.conversationHistoryEnabled);
    next.longTermMemoryEnabled = Boolean(next.longTermMemoryEnabled);
    next.fileAccessEnabled = Boolean(next.fileAccessEnabled);
    next.browserAutomationEnabled = Boolean(next.browserAutomationEnabled);
    next.mediaAwarenessEnabled = Boolean(next.mediaAwarenessEnabled);
    next.watchTogetherEnabled = Boolean(next.watchTogetherEnabled) && next.mediaAwarenessEnabled;
    next.activeWindowAwarenessEnabled = Boolean(next.activeWindowAwarenessEnabled);
    next.focusModeEnabled = Boolean(next.focusModeEnabled);
    next.interactionFrequency = next.interactionFrequency === 'normal' || next.interactionFrequency === 'high' ? next.interactionFrequency : 'low';
    next.applicationControlEnabled = Boolean(next.applicationControlEnabled);
    next.executionMode = next.executionMode === 'automation' ? 'automation' : 'cursor';
    next.screenCaptureEnabled = Boolean(next.screenCaptureEnabled);
    next.visualTaskActionBudget = clamp(Math.round(Number(next.visualTaskActionBudget) || defaults.visualTaskActionBudget), 4, 24);
    next.microphoneAccessEnabled = Boolean(next.microphoneAccessEnabled);
    next.allowedDirectories = sanitiseDirectories(next.allowedDirectories);
    next.localActivityHistoryEnabled = Boolean(next.localActivityHistoryEnabled);
    next.confirmationPreference = next.confirmationPreference === 'summary' ? 'summary' : 'always';
    next.speechEnabled = Boolean(next.speechEnabled);
    next.speechVoiceUri = typeof next.speechVoiceUri === 'string' && next.speechVoiceUri.length <= 300 ? next.speechVoiceUri : undefined;
    next.speechRate = clamp(Number(next.speechRate) || 1, 0.7, 1.4);
    next.speechVolume = clamp(Number(next.speechVolume) || defaults.speechVolume, 0, 1);
    next.speechMuted = Boolean(next.speechMuted);
    next.autonomousBehaviourEnabled = Boolean(next.autonomousBehaviourEnabled);
    next.quietMode = Boolean(next.quietMode);
    next.humourFrequency = next.humourFrequency === 'low' || next.humourFrequency === 'high' ? next.humourFrequency : 'normal';
    next.pushToTalkShortcut = sanitiseShortcut(next.pushToTalkShortcut);
    next.whisperExecutablePath = sanitiseLocalPath(next.whisperExecutablePath, '.exe');
    next.whisperModelPath = sanitiseLocalPath(next.whisperModelPath, '.bin', '.gguf');
    next.startWithWindows = Boolean(next.startWithWindows);
    next.avatarKind = next.avatarKind === 'vrm' && next.avatarPath ? 'vrm' : 'observer';
    if (next.avatarKind === 'observer') delete next.avatarPath;
    if (next.lastBounds && !isValidBounds(next.lastBounds)) delete next.lastBounds;
    if (next.lastAvatarPosition && !isValidAvatarPosition(next.lastAvatarPosition)) delete next.lastAvatarPosition;

    this.value = next;
    this.write();
    return this.get();
  }

  private read(): AppSettings {
    try {
      if (!existsSync(this.filePath)) return { ...defaults };
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<AppSettings>;
      return this.sanitise(parsed);
    } catch {
      return { ...defaults };
    }
  }

  private sanitise(value: Partial<AppSettings>): AppSettings {
    // Schema 1 pointed at the manually reconstructed YLW avatar. Schema 4
    // changes Ctrl+Shift+Y from a click-through toggle into show/hide, so a
    // prior click-through preference must not make the new body-click controls
    // unreachable on the first updated launch.
    const persistedSchemaVersion = (value as { schemaVersion?: number }).schemaVersion;
    const isLegacyAvatarSettings = persistedSchemaVersion !== 2 && persistedSchemaVersion !== 3 && persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6 && persistedSchemaVersion !== 7 && persistedSchemaVersion !== 8 && persistedSchemaVersion !== 9 && persistedSchemaVersion !== 10;
    const hasPreviousShortcutSemantics = persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6 && persistedSchemaVersion !== 7 && persistedSchemaVersion !== 8 && persistedSchemaVersion !== 9 && persistedSchemaVersion !== 10;
    // An old Ollama selection becomes Vireonix automatically. A prior manual
    // Gemini selection retains its model name, but does not enable paid-cloud
    // fallback without the user's explicit new consent.
    const legacyProvider = (value as { aiProvider?: unknown }).aiProvider;
    const legacyGeminiModel = legacyProvider === 'gemini' ? value.aiModel : value.geminiModel;
    return {
      ...defaults,
      avatarKind: !isLegacyAvatarSettings && value.avatarKind === 'vrm' && typeof value.avatarPath === 'string' ? 'vrm' : 'observer',
      avatarPath: !isLegacyAvatarSettings && typeof value.avatarPath === 'string' ? value.avatarPath : undefined,
      clickThrough: hasPreviousShortcutSemantics ? false : Boolean(value.clickThrough),
      autonomousWalking: Boolean(value.autonomousWalking),
      mouseFollow: Boolean(value.mouseFollow),
      mouseFollowSpeed: clamp(Number(value.mouseFollowSpeed) || defaults.mouseFollowSpeed, 45, 180),
      mouseFollowDistance: clamp(Number(value.mouseFollowDistance) || defaults.mouseFollowDistance, 90, 260),
      aiProvider: 'vireonix',
      aiModel: 'auto',
      // Backup consent was introduced in schema 7 and must survive all later
      // settings migrations and ordinary application restarts.
      geminiBackupEnabled: typeof persistedSchemaVersion === 'number' && persistedSchemaVersion >= 7 && persistedSchemaVersion <= 10 && Boolean(value.geminiBackupEnabled),
      geminiModel: sanitiseModelName(legacyGeminiModel, defaults.geminiModel),
      personality: value.personality === 'playful' || value.personality === 'focused' ? value.personality : 'friendly',
      conversationHistoryEnabled: value.conversationHistoryEnabled !== false,
      longTermMemoryEnabled: Boolean(value.longTermMemoryEnabled),
      fileAccessEnabled: Boolean(value.fileAccessEnabled),
      browserAutomationEnabled: Boolean(value.browserAutomationEnabled),
      mediaAwarenessEnabled: Boolean(value.mediaAwarenessEnabled),
      watchTogetherEnabled: Boolean(value.watchTogetherEnabled) && Boolean(value.mediaAwarenessEnabled),
      activeWindowAwarenessEnabled: Boolean(value.activeWindowAwarenessEnabled),
      focusModeEnabled: Boolean(value.focusModeEnabled),
      interactionFrequency: value.interactionFrequency === 'normal' || value.interactionFrequency === 'high' ? value.interactionFrequency : 'low',
      applicationControlEnabled: Boolean(value.applicationControlEnabled),
      executionMode: value.executionMode === 'automation' ? 'automation' : 'cursor',
      screenCaptureEnabled: Boolean(value.screenCaptureEnabled),
      visualTaskActionBudget: clamp(Math.round(Number(value.visualTaskActionBudget) || defaults.visualTaskActionBudget), 4, 24),
      microphoneAccessEnabled: Boolean(value.microphoneAccessEnabled),
      allowedDirectories: sanitiseDirectories(value.allowedDirectories),
      localActivityHistoryEnabled: value.localActivityHistoryEnabled !== false,
      confirmationPreference: value.confirmationPreference === 'summary' ? 'summary' : 'always',
      speechEnabled: value.speechEnabled !== false,
      speechVoiceUri: typeof value.speechVoiceUri === 'string' && value.speechVoiceUri.length <= 300 ? value.speechVoiceUri : undefined,
      speechRate: clamp(Number(value.speechRate) || 1, 0.7, 1.4),
      speechVolume: clamp(Number(value.speechVolume) || defaults.speechVolume, 0, 1),
      speechMuted: Boolean(value.speechMuted),
      autonomousBehaviourEnabled: value.autonomousBehaviourEnabled !== false,
      quietMode: Boolean(value.quietMode),
      humourFrequency: value.humourFrequency === 'low' || value.humourFrequency === 'high' ? value.humourFrequency : 'normal',
      pushToTalkShortcut: sanitiseShortcut(value.pushToTalkShortcut),
      whisperExecutablePath: sanitiseLocalPath(value.whisperExecutablePath, '.exe') ?? defaults.whisperExecutablePath,
      whisperModelPath: sanitiseLocalPath(value.whisperModelPath, '.bin', '.gguf') ?? defaults.whisperModelPath,
      avatarScale: clamp(Number(value.avatarScale) || 1, 0.7, 1.35),
      startWithWindows: Boolean(value.startWithWindows),
      lastBounds: value.lastBounds && isValidBounds(value.lastBounds) ? value.lastBounds : undefined,
      lastAvatarPosition: value.lastAvatarPosition && isValidAvatarPosition(value.lastAvatarPosition) ? value.lastAvatarPosition : undefined,
      schemaVersion: 10,
    };
  }

  private write(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.value, null, 2), 'utf8');
    renameSync(temporary, this.filePath);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sanitiseModelName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const candidate = value.trim();
  // A model name is data passed to a provider, never a shell command.
  return /^[a-zA-Z0-9._:/-]{1,120}$/.test(candidate) ? candidate : fallback;
}

function sanitiseDirectories(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((path): path is string => typeof path === 'string' && path.length > 0 && path.length <= 1024))].slice(0, 12);
}

function sanitiseShortcut(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z+]+$/.test(value) && value.length <= 80 ? value : defaults.pushToTalkShortcut;
}
function sanitiseLocalPath(value: unknown, ...extensions: string[]): string | undefined {
  if (typeof value !== 'string' || value.length > 1024) return undefined;
  const candidate = value.trim();
  return extensions.some((extension) => candidate.toLowerCase().endsWith(extension)) ? candidate : undefined;
}

function isValidBounds(value: NonNullable<AppSettings['lastBounds']>): boolean {
  return [value.x, value.y, value.width, value.height].every(Number.isFinite)
    && value.width >= 220 && value.width <= 900
    && value.height >= 260 && value.height <= 1000;
}

function isValidAvatarPosition(value: NonNullable<AppSettings['lastAvatarPosition']>): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}
