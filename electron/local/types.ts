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
  fileType?: string;
  folder?: string;
  website?: string;
  downloadUrl?: string;
  searchQuery?: string;
  browser?: 'chrome' | 'edge';
  profileId?: string;
  tabTitlePrefix?: string;
  channelName?: string;
  videoTitle?: string;
  reminderTitle?: string;
  reminderDueAt?: string;
  reminderRecurrence?: 'daily';
  reminderId?: string;
  reminderQuery?: string;
  settingsPage?: 'system' | 'display' | 'sound' | 'network' | 'wifi' | 'bluetooth' | 'apps' | 'storage' | 'windows-update' | 'privacy';
  source?: string;
  destination?: string;
  documentTitle?: string;
  documentContent?: string;
  documentFormat?: 'docx' | 'xlsx' | 'pptx' | 'pdf';
  documentRows?: Array<Array<string | number | boolean | null>>;
  documentFormulas?: Array<{ cell: string; formula: string }>;
  documentSlides?: Array<{ title: string; body: string }>;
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
  inputSchema: string;
  validateInput: (value: unknown) => boolean;
  validateResult: (value: unknown) => boolean;
};

export type PolicyDecision = {
  allowed: boolean;
  requiresConfirmation: boolean;
  reason: string;
  risk: ToolRisk;
};

export type PolicyContext = {
  originalRequest?: string;
  stepIndex?: number;
  stepCount?: number;
};

export type ActivityRecord = {
  timestamp: number;
  action: string;
  decision: 'allowed' | 'denied' | 'confirmation-required' | 'mocked' | 'stopped';
};
