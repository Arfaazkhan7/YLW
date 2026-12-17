import { BrowserWindow, Rectangle, screen } from 'electron';
import type { AppSettings, SettingsStore } from './settings';

const WINDOW_WIDTH = 360;
const WINDOW_HEIGHT = 485;
export type AutonomousWalkState = 'IDLE' | 'WALKING_LEFT' | 'WALKING_RIGHT' | 'TURNING';

export class CompanionWindow {
  private window: BrowserWindow | null = null;
  private autoTimer: NodeJS.Timeout | undefined;
  private autoStartTimer: NodeJS.Timeout | undefined;
  private autoDestination: number | undefined;
  private autoPaused = false;
  private movingAutomatically = false;
  private walkState: AutonomousWalkState = 'IDLE';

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

    this.window.on('moved', () => { if (!this.movingAutomatically) this.persistBounds(); });
    this.window.on('closed', () => { this.stopAutonomousWalking(); this.window = null; });
    screen.on('display-metrics-changed', () => this.ensureVisible());
    screen.on('display-removed', () => this.ensureVisible());
    this.setAutonomousWalking(this.settings.get().autonomousWalking);
    return this.window;
  }

  get(): BrowserWindow | null {
    return this.window;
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
    const proposed = { ...current, x: current.x + Math.round(deltaX), y: current.y + Math.round(deltaY) };
    this.window.setBounds(this.clampBounds(proposed));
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
    let destination = minX + Math.round(Math.random() * (maxX - minX));
    if (Math.abs(destination - current.x) < 140) destination = destination < (minX + maxX) / 2 ? maxX : minX;
    this.autoDestination = destination;
    const directionState: AutonomousWalkState = destination < current.x ? 'WALKING_LEFT' : 'WALKING_RIGHT';
    this.emitWalkState('TURNING');
    setTimeout(() => {
      if (this.autoDestination === destination && !this.autoPaused) this.emitWalkState(directionState);
    }, 320);
    this.autoTimer = setInterval(() => this.advanceAutonomousWalk(), 16);
  }

  private advanceAutonomousWalk(): void {
    if (!this.window || this.autoDestination === undefined || this.autoPaused || !this.window.isVisible()) {
      this.finishAutonomousWalk();
      return;
    }
    const current = this.window.getBounds();
    const direction = this.autoDestination < current.x ? -1 : 1;
    const nextX = current.x + direction * 1.15;
    const arrived = direction < 0 ? nextX <= this.autoDestination : nextX >= this.autoDestination;
    const area = screen.getDisplayNearestPoint({ x: current.x + current.width / 2, y: current.y + current.height / 2 }).workArea;
    this.movingAutomatically = true;
    this.window.setBounds(this.clampBounds({
      ...current,
      x: arrived ? this.autoDestination : nextX,
      y: area.y + area.height - current.height - 8,
    }));
    this.movingAutomatically = false;
    if (arrived) this.finishAutonomousWalk();
  }

  private finishAutonomousWalk(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = undefined;
    this.autoDestination = undefined;
    this.emitWalkState('IDLE');
    this.persistBounds();
    this.scheduleNextWalk();
  }

  private stopAutonomousWalking(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    if (this.autoStartTimer) clearTimeout(this.autoStartTimer);
    this.autoTimer = undefined;
    this.autoStartTimer = undefined;
    this.autoDestination = undefined;
    if (this.walkState !== 'IDLE') this.emitWalkState('IDLE');
  }

  private emitWalkState(state: AutonomousWalkState): void {
    this.walkState = state;
    this.onWalkState(state);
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

  private ensureVisible(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.setBounds(this.clampBounds(this.window.getBounds()));
    }
  }
}
