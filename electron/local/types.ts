export type LocalIntentKind =
  | 'conversation' | 'information' | 'reasoning' | 'joke'
  | 'file-search' | 'file-operation' | 'application-control'
  | 'browser-operation' | 'system-operation' | 'reminder'
  | 'ambiguous-task' | 'unsupported';

export type ToolRisk = 'low' | 'permission' | 'confirmation' | 'blocked';
export type Permission =
  | 'application-control' | 'browser-automation' | 'file-access'
  | 'screen-capture' | 'microphone' | 'system-control' | 'media-awareness';

export type LocalEntities = {
  action?: string;
  application?: string;
  fileName?: string;
  folder?: string;
  website?: string;
  searchQuery?: string;
  browser?: 'chrome' | 'edge';
  profileId?: string;
  tabTitlePrefix?: string;
  channelName?: string;
  videoTitle?: string;
  reminderTitle?: string;
  reminderDueAt?: string;
  reminderId?: string;
  source?: string;
  destination?: string;
};

export type LocalIntent = {
  kind: LocalIntentKind;
  confidence: number;
  entities: LocalEntities;
  steps: Array<{ kind: LocalIntentKind; action: string; entities: LocalEntities }>;
  cloudAllowed: boolean;
  clarification?: string;
};

export type LocalToolDefinition = {
  id: string;
  title: string;
  permission: Permission;
  risk: ToolRisk;
  timeoutMs: number;
  cancellable: boolean;
  validateInput: (value: unknown) => boolean;
  validateResult: (value: unknown) => boolean;
};

export type PolicyDecision = {
  allowed: boolean;
  requiresConfirmation: boolean;
  reason: string;
  risk: ToolRisk;
};

export type ActivityRecord = {
  timestamp: number;
  action: string;
  decision: 'allowed' | 'denied' | 'confirmation-required' | 'mocked' | 'stopped';
};
