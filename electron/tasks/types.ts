export type TaskStatus = 'queued' | 'running' | 'awaiting-confirmation' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'unsupported';
export type TaskEventType = 'task-queued' | 'target-discovered' | 'target-bounds-available' | 'step-started' | 'action-requested' | 'action-executed' | 'result-verified' | 'task-failed' | 'task-cancelled' | 'task-completed';
export type TaskStep = { id: string; toolId: string; input: Record<string, unknown>; dependsOn?: string[]; attempts: number; status: 'pending' | 'running' | 'awaiting-confirmation' | 'completed' | 'failed' | 'cancelled' };
export type LocalTask = { id: string; title: string; status: TaskStatus; steps: TaskStep[]; createdAt: number; updatedAt: number; message: string; };
export type TaskEvent = { taskId: string; type: TaskEventType; timestamp: number; stepId?: string; message: string; targetId?: string; bounds?: { x: number; y: number; width: number; height: number }; };
export type SkillResult = { verified: boolean; partial?: boolean; message: string; data?: Record<string, unknown>; };
