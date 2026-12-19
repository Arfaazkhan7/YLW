import { BrowserWindow, Rectangle, screen } from 'electron';
import type { AppSettings, SettingsStore } from './settings';

const WINDOW_WIDTH = 360;
const WINDOW_HEIGHT = 485;
// The downloaded walk clip is 1.167 s long. Advancing the window 84 logical
// pixels per complete stride keeps desktop movement in step with the gait.
const WALK_CYCLE_SECONDS = 1.167;
const WALK_PIXELS_PER_CYCLE = 84;
const WALK_PIXELS_PER_SECOND = WALK_PIXELS_PER_CYCLE / WALK_CYCLE_SECONDS;
export type WalkDirection = 'LEFT' | 'RIGHT';
export type WalkPhase = 'IDLE' | 'TURNING' | 'WALKING' | 'STOPPING';
export type VisualMovementTest = 'idle-window-move' | 'drag';
export interface AutonomousWalkState {
  phase: WalkPhase;
  direction: WalkDirection | null;
  sequence: number;
}

export class CompanionWindow {
  private window: BrowserWindow | null = null;
  private autoTimer: NodeJS.Timeout | undefined;
  private autoStartTimer: NodeJS.Timeout | undefined;
  private autoStopTimer: NodeJS.Timeout | undefined;
  private autoDestination: number | undefined;
  private autoPaused = false;
  private movingAutomatically = false;
  private previousAutoStep = 0;
  private autoPositionX = 0;
  private autoPositionY = 0;
  private persistTimer: NodeJS.Timeout | undefined;
  private visualTestTimer: NodeJS.Timeout | undefined;
  private walkState: AutonomousWalkState = { phase: 'IDLE', direction: null, sequence: 0 };

  constructor(
    private readonly settings: SettingsStore,
    private readonly onWalkState: (state: AutonomousWalkState) => void,
  ) {}

  create(url: string): BrowserWindow {
    const bounds = this.initialBounds(this.settings.get());
    this.window = new BrowserWindow({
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

    this.window.on('moved', () => { if (!this.movingAutomatically) this.schedulePersistBounds(); });
    this.window.on('closed', () => {
      this.stopAutonomousWalking();
      if (this.persistTimer) clearTimeout(this.persistTimer);
      if (this.visualTestTimer) clearInterval(this.visualTestTimer);
      this.persistTimer = undefined;
      this.window = null;
    });
    screen.on('display-metrics-changed', () => this.ensureVisible());
    screen.on('display-removed', () => this.ensureVisible());
    this.setAutonomousWalking(this.settings.get().autonomousWalking);
    return this.window;
  }

  get(): BrowserWindow | null {
    return this.window;
  }

  getWalkState(): AutonomousWalkState {
    return { ...this.walkState };
  }

  confirmTurn(sequence: number): void {
    if (
      this.walkState.phase !== 'TURNING'
      || this.walkState.sequence !== sequence
      || !this.walkState.direction
      || this.autoDestination === undefined
      || this.autoPaused
      || !this.window?.isVisible()
    ) return;
    // Movement only begins after the renderer has reported that the full-body
    // root turn has reached its destination-facing quaternion.
    this.emitWalkState('WALKING', this.walkState.direction, true);
    this.previousAutoStep = Date.now();
    this.autoTimer = setInterval(() => this.advanceAutonomousWalk(), 16);
  }

  show(): void {
    this.window?.showInactive();
    this.window?.moveTop();
    this.setAutonomousPaused(false);
  }

  hide(): void {
    this.window?.hide();
    this.setAutonomousPaused(true);
  }

  moveBy(deltaX: number, deltaY: number): void {
    if (!this.window || this.settings.get().clickThrough) return;
    const current = this.window.getBounds();
    const proposed = this.clampBounds({
      ...current,
      x: current.x + deltaX,
      y: current.y + deltaY,
    });
    this.setPositionIfChanged(proposed.x, proposed.y);
  }

  setAutonomousWalking(enabled: boolean): void {
    this.stopAutonomousWalking();
    if (enabled && !this.autoPaused) this.scheduleNextWalk();
  }

  setAutonomousPaused(paused: boolean): void {
    if (this.autoPaused === paused) return;
    this.autoPaused = paused;
    this.stopAutonomousWalking();
    if (!paused && this.settings.get().autonomousWalking && this.window?.isVisible()) this.scheduleNextWalk();
  }

  resetPosition(): void {
    if (!this.window) return;
    const display = screen.getPrimaryDisplay();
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

  /** A short deterministic route used by the renderer's animation test panel. */
  testWalk(direction: WalkDirection): void {
    if (!this.window || this.autoPaused || !this.window.isVisible()) return;
    this.stopAutonomousWalking();
    const current = this.window.getBounds();
    const area = screen.getDisplayNearestPoint({ x: current.x + current.width / 2, y: current.y + current.height / 2 }).workArea;
    const minimum = area.x + 12;
    const maximum = area.x + area.width - current.width - 12;
    const distance = Math.min(240, direction === 'LEFT' ? current.x - minimum : maximum - current.x);
    if (distance < 8) return;
    this.autoPositionX = current.x;
    this.autoPositionY = current.y;
    this.autoDestination = current.x + (direction === 'LEFT' ? -distance : distance);
    this.emitWalkState('TURNING', direction);
  }

  /** Development-only physical movement checks for transparent-window stability. */
  runVisualMovementTest(mode: VisualMovementTest): void {
    if (!this.window || !this.window.isVisible()) return;
    this.stopAutonomousWalking();
    if (this.visualTestTimer) clearInterval(this.visualTestTimer);
    if (mode === 'drag') this.setAutonomousPaused(true);
    const start = this.window.getBounds();
    const distance = Math.min(180, Math.max(60, Math.floor(start.width / 2)));
    const duration = 7000;
    const started = Date.now();
    let previousX = start.x;
    console.info(`[YLW] Visual movement test started: ${mode}.`);
    this.visualTestTimer = setInterval(() => {
      if (!this.window || this.window.isDestroyed()) return;
      const progress = Math.min(1, (Date.now() - started) / duration);
      const x = start.x + Math.round(Math.sin(progress * Math.PI * 2) * distance);
      if (mode === 'drag') this.moveBy(x - previousX, 0);
      else {
        this.movingAutomatically = true;
        this.setPositionIfChanged(x, start.y);
        this.movingAutomatically = false;
      }
      previousX = x;
      if (progress < 1) return;
      clearInterval(this.visualTestTimer);
      this.visualTestTimer = undefined;
      if (mode === 'drag') this.moveBy(start.x - previousX, 0);
      else this.setPositionIfChanged(start.x, start.y);
      console.info(`[YLW] Visual movement test completed: ${mode}.`);
    }, 32);
  }

  setClickThrough(enabled: boolean): void {
    this.window?.setIgnoreMouseEvents(enabled, { forward: true });
  }

  private initialBounds(settings: AppSettings): Rectangle {
    if (settings.lastBounds) return this.clampBounds(settings.lastBounds);
    const primary = screen.getPrimaryDisplay().workArea;
    return {
      x: primary.x + primary.width - WINDOW_WIDTH - 18,
      y: primary.y + primary.height - WINDOW_HEIGHT - 8,
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
    };
  }

  private scheduleNextWalk(): void {
    if (this.autoPaused || !this.window?.isVisible() || !this.settings.get().autonomousWalking) return;
    // The short delay is opt-in and exists solely for repeatable development
    // captures. Normal desktop use retains the deliberately infrequent walk.
    const delay = process.env.YLW_WALK_TEST === '1' ? 700 : 9000 + Math.round(Math.random() * 9000);
    this.autoStartTimer = setTimeout(() => this.beginAutonomousWalk(), delay);
  }

  private beginAutonomousWalk(): void {
    this.autoStartTimer = undefined;
    if (this.autoPaused || !this.window?.isVisible() || !this.settings.get().autonomousWalking) return;
    const current = this.window.getBounds();
    const area = screen.getDisplayNearestPoint({ x: current.x + current.width / 2, y: current.y + current.height / 2 }).workArea;
    const minX = area.x + 12;
    const maxX = area.x + area.width - current.width - 12;
    if (maxX <= minX) return;
    const forcedDirection = process.env.YLW_WALK_TEST_DIRECTION;
    let destination = forcedDirection === 'LEFT' ? minX
      : forcedDirection === 'RIGHT' ? maxX
        : minX + Math.round(Math.random() * (maxX - minX));
    if (Math.abs(destination - current.x) < 140) destination = destination < (minX + maxX) / 2 ? maxX : minX;
    this.autoPositionX = current.x;
    this.autoPositionY = current.y;
    this.autoDestination = destination;
    const direction: WalkDirection = destination < current.x ? 'LEFT' : 'RIGHT';
    // Intentionally do not move the BrowserWindow here. The renderer sends an
    // IPC acknowledgment from its quaternion turn completion instead.
    this.emitWalkState('TURNING', direction);
  }

  private advanceAutonomousWalk(): void {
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
    this.movingAutomatically = true;
    this.setPositionIfChanged(this.autoPositionX, this.autoPositionY);
    this.movingAutomatically = false;
    if (arrived) this.finishAutonomousWalk();
  }

  private finishAutonomousWalk(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = undefined;
    this.autoDestination = undefined;
    this.previousAutoStep = 0;
    this.autoPositionX = 0;
    this.autoPositionY = 0;
    const direction = this.walkState.direction;
    this.emitWalkState('STOPPING', direction);
    this.autoStopTimer = setTimeout(() => {
      this.autoStopTimer = undefined;
      if (this.autoPaused || !this.window?.isVisible()) return;
      this.emitWalkState('IDLE', null);
      this.persistBounds();
      this.scheduleNextWalk();
    }, 240);
  }

  private stopAutonomousWalking(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    if (this.autoStartTimer) clearTimeout(this.autoStartTimer);
    if (this.autoStopTimer) clearTimeout(this.autoStopTimer);
    this.autoTimer = undefined;
    this.autoStartTimer = undefined;
    this.autoStopTimer = undefined;
    this.autoDestination = undefined;
    this.previousAutoStep = 0;
    this.autoPositionX = 0;
    this.autoPositionY = 0;
    if (this.walkState.phase !== 'IDLE') this.emitWalkState('IDLE', null);
  }

  private emitWalkState(phase: WalkPhase, direction: WalkDirection | null, keepSequence = false): void {
    this.walkState = {
      phase,
      direction,
      sequence: keepSequence ? this.walkState.sequence : this.walkState.sequence + 1,
    };
    this.onWalkState(this.getWalkState());
  }

  /**
   * Moving a layered transparent BrowserWindow with setBounds() asks Windows
   * to recompute size and composition. Locomotion and dragging only need a
   * position update, so retain the fixed dimensions and skip no-op requests.
   */
  private setPositionIfChanged(x: number, y: number): void {
    if (!this.window || this.window.isDestroyed()) return;
    const bounds = this.window.getBounds();
    const nextX = Math.round(x);
    const nextY = Math.round(y);
    if (bounds.x === nextX && bounds.y === nextY) return;
    this.window.setPosition(nextX, nextY);
  }

  private clampBounds(bounds: Rectangle): Rectangle {
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const area = screen.getDisplayNearestPoint(centre).workArea;
    const width = Math.min(bounds.width, area.width);
    const height = Math.min(bounds.height, area.height);
    return {
      width,
      height,
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    };
  }

  private persistBounds(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.settings.update({ lastBounds: this.window.getBounds() });
    }
  }

  private schedulePersistBounds(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      this.persistBounds();
    }, 220);
  }

  private ensureVisible(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.setBounds(this.clampBounds(this.window.getBounds()));
    }
  }
}
