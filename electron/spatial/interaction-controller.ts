import type { TaskEvent } from '../tasks/types';
import type { ReachPlan, SpatialTarget } from './coordinate-engine';
import { SpatialCoordinateEngine } from './coordinate-engine';

export type InteractionPhase = 'IDLE' | 'TARGET_DETECTION' | 'TURN_TO_TARGET' | 'WALK_TO_TARGET' | 'ALIGN_WITH_TARGET' | 'LOOK_AT_TARGET' | 'REACH_OR_GESTURE' | 'EXECUTE_APPROVED_ACTION' | 'VERIFY_RESULT' | 'REACTION' | 'CANCELLED';
export type InteractionState = { taskId?: string; phase: InteractionPhase; target?: SpatialTarget; plan?: ReachPlan; message: string };

/** Plans choreography around verified local targets. It never clicks by coordinates. */
export class LocalInteractionController {
  private state: InteractionState = { phase: 'IDLE', message: 'Idle.' };
  constructor(private readonly spatial: SpatialCoordinateEngine, private readonly emit: (state: InteractionState) => void) {}
  begin(taskId: string, observer: { x: number; y: number }, target: SpatialTarget): InteractionState {
    this.set({ taskId, phase: 'TARGET_DETECTION', target, message: `Verified local target: ${target.label}.` });
    const plan = this.spatial.planReach(observer, target);
    if (!plan.reachable) return this.cancel('Target is outside a usable display work area.');
    this.set({ taskId, phase: 'TURN_TO_TARGET', target, plan, message: 'Turning toward target.' });
    this.set({ taskId, phase: 'WALK_TO_TARGET', target, plan, message: 'Walking to a reachable position.' });
    return this.state;
  }
  align(): InteractionState { return this.advance('ALIGN_WITH_TARGET', 'Aligning beside target.'); }
  look(): InteractionState { return this.advance('LOOK_AT_TARGET', 'Looking at target.'); }
  gesture(): InteractionState { return this.advance('REACH_OR_GESTURE', 'Using a safe acknowledgement gesture.'); }
  actionRequested(): InteractionState { return this.advance('EXECUTE_APPROVED_ACTION', 'Waiting for an approved local skill result.'); }
  verify(): InteractionState { return this.advance('VERIFY_RESULT', 'Verifying local task result.'); }
  complete(message: string): InteractionState { this.set({ ...this.state, phase: 'REACTION', message }); this.set({ phase: 'IDLE', message: 'Idle.' }); return this.state; }
  cancel(message: string): InteractionState { this.set({ ...this.state, phase: 'CANCELLED', message }); return this.state; }
  private advance(phase: InteractionPhase, message: string): InteractionState { if (!this.state.taskId || this.state.phase === 'CANCELLED') return this.state; this.set({ ...this.state, phase, message }); return this.state; }
  private set(next: InteractionState): void { this.state = next; this.emit({ ...next }); }
}
export function spatialTaskEvent(state: InteractionState): TaskEvent | undefined { return state.taskId && state.target ? { taskId: state.taskId, type: 'target-bounds-available', timestamp: Date.now(), message: state.message, targetId: state.target.id, bounds: state.target.bounds } : undefined; }
