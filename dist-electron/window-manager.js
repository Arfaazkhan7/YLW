"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CompanionWindow = void 0;
const electron_1 = require("electron");
const WINDOW_WIDTH = 360;
const WINDOW_HEIGHT = 485;
class CompanionWindow {
    settings;
    onWalkState;
    window = null;
    autoTimer;
    autoStartTimer;
    autoDestination;
    autoPaused = false;
    movingAutomatically = false;
    walkState = { phase: 'IDLE', direction: null, sequence: 0 };
    constructor(settings, onWalkState) {
        this.settings = settings;
        this.onWalkState = onWalkState;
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
                // Chromium may mark a transparent window as occluded while it is
                // moved. The avatar must keep painting during autonomous walking.
                backgroundThrottling: false,
            },
        });
        this.window.setAlwaysOnTop(true, 'screen-saver');
        this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        this.window.setIgnoreMouseEvents(this.settings.get().clickThrough, { forward: true });
        this.window.removeMenu();
        this.window.loadURL(url);
        this.window.on('moved', () => { if (!this.movingAutomatically)
            this.persistBounds(); });
        this.window.on('closed', () => { this.stopAutonomousWalking(); this.window = null; });
        electron_1.screen.on('display-metrics-changed', () => this.ensureVisible());
        electron_1.screen.on('display-removed', () => this.ensureVisible());
        this.setAutonomousWalking(this.settings.get().autonomousWalking);
        return this.window;
    }
    get() {
        return this.window;
    }
    getWalkState() {
        return { ...this.walkState };
    }
    confirmTurn(sequence) {
        if (this.walkState.phase !== 'TURNING'
            || this.walkState.sequence !== sequence
            || !this.walkState.direction
            || this.autoDestination === undefined
            || this.autoPaused
            || !this.window?.isVisible())
            return;
        // Movement only begins after the renderer has reported that the full-body
        // root turn has reached its destination-facing quaternion.
        this.emitWalkState('WALKING', this.walkState.direction, true);
        this.autoTimer = setInterval(() => this.advanceAutonomousWalk(), 16);
    }
    show() {
        this.window?.showInactive();
        this.window?.moveTop();
        this.setAutonomousPaused(false);
    }
    hide() {
        this.window?.hide();
        this.setAutonomousPaused(true);
    }
    moveBy(deltaX, deltaY) {
        if (!this.window || this.settings.get().clickThrough)
            return;
        const current = this.window.getBounds();
        const proposed = { ...current, x: current.x + Math.round(deltaX), y: current.y + Math.round(deltaY) };
        this.window.setBounds(this.clampBounds(proposed));
    }
    setAutonomousWalking(enabled) {
        this.stopAutonomousWalking();
        if (enabled && !this.autoPaused)
            this.scheduleNextWalk();
    }
    setAutonomousPaused(paused) {
        if (this.autoPaused === paused)
            return;
        this.autoPaused = paused;
        this.stopAutonomousWalking();
        if (!paused && this.settings.get().autonomousWalking && this.window?.isVisible())
            this.scheduleNextWalk();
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
    scheduleNextWalk() {
        if (this.autoPaused || !this.window?.isVisible() || !this.settings.get().autonomousWalking)
            return;
        // The short delay is opt-in and exists solely for repeatable development
        // captures. Normal desktop use retains the deliberately infrequent walk.
        const delay = process.env.YLW_WALK_TEST === '1' ? 700 : 9000 + Math.round(Math.random() * 9000);
        this.autoStartTimer = setTimeout(() => this.beginAutonomousWalk(), delay);
    }
    beginAutonomousWalk() {
        this.autoStartTimer = undefined;
        if (this.autoPaused || !this.window?.isVisible() || !this.settings.get().autonomousWalking)
            return;
        const current = this.window.getBounds();
        const area = electron_1.screen.getDisplayNearestPoint({ x: current.x + current.width / 2, y: current.y + current.height / 2 }).workArea;
        const minX = area.x + 12;
        const maxX = area.x + area.width - current.width - 12;
        if (maxX <= minX)
            return;
        const forcedDirection = process.env.YLW_WALK_TEST_DIRECTION;
        let destination = forcedDirection === 'LEFT' ? minX
            : forcedDirection === 'RIGHT' ? maxX
                : minX + Math.round(Math.random() * (maxX - minX));
        if (Math.abs(destination - current.x) < 140)
            destination = destination < (minX + maxX) / 2 ? maxX : minX;
        this.autoDestination = destination;
        const direction = destination < current.x ? 'LEFT' : 'RIGHT';
        // Intentionally do not move the BrowserWindow here. The renderer sends an
        // IPC acknowledgment from its quaternion turn completion instead.
        this.emitWalkState('TURNING', direction);
    }
    advanceAutonomousWalk() {
        if (!this.window || this.autoDestination === undefined || this.autoPaused || !this.window.isVisible()) {
            this.finishAutonomousWalk();
            return;
        }
        const current = this.window.getBounds();
        const direction = this.autoDestination < current.x ? -1 : 1;
        const nextX = current.x + direction * 1.15;
        const arrived = direction < 0 ? nextX <= this.autoDestination : nextX >= this.autoDestination;
        const area = electron_1.screen.getDisplayNearestPoint({ x: current.x + current.width / 2, y: current.y + current.height / 2 }).workArea;
        this.movingAutomatically = true;
        this.window.setBounds(this.clampBounds({
            ...current,
            x: arrived ? this.autoDestination : nextX,
            y: area.y + area.height - current.height - 8,
        }));
        this.movingAutomatically = false;
        if (arrived)
            this.finishAutonomousWalk();
    }
    finishAutonomousWalk() {
        if (this.autoTimer)
            clearInterval(this.autoTimer);
        this.autoTimer = undefined;
        this.autoDestination = undefined;
        this.emitWalkState('IDLE', null);
        this.persistBounds();
        this.scheduleNextWalk();
    }
    stopAutonomousWalking() {
        if (this.autoTimer)
            clearInterval(this.autoTimer);
        if (this.autoStartTimer)
            clearTimeout(this.autoStartTimer);
        this.autoTimer = undefined;
        this.autoStartTimer = undefined;
        this.autoDestination = undefined;
        if (this.walkState.phase !== 'IDLE')
            this.emitWalkState('IDLE', null);
    }
    emitWalkState(phase, direction, keepSequence = false) {
        this.walkState = {
            phase,
            direction,
            sequence: keepSequence ? this.walkState.sequence : this.walkState.sequence + 1,
        };
        this.onWalkState(this.getWalkState());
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
