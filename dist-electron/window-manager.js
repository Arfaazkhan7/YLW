"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CompanionWindow = void 0;
const electron_1 = require("electron");
const WINDOW_WIDTH = 360;
const WINDOW_HEIGHT = 485;
// The downloaded walk clip is 1.167 s long. Advancing the window 84 logical
// pixels per complete stride keeps desktop movement in step with the gait.
const WALK_CYCLE_SECONDS = 1.167;
const WALK_PIXELS_PER_CYCLE = 84;
const WALK_PIXELS_PER_SECOND = WALK_PIXELS_PER_CYCLE / WALK_CYCLE_SECONDS;
const AVATAR_HITBOX = { left: 145, right: 145, top: 165, bottom: 150 };
const AVATAR_EDGE_MARGIN = 26;
class CompanionWindow {
    settings;
    onWalkState;
    onAvatarPosition;
    window = null;
    autoTimer;
    autoStartTimer;
    autoStopTimer;
    autoDestination;
    autoPaused = false;
    previousAutoStep = 0;
    autoPositionX = 0;
    overlayBounds = { x: 0, y: 0, width: WINDOW_WIDTH, height: WINDOW_HEIGHT };
    avatarPosition = { x: 0, y: 0 };
    persistTimer;
    visualTestTimer;
    interactionTimer;
    clickThrough = false;
    dragging = false;
    interactionRegions = [];
    ignoringMouseEvents;
    walkState = { phase: 'IDLE', direction: null, sequence: 0 };
    constructor(settings, onWalkState, onAvatarPosition) {
        this.settings = settings;
        this.onWalkState = onWalkState;
        this.onAvatarPosition = onAvatarPosition;
    }
    create(url) {
        const initialDisplay = this.initialDisplay(this.settings.get());
        this.overlayBounds = { ...initialDisplay.workArea };
        this.avatarPosition = this.initialAvatarPosition(this.settings.get(), this.overlayBounds);
        this.clickThrough = this.settings.get().clickThrough;
        this.window = new electron_1.BrowserWindow({
            ...this.overlayBounds,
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
        this.window.setIgnoreMouseEvents(true, { forward: true });
        this.window.removeMenu();
        this.window.loadURL(url);
        this.window.on('closed', () => {
            this.stopAutonomousWalking();
            if (this.persistTimer)
                clearTimeout(this.persistTimer);
            if (this.visualTestTimer)
                clearInterval(this.visualTestTimer);
            if (this.interactionTimer)
                clearInterval(this.interactionTimer);
            this.persistTimer = undefined;
            this.interactionTimer = undefined;
            this.window = null;
        });
        electron_1.screen.on('display-metrics-changed', () => this.ensureOverlayVisible());
        electron_1.screen.on('display-removed', () => this.ensureOverlayVisible());
        this.interactionTimer = setInterval(() => this.refreshMouseInteractivity(), 33);
        this.emitAvatarPosition();
        this.refreshMouseInteractivity();
        this.setAutonomousWalking(this.settings.get().autonomousWalking);
        return this.window;
    }
    get() {
        return this.window;
    }
    getWalkState() {
        return { ...this.walkState };
    }
    getAvatarOverlayPosition() {
        return {
            x: this.avatarPosition.x - this.overlayBounds.x,
            y: this.avatarPosition.y - this.overlayBounds.y,
        };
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
        this.previousAutoStep = Date.now();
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
        if (!this.window || this.clickThrough)
            return;
        const candidate = { x: this.avatarPosition.x + deltaX, y: this.avatarPosition.y + deltaY };
        const destinationDisplay = electron_1.screen.getDisplayNearestPoint(candidate);
        const area = destinationDisplay.workArea;
        if (area.x !== this.overlayBounds.x || area.y !== this.overlayBounds.y || area.width !== this.overlayBounds.width || area.height !== this.overlayBounds.height) {
            this.useDisplay(destinationDisplay);
        }
        this.setAvatarPosition(candidate.x, candidate.y, true);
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
        this.refreshMouseInteractivity();
        if (!paused && this.settings.get().autonomousWalking && this.window?.isVisible())
            this.scheduleNextWalk();
    }
    resetPosition() {
        if (!this.window)
            return;
        this.useDisplay(electron_1.screen.getPrimaryDisplay());
        this.setAvatarPosition(this.overlayBounds.x + this.overlayBounds.width - AVATAR_HITBOX.right - AVATAR_EDGE_MARGIN, this.overlayBounds.y + this.overlayBounds.height - AVATAR_HITBOX.bottom - AVATAR_EDGE_MARGIN, false);
        this.persistBounds();
    }
    /** A short deterministic route used by the renderer's animation test panel. */
    testWalk(direction) {
        if (!this.window || this.autoPaused || !this.window.isVisible())
            return;
        this.stopAutonomousWalking();
        const minimum = this.overlayBounds.x + AVATAR_HITBOX.left + AVATAR_EDGE_MARGIN;
        const maximum = this.overlayBounds.x + this.overlayBounds.width - AVATAR_HITBOX.right - AVATAR_EDGE_MARGIN;
        const distance = Math.min(240, direction === 'LEFT' ? this.avatarPosition.x - minimum : maximum - this.avatarPosition.x);
        if (distance < 8)
            return;
        this.autoPositionX = this.avatarPosition.x;
        this.autoDestination = this.avatarPosition.x + (direction === 'LEFT' ? -distance : distance);
        this.emitWalkState('TURNING', direction);
    }
    /** Development-only scene-space movement checks for transparent-overlay stability. */
    runVisualMovementTest(mode) {
        if (!this.window || !this.window.isVisible())
            return;
        this.stopAutonomousWalking();
        if (this.visualTestTimer)
            clearInterval(this.visualTestTimer);
        if (mode === 'drag')
            this.setAutonomousPaused(true);
        const start = { ...this.avatarPosition };
        const distance = Math.min(180, Math.max(60, Math.floor(this.overlayBounds.width / 6)));
        const duration = 7000;
        const started = Date.now();
        let previousX = start.x;
        console.info(`[YLW] Visual movement test started: ${mode}.`);
        this.visualTestTimer = setInterval(() => {
            if (!this.window || this.window.isDestroyed())
                return;
            const progress = Math.min(1, (Date.now() - started) / duration);
            const x = start.x + Math.round(Math.sin(progress * Math.PI * 2) * distance);
            if (mode === 'drag')
                this.moveBy(x - previousX, 0);
            else
                this.setAvatarPosition(x, start.y, false);
            previousX = x;
            if (progress < 1)
                return;
            clearInterval(this.visualTestTimer);
            this.visualTestTimer = undefined;
            if (mode === 'drag')
                this.moveBy(start.x - previousX, 0);
            else
                this.setAvatarPosition(start.x, start.y, false);
            console.info(`[YLW] Visual movement test completed: ${mode}.`);
        }, 32);
    }
    setClickThrough(enabled) {
        this.clickThrough = enabled;
        this.refreshMouseInteractivity();
    }
    setDragging(active) {
        this.dragging = active;
        this.setAutonomousPaused(active);
        this.refreshMouseInteractivity();
    }
    setInteractionRegions(regions) {
        this.interactionRegions = regions.filter((region) => (Number.isFinite(region.x) && Number.isFinite(region.y)
            && Number.isFinite(region.width) && Number.isFinite(region.height)
            && region.width > 0 && region.height > 0));
        this.refreshMouseInteractivity();
    }
    initialDisplay(settings) {
        if (settings.lastAvatarPosition)
            return electron_1.screen.getDisplayNearestPoint(settings.lastAvatarPosition);
        if (settings.lastBounds) {
            return electron_1.screen.getDisplayNearestPoint({
                x: settings.lastBounds.x + settings.lastBounds.width / 2,
                y: settings.lastBounds.y + settings.lastBounds.height / 2,
            });
        }
        return electron_1.screen.getPrimaryDisplay();
    }
    initialAvatarPosition(settings, bounds) {
        if (settings.lastAvatarPosition)
            return this.clampAvatarPosition(settings.lastAvatarPosition.x, settings.lastAvatarPosition.y, bounds);
        // Migrate the old 360x485 native companion position to the equivalent
        // full-body pivot coordinate in the stationary overlay.
        if (settings.lastBounds) {
            return this.clampAvatarPosition(settings.lastBounds.x + settings.lastBounds.width / 2, settings.lastBounds.y + Math.round(settings.lastBounds.height * 0.54), bounds);
        }
        return this.clampAvatarPosition(bounds.x + bounds.width - AVATAR_HITBOX.right - AVATAR_EDGE_MARGIN, bounds.y + bounds.height - AVATAR_HITBOX.bottom - AVATAR_EDGE_MARGIN, bounds);
    }
    setAvatarPosition(x, y, persist) {
        const next = this.clampAvatarPosition(x, y, this.overlayBounds);
        if (next.x === this.avatarPosition.x && next.y === this.avatarPosition.y)
            return;
        this.avatarPosition = next;
        this.emitAvatarPosition();
        if (persist)
            this.schedulePersistBounds();
    }
    clampAvatarPosition(x, y, bounds) {
        return {
            x: Math.round(Math.max(bounds.x + AVATAR_HITBOX.left + AVATAR_EDGE_MARGIN, Math.min(x, bounds.x + bounds.width - AVATAR_HITBOX.right - AVATAR_EDGE_MARGIN))),
            y: Math.round(Math.max(bounds.y + AVATAR_HITBOX.top + AVATAR_EDGE_MARGIN, Math.min(y, bounds.y + bounds.height - AVATAR_HITBOX.bottom - AVATAR_EDGE_MARGIN))),
        };
    }
    emitAvatarPosition() {
        this.onAvatarPosition({
            x: this.avatarPosition.x - this.overlayBounds.x,
            y: this.avatarPosition.y - this.overlayBounds.y,
        });
    }
    useDisplay(display) {
        const nextBounds = display.workArea;
        const changed = nextBounds.x !== this.overlayBounds.x || nextBounds.y !== this.overlayBounds.y
            || nextBounds.width !== this.overlayBounds.width || nextBounds.height !== this.overlayBounds.height;
        this.overlayBounds = { ...nextBounds };
        this.avatarPosition = this.clampAvatarPosition(this.avatarPosition.x, this.avatarPosition.y, this.overlayBounds);
        // This is intentionally the only non-startup resize/reposition of the
        // native window, and happens solely when the active display changes.
        if (changed)
            this.window?.setBounds(this.overlayBounds);
        this.emitAvatarPosition();
    }
    refreshMouseInteractivity() {
        if (!this.window || this.window.isDestroyed())
            return;
        const cursor = electron_1.screen.getCursorScreenPoint();
        const local = { x: cursor.x - this.overlayBounds.x, y: cursor.y - this.overlayBounds.y };
        const onAvatar = cursor.x >= this.avatarPosition.x - AVATAR_HITBOX.left
            && cursor.x <= this.avatarPosition.x + AVATAR_HITBOX.right
            && cursor.y >= this.avatarPosition.y - AVATAR_HITBOX.top
            && cursor.y <= this.avatarPosition.y + AVATAR_HITBOX.bottom;
        const onControl = this.interactionRegions.some((region) => (local.x >= region.x && local.x <= region.x + region.width
            && local.y >= region.y && local.y <= region.y + region.height));
        const ignore = this.clickThrough || !(this.dragging || onAvatar || onControl);
        if (ignore === this.ignoringMouseEvents)
            return;
        this.ignoringMouseEvents = ignore;
        this.window.setIgnoreMouseEvents(ignore, { forward: true });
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
        const minX = this.overlayBounds.x + AVATAR_HITBOX.left + AVATAR_EDGE_MARGIN;
        const maxX = this.overlayBounds.x + this.overlayBounds.width - AVATAR_HITBOX.right - AVATAR_EDGE_MARGIN;
        if (maxX <= minX)
            return;
        const forcedDirection = process.env.YLW_WALK_TEST_DIRECTION;
        let destination = forcedDirection === 'LEFT' ? minX
            : forcedDirection === 'RIGHT' ? maxX
                : minX + Math.round(Math.random() * (maxX - minX));
        if (Math.abs(destination - this.avatarPosition.x) < 140)
            destination = destination < (minX + maxX) / 2 ? maxX : minX;
        this.autoPositionX = this.avatarPosition.x;
        this.autoDestination = destination;
        const direction = destination < this.avatarPosition.x ? 'LEFT' : 'RIGHT';
        // Intentionally do not move the BrowserWindow here. The renderer sends an
        // IPC acknowledgment from its quaternion turn completion instead.
        this.emitWalkState('TURNING', direction);
    }
    advanceAutonomousWalk() {
        if (!this.window || this.autoDestination === undefined || this.autoPaused || !this.window.isVisible()) {
            this.finishAutonomousWalk();
            return;
        }
        const direction = this.autoDestination < this.autoPositionX ? -1 : 1;
        const now = Date.now();
        const elapsed = Math.min(0.08, Math.max(0.001, (now - this.previousAutoStep) / 1000));
        this.previousAutoStep = now;
        const nextX = this.autoPositionX + direction * WALK_PIXELS_PER_SECOND * elapsed;
        const arrived = direction < 0 ? nextX <= this.autoDestination : nextX >= this.autoDestination;
        this.autoPositionX = arrived ? this.autoDestination : nextX;
        this.setAvatarPosition(this.autoPositionX, this.avatarPosition.y, false);
        if (arrived)
            this.finishAutonomousWalk();
    }
    finishAutonomousWalk() {
        if (this.autoTimer)
            clearInterval(this.autoTimer);
        this.autoTimer = undefined;
        this.autoDestination = undefined;
        this.previousAutoStep = 0;
        this.autoPositionX = 0;
        const direction = this.walkState.direction;
        this.emitWalkState('STOPPING', direction);
        this.autoStopTimer = setTimeout(() => {
            this.autoStopTimer = undefined;
            if (this.autoPaused || !this.window?.isVisible())
                return;
            this.emitWalkState('IDLE', null);
            this.persistBounds();
            this.scheduleNextWalk();
        }, 240);
    }
    stopAutonomousWalking() {
        if (this.autoTimer)
            clearInterval(this.autoTimer);
        if (this.autoStartTimer)
            clearTimeout(this.autoStartTimer);
        if (this.autoStopTimer)
            clearTimeout(this.autoStopTimer);
        this.autoTimer = undefined;
        this.autoStartTimer = undefined;
        this.autoStopTimer = undefined;
        this.autoDestination = undefined;
        this.previousAutoStep = 0;
        this.autoPositionX = 0;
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
    persistBounds() {
        this.settings.update({ lastAvatarPosition: { ...this.avatarPosition } });
    }
    schedulePersistBounds() {
        if (this.persistTimer)
            clearTimeout(this.persistTimer);
        this.persistTimer = setTimeout(() => {
            this.persistTimer = undefined;
            this.persistBounds();
        }, 220);
    }
    ensureOverlayVisible() {
        this.useDisplay(electron_1.screen.getDisplayNearestPoint(this.avatarPosition));
    }
}
exports.CompanionWindow = CompanionWindow;
