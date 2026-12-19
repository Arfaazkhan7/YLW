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
  window: {
    moveBy: (x: number, y: number) => ipcRenderer.send('window:move-by', x, y),
    setDragging: (active: boolean) => ipcRenderer.send('window:drag-state', active),
    testWalk: (direction: 'LEFT' | 'RIGHT') => ipcRenderer.send('window:test-walk', direction),
    getWalkState: () => ipcRenderer.invoke('window:get-walk-state'),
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
    const callback = (_event: Electron.IpcRendererEvent, message: string) => listener(message);
    ipcRenderer.on('companion:greeting', callback);
    return () => ipcRenderer.removeListener('companion:greeting', callback);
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
};

contextBridge.exposeInMainWorld('ylw', api);
