import { screen, type Display, type Rectangle } from 'electron';

export type SpatialTarget = { id: string; label: string; bounds: Rectangle; displayId?: number; source: 'local-task' | 'uia'; revision: number };
export type ReachPlan = { displayId: number; target: SpatialTarget; destination: { x: number; y: number }; facingAngle: number; distance: number; reachable: boolean };

export function approachSpacingForAvatarScale(scale: number): number {
  const boundedScale = Number.isFinite(scale) ? Math.max(0.7, Math.min(1.35, scale)) : 1;
  return Math.max(24, Math.min(49, 36 * boundedScale));
}

/**
 * Converts only local, physical-display geometry. It has no screenshot, OCR,
 * browser, filesystem, or network capability. Coordinates are Electron DIPs;
 * each display's scaleFactor and workArea are preserved instead of assuming a
 * shared DPI.
 */
export class SpatialCoordinateEngine {
  displays(): Array<{ id: number; bounds: Rectangle; workArea: Rectangle; scaleFactor: number }> {
    return screen.getAllDisplays().map((display) => ({ id: display.id, bounds: { ...display.bounds }, workArea: { ...display.workArea }, scaleFactor: display.scaleFactor }));
  }
  planReach(observer: { x: number; y: number }, target: SpatialTarget, spacing = 36): ReachPlan {
    // UI Automation bounds are physical pixels; Electron display geometry and
    // Observer positions are DIPs. Convert corners independently for per-DPI monitors.
    const targetBounds = this.toDipBounds(target.bounds, target.source);
    const display = this.displayFor(targetBounds) ?? screen.getPrimaryDisplay();
    const center = { x: targetBounds.x + targetBounds.width / 2, y: targetBounds.y + targetBounds.height / 2 };
    const reservedAreaTarget = !inside(display.workArea, targetBounds);
    // Edge-mounted controls still need a physical gap for Observer's hand to
    // reach them. Standing directly on the taskbar placed the hand below the
    // screen and made a verified contact impossible.
    const approachSpacing = spacing;
    const dx = center.x - observer.x; const dy = center.y - observer.y; const length = Math.max(1, Math.hypot(dx, dy));
    const desired = { x: center.x - dx / length * approachSpacing, y: center.y - dy / length * approachSpacing };
    const destination = reservedAreaTarget
      ? clampToWorkArea(desired, display.bounds, 26)
      : clampToWorkArea(desired, display.workArea, 32);
    // Taskbar, dock, and edge-mounted system controls lie outside workArea but
    // remain valid targets on the display. Keep the Observer inside workArea;
    // only reject a target when it falls beyond the physical display bounds.
    return { displayId: display.id, target: { ...target, bounds: targetBounds }, destination, facingAngle: Math.atan2(dx, dy), distance: Math.hypot(destination.x - observer.x, destination.y - observer.y), reachable: inside(display.bounds, targetBounds) };
  }
  toDipBounds(bounds: Rectangle, source: SpatialTarget['source']): Rectangle {
    if (source !== 'uia') return { ...bounds };
    const topLeft = screen.screenToDipPoint({ x: bounds.x, y: bounds.y });
    const bottomRight = screen.screenToDipPoint({ x: bounds.x + bounds.width, y: bounds.y + bounds.height });
    return { x: topLeft.x, y: topLeft.y, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y };
  }
  private displayFor(bounds: Rectangle): Display | undefined { const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }; return screen.getDisplayNearestPoint(center); }
}
function clampToWorkArea(point: { x: number; y: number }, area: Rectangle, margin: number): { x: number; y: number } { return { x: Math.max(area.x + margin, Math.min(area.x + area.width - margin, point.x)), y: Math.max(area.y + margin, Math.min(area.y + area.height - margin, point.y)) }; }
function inside(area: Rectangle, target: Rectangle): boolean { return target.x >= area.x && target.y >= area.y && target.x + target.width <= area.x + area.width && target.y + target.height <= area.y + area.height; }
