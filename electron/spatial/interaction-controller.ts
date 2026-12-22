import type { TaskEvent } from '../tasks/types';
import type { ReachPlan, SpatialTarget } from './coordinate-engine';
import { SpatialCoordinateEngine } from './coordinate-engine';

export type InteractionPhase = 'IDLE' | 'TARGET_DETECTION' | 'TURN_TO_TARGET' | 'WALK_TO_TARGET' | 'ALIGN_WITH_TARGET' | 'LOOK_AT_TARGET' | 'REACH_OR_GESTURE' | 'EXECUTE_APPROVED_ACTION' | 'VERIFY_RESULT' | 'REACTION' | 'CANCELLED';
export type InteractionState = { taskId?: string; phase: InteractionPhase; target?: SpatialTarget; plan?: ReachPlan; message: string };
export type TargetWalker = (destination: { x: number; y: number }, facingAngle: number, signal: AbortSignal) => Promise<boolean>;
export type StableApproachResult = { ok: boolean; state: InteractionState; target?: SpatialTarget; replans: number };

/** Plans choreography around verified local targets. It never clicks by coordinates. */
export class LocalInteractionController {
  private state: InteractionState = { phase: 'IDLE', message: 'Idle.' };
  constructor(private readonly spatial: SpatialCoordinateEngine, private readonly emit: (state: InteractionState) => void, private readonly walkTo?: TargetWalker) {}
  begin(taskId: string, observer: { x: number; y: number }, target: SpatialTarget, spacing = 36): InteractionState {
    this.set({ taskId, phase: 'TARGET_DETECTION', target, message: `Verified local target: ${target.label}.` });
    const plan = this.spatial.planReach(observer, target, spacing);
    if (!plan.reachable) return this.cancel('Target is outside a usable display work area.');
    this.set({ taskId, phase: 'TURN_TO_TARGET', target, plan, message: 'Turning toward target.' });
    this.set({ taskId, phase: 'WALK_TO_TARGET', target, plan, message: 'Walking to a reachable position.' });
    return this.state;
  }
  async approach(taskId: string, observer: { x: number; y: number }, target: SpatialTarget, signal: AbortSignal, spacing = 36): Promise<InteractionState> {
    const started = this.begin(taskId, observer, target, spacing);
    if (started.phase !== 'WALK_TO_TARGET' || !started.plan || !this.walkTo) return started;
    const arrived = await this.walkTo(started.plan.destination, started.plan.facingAngle, signal);
    if (!arrived || signal.aborted) return this.cancel(signal.aborted ? 'Interaction cancelled by the user.' : 'Observer could not reach the target on this display.');
    this.align(); this.look(); this.gesture();
    return this.state;
  }
  async approachStableTarget(taskId: string, getObserver: () => { x: number; y: number }, initialTarget: SpatialTarget, signal: AbortSignal, waitForGesture: () => Promise<boolean>, refreshTarget: () => Promise<SpatialTarget | undefined>, maximumReplans = 1, spacing = 36, allowUnreachableEdgeGesture = false): Promise<StableApproachResult> {
    let target = initialTarget;
    for (let replans = 0; replans <= maximumReplans; replans += 1) {
      const state = await this.approach(taskId, getObserver(), target, signal, spacing);
      if (signal.aborted || state.phase !== 'REACH_OR_GESTURE') return { ok: false, state: this.cancel(signal.aborted ? 'Interaction cancelled by the user.' : state.message), replans };
      const contactVerified = await waitForGesture();
      if ((!contactVerified && !allowUnreachableEdgeGesture) || signal.aborted) return { ok: false, state: this.cancel(signal.aborted ? 'Interaction cancelled by the user.' : 'Observer could not confirm projected hand contact with the target.'), replans };
      const refreshed = await refreshTarget();
      if (signal.aborted) return { ok: false, state: this.cancel('Interaction cancelled during target revalidation.'), replans };
      if (!refreshed || refreshed.id !== target.id) return { ok: false, state: this.cancel('The target disappeared or changed identity during approach.'), replans };
      if (sameBounds(refreshed.bounds, target.bounds)) return { ok: true, state: this.state, target: refreshed, replans };
      if (replans === maximumReplans) return { ok: false, state: this.cancel('The target moved repeatedly during approach.'), replans };
      target = refreshed;
    }
    return { ok: false, state: this.cancel('The target could not be reached at stable bounds.'), replans: maximumReplans };
  }
  align(): InteractionState { return this.advance('ALIGN_WITH_TARGET', 'Aligning beside target.'); }
  look(): InteractionState { return this.advance('LOOK_AT_TARGET', 'Looking at target.'); }
  gesture(): InteractionState { return this.advance('REACH_OR_GESTURE', 'Using a safe acknowledgement gesture.'); }
  beginAutomationAction(taskId: string, message: string): InteractionState {
    this.set({ taskId, phase: 'EXECUTE_APPROVED_ACTION', message });
    return this.state;
  }
  actionRequested(): InteractionState { return this.advance('EXECUTE_APPROVED_ACTION', 'Waiting for an approved local skill result.'); }
  verify(): InteractionState { return this.advance('VERIFY_RESULT', 'Verifying local task result.'); }
  complete(message: string): InteractionState { this.set({ ...this.state, phase: 'REACTION', message }); this.set({ phase: 'IDLE', message: 'Idle.' }); return this.state; }
  cancel(message: string): InteractionState { this.set({ ...this.state, phase: 'CANCELLED', message }); return this.state; }
  private advance(phase: InteractionPhase, message: string): InteractionState { if (!this.state.taskId || this.state.phase === 'CANCELLED') return this.state; this.set({ ...this.state, phase, message }); return this.state; }
  private set(next: InteractionState): void { this.state = next; this.emit({ ...next }); }
}
export function spatialTaskEvent(state: InteractionState): TaskEvent | undefined { return state.taskId && state.target ? { taskId: state.taskId, type: 'target-bounds-available', timestamp: Date.now(), message: state.message, targetId: state.target.id, bounds: state.target.bounds } : undefined; }

function sameBounds(a: SpatialTarget['bounds'], b: SpatialTarget['bounds']): boolean { return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1; }
