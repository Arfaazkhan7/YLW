export type TaskStatus = 'queued' | 'running' | 'awaiting-confirmation' | 'awaiting-selection' | 'awaiting-clarification' | 'resuming' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'unsupported';
export type TaskEventType = 'task-queued' | 'target-discovered' | 'target-bounds-available' | 'step-started' | 'action-requested' | 'action-executed' | 'result-verified' | 'task-failed' | 'task-cancelled' | 'task-completed';
export type TaskStep = { id: string; toolId: string; input: Record<string, unknown>; dependsOn?: string[]; attempts: number; status: 'pending' | 'running' | 'awaiting-confirmation' | 'completed' | 'failed' | 'cancelled' };
export type TaskChoice = { id: string; label: string; description?: string; target?: Record<string, unknown> };
export type ProposedTaskStep = { toolId: string; input: Record<string, unknown>; verification?: string };
export type TaskProposal = { steps: ProposedTaskStep[]; clarification?: string; localRecovery?: boolean };
export type TaskExecutionState = {
  currentComputerState?: Record<string, unknown>;
  plannedActions: Array<{ stepId: string; toolId: string; status: TaskStep['status'] }>;
  completedActions: string[];
  remainingActions: string[];
  requiredPermissions: string[];
  verificationCriteria: string[];
  lastObservation?: { stepId: string; verified: boolean; partial: boolean; message: string; data?: Record<string, unknown> };
  verificationEvidence?: Array<{ stepId: string; verified: boolean; message: string; observedAt: number; data?: Record<string, unknown> }>;
  recoveryObservations: Array<{ afterStepId: string; status: 'observed' | 'blocked' | 'failed'; message: string; state?: Record<string, unknown> }>;
  recoveryAttempts: Array<{ afterStepId: string; status: 'accepted' | 'rejected' | 'unavailable'; toolIds: string[]; message: string; observedAt: number }>;
  pendingClarification?: string;
};
export type TaskRecoveryContext = {
  originalRequest: string;
  failedStep: Pick<TaskStep, 'id' | 'toolId' | 'input'>;
  failureMessage: string;
  completed: Array<{ toolId: string; input: Record<string, unknown>; verification: string }>;
  observedState?: Record<string, unknown>;
};
export type LocalTask = { id: string; title: string; originalRequest?: string; status: TaskStatus; steps: TaskStep[]; state: TaskExecutionState; choices?: TaskChoice[]; selectedTarget?: TaskChoice; createdAt: number; updatedAt: number; message: string; };
export type TaskEvent = { taskId: string; type: TaskEventType; timestamp: number; stepId?: string; message: string; targetId?: string; bounds?: { x: number; y: number; width: number; height: number }; };
export type SkillResult = { verified: boolean; partial?: boolean; message: string; data?: Record<string, unknown>; choices?: TaskChoice[] };
