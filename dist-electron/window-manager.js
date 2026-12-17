"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CompanionWindow = void 0;
const electron_1 = require("electron");
const WINDOW_WIDTH = 360;
const WINDOW_HEIGHT = 485;
class CompanionWindow {
    settings;
    window = null;
    constructor(settings) {
        this.settings = settings;
    }
    create(url) {
        const bounds = this.initialBounds(this.settings.get());
        this.window = new electron_1.BrowserWindow({
            ...bounds,
            transparent: true,
            frame: false,
            resizable: false,
            movable: false,
            skipTaskbar: true,
            hasShadow: false,
            backgroundColor: '#00000000',
            alwaysOnTop: true,
            webPreferences: {
                preload: `${__dirname}/preload.js`,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        this.window.setAlwaysOnTop(true, 'screen-saver');
        this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        this.window.setIgnoreMouseEvents(this.settings.get().clickThrough, { forward: true });
        this.window.removeMenu();
        this.window.loadURL(url);
        this.window.on('moved', () => this.persistBounds());
        this.window.on('closed', () => { this.window = null; });
        electron_1.screen.on('display-metrics-changed', () => this.ensureVisible());
        electron_1.screen.on('display-removed', () => this.ensureVisible());
        return this.window;
    }
    get() {
        return this.window;
    }
    show() {
        this.window?.showInactive();
        this.window?.moveTop();
    }
    hide() {
        this.window?.hide();
    }
    moveBy(deltaX, deltaY) {
        if (!this.window || this.settings.get().clickThrough)
            return;
        const current = this.window.getBounds();
        const proposed = { ...current, x: current.x + Math.round(deltaX), y: current.y + Math.round(deltaY) };
        this.window.setBounds(this.clampBounds(proposed));
    }
    resetPosition() {
        if (!this.window)
            return;
        const display = electron_1.screen.getPrimaryDisplay();
        const { workArea } = display;
        const bounds = {
            x: workArea.x + workArea.width - WINDOW_WIDTH - 18,
            y: workArea.y + workArea.height - WINDOW_HEIGHT - 8,
            width: WINDOW_WIDTH,
            height: WINDOW_HEIGHT,
        };
        this.window.setBounds(bounds);
        this.persistBounds();
    }
    setClickThrough(enabled) {
        this.window?.setIgnoreMouseEvents(enabled, { forward: true });
    }
    initialBounds(settings) {
        if (settings.lastBounds)
            return this.clampBounds(settings.lastBounds);
        const primary = electron_1.screen.getPrimaryDisplay().workArea;
        return {
            x: primary.x + primary.width - WINDOW_WIDTH - 18,
            y: primary.y + primary.height - WINDOW_HEIGHT - 8,
            width: WINDOW_WIDTH,
            height: WINDOW_HEIGHT,
        };
    }
    clampBounds(bounds) {
        const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const area = electron_1.screen.getDisplayNearestPoint(centre).workArea;
        const width = Math.min(bounds.width, area.width);
        const height = Math.min(bounds.height, area.height);
        return {
            width,
            height,
            x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
            y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
        };
    }
    persistBounds() {
        if (this.window && !this.window.isDestroyed()) {
            this.settings.update({ lastBounds: this.window.getBounds() });
        }
    }
    ensureVisible() {
        if (this.window && !this.window.isDestroyed()) {
            this.window.setBounds(this.clampBounds(this.window.getBounds()));
        }
    }
}
exports.CompanionWindow = CompanionWindow;
