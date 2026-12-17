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
  },
  window: {
    moveBy: (x: number, y: number) => ipcRenderer.send('window:move-by', x, y),
    setDragging: (active: boolean) => ipcRenderer.send('window:drag-state', active),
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
  onWalkState: (listener: (state: string) => void) => {
    const callback = (_event: Electron.IpcRendererEvent, state: string) => listener(state);
    ipcRenderer.on('companion:walk-state', callback);
    return () => ipcRenderer.removeListener('companion:walk-state', callback);
  },
};

contextBridge.exposeInMainWorld('ylw', api);
