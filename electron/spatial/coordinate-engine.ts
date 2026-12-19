import { screen, type Display, type Rectangle } from 'electron';

export type SpatialTarget = { id: string; label: string; bounds: Rectangle; displayId?: number; source: 'local-task' | 'uia'; revision: number };
export type ReachPlan = { displayId: number; target: SpatialTarget; destination: { x: number; y: number }; facingAngle: number; distance: number; reachable: boolean };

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
  planReach(observer: { x: number; y: number }, target: SpatialTarget, spacing = 96): ReachPlan {
    const display = this.displayFor(target.bounds) ?? screen.getPrimaryDisplay();
    const center = { x: target.bounds.x + target.bounds.width / 2, y: target.bounds.y + target.bounds.height / 2 };
    const dx = center.x - observer.x; const dy = center.y - observer.y; const length = Math.max(1, Math.hypot(dx, dy));
    const desired = { x: center.x - dx / length * spacing, y: center.y - dy / length * spacing };
    const destination = clampToWorkArea(desired, display.workArea, 32);
    return { displayId: display.id, target: { ...target, bounds: { ...target.bounds } }, destination, facingAngle: Math.atan2(dx, dy), distance: Math.hypot(destination.x - observer.x, destination.y - observer.y), reachable: inside(display.workArea, target.bounds) };
  }
  private displayFor(bounds: Rectangle): Display | undefined { const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }; return screen.getDisplayNearestPoint(center); }
}
function clampToWorkArea(point: { x: number; y: number }, area: Rectangle, margin: number): { x: number; y: number } { return { x: Math.max(area.x + margin, Math.min(area.x + area.width - margin, point.x)), y: Math.max(area.y + margin, Math.min(area.y + area.height - margin, point.y)) }; }
function inside(area: Rectangle, target: Rectangle): boolean { return target.x >= area.x && target.y >= area.y && target.x + target.width <= area.x + area.width && target.y + target.height <= area.y + area.height; }
