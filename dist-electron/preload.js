"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const api = {
    settings: {
        get: () => electron_1.ipcRenderer.invoke('settings:get'),
        update: (patch) => electron_1.ipcRenderer.invoke('settings:update', patch),
    },
    avatar: {
        import: () => electron_1.ipcRenderer.invoke('avatar:import'),
        restoreOriginal: () => electron_1.ipcRenderer.invoke('avatar:restore-original'),
        getUrl: () => electron_1.ipcRenderer.invoke('avatar:get-url'),
        ready: () => electron_1.ipcRenderer.send('avatar:ready'),
        turnComplete: (sequence) => electron_1.ipcRenderer.send('avatar:turn-complete', sequence),
    },
    animations: {
        list: () => electron_1.ipcRenderer.invoke('animations:list'),
    },
    ai: {
        getStatus: () => electron_1.ipcRenderer.invoke('ai:get-status'),
        testConnection: () => electron_1.ipcRenderer.invoke('ai:test-connection'),
        testGeminiBackup: () => electron_1.ipcRenderer.invoke('ai:test-gemini-backup'),
        setGeminiKey: (key) => electron_1.ipcRenderer.invoke('ai:set-gemini-key', key),
        chat: (request) => electron_1.ipcRenderer.invoke('ai:chat', request),
        cancel: (id) => electron_1.ipcRenderer.send('ai:cancel', id),
        clearHistory: () => electron_1.ipcRenderer.invoke('ai:clear-history'),
        clearMemory: () => electron_1.ipcRenderer.invoke('ai:clear-memory'),
        onStream: (listener) => {
            const callback = (_event, message) => listener(message);
            electron_1.ipcRenderer.on('ai:stream', callback);
            return () => electron_1.ipcRenderer.removeListener('ai:stream', callback);
        },
    },
    local: {
        // Private memory is accessible only through validated main-process IPC.
        route: (text) => electron_1.ipcRenderer.invoke('local:route', text),
        tools: () => electron_1.ipcRenderer.invoke('local:tools'),
        mockTool: (id, input) => electron_1.ipcRenderer.invoke('local:mock-tool', id, input),
        activity: () => electron_1.ipcRenderer.invoke('local:activity'),
        emergencyStop: () => electron_1.ipcRenderer.invoke('local:emergency-stop'),
        clearEmergencyStop: () => electron_1.ipcRenderer.invoke('local:clear-emergency-stop'),
        checkPath: (path, operation) => electron_1.ipcRenderer.invoke('local:check-path', path, operation),
    },
    memory: {
        list: () => electron_1.ipcRenderer.invoke('memory:list'),
        add: (text) => electron_1.ipcRenderer.invoke('memory:add', text),
        edit: (id, text) => electron_1.ipcRenderer.invoke('memory:edit', id, text),
        delete: (id) => electron_1.ipcRenderer.invoke('memory:delete', id),
        clear: () => electron_1.ipcRenderer.invoke('memory:clear'),
        export: () => electron_1.ipcRenderer.invoke('memory:export'),
        command: (text) => electron_1.ipcRenderer.invoke('memory:command', text),
    },
    privacy: {
        chooseDirectory: () => electron_1.ipcRenderer.invoke('privacy:choose-directory'),
    },
    tasks: {
        plan: (text) => electron_1.ipcRenderer.invoke('task:plan', text),
        execute: (id) => electron_1.ipcRenderer.invoke('task:execute', id),
        resume: (id, choiceId) => electron_1.ipcRenderer.invoke('task:resume', id, choiceId),
        clarify: (id, answer) => electron_1.ipcRenderer.invoke('task:clarify', id, answer),
        cancel: (id) => electron_1.ipcRenderer.send('task:cancel', id),
        get: (id) => electron_1.ipcRenderer.invoke('task:get', id),
        onEvent: (listener) => { const callback = (_event, value) => listener(value); electron_1.ipcRenderer.on('task:event', callback); return () => electron_1.ipcRenderer.removeListener('task:event', callback); },
    },
    voice: {
        recognizerStatus: () => electron_1.ipcRenderer.invoke('voice:recognizer-status'),
        chooseWhisperExecutable: () => electron_1.ipcRenderer.invoke('voice:choose-whisper-executable'),
        chooseWhisperModel: () => electron_1.ipcRenderer.invoke('voice:choose-whisper-model'),
        openReleasePage: () => electron_1.ipcRenderer.invoke('voice:open-release-page'),
        downloadModel: () => electron_1.ipcRenderer.invoke('voice:download-model'),
        cancelModelDownload: () => electron_1.ipcRenderer.send('voice:cancel-model-download'),
        onModelDownloadProgress: (listener) => { const callback = (_event, value) => listener(value); electron_1.ipcRenderer.on('voice:model-download-progress', callback); return () => electron_1.ipcRenderer.removeListener('voice:model-download-progress', callback); },
        transcribe: (wavBase64, language) => electron_1.ipcRenderer.invoke('voice:transcribe', wavBase64, language),
        cancelTranscription: () => electron_1.ipcRenderer.send('voice:cancel-transcription'),
        onPushToTalk: (listener) => { const callback = () => listener(); electron_1.ipcRenderer.on('voice:push-to-talk', callback); return () => electron_1.ipcRenderer.removeListener('voice:push-to-talk', callback); },
    },
    reminders: {
        onDelivered: (listener) => { const callback = (_event, value) => listener(value); electron_1.ipcRenderer.on('reminder:delivered', callback); return () => electron_1.ipcRenderer.removeListener('reminder:delivered', callback); },
    },
    media: {
        onChanged: (listener) => { const callback = (_event, value) => listener(value); electron_1.ipcRenderer.on('media:changed', callback); return () => electron_1.ipcRenderer.removeListener('media:changed', callback); },
    },
    companion: {
        onContext: (listener) => { const callback = (_event, value) => listener(value); electron_1.ipcRenderer.on('companion:context', callback); return () => electron_1.ipcRenderer.removeListener('companion:context', callback); },
    },
    uia: { status: () => electron_1.ipcRenderer.invoke('uia:status') },
    spatial: {
        onState: (listener) => { const callback = (_event, state) => listener(state); electron_1.ipcRenderer.on('spatial:state', callback); return () => electron_1.ipcRenderer.removeListener('spatial:state', callback); },
        gestureComplete: (actionId, reached) => electron_1.ipcRenderer.send('spatial:gesture-complete', actionId, reached),
    },
    window: {
        focus: () => electron_1.ipcRenderer.send('window:focus'),
        moveBy: (x, y) => electron_1.ipcRenderer.send('window:move-by', x, y),
        setDragging: (active) => electron_1.ipcRenderer.send('window:drag-state', active),
        setInteractionPaused: (active) => electron_1.ipcRenderer.send('window:interaction-paused', active),
        captureOutsideClicks: (active) => electron_1.ipcRenderer.send('window:capture-outside-clicks', active),
        setInteractionRegions: (regions) => electron_1.ipcRenderer.send('window:interaction-regions', regions),
        testWalk: (direction) => electron_1.ipcRenderer.send('window:test-walk', direction),
        getWalkState: () => electron_1.ipcRenderer.invoke('window:get-walk-state'),
        getAvatarPosition: () => electron_1.ipcRenderer.invoke('window:get-avatar-position'),
        showContextMenu: () => electron_1.ipcRenderer.send('window:show-context-menu'),
        hide: () => electron_1.ipcRenderer.send('window:hide'),
    },
    onSettingsChanged: (listener) => {
        const callback = () => listener();
        electron_1.ipcRenderer.on('settings:changed', callback);
        return () => electron_1.ipcRenderer.removeListener('settings:changed', callback);
    },
    onAvatarChanged: (listener) => {
        const callback = () => listener();
        electron_1.ipcRenderer.on('avatar:changed', callback);
        return () => electron_1.ipcRenderer.removeListener('avatar:changed', callback);
    },
    onGreeting: (listener) => {
        let active = true;
        void electron_1.ipcRenderer.invoke('companion:get-greeting').then((message) => { if (active && typeof message === 'string')
            listener(message); }).catch(() => { });
        return () => { active = false; };
    },
    onOpenSettings: (listener) => {
        const callback = () => listener();
        electron_1.ipcRenderer.on('settings:open', callback);
        return () => electron_1.ipcRenderer.removeListener('settings:open', callback);
    },
    onOpenAnimationPanel: (listener) => {
        const callback = () => listener();
        electron_1.ipcRenderer.on('animations:open', callback);
        return () => electron_1.ipcRenderer.removeListener('animations:open', callback);
    },
    onWalkState: (listener) => {
        const callback = (_event, state) => listener(state);
        electron_1.ipcRenderer.on('companion:walk-state', callback);
        return () => electron_1.ipcRenderer.removeListener('companion:walk-state', callback);
    },
    onAvatarPosition: (listener) => {
        const callback = (_event, position) => listener(position);
        electron_1.ipcRenderer.on('companion:avatar-position', callback);
        return () => electron_1.ipcRenderer.removeListener('companion:avatar-position', callback);
    },
};
electron_1.contextBridge.exposeInMainWorld('ylw', api);
