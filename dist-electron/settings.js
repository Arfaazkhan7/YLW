"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsStore = void 0;
const electron_1 = require("electron");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const defaults = {
    schemaVersion: 1,
    avatarKind: 'built-in',
    clickThrough: false,
    autonomousWalking: true,
    avatarScale: 1,
    startWithWindows: false,
};
/** Deliberately tiny JSON store: no cloud sync and no third-party telemetry. */
class SettingsStore {
    filePath;
    value;
    constructor() {
        this.filePath = (0, node_path_1.join)(electron_1.app.getPath('userData'), 'ylw-settings.json');
        this.value = this.read();
    }
    get() {
        return { ...this.value, lastBounds: this.value.lastBounds && { ...this.value.lastBounds } };
    }
    update(patch) {
        const next = {
            ...this.value,
            ...patch,
            schemaVersion: 1,
        };
        next.avatarScale = clamp(Number(next.avatarScale) || 1, 0.7, 1.35);
        next.clickThrough = Boolean(next.clickThrough);
        next.autonomousWalking = Boolean(next.autonomousWalking);
        next.startWithWindows = Boolean(next.startWithWindows);
        next.avatarKind = next.avatarKind === 'vrm' && next.avatarPath ? 'vrm' : 'built-in';
        if (next.avatarKind === 'built-in')
            delete next.avatarPath;
        if (next.lastBounds && !isValidBounds(next.lastBounds))
            delete next.lastBounds;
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
        return {
            ...defaults,
            avatarKind: value.avatarKind === 'vrm' && typeof value.avatarPath === 'string' ? 'vrm' : 'built-in',
            avatarPath: typeof value.avatarPath === 'string' ? value.avatarPath : undefined,
            clickThrough: Boolean(value.clickThrough),
            autonomousWalking: value.autonomousWalking !== false,
            avatarScale: clamp(Number(value.avatarScale) || 1, 0.7, 1.35),
            startWithWindows: Boolean(value.startWithWindows),
            lastBounds: value.lastBounds && isValidBounds(value.lastBounds) ? value.lastBounds : undefined,
            schemaVersion: 1,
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
function isValidBounds(value) {
    return [value.x, value.y, value.width, value.height].every(Number.isFinite)
        && value.width >= 220 && value.width <= 900
        && value.height >= 260 && value.height <= 1000;
}
