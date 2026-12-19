export type AiProviderId = 'vireonix' | 'gemini';
export type AiIntent = 'conversation' | 'information' | 'joke' | 'desktop-task' | 'browser-task' | 'reminder' | 'unsupported';
export type AiEmotion = 'neutral' | 'happy' | 'curious' | 'thoughtful' | 'supportive' | 'playful';

export interface AiConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface AiToolRequest {
  kind: 'desktop-task' | 'browser-task' | 'reminder';
  summary: string;
  /** Phase 1 only identifies tasks. It cannot grant any execution authority. */
  executable: false;
}

export interface AiResponse {
  id: string;
  reply: string;
  emotion: AiEmotion;
  intent: AiIntent;
  animationSuggestion?: string;
  toolRequest?: AiToolRequest;
}

export interface AiConnectionResult {
  ok: boolean;
  message: string;
  models?: string[];
  backupAvailable?: boolean;
  geminiKeyConfigured: boolean;
  secureStorageAvailable: boolean;
}

export interface AiStatus {
  provider: AiProviderId;
  model: string;
  geminiBackupEnabled: boolean;
  geminiKeyConfigured: boolean;
  secureStorageAvailable: boolean;
}
