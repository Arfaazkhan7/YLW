import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type AvatarKind = 'observer' | 'vrm';
export type AiProvider = 'ollama' | 'gemini';
export type YlwPersonality = 'friendly' | 'playful' | 'focused';

export interface AppSettings {
  schemaVersion: 6;
  avatarKind: AvatarKind;
  avatarPath?: string;
  clickThrough: boolean;
  autonomousWalking: boolean;
  mouseFollow: boolean;
  mouseFollowSpeed: number;
  mouseFollowDistance: number;
  aiProvider: AiProvider;
  aiModel: string;
  personality: YlwPersonality;
  conversationHistoryEnabled: boolean;
  longTermMemoryEnabled: boolean;
  avatarScale: number;
  startWithWindows: boolean;
  lastBounds?: { x: number; y: number; width: number; height: number };
  lastAvatarPosition?: { x: number; y: number };
}

const defaults: AppSettings = {
  schemaVersion: 6,
  avatarKind: 'observer',
  clickThrough: false,
  autonomousWalking: true,
  mouseFollow: false,
  mouseFollowSpeed: 92,
  mouseFollowDistance: 155,
  // Llama 3.2 3B is a practical local default for integrated graphics and
  // modest RAM. YLW never downloads models automatically.
  aiProvider: 'ollama',
  aiModel: 'llama3.2:3b',
  personality: 'friendly',
  conversationHistoryEnabled: true,
  longTermMemoryEnabled: false,
  avatarScale: 1,
  startWithWindows: false,
};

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
      schemaVersion: 6,
    };

    next.avatarScale = clamp(Number(next.avatarScale) || 1, 0.7, 1.35);
    next.clickThrough = Boolean(next.clickThrough);
    next.autonomousWalking = Boolean(next.autonomousWalking);
    next.mouseFollow = Boolean(next.mouseFollow);
    next.mouseFollowSpeed = clamp(Number(next.mouseFollowSpeed) || defaults.mouseFollowSpeed, 45, 180);
    next.mouseFollowDistance = clamp(Number(next.mouseFollowDistance) || defaults.mouseFollowDistance, 90, 260);
    next.aiProvider = next.aiProvider === 'gemini' ? 'gemini' : 'ollama';
    next.aiModel = sanitiseModelName(next.aiModel, next.aiProvider === 'gemini' ? 'gemini-2.5-flash' : defaults.aiModel);
    next.personality = next.personality === 'playful' || next.personality === 'focused' ? next.personality : 'friendly';
    next.conversationHistoryEnabled = Boolean(next.conversationHistoryEnabled);
    next.longTermMemoryEnabled = Boolean(next.longTermMemoryEnabled);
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
    const isLegacyAvatarSettings = persistedSchemaVersion !== 2 && persistedSchemaVersion !== 3 && persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6;
    const hasPreviousShortcutSemantics = persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6;
    return {
      ...defaults,
      avatarKind: !isLegacyAvatarSettings && value.avatarKind === 'vrm' && typeof value.avatarPath === 'string' ? 'vrm' : 'observer',
      avatarPath: !isLegacyAvatarSettings && typeof value.avatarPath === 'string' ? value.avatarPath : undefined,
      clickThrough: hasPreviousShortcutSemantics ? false : Boolean(value.clickThrough),
      autonomousWalking: Boolean(value.autonomousWalking),
      mouseFollow: Boolean(value.mouseFollow),
      mouseFollowSpeed: clamp(Number(value.mouseFollowSpeed) || defaults.mouseFollowSpeed, 45, 180),
      mouseFollowDistance: clamp(Number(value.mouseFollowDistance) || defaults.mouseFollowDistance, 90, 260),
      aiProvider: value.aiProvider === 'gemini' ? 'gemini' : 'ollama',
      aiModel: sanitiseModelName(value.aiModel, value.aiProvider === 'gemini' ? 'gemini-2.5-flash' : defaults.aiModel),
      personality: value.personality === 'playful' || value.personality === 'focused' ? value.personality : 'friendly',
      conversationHistoryEnabled: value.conversationHistoryEnabled !== false,
      longTermMemoryEnabled: Boolean(value.longTermMemoryEnabled),
      avatarScale: clamp(Number(value.avatarScale) || 1, 0.7, 1.35),
      startWithWindows: Boolean(value.startWithWindows),
      lastBounds: value.lastBounds && isValidBounds(value.lastBounds) ? value.lastBounds : undefined,
      lastAvatarPosition: value.lastAvatarPosition && isValidAvatarPosition(value.lastAvatarPosition) ? value.lastAvatarPosition : undefined,
      schemaVersion: 6,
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

function isValidBounds(value: NonNullable<AppSettings['lastBounds']>): boolean {
  return [value.x, value.y, value.width, value.height].every(Number.isFinite)
    && value.width >= 220 && value.width <= 900
    && value.height >= 260 && value.height <= 1000;
}

function isValidAvatarPosition(value: NonNullable<AppSettings['lastAvatarPosition']>): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}
