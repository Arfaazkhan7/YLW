import { contextBridge, ipcRenderer } from 'electron';

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: unknown) => ipcRenderer.invoke('settings:update', patch),
  },
  avatar: {
    import: () => ipcRenderer.invoke('avatar:import'),
    restoreOriginal: () => ipcRenderer.invoke('avatar:restore-original'),
    getUrl: () => ipcRenderer.invoke('avatar:get-url'),
    ready: () => ipcRenderer.send('avatar:ready'),
    turnComplete: (sequence: number) => ipcRenderer.send('avatar:turn-complete', sequence),
  },
  animations: {
    list: () => ipcRenderer.invoke('animations:list'),
  },
  ai: {
    getStatus: () => ipcRenderer.invoke('ai:get-status'),
    testConnection: () => ipcRenderer.invoke('ai:test-connection'),
    testGeminiBackup: () => ipcRenderer.invoke('ai:test-gemini-backup'),
    setGeminiKey: (key: string) => ipcRenderer.invoke('ai:set-gemini-key', key),
    chat: (request: unknown) => ipcRenderer.invoke('ai:chat', request),
    cancel: (id: string) => ipcRenderer.send('ai:cancel', id),
    clearHistory: () => ipcRenderer.invoke('ai:clear-history'),
    clearMemory: () => ipcRenderer.invoke('ai:clear-memory'),
    onStream: (listener: (message: unknown) => void) => {
      const callback = (_event: Electron.IpcRendererEvent, message: unknown) => listener(message);
      ipcRenderer.on('ai:stream', callback);
      return () => ipcRenderer.removeListener('ai:stream', callback);
    },
  },
  local: {
    // Private memory is accessible only through validated main-process IPC.
    route: (text: string) => ipcRenderer.invoke('local:route', text),
    tools: () => ipcRenderer.invoke('local:tools'),
    mockTool: (id: string, input: unknown) => ipcRenderer.invoke('local:mock-tool', id, input),
    activity: () => ipcRenderer.invoke('local:activity'),
    emergencyStop: () => ipcRenderer.invoke('local:emergency-stop'),
    clearEmergencyStop: () => ipcRenderer.invoke('local:clear-emergency-stop'),
    checkPath: (path: string, operation: string) => ipcRenderer.invoke('local:check-path', path, operation),
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    add: (text: string) => ipcRenderer.invoke('memory:add', text),
    edit: (id: string, text: string) => ipcRenderer.invoke('memory:edit', id, text),
    delete: (id: string) => ipcRenderer.invoke('memory:delete', id),
    clear: () => ipcRenderer.invoke('memory:clear'),
    export: () => ipcRenderer.invoke('memory:export'),
    command: (text: string) => ipcRenderer.invoke('memory:command', text),
  },
  privacy: {
    chooseDirectory: () => ipcRenderer.invoke('privacy:choose-directory'),
  },
  tasks: {
    plan: (text: string) => ipcRenderer.invoke('task:plan', text),
    execute: (id: string) => ipcRenderer.invoke('task:execute', id),
      resume: (id: string, choiceId: string) => ipcRenderer.invoke('task:resume', id, choiceId),
      clarify: (id: string, answer: string) => ipcRenderer.invoke('task:clarify', id, answer),
    cancel: (id: string) => ipcRenderer.send('task:cancel', id),
    get: (id: string) => ipcRenderer.invoke('task:get', id),
    onEvent: (listener: (event: unknown) => void) => { const callback = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value); ipcRenderer.on('task:event', callback); return () => ipcRenderer.removeListener('task:event', callback); },
  },
  voice: {
    recognizerStatus: () => ipcRenderer.invoke('voice:recognizer-status'),
    chooseWhisperExecutable: () => ipcRenderer.invoke('voice:choose-whisper-executable'),
    chooseWhisperModel: () => ipcRenderer.invoke('voice:choose-whisper-model'),
    openReleasePage: () => ipcRenderer.invoke('voice:open-release-page'),
    downloadModel: () => ipcRenderer.invoke('voice:download-model'),
    cancelModelDownload: () => ipcRenderer.send('voice:cancel-model-download'),
    onModelDownloadProgress: (listener: (value: { received: number; total: number }) => void) => { const callback = (_event: Electron.IpcRendererEvent, value: { received: number; total: number }) => listener(value); ipcRenderer.on('voice:model-download-progress', callback); return () => ipcRenderer.removeListener('voice:model-download-progress', callback); },
    transcribe: (wavBase64: string, language?: 'auto' | 'en' | 'ta') => ipcRenderer.invoke('voice:transcribe', wavBase64, language),
    cancelTranscription: () => ipcRenderer.send('voice:cancel-transcription'),
    onPushToTalk: (listener: () => void) => { const callback = () => listener(); ipcRenderer.on('voice:push-to-talk', callback); return () => ipcRenderer.removeListener('voice:push-to-talk', callback); },
  },
  reminders: {
    onDelivered: (listener: (value: { title: string; missed: boolean }) => void) => { const callback = (_event: Electron.IpcRendererEvent, value: { title: string; missed: boolean }) => listener(value); ipcRenderer.on('reminder:delivered', callback); return () => ipcRenderer.removeListener('reminder:delivered', callback); },
  },
  media: {
    onChanged: (listener: (value: { kind: 'started' | 'stopped' | 'changed'; application: string; title: string; status: string }) => void) => { const callback = (_event: Electron.IpcRendererEvent, value: { kind: 'started' | 'stopped' | 'changed'; application: string; title: string; status: string }) => listener(value); ipcRenderer.on('media:changed', callback); return () => ipcRenderer.removeListener('media:changed', callback); },
  },
  companion: {
    onContext: (listener: (value: { kind: 'active-application'; application: string } | { kind: 'welcome-back' } | { kind: 'break-suggestion'; activeMinutes: number }) => void) => { const callback = (_event: Electron.IpcRendererEvent, value: { kind: 'active-application'; application: string } | { kind: 'welcome-back' } | { kind: 'break-suggestion'; activeMinutes: number }) => listener(value); ipcRenderer.on('companion:context', callback); return () => ipcRenderer.removeListener('companion:context', callback); },
  },
  uia: { status: () => ipcRenderer.invoke('uia:status') },
  spatial: {
    onState: (listener: (state: unknown) => void) => { const callback = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state); ipcRenderer.on('spatial:state', callback); return () => ipcRenderer.removeListener('spatial:state', callback); },
    gestureComplete: (actionId: string, reached: boolean) => ipcRenderer.send('spatial:gesture-complete', actionId, reached),
  },
  window: {
    focus: () => ipcRenderer.send('window:focus'),
    moveBy: (x: number, y: number) => ipcRenderer.send('window:move-by', x, y),
    setDragging: (active: boolean) => ipcRenderer.send('window:drag-state', active),
    setInteractionPaused: (active: boolean) => ipcRenderer.send('window:interaction-paused', active),
    captureOutsideClicks: (active: boolean) => ipcRenderer.send('window:capture-outside-clicks', active),
    setInteractionRegions: (regions: unknown) => ipcRenderer.send('window:interaction-regions', regions),
    testWalk: (direction: 'LEFT' | 'RIGHT') => ipcRenderer.send('window:test-walk', direction),
    getWalkState: () => ipcRenderer.invoke('window:get-walk-state'),
    getAvatarPosition: () => ipcRenderer.invoke('window:get-avatar-position'),
    showContextMenu: () => ipcRenderer.send('window:show-context-menu'),
    hide: () => ipcRenderer.send('window:hide'),
  },
  onSettingsChanged: (listener: () => void) => {
    const callback = () => listener();
    ipcRenderer.on('settings:changed', callback);
    return () => ipcRenderer.removeListener('settings:changed', callback);
  },
  onAvatarChanged: (listener: () => void) => {
    const callback = () => listener();
    ipcRenderer.on('avatar:changed', callback);
    return () => ipcRenderer.removeListener('avatar:changed', callback);
  },
  onGreeting: (listener: (message: string) => void) => {
    let active = true;
    void ipcRenderer.invoke('companion:get-greeting').then((message: unknown) => { if (active && typeof message === 'string') listener(message); }).catch(() => {});
    return () => { active = false; };
  },
  onOpenSettings: (listener: () => void) => {
    const callback = () => listener();
    ipcRenderer.on('settings:open', callback);
    return () => ipcRenderer.removeListener('settings:open', callback);
  },
  onOpenAnimationPanel: (listener: () => void) => {
    const callback = () => listener();
    ipcRenderer.on('animations:open', callback);
    return () => ipcRenderer.removeListener('animations:open', callback);
  },
  onWalkState: (listener: (state: unknown) => void) => {
    const callback = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state);
    ipcRenderer.on('companion:walk-state', callback);
    return () => ipcRenderer.removeListener('companion:walk-state', callback);
  },
  onAvatarPosition: (listener: (position: unknown) => void) => {
    const callback = (_event: Electron.IpcRendererEvent, position: unknown) => listener(position);
    ipcRenderer.on('companion:avatar-position', callback);
    return () => ipcRenderer.removeListener('companion:avatar-position', callback);
  },
};

contextBridge.exposeInMainWorld('ylw', api);
