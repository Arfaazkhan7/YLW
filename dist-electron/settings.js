"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsStore = void 0;
const electron_1 = require("electron");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const defaults = {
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
function findVoiceExecutable() {
    const root = process.env.LOCALAPPDATA;
    if (!root)
        return undefined;
    const candidates = [(0, node_path_1.join)(root, 'YLW', 'voice', 'Release', 'whisper-cli.exe'), (0, node_path_1.join)(root, 'YLW', 'voice', 'whisper-cli.exe')];
    return candidates.find((path) => (0, node_fs_1.existsSync)(path));
}
function findVoiceModel() {
    const path = process.env.LOCALAPPDATA ? (0, node_path_1.join)(process.env.LOCALAPPDATA, 'YLW', 'voice', 'ggml-base.bin') : '';
    return path && (0, node_fs_1.existsSync)(path) ? path : undefined;
}
/** Deliberately tiny JSON store: no cloud sync and no third-party telemetry. */
class SettingsStore {
    filePath;
    value;
    constructor() {
        this.filePath = (0, node_path_1.join)(electron_1.app.getPath('userData'), 'ylw-settings.json');
        this.value = this.read();
    }
    get() {
        return {
            ...this.value,
            lastBounds: this.value.lastBounds && { ...this.value.lastBounds },
            lastAvatarPosition: this.value.lastAvatarPosition && { ...this.value.lastAvatarPosition },
        };
    }
    update(patch) {
        const next = {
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
        if (next.avatarKind === 'observer')
            delete next.avatarPath;
        if (next.lastBounds && !isValidBounds(next.lastBounds))
            delete next.lastBounds;
        if (next.lastAvatarPosition && !isValidAvatarPosition(next.lastAvatarPosition))
            delete next.lastAvatarPosition;
        this.value = next;
        this.write();
        return this.get();
    }
    read() {
        try {
            if (!(0, node_fs_1.existsSync)(this.filePath))
                return { ...defaults };
            const parsed = JSON.parse((0, node_fs_1.readFileSync)(this.filePath, 'utf8'));
            return this.sanitise(parsed);
        }
        catch {
            return { ...defaults };
        }
    }
    sanitise(value) {
        // Schema 1 pointed at the manually reconstructed YLW avatar. Schema 4
        // changes Ctrl+Shift+Y from a click-through toggle into show/hide, so a
        // prior click-through preference must not make the new body-click controls
        // unreachable on the first updated launch.
        const persistedSchemaVersion = value.schemaVersion;
        const isLegacyAvatarSettings = persistedSchemaVersion !== 2 && persistedSchemaVersion !== 3 && persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6 && persistedSchemaVersion !== 7 && persistedSchemaVersion !== 8 && persistedSchemaVersion !== 9 && persistedSchemaVersion !== 10;
        const hasPreviousShortcutSemantics = persistedSchemaVersion !== 4 && persistedSchemaVersion !== 5 && persistedSchemaVersion !== 6 && persistedSchemaVersion !== 7 && persistedSchemaVersion !== 8 && persistedSchemaVersion !== 9 && persistedSchemaVersion !== 10;
        // An old Ollama selection becomes Vireonix automatically. A prior manual
        // Gemini selection retains its model name, but does not enable paid-cloud
        // fallback without the user's explicit new consent.
        const legacyProvider = value.aiProvider;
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
    write() {
        (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(this.filePath), { recursive: true });
        const temporary = `${this.filePath}.tmp`;
        (0, node_fs_1.writeFileSync)(temporary, JSON.stringify(this.value, null, 2), 'utf8');
        (0, node_fs_1.renameSync)(temporary, this.filePath);
    }
}
exports.SettingsStore = SettingsStore;
function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}
function sanitiseModelName(value, fallback) {
    if (typeof value !== 'string')
        return fallback;
    const candidate = value.trim();
    // A model name is data passed to a provider, never a shell command.
    return /^[a-zA-Z0-9._:/-]{1,120}$/.test(candidate) ? candidate : fallback;
}
function sanitiseDirectories(value) {
    if (!Array.isArray(value))
        return [];
    return [...new Set(value.filter((path) => typeof path === 'string' && path.length > 0 && path.length <= 1024))].slice(0, 12);
}
function sanitiseShortcut(value) {
    return typeof value === 'string' && /^[A-Za-z+]+$/.test(value) && value.length <= 80 ? value : defaults.pushToTalkShortcut;
}
function sanitiseLocalPath(value, ...extensions) {
    if (typeof value !== 'string' || value.length > 1024)
        return undefined;
    const candidate = value.trim();
    return extensions.some((extension) => candidate.toLowerCase().endsWith(extension)) ? candidate : undefined;
}
function isValidBounds(value) {
    return [value.x, value.y, value.width, value.height].every(Number.isFinite)
        && value.width >= 220 && value.width <= 900
        && value.height >= 260 && value.height <= 1000;
}
function isValidAvatarPosition(value) {
    return Number.isFinite(value.x) && Number.isFinite(value.y);
}
