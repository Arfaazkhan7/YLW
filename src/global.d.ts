export {};

declare global {
  interface Window {
    ylw: {
      settings: {
        get: () => Promise<YlwSettings>;
        update: (patch: Partial<Pick<YlwSettings, 'clickThrough' | 'autonomousWalking' | 'mouseFollow' | 'mouseFollowSpeed' | 'mouseFollowDistance' | 'geminiBackupEnabled' | 'geminiModel' | 'personality' | 'conversationHistoryEnabled' | 'longTermMemoryEnabled' | 'fileAccessEnabled' | 'browserAutomationEnabled' | 'mediaAwarenessEnabled' | 'watchTogetherEnabled' | 'activeWindowAwarenessEnabled' | 'focusModeEnabled' | 'interactionFrequency' | 'applicationControlEnabled' | 'executionMode' | 'screenCaptureEnabled' | 'microphoneAccessEnabled' | 'allowedDirectories' | 'localActivityHistoryEnabled' | 'confirmationPreference' | 'speechEnabled' | 'speechVoiceUri' | 'speechRate' | 'speechVolume' | 'speechMuted' | 'autonomousBehaviourEnabled' | 'quietMode' | 'humourFrequency' | 'avatarScale' | 'startWithWindows'>>) => Promise<YlwSettings>;
      };
      avatar: {
        import: () => Promise<{ ok: boolean; error?: string }>;
        restoreOriginal: () => Promise<{ ok: boolean }>;
        getUrl: () => Promise<string | null>;
      ready: () => void;
      turnComplete: (sequence: number) => void;
      };
      animations: {
        list: () => Promise<YlwAnimationAsset[]>;
      };
      ai: {
        getStatus: () => Promise<YlwAiStatus>;
        testConnection: () => Promise<YlwAiConnectionResult>;
        testGeminiBackup: () => Promise<YlwAiConnectionResult>;
        setGeminiKey: (key: string) => Promise<{ ok: boolean; message: string }>;
        chat: (request: { id: string; text: string }) => Promise<YlwAiResponse>;
        cancel: (id: string) => void;
        clearHistory: () => Promise<{ ok: boolean }>;
        clearMemory: () => Promise<{ ok: boolean }>;
        onStream: (listener: (message: YlwAiStream) => void) => () => void;
      };
      local: {
        route: (text: string) => Promise<YlwLocalIntent>;
        tools: () => Promise<YlwLocalTool[]>;
        mockTool: (id: string, input: unknown) => Promise<{ decision: YlwPolicyDecision; result?: unknown }>;
        activity: () => Promise<YlwActivityRecord[]>;
        emergencyStop: () => Promise<{ ok: boolean }>;
        clearEmergencyStop: () => Promise<{ ok: boolean }>;
        checkPath: (path: string, operation: string) => Promise<{ allowed: boolean; canonicalPath?: string; reason: string }>;
      };
      memory: {
        list: () => Promise<YlwMemoryItem[]>;
        add: (text: string) => Promise<YlwMemoryItem>;
        edit: (id: string, text: string) => Promise<YlwMemoryItem>;
        delete: (id: string) => Promise<boolean>;
        clear: () => Promise<{ ok: boolean }>;
        export: () => Promise<{ ok: boolean }>;
        command: (text: string) => Promise<{ handled: boolean; reply?: string }>;
      };
      privacy: { chooseDirectory: () => Promise<string | null>; };
      tasks: {
        plan: (text: string) => Promise<YlwTask>;
        execute: (id: string) => Promise<YlwTask>;
        resume: (id: string, choiceId: string) => Promise<YlwTask>;
        clarify: (id: string, answer: string) => Promise<YlwTask>;
        cancel: (id: string) => void;
        get: (id: string) => Promise<YlwTask | null>;
        onEvent: (listener: (event: YlwTaskEvent) => void) => () => void;
      };
      voice: {
        recognizerStatus: () => Promise<{ available: boolean; executableConfigured: boolean; modelConfigured: boolean; message: string }>;
        chooseWhisperExecutable: () => Promise<string | null>;
        chooseWhisperModel: () => Promise<string | null>;
        openReleasePage: () => Promise<void>;
        downloadModel: () => Promise<{ ok: boolean; cancelled?: boolean; path?: string; bytes?: number }>;
        cancelModelDownload: () => void;
        onModelDownloadProgress: (listener: (value: { received: number; total: number }) => void) => () => void;
        transcribe: (wavBase64: string, language?: 'auto' | 'en' | 'ta') => Promise<{ text: string; language: string }>;
        cancelTranscription: () => void;
        onPushToTalk: (listener: () => void) => () => void;
      };
      reminders: { onDelivered: (listener: (value: { title: string; missed: boolean }) => void) => () => void; };
      media: { onChanged: (listener: (value: { kind: 'started' | 'stopped' | 'changed'; application: string; title: string; status: string }) => void) => () => void; };
      companion: { onContext: (listener: (value: { kind: 'active-application'; application: string } | { kind: 'welcome-back' } | { kind: 'break-suggestion'; activeMinutes: number }) => void) => () => void; };
      uia: { status: () => Promise<{ available: boolean; activeRequests: number }>; };
      spatial: {
        onState: (listener: (state: { taskId?: string; phase: string; message: string; targetPoint?: { x: number; y: number } }) => void) => () => void;
        gestureComplete: (actionId: string, reached: boolean) => void;
      };
      window: {
        focus: () => void;
        moveBy: (x: number, y: number) => void;
        setDragging: (active: boolean) => void;
        setInteractionPaused: (active: boolean) => void;
        captureOutsideClicks: (active: boolean) => void;
        setInteractionRegions: (regions: YlwInteractionRegion[]) => void;
        testWalk: (direction: WalkDirection) => void;
        getWalkState: () => Promise<WalkState>;
        getAvatarPosition: () => Promise<AvatarOverlayPosition>;
        showContextMenu: () => void;
        hide: () => void;
      };
      onSettingsChanged: (listener: () => void) => () => void;
      onAvatarChanged: (listener: () => void) => () => void;
      onGreeting: (listener: (message: string) => void) => () => void;
      onOpenSettings: (listener: () => void) => () => void;
      onOpenAnimationPanel: (listener: () => void) => () => void;
      onWalkState: (listener: (state: WalkState) => void) => () => void;
      onAvatarPosition: (listener: (position: AvatarOverlayPosition) => void) => () => void;
    };
  }

  interface YlwSettings {
    schemaVersion: 10;
    avatarKind: 'observer' | 'vrm';
    avatarPath?: string;
    clickThrough: boolean;
    autonomousWalking: boolean;
    mouseFollow: boolean;
    mouseFollowSpeed: number;
    mouseFollowDistance: number;
    aiProvider: 'vireonix';
    aiModel: string;
    geminiBackupEnabled: boolean;
    geminiModel: string;
    personality: 'friendly' | 'playful' | 'focused';
    conversationHistoryEnabled: boolean;
    longTermMemoryEnabled: boolean;
    fileAccessEnabled: boolean;
    browserAutomationEnabled: boolean;
    mediaAwarenessEnabled: boolean;
    watchTogetherEnabled: boolean;
    activeWindowAwarenessEnabled: boolean;
    focusModeEnabled: boolean;
    interactionFrequency: 'low' | 'normal' | 'high';
    applicationControlEnabled: boolean;
    executionMode: 'cursor' | 'automation';
    screenCaptureEnabled: boolean;
    visualTaskActionBudget: number;
    microphoneAccessEnabled: boolean;
    allowedDirectories: string[];
    localActivityHistoryEnabled: boolean;
    confirmationPreference: 'always' | 'summary';
    speechEnabled: boolean;
    speechVoiceUri?: string;
    speechRate: number;
    speechVolume: number;
    speechMuted: boolean;
    autonomousBehaviourEnabled: boolean;
    quietMode: boolean;
    humourFrequency: 'low' | 'normal' | 'high';
    pushToTalkShortcut: string;
    whisperExecutablePath?: string;
    whisperModelPath?: string;
    avatarScale: number;
    startWithWindows: boolean;
    lastBounds?: { x: number; y: number; width: number; height: number };
    lastAvatarPosition?: { x: number; y: number };
  }

  interface YlwAnimationAsset {
    id: string;
    category: 'dance' | 'greetings' | 'idle' | 'moves' | 'reaction' | 'custom';
    name: string;
    duration: number | null;
    formatVersion: string | null;
  }

  type WalkDirection = 'LEFT' | 'RIGHT' | 'UP' | 'DOWN' | 'UP_LEFT' | 'UP_RIGHT' | 'DOWN_LEFT' | 'DOWN_RIGHT';
  type WalkState = {
    phase: 'IDLE' | 'TURNING' | 'WALKING' | 'STOPPING';
    direction: WalkDirection | null;
    /** Radians: 0 faces screen-down/viewer, +PI/2 faces screen-right. */
    facingAngle?: number;
    sequence: number;
  };

  type AvatarOverlayPosition = { x: number; y: number };
  type YlwInteractionRegion = { x: number; y: number; width: number; height: number };
  type YlwAiIntent = 'conversation' | 'information' | 'joke' | 'desktop-task' | 'browser-task' | 'reminder' | 'unsupported';
  type YlwAiEmotion = 'neutral' | 'happy' | 'curious' | 'thoughtful' | 'supportive' | 'playful';
  type YlwAiResponse = { id: string; reply: string; emotion: YlwAiEmotion; intent: YlwAiIntent; animationSuggestion?: string; toolRequest?: { kind: 'desktop-task' | 'browser-task' | 'reminder'; summary: string; executable: false } };
  type YlwAiStatus = { provider: 'vireonix' | 'gemini'; model: string; geminiBackupEnabled: boolean; geminiKeyConfigured: boolean; secureStorageAvailable: boolean };
  type YlwAiConnectionResult = { ok: boolean; message: string; models?: string[]; backupAvailable: boolean; geminiKeyConfigured: boolean; secureStorageAvailable: boolean };
  type YlwAiStream = { id: string; delta: string };
  type YlwMemoryItem = { id: string; text: string; createdAt: number; updatedAt: number };
  type YlwLocalIntent = { kind: string; confidence: number; entities: Record<string, string | undefined>; steps: Array<{ action: string; entities: Record<string, string | undefined> }>; cloudAllowed: boolean; clarification?: string };
  type YlwLocalTool = { id: string; title: string; permission: string; risk: string; timeoutMs: number; cancellable: boolean };
  type YlwPolicyDecision = { allowed: boolean; requiresConfirmation: boolean; reason: string; risk: string };
  type YlwActivityRecord = { timestamp: number; action: string; decision: string };
  type YlwTask = { id: string; title: string; originalRequest?: string; status: string; message: string; trace?: Array<{ timestamp: number; stage: 'planning' | 'permission' | 'observer' | 'execution' | 'verification' | 'task'; status: 'started' | 'passed' | 'blocked' | 'failed' | 'waiting'; stepId?: string; toolId?: string; message: string }>; adaptiveVisual?: boolean; state?: { visualRun?: { actionBudget: number; startedAt: number; progressCount: number }; visualDecisionTrace?: Array<{ status: 'action' | 'done' | 'clarify'; inferenceMs?: number; captureMs?: number; cacheHit?: boolean }>; visualActionMetrics?: Array<{ observerSyncMs?: number[]; executionMs?: number; verified?: boolean }>; lastObservation?: { stepId: string; verified: boolean; partial: boolean; message: string; data?: Record<string, unknown> } }; choices?: Array<{ id: string; label: string; description?: string }>; selectedTarget?: { id: string; label: string; description?: string }; steps: Array<{ id: string; toolId: string; status: string }> };
  type YlwTaskEvent = { taskId: string; type: string; timestamp: number; stepId?: string; message: string };
}
