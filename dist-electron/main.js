"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const node_fs_1 = require("node:fs");
const node_crypto_1 = require("node:crypto");
const node_stream_1 = require("node:stream");
const promises_1 = require("node:stream/promises");
const node_path_1 = require("node:path");
const node_url_1 = require("node:url");
const animation_registry_1 = require("./animation-registry");
const cloud_brain_1 = require("./ai/cloud-brain");
const secret_store_1 = require("./ai/secret-store");
const local_vision_1 = require("./ai/local-vision");
const intent_router_1 = require("./local/intent-router");
const security_engine_1 = require("./local/security-engine");
const control_confirmation_1 = require("./local/control-confirmation");
const filesystem_policy_1 = require("./local/filesystem-policy");
const ipc_guard_1 = require("./local/ipc-guard");
const local_skills_1 = require("./tasks/local-skills");
const workflow_engine_1 = require("./tasks/workflow-engine");
const task_planning_service_1 = require("./tasks/task-planning-service");
const reminder_store_1 = require("./tasks/reminder-store");
const screen_perception_1 = require("./tasks/screen-perception");
const private_memory_1 = require("./memory/private-memory");
const coordinate_engine_1 = require("./spatial/coordinate-engine");
const interaction_controller_1 = require("./spatial/interaction-controller");
const application_launcher_1 = require("./spatial/application-launcher");
const video_target_1 = require("./spatial/video-target");
const user_interference_1 = require("./spatial/user-interference");
const local_recognizer_1 = require("./voice/local-recognizer");
const uia_service_1 = require("./native/uia-service");
const media_session_1 = require("./media/media-session");
const media_monitor_1 = require("./media/media-monitor");
const context_monitor_1 = require("./companion/context-monitor");
const settings_1 = require("./settings");
const window_manager_1 = require("./window-manager");
let settings;
let companion;
let tray = null;
let quitting = false;
let developmentUrl;
let animationRegistry;
let aiBrain;
let aiSecrets;
let localRouter;
let securityEngine;
let filesystemPolicy;
let workflowEngine;
let taskOrchestrator;
let screenPerception;
let localVision;
let spatial;
let interactionController;
let localRecognizer;
let recognitionController;
let registeredPushToTalkShortcut;
let uiAutomation;
let reminders;
let modelDownload;
let privateMemory;
let mediaMonitor;
let contextMonitor;
const pendingTaskExecutions = new Set();
const activeTaskExecutions = new Set();
const deferredExecutionModeChanges = [];
const activeSpatialWalks = new Map();
const pendingSpatialGestures = new Map();
let spatialRequestSequence = 0;
const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const visualTest = isDevelopment ? process.env.YLW_VISUAL_TEST : undefined;
// The packaged companion can stay open while its development build runs.
// Electron uses the userData path for both the app lock and Chromium caches,
// so sharing the packaged directory would make the dev process quit at the
// single-instance check (and can produce misleading cache permission errors).
if (isDevelopment) {
    const developmentDataPath = (0, node_path_1.join)(electron_1.app.getPath('appData'), 'YLW-Development');
    (0, node_fs_1.mkdirSync)(developmentDataPath, { recursive: true });
    electron_1.app.setPath('userData', developmentDataPath);
}
// Three.js loads the VRM with fetch/XHR, so this scheme must be declared before
// Electron's ready event. Registering only the handler later leaves the scheme
// unsupported in packaged renderers and results in a transparent canvas.
electron_1.protocol.registerSchemesAsPrivileged([
    {
        scheme: 'ylw-avatar',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
    {
        scheme: 'ylw-animation',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);
if (!electron_1.app.requestSingleInstanceLock()) {
    electron_1.app.quit();
}
electron_1.app.on('second-instance', () => {
    companion?.show();
    companion?.get()?.focus();
});
electron_1.app.whenReady().then(() => {
    // Windows UI Automation drives the embodied target-discovery pipeline.
    // Electron otherwise exposes only Chromium pane placeholders to UIA.
    electron_1.app.setAccessibilitySupportEnabled(true);
    settings = new settings_1.SettingsStore();
    aiSecrets = new secret_store_1.AiSecretStore();
    aiBrain = new cloud_brain_1.CloudBrain(settings, aiSecrets);
    privateMemory = new private_memory_1.PrivateMemoryStore((0, node_path_1.join)(electron_1.app.getPath('userData'), 'ylw-private-memory.json'), {
        available: () => electron_1.safeStorage.isEncryptionAvailable(),
        encrypt: (plain) => electron_1.safeStorage.encryptString(plain),
        decrypt: (ciphertext) => electron_1.safeStorage.decryptString(ciphertext),
    });
    localRouter = new intent_router_1.LocalIntentRouter();
    securityEngine = new security_engine_1.SecurityEngine();
    filesystemPolicy = new filesystem_policy_1.RestrictedFilesystemPolicy();
    uiAutomation = new uia_service_1.UiAutomationService();
    reminders = new reminder_store_1.ReminderStore((0, node_path_1.join)(electron_1.app.getPath('userData'), 'ylw-reminders.json'), (reminder) => {
        if (electron_1.Notification.isSupported())
            new electron_1.Notification({ title: reminder.missed ? 'Missed YLW reminder' : 'YLW reminder', body: reminder.title }).show();
        companion?.get()?.webContents.send('reminder:delivered', { title: reminder.title, missed: Boolean(reminder.missed) });
    });
    const mediaSession = new media_session_1.MediaSessionService();
    screenPerception = new screen_perception_1.ScreenPerceptionService();
    const localModelDirectory = process.env.YLW_LOCAL_MODEL_DIR || (0, node_path_1.join)(electron_1.app.getAppPath(), '.local-models', 'smolvlm2-500m');
    const localRuntimeDirectory = process.env.YLW_LOCAL_RUNTIME_DIR || (0, node_path_1.join)(electron_1.app.getAppPath(), '.local-models', 'runtime');
    localVision = new local_vision_1.LocalVisionService(localModelDirectory, localRuntimeDirectory, securityEngine.tools.list().filter((tool) => tool.id !== 'system.sensitive').map(({ id, title, permission, risk, inputSchema }) => ({ id, title, permission, risk, inputSchema })));
    workflowEngine = new workflow_engine_1.WorkflowEngine(securityEngine, new local_skills_1.LocalSkills(filesystemPolicy, uiAutomation, reminders, mediaSession, screenPerception, undefined, undefined, localVision), () => settings.get(), (taskEvent) => companion?.get()?.webContents.send('task:event', taskEvent), (context, signal) => taskOrchestrator ? taskOrchestrator.recover(context, signal) : Promise.resolve(null));
    taskOrchestrator = new task_planning_service_1.TaskOrchestrator(localRouter, aiBrain, securityEngine, workflowEngine);
    mediaMonitor = new media_monitor_1.MediaMonitor(mediaSession, () => settings.get(), (event) => companion?.get()?.webContents.send('media:changed', event));
    contextMonitor = new context_monitor_1.CompanionContextMonitor(uiAutomation, () => settings.get(), (event) => companion?.get()?.webContents.send('companion:context', event));
    spatial = new coordinate_engine_1.SpatialCoordinateEngine();
    interactionController = new interaction_controller_1.LocalInteractionController(spatial, (state) => {
        const owner = companion?.get();
        if (!owner)
            return;
        const bounds = state.target ? spatial.toDipBounds(state.target.bounds, state.target.source) : undefined;
        const overlay = owner.getBounds();
        const targetPoint = bounds ? { x: bounds.x + bounds.width / 2 - overlay.x, y: bounds.y + bounds.height / 2 - overlay.y } : undefined;
        if (state.phase === 'REACH_OR_GESTURE' && state.target && targetPoint) {
            console.info(`[YLW] Observer contact target ${state.taskId ?? 'unknown'}: ${state.target.label}; source=${state.target.source}; bounds=${JSON.stringify(state.target.bounds)}; targetDip=${JSON.stringify(targetPoint)}; observer=${JSON.stringify(companion.getAvatarOverlayPosition())}; approach=${JSON.stringify(state.plan?.destination)}; spacing=${(0, coordinate_engine_1.approachSpacingForAvatarScale)(settings.get().avatarScale)}.`);
        }
        owner.webContents.send('spatial:state', { ...state, ...(targetPoint ? { targetPoint } : {}) });
    }, (destination, facingAngle, signal) => companion?.walkToTarget(destination, facingAngle, signal) ?? Promise.resolve(false));
    localRecognizer = new local_recognizer_1.LocalRecognizer();
    animationRegistry = (0, animation_registry_1.createAnimationRegistry)(bundledAnimationRoot());
    const observer = bundledAvatarPath();
    try {
        if (!observer)
            throw new Error('Observer.vrm is missing.');
        const details = (0, animation_registry_1.inspectVrm)(observer);
        console.info(`[YLW] Bundled Observer asset: VRM ${details.version}${details.name ? ` (${details.name})` : ''}.`);
    }
    catch (error) {
        console.error('[YLW] Bundled Observer asset is invalid.', error);
    }
    console.info(`[YLW] Animation registry: ${animationRegistry.animations.length} valid VRMA file(s), ${animationRegistry.issues.length} issue(s).`);
    animationRegistry.issues.forEach((issue) => console.warn(`[YLW] Animation asset issue: ${issue.path}: ${issue.message}`));
    electron_1.protocol.handle('ylw-avatar', (request) => {
        const requestUrl = new URL(request.url);
        if (requestUrl.hostname !== 'active') {
            return new Response('Unknown YLW avatar resource', { status: 404 });
        }
        const avatar = activeAvatarPath();
        if (!avatar)
            return new Response('Bundled YLW VRM is unavailable', { status: 404 });
        console.info(`[YLW] Serving active VRM: ${avatar}`);
        return electron_1.net.fetch((0, node_url_1.pathToFileURL)(avatar).toString());
    });
    electron_1.protocol.handle('ylw-animation', (request) => {
        const requestUrl = new URL(request.url);
        if (requestUrl.hostname !== 'asset')
            return new Response('Unknown YLW animation resource', { status: 404 });
        const id = requestUrl.searchParams.get('id');
        const animation = id ? animationRegistry.getPath(id) : undefined;
        if (!animation)
            return new Response('Animation asset is unavailable', { status: 404 });
        return electron_1.net.fetch((0, node_url_1.pathToFileURL)(animation).toString());
    });
    companion = new window_manager_1.CompanionWindow(settings, (state) => {
        if (isDevelopment)
            console.info(`[YLW] Autonomous walking state: ${state.phase} ${state.direction ?? ''} #${state.sequence}`);
        companion?.get()?.webContents.send('companion:walk-state', state);
    }, (position) => companion?.get()?.webContents.send('companion:avatar-position', position));
    const baseUrl = isDevelopment
        ? process.env.VITE_DEV_SERVER_URL
        : (0, node_url_1.pathToFileURL)((0, node_path_1.join)(__dirname, '..', 'dist-renderer', 'index.html')).toString();
    const search = new URLSearchParams();
    if (isDevelopment && process.env.YLW_ANIMATION_TEST === '1')
        search.set('animationTest', '1');
    if (visualTest)
        search.set('visualTest', visualTest);
    const url = search.size ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${search}` : baseUrl;
    developmentUrl = url;
    const window = companion.create(url);
    if (visualTest)
        companion.setAutonomousWalking(false);
    if (isDevelopment) {
        // Keep renderer diagnostics in the launch terminal during validation. This
        // is deliberately development-only and makes WebGL/VRM loader failures
        // observable without exposing any new renderer privileges.
        window.webContents.on('console-message', (_event, _level, message, line, sourceId) => {
            console.info(`[YLW renderer] ${sourceId}:${line} ${message}`);
        });
    }
    window.on('close', (event) => {
        if (!quitting) {
            event.preventDefault();
            companion.hide();
        }
    });
    createTray();
    registerIpc();
    mediaMonitor.start();
    contextMonitor.start();
    electron_1.globalShortcut.register('CommandOrControl+Shift+Y', () => {
        const overlay = companion.get();
        if (!overlay || overlay.isDestroyed())
            return;
        if (settings.get().clickThrough) {
            // Click-through deliberately makes the overlay ignore every mouse
            // event. The global shortcut is therefore the reliable escape hatch:
            // one press restores body interaction without hiding the companion.
            updateSettings({ clickThrough: false });
            companion.show();
        }
        else if (overlay.isVisible())
            companion.hide();
        else
            companion.show();
    });
    registerPushToTalkShortcut();
});
function captureDevelopmentRenderer(window, url) {
    if (!isDevelopment || process.env.YLW_CAPTURE !== '1')
        return;
    if (process.env.YLW_CAPTURE_SEQUENCE === '1') {
        [2000, 4000, 6000, 8000, 10000].forEach((delay, index) => {
            setTimeout(() => {
                void window.webContents.capturePage().then((image) => {
                    if (image.isEmpty())
                        throw new Error('The renderer frame capture returned an empty image.');
                    const output = (0, node_path_1.join)(electron_1.app.getAppPath(), 'docs', 'diagnostics', `overlay-motion-${String(index + 1).padStart(2, '0')}.png`);
                    (0, node_fs_1.mkdirSync)((0, node_path_1.join)(electron_1.app.getAppPath(), 'docs', 'diagnostics'), { recursive: true });
                    (0, node_fs_1.writeFileSync)(output, image.toPNG());
                    console.info(`[YLW] Captured overlay motion frame: ${output}`);
                }).catch((error) => console.error('[YLW] Overlay motion capture failed', error));
            }, delay);
        });
        return;
    }
    const canvasCapture = process.env.YLW_WALK_TEST === '1';
    const requestedName = process.env.YLW_CAPTURE_NAME;
    const name = requestedName && /^[a-z0-9-]+\.png$/i.test(requestedName)
        ? requestedName
        : canvasCapture ? 'electron-walking-canvas.png' : url.includes('staticAvatar=1') ? 'electron-static.png' : 'electron-animated.png';
    const output = (0, node_path_1.join)(electron_1.app.getAppPath(), 'docs', 'diagnostics', name);
    // This captures only this application's compositor output. It never reads
    // the user's display, other windows, microphone, camera, or network.
    const delay = Math.max(0, Number(process.env.YLW_CAPTURE_DELAY_MS) || 10000);
    setTimeout(() => {
        const capture = canvasCapture
            ? window.webContents.executeJavaScript(`(() => document.querySelector('canvas')?.toDataURL('image/png') ?? '')()`)
                .then((dataUrl) => electron_1.nativeImage.createFromDataURL(dataUrl))
            : window.webContents.capturePage();
        void capture.then((image) => {
            if (image.isEmpty())
                throw new Error('The renderer capture returned an empty image.');
            (0, node_fs_1.mkdirSync)((0, node_path_1.join)(electron_1.app.getAppPath(), 'docs', 'diagnostics'), { recursive: true });
            (0, node_fs_1.writeFileSync)(output, image.toPNG());
            console.info(`[YLW] Captured renderer verification: ${output}`);
        }).catch((error) => console.error('[YLW] Renderer capture failed', error));
    }, delay);
}
electron_1.app.on('before-quit', () => { quitting = true; modelDownload?.abort(); contextMonitor?.dispose(); mediaMonitor?.dispose(); uiAutomation?.dispose(); reminders?.dispose(); void localVision?.dispose(); void screenPerception?.dispose(); });
electron_1.app.on('will-quit', () => electron_1.globalShortcut.unregisterAll());
function registerIpc() {
    electron_1.ipcMain.handle('settings:get', (event) => { assertTrustedSender(event); return settings.get(); });
    electron_1.ipcMain.handle('settings:update', async (event, input) => {
        assertTrustedSender(event);
        const patch = validateSettingsPatch(input);
        if (activeTaskExecutions.size > 0 && Object.prototype.hasOwnProperty.call(patch, 'executionMode') && patch.executionMode !== settings.get().executionMode) {
            const mode = patch.executionMode;
            console.info(`[YLW] Execution mode change to ${mode} queued until the current atomic UI action finishes.`);
            delete patch.executionMode;
            if (Object.keys(patch).length)
                updateSettings(patch);
            return new Promise((resolve) => deferredExecutionModeChanges.push({ mode, resolve }));
        }
        return updateSettings(patch);
    });
    electron_1.ipcMain.on('window:move-by', (_event, x, y) => {
        if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
            companion.moveBy(Math.max(-100, Math.min(100, x)), Math.max(-100, Math.min(100, y)));
        }
    });
    electron_1.ipcMain.on('window:drag-state', (_event, active) => {
        companion.setDragging(Boolean(active));
    });
    electron_1.ipcMain.on('window:interaction-paused', (_event, active) => companion.setAutonomousPaused(Boolean(active)));
    electron_1.ipcMain.on('window:capture-outside-clicks', (_event, active) => companion.setCaptureOutsideClicks(Boolean(active)));
    electron_1.ipcMain.on('window:focus', () => companion.focus());
    electron_1.ipcMain.on('window:interaction-regions', (_event, input) => {
        if (!Array.isArray(input))
            return;
        const regions = input
            .filter((value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value))
            .map((value) => ({ x: value.x, y: value.y, width: value.width, height: value.height }))
            .filter((value) => ([value.x, value.y, value.width, value.height].every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))));
        companion.setInteractionRegions(regions);
    });
    electron_1.ipcMain.on('window:hide', () => companion.hide());
    electron_1.ipcMain.on('window:show-context-menu', () => showContextMenu());
    electron_1.ipcMain.on('window:test-walk', (_event, direction) => {
        if (direction === 'LEFT' || direction === 'RIGHT')
            companion.testWalk(direction);
    });
    electron_1.ipcMain.handle('window:get-walk-state', () => companion.getWalkState());
    electron_1.ipcMain.handle('window:get-avatar-position', () => companion.getAvatarOverlayPosition());
    electron_1.ipcMain.handle('companion:get-greeting', (event) => {
        assertTrustedSender(event);
        const current = settings.get();
        return current.autonomousBehaviourEnabled && !current.quietMode && !current.focusModeEnabled ? startupGreeting() : null;
    });
    electron_1.ipcMain.handle('avatar:get-url', () => (activeAvatarPath() ? 'ylw-avatar://active' : null));
    electron_1.ipcMain.handle('animations:list', () => animationRegistry.animations);
    electron_1.ipcMain.handle('ai:get-status', (event) => { assertTrustedSender(event); return aiBrain.getStatus(); });
    electron_1.ipcMain.handle('ai:test-connection', (event) => { assertTrustedSender(event); return aiBrain.testConnection(); });
    electron_1.ipcMain.handle('ai:test-gemini-backup', (event) => { assertTrustedSender(event); return aiBrain.testGeminiBackup(); });
    electron_1.ipcMain.handle('ai:set-gemini-key', (event, value) => { assertTrustedSender(event); return aiSecrets.setGeminiKey(value); });
    electron_1.ipcMain.handle('ai:clear-history', (event) => {
        assertTrustedSender(event);
        aiBrain.clearConversationHistory();
        return { ok: true };
    });
    electron_1.ipcMain.handle('ai:clear-memory', (event) => {
        assertTrustedSender(event);
        aiBrain.clearLongTermMemory();
        return { ok: true };
    });
    electron_1.ipcMain.handle('memory:list', (event) => { assertTrustedSender(event); return privateMemory.list(); });
    electron_1.ipcMain.handle('memory:add', (event, text) => {
        assertTrustedSender(event);
        if (!settings.get().longTermMemoryEnabled)
            throw new Error('Enable local long-term memory first.');
        return privateMemory.add(text);
    });
    electron_1.ipcMain.handle('memory:edit', (event, id, text) => { assertTrustedSender(event); return privateMemory.edit(id, text); });
    electron_1.ipcMain.handle('memory:delete', (event, id) => { assertTrustedSender(event); return privateMemory.delete(id); });
    electron_1.ipcMain.handle('memory:clear', async (event) => {
        assertTrustedSender(event);
        const owner = companion.get();
        const options = { type: 'warning', title: 'Clear private memory', message: 'Delete every saved private memory item?', detail: 'This cannot be undone.', buttons: ['Cancel', 'Delete all'], defaultId: 0, cancelId: 0, noLink: true };
        const choice = owner ? await electron_1.dialog.showMessageBox(owner, options) : await electron_1.dialog.showMessageBox(options);
        if (choice.response !== 1)
            return { ok: false };
        privateMemory.clear();
        return { ok: true };
    });
    electron_1.ipcMain.handle('memory:export', async (event) => {
        assertTrustedSender(event);
        const owner = companion.get();
        const options = { title: 'Export private memory as readable JSON', defaultPath: 'ylw-private-memory-export.json', filters: [{ name: 'JSON', extensions: ['json'] }] };
        const choice = owner ? await electron_1.dialog.showSaveDialog(owner, options) : await electron_1.dialog.showSaveDialog(options);
        if (choice.canceled || !choice.filePath)
            return { ok: false };
        (0, node_fs_1.writeFileSync)(choice.filePath, privateMemory.exportJson(), 'utf8');
        return { ok: true };
    });
    electron_1.ipcMain.handle('memory:command', (event, raw) => {
        assertTrustedSender(event);
        if (typeof raw !== 'string' || raw.length > 1000)
            return { handled: false };
        const text = raw.trim();
        const remember = text.match(/^(?:ylw[, ]*)?(?:please\s+)?remember that\s+(.+)$/i);
        if (remember) {
            if (!settings.get().longTermMemoryEnabled)
                return { handled: true, reply: 'Enable local long-term memory in AI settings first.' };
            const item = privateMemory.add(remember[1]);
            return { handled: true, reply: `I saved that locally. Memory ID: ${item.id}` };
        }
        if (/^(?:ylw[, ]*)?(?:what do you remember|list memories|show memories)\??$/i.test(text)) {
            const items = privateMemory.list();
            return { handled: true, reply: items.length ? items.map((item) => `${item.id}: ${item.text}`).join('\n') : 'I have no saved private memory items.' };
        }
        const forget = text.match(/^(?:ylw[, ]*)?forget memory\s+([0-9a-f-]{36})$/i);
        if (forget)
            return { handled: true, reply: privateMemory.delete(forget[1]) ? 'I removed that private memory item.' : 'That memory ID was not found.' };
        return { handled: false };
    });
    electron_1.ipcMain.on('ai:cancel', (event, id) => { if (isTrustedSender(event))
        aiBrain.cancel(id); });
    electron_1.ipcMain.handle('ai:chat', async (event, input) => {
        assertTrustedSender(event);
        try {
            const value = input;
            const localIntent = localRouter.route(value?.text);
            if (!localIntent.cloudAllowed)
                return localIntentResponse(value?.id, localIntent);
            return await aiBrain.chat(input, (delta) => {
                if (!event.sender.isDestroyed())
                    event.sender.send('ai:stream', { id: input?.id, delta });
            });
        }
        catch (error) {
            const message = error instanceof cloud_brain_1.AiBrainError ? error.message : 'YLW could not complete that reply.';
            throw new Error(message);
        }
    });
    electron_1.ipcMain.handle('local:route', (event, text) => { assertTrustedSender(event); return localRouter.route(text); });
    electron_1.ipcMain.handle('local:tools', (event) => { assertTrustedSender(event); return securityEngine.tools.list().map(({ validateInput, validateResult, ...tool }) => tool); });
    electron_1.ipcMain.handle('local:mock-tool', (event, id, input) => {
        assertTrustedSender(event);
        const settingsValue = settings.get();
        if (typeof id === 'string' && id.startsWith('file.') && input && typeof input === 'object' && typeof input.path === 'string') {
            const pathDecision = filesystemPolicy.evaluate(input.path, settingsValue.allowedDirectories, id === 'file.delete' ? 'delete' : id === 'file.search' ? 'search' : 'read');
            if (!pathDecision.allowed)
                return { decision: { allowed: false, requiresConfirmation: false, reason: pathDecision.reason, risk: 'blocked' } };
        }
        const result = securityEngine.runMock(id, input, settingsValue);
        return result;
    });
    electron_1.ipcMain.handle('local:activity', (event) => { assertTrustedSender(event); return settings.get().localActivityHistoryEnabled ? securityEngine.getActivity() : []; });
    electron_1.ipcMain.handle('local:emergency-stop', (event) => { assertTrustedSender(event); securityEngine.emergencyStop(); taskOrchestrator.cancelAll(); uiAutomation.cancelAll(); return { ok: true }; });
    electron_1.ipcMain.handle('local:clear-emergency-stop', (event) => { assertTrustedSender(event); securityEngine.clearEmergencyStop(); return { ok: true }; });
    electron_1.ipcMain.handle('privacy:choose-directory', async (event) => {
        assertTrustedSender(event);
        const owner = companion.get();
        const options = { title: 'Allow a folder for future YLW file tools', properties: ['openDirectory'] };
        const result = owner ? await electron_1.dialog.showOpenDialog(owner, options) : await electron_1.dialog.showOpenDialog(options);
        return result.canceled ? null : result.filePaths[0] ?? null;
    });
    electron_1.ipcMain.handle('local:check-path', (event, path, operation) => {
        assertTrustedSender(event);
        const allowedOperation = operation === 'search' || operation === 'read' || operation === 'create' || operation === 'copy' || operation === 'delete' ? operation : 'read';
        return filesystemPolicy.evaluate(path, settings.get().allowedDirectories, allowedOperation);
    });
    electron_1.ipcMain.handle('task:plan', async (event, text) => {
        assertTrustedSender(event);
        return taskOrchestrator.plan(text);
    });
    electron_1.ipcMain.handle('task:resume', async (event, id, choiceId) => { assertTrustedSender(event); return taskOrchestrator.resume(id, choiceId); });
    electron_1.ipcMain.handle('task:clarify', async (event, id, answer) => {
        assertTrustedSender(event);
        return taskOrchestrator.clarify(id, answer);
    });
    electron_1.ipcMain.handle('task:execute', async (event, id) => {
        assertTrustedSender(event);
        if (typeof id !== 'string' || pendingTaskExecutions.has(id) || activeTaskExecutions.has(id))
            throw new Error('This task is already running through a permission or Observer gate.');
        activeTaskExecutions.add(id);
        try {
            let executionMode = settings.get().executionMode;
            let result = await taskOrchestrator.execute(id);
            applyDeferredExecutionModeChanges();
            executionMode = settings.get().executionMode;
            if (result.status !== 'awaiting-confirmation' && result.status !== 'awaiting-observer')
                return result;
            pendingTaskExecutions.add(id);
            try {
                while (result.status === 'awaiting-confirmation' || result.status === 'awaiting-observer') {
                    const waitingStatus = result.status;
                    const step = result.steps.find((item) => item.status === waitingStatus);
                    if (!step)
                        return result;
                    if (waitingStatus === 'awaiting-observer' && executionMode === 'automation') {
                        interactionController.beginAutomationAction(id, 'Automation Mode selected. Observer is showing the active-task cue; the permission-checked registered automation handler is next.');
                        await new Promise((resolve) => setTimeout(resolve, 350));
                        taskOrchestrator.recordObserverContact(id, step.id, 'Observer showed the Automation Mode working cue before the registered action handler ran.');
                        result = await taskOrchestrator.execute(id, step.id);
                        applyDeferredExecutionModeChanges();
                        executionMode = settings.get().executionMode;
                        interactionController.verify();
                        interactionController.complete('The registered Automation Mode action returned to independent local verification.');
                        continue;
                    }
                    if (waitingStatus === 'awaiting-confirmation') {
                        const owner = companion.get();
                        const options = {
                            type: 'warning',
                            title: 'Confirm local action',
                            message: `Allow YLW to perform ${step.toolId}?`,
                            detail: step.toolId === 'file.delete' && typeof step.input.path === 'string'
                                ? `Move this approved item to the recycle bin?\n${step.input.path}`
                                : step.toolId === 'application.open' && typeof step.input.application === 'string'
                                    ? `Open ${step.input.application} using the dynamically discovered Windows Search or Start control.`
                                    : step.toolId === 'browser.navigate' && typeof step.input.url === 'string'
                                        ? `Enter and submit the destination in the visible ${step.input.browser === 'edge' ? 'Edge' : 'Chrome'} address bar: ${safeUrlHost(step.input.url) ?? 'validated public website'}.`
                                        : step.toolId === 'browser.youtube-search' && typeof step.input.query === 'string'
                                            ? `Search public YouTube results for "${step.input.query.slice(0, 120)}" by entering and submitting the address in the visible browser.`
                                            : step.toolId === 'browser.youtube-play-video' && typeof step.input.titlePrefix === 'string'
                                                ? `Search the visible browser for a public YouTube result beginning with "${step.input.titlePrefix.slice(0, 120)}", then approach and activate the uniquely matching visible result.`
                                                : step.toolId === 'browser.youtube-play-first'
                                                    ? 'Approach and activate the first currently visible public YouTube video result in the identified browser window.'
                                                    : step.toolId === 'browser.new-tab'
                                                        ? `Open a blank tab through the visible ${step.input.browser === 'edge' ? 'Edge' : 'Chrome'} New Tab control.`
                                                        : (step.toolId === 'browser.select-tab' || step.toolId === 'browser.close-tab') && typeof step.input.titlePrefix === 'string'
                                                            ? `${step.toolId === 'browser.close-tab' ? 'Close' : 'Select'} the visible ${step.input.browser === 'edge' ? 'Edge' : 'Chrome'} tab beginning with "${step.input.titlePrefix.slice(0, 100)}".`
                                                            : step.toolId === 'browser.close-tab' && typeof step.input.titlePrefix === 'string'
                                                                ? `Close the ${step.input.browser} tab beginning with "${step.input.titlePrefix}"? Unsaved page data may be lost.`
                                                                : step.toolId === 'application.close' && typeof step.input.application === 'string'
                                                                    ? `Close the ${step.input.application} window? Unsaved work may require attention.`
                                                                    : (0, control_confirmation_1.isAccessibleControlAction)(step.toolId)
                                                                        ? (0, control_confirmation_1.accessibleControlConfirmation)(step.toolId, step.input)
                                                                        : `This action affects your computer. Requested tool: ${step.toolId}.`,
                            buttons: ['Cancel', 'Allow once'],
                            defaultId: 0,
                            cancelId: 0,
                            noLink: true,
                        };
                        const choice = owner ? await electron_1.dialog.showMessageBox(owner, options) : await electron_1.dialog.showMessageBox(options);
                        if (choice.response !== 1) {
                            taskOrchestrator.cancelPending(id);
                            return taskOrchestrator.get(id) ?? result;
                        }
                        if (taskOrchestrator.get(id)?.status !== 'awaiting-confirmation')
                            return taskOrchestrator.get(id) ?? result;
                    }
                    if ((0, control_confirmation_1.isAccessibleControlAction)(step.toolId) || step.toolId === 'application.open' || step.toolId === 'application.switch' || step.toolId === 'application.close' || step.toolId === 'system.open-settings' || step.toolId === 'browser.navigate' || step.toolId === 'browser.youtube-search' || step.toolId === 'browser.new-tab' || step.toolId === 'browser.select-tab' || step.toolId === 'browser.close-tab' || step.toolId === 'browser.youtube-play-first' || step.toolId === 'browser.youtube-play-video' || step.toolId === 'browser.youtube-latest') {
                        const controller = new AbortController();
                        let disposeGestureWait;
                        let stopUserInputWatch;
                        const cancelForUserInput = (message) => {
                            if (controller.signal.aborted)
                                return;
                            console.info(`[YLW] Stopping task ${id} for user input: ${message}`);
                            taskOrchestrator.recordObserverFailure(id, step.id, message);
                            interactionController.cancel(message);
                            controller.abort();
                            if (!taskOrchestrator.cancel(id))
                                taskOrchestrator.cancelPending(id);
                        };
                        const startUserInputWatch = async () => (0, user_interference_1.watchUserInputInterference)(async () => {
                            const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'user-context' });
                            if (!observed.Ok)
                                throw new Error(observed.Message || 'Windows input state could not be read.');
                            const state = asRecord(observed.Data);
                            const tick = state?.lastInputTick ?? state?.LastInputTick;
                            if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick < 0)
                                throw new Error('Windows did not return a valid last-input tick.');
                            return tick;
                        }, () => cancelForUserInput('Keyboard or mouse input was detected during the approved interaction. YLW stopped so the user can take control.'), { intervalMs: 250, onUnavailable: () => cancelForUserInput('Windows input monitoring became unavailable; YLW stopped the pending interaction.') });
                        activeSpatialWalks.set(id, controller);
                        try {
                            // Let Windows finish dispatching the user's approval click before
                            // taking the input-monitor baseline. Otherwise that same click can
                            // arrive one polling turn late and cancel the task immediately.
                            await new Promise((resolve) => setTimeout(resolve, 350));
                            stopUserInputWatch = await startUserInputWatch();
                            if (step.toolId === 'application.open') {
                                const application = typeof step.input.application === 'string' ? step.input.application : '';
                                const launcher = new application_launcher_1.EmbodiedApplicationLauncher(uiAutomation, async (interactionId, input, action, signal, mayMovePointer) => executeEmbodiedTargetAction(interactionId, input, signal, async () => {
                                    if (mayMovePointer) {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                    }
                                    try {
                                        return await action();
                                    }
                                    finally {
                                        if (mayMovePointer && !signal.aborted) {
                                            stopUserInputWatch = await startUserInputWatch();
                                        }
                                    }
                                }), (handle, text, signal) => locateOcrTarget(handle, text, signal));
                                const opened = await launcher.launch(application, `${id}:${step.id}`, controller.signal, executionMode);
                                if (!opened.ok) {
                                    console.warn(`[YLW] Application launch stopped: ${opened.message}`);
                                    taskOrchestrator.revokeObserverContact(id, step.id, `Observer contact failed: ${opened.message}`);
                                    interactionController.cancel(`Application launch stopped because Observer contact did not complete: ${opened.message}`);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                taskOrchestrator.recordObserverContact(id, step.id, opened.message);
                                result = await taskOrchestrator.execute(id, step.id);
                                applyDeferredExecutionModeChanges();
                                executionMode = settings.get().executionMode;
                                const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                if (!verified)
                                    interactionController.cancel('Windows Search opened an application window, but the task handler could not verify the requested application.');
                                continue;
                            }
                            if (executionMode === 'cursor'
                                && (step.toolId === 'application.switch' || step.toolId === 'automation.window-state')
                                && typeof step.input.application === 'string') {
                                const application = step.input.application.trim();
                                const name = application.toLocaleLowerCase();
                                const compactName = name.replace(/[^a-z0-9]/g, '');
                                const windowsBefore = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matchingBefore = windowsBefore.Ok && Array.isArray(windowsBefore.Data) ? windowsBefore.Data.filter(isRecord).filter((window) => {
                                    const title = String(window.title ?? window.Title ?? '').trim().toLocaleLowerCase();
                                    const process = String(window.process ?? window.Process ?? '').replace(/\.exe$/i, '').toLocaleLowerCase();
                                    return title === name || title.includes(name) || process.replace(/[^a-z0-9]/g, '').includes(compactName);
                                }) : [];
                                const foregroundBefore = matchingBefore.filter((window) => window.foreground === true || window.Foreground === true);
                                // EnumWindows visibility does not tell us whether another window
                                // covers the candidate. Only skip the visible launcher when the
                                // requested app is already the foreground target; otherwise
                                // Cursor Mode must surface it through Start/Search before its
                                // controls can receive real mouse input.
                                const alreadyVisibleWindow = foregroundBefore.length === 1 ? foregroundBefore[0] : undefined;
                                const alreadyVisibleHandle = alreadyVisibleWindow?.handle ?? alreadyVisibleWindow?.Handle;
                                const launcher = new application_launcher_1.EmbodiedApplicationLauncher(uiAutomation, async (interactionId, input, action, signal, mayMovePointer) => executeEmbodiedTargetAction(interactionId, input, signal, async () => {
                                    if (mayMovePointer) {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                    }
                                    try {
                                        return await action();
                                    }
                                    finally {
                                        if (mayMovePointer && !signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                }), (handle, text, signal) => locateOcrTarget(handle, text, signal));
                                const visibleHandleIsValid = typeof alreadyVisibleHandle === 'number' && Number.isSafeInteger(alreadyVisibleHandle) && alreadyVisibleHandle > 0;
                                const surfaced = visibleHandleIsValid
                                    ? { ok: true, message: `Cursor Mode selected the existing visible ${application} window from live Windows accessibility metadata.` }
                                    : await launcher.launch(application, `${id}:${step.id}:surface`, controller.signal, 'cursor');
                                if (!surfaced.ok) {
                                    const message = `Cursor Mode could not bring ${application} forward through visible Windows Search: ${surfaced.message}`;
                                    taskOrchestrator.recordObserverFailure(id, step.id, message);
                                    interactionController.cancel(message);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const observedWindows = visibleHandleIsValid
                                    ? windowsBefore
                                    : await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matchingWindows = observedWindows.Ok && Array.isArray(observedWindows.Data) ? observedWindows.Data.filter(isRecord).filter((window) => {
                                    const title = String(window.title ?? window.Title ?? '').trim().toLocaleLowerCase();
                                    const process = String(window.process ?? window.Process ?? '').replace(/\.exe$/i, '').toLocaleLowerCase();
                                    return title === name || title.includes(name) || process.replace(/[^a-z0-9]/g, '').includes(compactName);
                                }) : [];
                                const foregroundWindows = matchingWindows.filter((window) => window.foreground === true || window.Foreground === true);
                                const exactTitleWindows = matchingWindows.filter((window) => String(window.title ?? window.Title ?? '').trim().toLocaleLowerCase() === name);
                                const targetWindow = foregroundWindows.length === 1 ? foregroundWindows[0] : exactTitleWindows[0] ?? matchingWindows[0];
                                const handle = targetWindow?.handle ?? targetWindow?.Handle;
                                if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                                    const message = `The foreground ${application} window could not be uniquely identified after the visible Search interaction.`;
                                    taskOrchestrator.recordObserverFailure(id, step.id, message);
                                    interactionController.cancel(message);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                step.input.handle = handle;
                                if (step.toolId === 'application.switch')
                                    step.input.target = { controlType: 'window' };
                                if (!visibleHandleIsValid)
                                    taskOrchestrator.recordObserverContact(id, step.id, surfaced.message);
                                const synchronized = await executeEmbodiedTargetAction(`${id}:${step.id}:window`, step.input, controller.signal, async () => {
                                    stopUserInputWatch?.();
                                    stopUserInputWatch = undefined;
                                    try {
                                        result = await taskOrchestrator.execute(id, step.id);
                                        applyDeferredExecutionModeChanges();
                                        executionMode = settings.get().executionMode;
                                        return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                    }
                                    finally {
                                        if (!controller.signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                });
                                if (!synchronized && result.status !== 'awaiting-confirmation')
                                    taskOrchestrator.cancelPending(id);
                                continue;
                            }
                            if (step.toolId === 'system.open-settings') {
                                const page = typeof step.input.page === 'string' ? step.input.page : '';
                                const searchTerms = { system: 'system', display: 'display', sound: 'sound', network: 'network', wifi: 'Wi-Fi', bluetooth: 'bluetooth', apps: 'apps', storage: 'storage', 'windows-update': 'Windows Update', privacy: 'privacy' };
                                const query = searchTerms[page];
                                if (!query) {
                                    interactionController.cancel('The requested Windows Settings page is not in the approved page list.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const launcher = new application_launcher_1.EmbodiedApplicationLauncher(uiAutomation, async (interactionId, input, action, signal, mayMovePointer) => executeEmbodiedTargetAction(interactionId, input, signal, async () => {
                                    if (mayMovePointer) {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                    }
                                    try {
                                        return await action();
                                    }
                                    finally {
                                        if (mayMovePointer && !signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                }), (handle, text, signal) => locateOcrTarget(handle, text, signal));
                                const opened = await launcher.launch(query, `${id}:${step.id}`, controller.signal, executionMode);
                                if (!opened.ok) {
                                    taskOrchestrator.recordObserverFailure(id, step.id, `Cursor Mode could not open the requested Settings page through visible Windows Search: ${opened.message}`);
                                    interactionController.cancel(opened.message);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                taskOrchestrator.recordObserverContact(id, step.id, opened.message);
                                result = await taskOrchestrator.execute(id, step.id);
                                applyDeferredExecutionModeChanges();
                                executionMode = settings.get().executionMode;
                                if (result.steps.find((candidate) => candidate.id === step.id)?.status !== 'completed')
                                    interactionController.cancel('Windows Search did not leave the requested Settings page visibly open and verified.');
                                continue;
                            }
                            if (step.toolId === 'application.close' || step.toolId === 'application.switch')
                                step.input.target = { controlType: 'window' };
                            if (step.toolId === 'browser.navigate' || step.toolId === 'browser.youtube-search') {
                                const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
                                const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) => String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                                    && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
                                const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
                                let selected = foreground.length === 1 ? foreground[0]
                                    : executionMode === 'automation' && matching.length === 1 ? matching[0]
                                        : undefined;
                                if (!selected && executionMode === 'cursor') {
                                    // A uniquely named but background browser window is not a
                                    // visible Cursor target. Surface the requested browser through
                                    // Windows Search, then re-enumerate before observing its tab UI.
                                    const launcher = new application_launcher_1.EmbodiedApplicationLauncher(uiAutomation, async (interactionId, input, action, signal, mayMovePointer) => executeEmbodiedTargetAction(interactionId, input, signal, async () => {
                                        if (mayMovePointer) {
                                            stopUserInputWatch?.();
                                            stopUserInputWatch = undefined;
                                        }
                                        try {
                                            return await action();
                                        }
                                        finally {
                                            if (mayMovePointer && !signal.aborted)
                                                stopUserInputWatch = await startUserInputWatch();
                                        }
                                    }), (handle, text, signal) => locateOcrTarget(handle, text, signal));
                                    const surfaced = await launcher.launch(browser, `${id}:${step.id}:browser-surface`, controller.signal, 'cursor');
                                    if (!surfaced.ok) {
                                        const message = `Cursor Mode could not surface ${browser} through visible Windows Search: ${surfaced.message}`;
                                        taskOrchestrator.recordObserverFailure(id, step.id, message);
                                        interactionController.cancel(message);
                                        taskOrchestrator.cancelPending(id);
                                        return taskOrchestrator.get(id) ?? result;
                                    }
                                    const refreshed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                    const refreshedMatches = refreshed.Ok && Array.isArray(refreshed.Data) ? refreshed.Data.filter(isRecord).filter((window) => String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                                        && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
                                    const refreshedForeground = refreshedMatches.filter((window) => window.foreground === true || window.Foreground === true);
                                    selected = refreshedForeground.length === 1 ? refreshedForeground[0] : undefined;
                                    if (!selected) {
                                        const message = `Cursor Mode surfaced ${browser}, but no unique foreground browser window was observed before tab interaction.`;
                                        taskOrchestrator.recordObserverFailure(id, step.id, message);
                                        interactionController.cancel(message);
                                        taskOrchestrator.cancelPending(id);
                                        return taskOrchestrator.get(id) ?? result;
                                    }
                                }
                                const handle = selected?.handle ?? selected?.Handle;
                                if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                                    interactionController.cancel('The requested browser window could not be uniquely identified for embodied navigation.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const observedAddress = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'controls', handle, maxElements: 200 });
                                const addressControls = observedAddress.Ok && Array.isArray(observedAddress.Data) ? observedAddress.Data.filter(isRecord).filter((control) => String(control.name ?? control.Name ?? '').toLocaleLowerCase().startsWith('address and search bar')
                                    && String(control.controlType ?? control.ControlType ?? '').toLocaleLowerCase().endsWith('.edit')
                                    && (control.visible ?? control.Visible) === true && (control.enabled ?? control.Enabled) === true) : [];
                                if (addressControls.length !== 1) {
                                    interactionController.cancel(`The visible browser address field was not uniquely observed (${addressControls.length} matching controls).`);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const addressName = String(addressControls[0].name ?? addressControls[0].Name);
                                const addressInput = { handle, target: { name: addressName, controlType: 'edit' } };
                                const query = typeof step.input.query === 'string' ? step.input.query.trim() : '';
                                const destination = step.toolId === 'browser.youtube-search'
                                    ? query ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` : ''
                                    : typeof step.input.url === 'string' ? step.input.url : '';
                                if (!destination) {
                                    interactionController.cancel('The approved browser action did not contain a valid destination.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const entered = await executeEmbodiedTargetAction(`${id}:${step.id}:address-entry`, addressInput, controller.signal, async () => {
                                    if (executionMode === 'cursor') {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                        try {
                                            const clicked = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'click', handle, target: addressInput.target, verification: { target: addressInput.target, name: addressName } });
                                            if (!clicked.Ok)
                                                return false;
                                            const typed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'type-text', handle, target: addressInput.target, text: destination, verification: { target: addressInput.target, value: destination } });
                                            return typed.Ok;
                                        }
                                        finally {
                                            if (!controller.signal.aborted)
                                                stopUserInputWatch = await startUserInputWatch();
                                        }
                                    }
                                    const set = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'set-value', handle, target: addressInput.target, text: destination });
                                    if (!set.Ok)
                                        return false;
                                    const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'read-value', handle, target: addressInput.target });
                                    const value = asRecord(observed.Data)?.value ?? asRecord(observed.Data)?.Value;
                                    return observed.Ok && typeof value === 'string' && value === destination;
                                });
                                const submitted = entered && await executeEmbodiedTargetAction(`${id}:${step.id}:address-submit`, addressInput, controller.signal, async () => {
                                    stopUserInputWatch?.();
                                    stopUserInputWatch = undefined;
                                    try {
                                        return (await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: executionMode === 'cursor' ? 'press-focused-enter' : 'press-enter', handle, ...(executionMode === 'cursor' ? {} : { target: addressInput.target }) })).Ok;
                                    }
                                    finally {
                                        if (!controller.signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                });
                                if (!submitted) {
                                    interactionController.cancel('Browser address entry or submission did not complete after the synchronized Observer gesture.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                result = await taskOrchestrator.execute(id, step.id);
                                applyDeferredExecutionModeChanges();
                                executionMode = settings.get().executionMode;
                                const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                if (!verified)
                                    interactionController.cancel('The browser address/search action ran, but its visible destination and page state could not be verified.');
                                continue;
                            }
                            if (step.toolId === 'browser.youtube-play-first' || step.toolId === 'browser.youtube-play-video') {
                                const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
                                const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) => String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                                    && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
                                const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
                                const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
                                const handle = selected?.handle ?? selected?.Handle;
                                if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                                    interactionController.cancel('The requested browser window could not be uniquely identified for embodied video selection.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                // A title-specific play request first searches through the real
                                // address bar. Each visible control gets its own Observer cycle;
                                // the video result is discovered only after the results page is
                                // actually visible.
                                if (step.toolId === 'browser.youtube-play-video') {
                                    const titlePrefix = typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix.trim() : '';
                                    if (!titlePrefix) {
                                        interactionController.cancel('The approved video request did not contain a title.');
                                        taskOrchestrator.cancelPending(id);
                                        return taskOrchestrator.get(id) ?? result;
                                    }
                                    const addressControls = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'controls', handle, maxElements: 200 });
                                    const matchingAddress = addressControls.Ok && Array.isArray(addressControls.Data) ? addressControls.Data.filter(isRecord).filter((control) => String(control.name ?? control.Name ?? '').toLocaleLowerCase().startsWith('address and search bar') && String(control.controlType ?? control.ControlType ?? '').toLocaleLowerCase().endsWith('.edit') && (control.visible ?? control.Visible) === true && (control.enabled ?? control.Enabled) === true) : [];
                                    if (matchingAddress.length !== 1) {
                                        interactionController.cancel(`The visible browser address field was not uniquely observed (${matchingAddress.length} matching controls).`);
                                        taskOrchestrator.cancelPending(id);
                                        return taskOrchestrator.get(id) ?? result;
                                    }
                                    const addressName = String(matchingAddress[0].name ?? matchingAddress[0].Name);
                                    const addressInput = { handle, target: { name: addressName, controlType: 'edit' } };
                                    const destination = `https://www.youtube.com/results?search_query=${encodeURIComponent(titlePrefix)}`;
                                    const entered = await executeEmbodiedTargetAction(`${id}:${step.id}:search-entry`, addressInput, controller.signal, async () => {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                        try {
                                            const clicked = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'click', handle, target: addressInput.target, verification: { target: addressInput.target, name: addressName } });
                                            if (!clicked.Ok)
                                                return false;
                                            const typed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'type-text', handle, target: addressInput.target, text: destination, verification: { target: addressInput.target, value: destination } });
                                            return typed.Ok;
                                        }
                                        finally {
                                            if (!controller.signal.aborted)
                                                stopUserInputWatch = await startUserInputWatch();
                                        }
                                    });
                                    const submitted = entered && await executeEmbodiedTargetAction(`${id}:${step.id}:search-submit`, addressInput, controller.signal, async () => {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                        try {
                                            return (await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'press-focused-enter', handle })).Ok;
                                        }
                                        finally {
                                            if (!controller.signal.aborted)
                                                stopUserInputWatch = await startUserInputWatch();
                                        }
                                    });
                                    if (!submitted) {
                                        interactionController.cancel('YouTube search entry or submission did not complete after the synchronized Observer gesture.');
                                        taskOrchestrator.cancelPending(id);
                                        return taskOrchestrator.get(id) ?? result;
                                    }
                                }
                                let selection = { status: 'missing' };
                                const mode = step.toolId === 'browser.youtube-play-first' ? 'first' : 'title-prefix';
                                const prefix = step.toolId === 'browser.youtube-play-video' && typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix : '';
                                for (let attempt = 0; attempt < 32 && !controller.signal.aborted; attempt += 1) {
                                    const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'controls', handle, maxElements: 200 });
                                    const controls = observed.Ok && Array.isArray(observed.Data) ? observed.Data.filter(isRecord) : [];
                                    selection = (0, video_target_1.selectVideoTarget)(controls, mode, prefix);
                                    if (selection.status !== 'missing')
                                        break;
                                    await new Promise((resolve) => setTimeout(resolve, 250));
                                }
                                if (selection.status !== 'selected') {
                                    // Let the skill return its normal no-result/ambiguous-result
                                    // explanation. It performs no click in either case.
                                    result = await taskOrchestrator.execute(id, step.id);
                                    interactionController.cancel('YouTube did not expose one visible, uniquely identified video result for the requested action.');
                                    continue;
                                }
                                const chosen = selection.control;
                                const videoName = String(chosen.name ?? chosen.Name ?? '').trim();
                                const videoTarget = { handle, target: { automationId: 'video-title', name: videoName, controlType: 'hyperlink' } };
                                const synchronized = await executeEmbodiedTargetAction(`${id}:${step.id}:video-result`, videoTarget, controller.signal, async () => {
                                    stopUserInputWatch?.();
                                    stopUserInputWatch = undefined;
                                    try {
                                        result = await taskOrchestrator.execute(id, step.id);
                                        applyDeferredExecutionModeChanges();
                                        executionMode = settings.get().executionMode;
                                        return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                    }
                                    finally {
                                        if (!controller.signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                });
                                if (!synchronized) {
                                    interactionController.cancel('The YouTube result action did not complete and verify after Observer contact.');
                                    if (result.status === 'awaiting-confirmation') {
                                        taskOrchestrator.cancelPending(id);
                                        result = taskOrchestrator.get(id) ?? result;
                                    }
                                }
                                continue;
                            }
                            if (step.toolId === 'browser.youtube-latest') {
                                const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
                                const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) => String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                                    && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
                                const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
                                const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
                                const handle = selected?.handle ?? selected?.Handle;
                                if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                                    const message = 'The requested browser window could not be uniquely identified for the latest-video action.';
                                    taskOrchestrator.recordTrace(id, { stage: 'observer', status: 'failed', stepId: step.id, toolId: step.toolId, message });
                                    interactionController.cancel(message);
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const addressInput = { handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } };
                                const synchronized = await executeEmbodiedTargetAction(`${id}:${step.id}:latest-video`, addressInput, controller.signal, async () => {
                                    stopUserInputWatch?.();
                                    stopUserInputWatch = undefined;
                                    try {
                                        result = await taskOrchestrator.execute(id, step.id);
                                        applyDeferredExecutionModeChanges();
                                        executionMode = settings.get().executionMode;
                                        return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                    }
                                    finally {
                                        if (!controller.signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                });
                                if (!synchronized) {
                                    interactionController.cancel('The latest-video action did not complete and verify after Observer contact.');
                                    if (result.status === 'awaiting-confirmation') {
                                        taskOrchestrator.cancelPending(id);
                                        result = taskOrchestrator.get(id) ?? result;
                                    }
                                }
                                continue;
                            }
                            if (step.toolId === 'browser.new-tab' || step.toolId === 'browser.select-tab' || step.toolId === 'browser.close-tab') {
                                const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
                                const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
                                const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) => String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                                    && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
                                const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
                                const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
                                const handle = selected?.handle ?? selected?.Handle;
                                if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                                    interactionController.cancel('The requested browser window could not be uniquely identified for embodied tab interaction.');
                                    taskOrchestrator.cancelPending(id);
                                    return taskOrchestrator.get(id) ?? result;
                                }
                                const titlePrefix = typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix.trim() : '';
                                if (step.toolId !== 'browser.new-tab' && !titlePrefix) {
                                    result = await taskOrchestrator.execute(id, step.id);
                                    interactionController.cancel('A tab title prefix is required to identify one browser tab.');
                                    continue;
                                }
                                const tabInput = {
                                    handle,
                                    target: step.toolId === 'browser.new-tab'
                                        ? { namePrefix: 'New Tab', controlType: 'button' }
                                        : { namePrefix: titlePrefix, controlType: 'tabitem' },
                                };
                                const synchronized = await executeEmbodiedTargetAction(`${id}:${step.id}:browser-tab`, tabInput, controller.signal, async () => {
                                    if (executionMode === 'cursor') {
                                        stopUserInputWatch?.();
                                        stopUserInputWatch = undefined;
                                    }
                                    try {
                                        result = await taskOrchestrator.execute(id, step.id);
                                        applyDeferredExecutionModeChanges();
                                        executionMode = settings.get().executionMode;
                                        return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                                    }
                                    finally {
                                        if (executionMode === 'cursor' && !controller.signal.aborted)
                                            stopUserInputWatch = await startUserInputWatch();
                                    }
                                });
                                if (!synchronized) {
                                    interactionController.cancel('The browser tab action did not complete and verify after Observer contact.');
                                    if (result.status === 'awaiting-confirmation') {
                                        taskOrchestrator.cancelPending(id);
                                        result = taskOrchestrator.get(id) ?? result;
                                    }
                                }
                                continue;
                            }
                            let target = await resolveSpatialControlTarget(step.input, controller.signal);
                            if (!target) {
                                interactionController.cancel('The approved UI control could not be uniquely located or was not visible and enabled.');
                                taskOrchestrator.cancelPending(id);
                                return taskOrchestrator.get(id) ?? result;
                            }
                            const observedHandle = Number(target.id.split(':', 1)[0]);
                            if (Number.isSafeInteger(observedHandle) && observedHandle > 0)
                                step.input.handle = observedHandle;
                            const interactionId = `${id}:${step.id}`;
                            const observerStartedAt = Date.now();
                            const stableApproach = await interactionController.approachStableTarget(interactionId, () => companion.getAvatarScreenPosition(), target, controller.signal, async () => {
                                const gestureWait = registerSpatialGestureWait(interactionId, controller.signal);
                                disposeGestureWait = gestureWait.dispose;
                                const finished = await gestureWait.wait();
                                gestureWait.dispose();
                                disposeGestureWait = undefined;
                                return finished;
                            }, () => resolveSpatialControlTarget(step.input, controller.signal), 1, (0, coordinate_engine_1.approachSpacingForAvatarScale)(settings.get().avatarScale));
                            taskOrchestrator.recordObserverSync(id, step.id, Date.now() - observerStartedAt);
                            if (!stableApproach.ok || !stableApproach.target) {
                                taskOrchestrator.revokeObserverContact(id, step.id, stableApproach.state.message);
                                interactionController.cancel(stableApproach.state.message);
                                taskOrchestrator.cancelPending(id);
                                return taskOrchestrator.get(id) ?? result;
                            }
                            if (stableApproach.target.source === 'uia') {
                                step.input.x = stableApproach.target.bounds.x + stableApproach.target.bounds.width / 2;
                                step.input.y = stableApproach.target.bounds.y + stableApproach.target.bounds.height / 2;
                            }
                            taskOrchestrator.recordObserverContact(id, step.id, 'Observer approached and contacted the target, which remained stable through confirmation.');
                            interactionController.actionRequested();
                            const suspendsInputWatch = step.toolId.startsWith('automation.') && step.toolId !== 'automation.inspect-foreground' && step.toolId !== 'automation.inspect-screen' && step.toolId !== 'automation.inspect-controls';
                            if (suspendsInputWatch) {
                                stopUserInputWatch?.();
                                stopUserInputWatch = undefined;
                            }
                            const needsPointerPassThrough = executionMode === 'cursor' && suspendsInputWatch;
                            if (needsPointerPassThrough) {
                                companion?.setTaskActionPassthrough(true);
                                console.info(`[YLW] Cursor pointer pass-through enabled after Observer contact for ${id}:${step.id}.`);
                            }
                            try {
                                result = await taskOrchestrator.execute(id, step.id);
                            }
                            finally {
                                if (needsPointerPassThrough) {
                                    companion?.setTaskActionPassthrough(false);
                                    console.info(`[YLW] Cursor pointer pass-through closed for ${id}:${step.id}.`);
                                }
                            }
                            applyDeferredExecutionModeChanges();
                            executionMode = settings.get().executionMode;
                            if (suspendsInputWatch && !controller.signal.aborted)
                                stopUserInputWatch = await startUserInputWatch();
                            const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                            if (verified) {
                                interactionController.verify();
                                interactionController.complete('The approved accessible control action completed and its local result was verified.');
                            }
                            else
                                interactionController.cancel('The accessible control action did not complete successfully.');
                        }
                        catch (error) {
                            interactionController.cancel(error instanceof Error ? error.message : 'Target approach failed.');
                            taskOrchestrator.cancelPending(id);
                            return taskOrchestrator.get(id) ?? result;
                        }
                        finally {
                            disposeGestureWait?.();
                            stopUserInputWatch?.();
                            if (activeSpatialWalks.get(id) === controller)
                                activeSpatialWalks.delete(id);
                        }
                        continue;
                    }
                    if (waitingStatus === 'awaiting-observer') {
                        const message = `Cursor Mode has no safe visible interaction route for ${step.toolId}; no direct automation was attempted. Select Automation Mode explicitly if you want its permission-controlled handler.`;
                        taskOrchestrator.recordObserverFailure(id, step.id, message);
                        taskOrchestrator.cancelPending(id);
                        return taskOrchestrator.get(id) ?? result;
                    }
                    result = await taskOrchestrator.execute(id, step.id);
                    applyDeferredExecutionModeChanges();
                    executionMode = settings.get().executionMode;
                }
                return result;
            }
            finally {
                pendingTaskExecutions.delete(id);
                const overlay = companion.get();
                // Restore the transparent YLW surface above the application that the
                // task just opened or changed. The target remains visible through it,
                // and the user can continue in the same chat without a tray detour.
                if (overlay && !overlay.isDestroyed() && overlay.isVisible())
                    companion.show();
            }
        }
        finally {
            applyDeferredExecutionModeChanges();
            activeTaskExecutions.delete(id);
        }
    });
    electron_1.ipcMain.on('task:cancel', (event, id) => { if (isTrustedSender(event)) {
        if (typeof id === 'string')
            activeSpatialWalks.get(id)?.abort();
        if (!taskOrchestrator.cancel(id))
            taskOrchestrator.cancelPending(id);
    } });
    electron_1.ipcMain.on('spatial:gesture-complete', (event, id, reached) => {
        if (!isTrustedSender(event) || typeof id !== 'string' || id.length > 160 || typeof reached !== 'boolean')
            return;
        const complete = pendingSpatialGestures.get(id);
        if (!complete)
            return;
        // Consume the action-ID acknowledgement before resolving its waiter. A
        // duplicate renderer event can never release a later stage of the task.
        pendingSpatialGestures.delete(id);
        complete(reached);
    });
    electron_1.ipcMain.handle('task:get', (event, id) => { assertTrustedSender(event); return taskOrchestrator.get(id) ?? null; });
    electron_1.ipcMain.handle('voice:recognizer-status', (event) => { assertTrustedSender(event); return localRecognizer.status(settings.get()); });
    electron_1.ipcMain.handle('voice:choose-whisper-executable', async (event) => { assertTrustedSender(event); const options = { title: 'Select whisper.cpp executable', properties: ['openFile'], filters: [{ name: 'Executable', extensions: ['exe'] }] }; const owner = companion.get(); const result = owner ? await electron_1.dialog.showOpenDialog(owner, options) : await electron_1.dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
    electron_1.ipcMain.handle('voice:choose-whisper-model', async (event) => { assertTrustedSender(event); const options = { title: 'Select local Whisper model', properties: ['openFile'], filters: [{ name: 'Whisper model', extensions: ['bin', 'gguf'] }] }; const owner = companion.get(); const result = owner ? await electron_1.dialog.showOpenDialog(owner, options) : await electron_1.dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
    electron_1.ipcMain.handle('voice:open-release-page', (event) => { assertTrustedSender(event); return electron_1.shell.openExternal('https://github.com/ggml-org/whisper.cpp/releases/tag/b5907'); });
    electron_1.ipcMain.handle('voice:download-model', async (event) => {
        assertTrustedSender(event);
        if (modelDownload)
            throw new Error('An offline voice model download is already running.');
        const owner = companion.get();
        const options = { type: 'question', title: 'Download offline speech model?', message: 'Download the multilingual Whisper small model for local English and Tamil transcription?', detail: 'Source: Hugging Face, ggerganov/whisper.cpp. Size: 465 MiB. License: MIT (OpenAI Whisper). The model stays on this PC. This does not download or install an executable.', buttons: ['Download 465 MiB', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true };
        const approval = owner ? await electron_1.dialog.showMessageBox(owner, options) : await electron_1.dialog.showMessageBox(options);
        if (approval.response !== 0)
            return { ok: false, cancelled: true };
        const controller = new AbortController();
        modelDownload = controller;
        const directory = (0, node_path_1.join)(electron_1.app.getPath('userData'), 'models');
        const destination = (0, node_path_1.join)(directory, 'ggml-small.bin');
        const temporary = `${destination}.${Date.now()}.download`;
        const expectedBytes = 487_601_967;
        const expectedHash = '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b';
        try {
            (0, node_fs_1.mkdirSync)(directory, { recursive: true });
            const response = await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin?download=true', { signal: controller.signal, redirect: 'follow' });
            if (!response.ok || !response.body)
                throw new Error(`Model download failed (HTTP ${response.status}).`);
            const headerSize = Number(response.headers.get('content-length'));
            if (Number.isFinite(headerSize) && headerSize !== expectedBytes)
                throw new Error('The model host returned an unexpected file size.');
            const hash = (0, node_crypto_1.createHash)('sha256');
            let received = 0;
            let lastProgressAt = 0;
            let lastProgressBytes = 0;
            const progress = new node_stream_1.Transform({ transform(chunk, _encoding, callback) {
                    received += chunk.length;
                    hash.update(chunk);
                    if (received > expectedBytes) {
                        controller.abort();
                        callback(new Error('Model download exceeded its verified size.'));
                        return;
                    }
                    if (event.sender.isDestroyed()) {
                        controller.abort();
                        callback(new Error('Download window closed.'));
                        return;
                    }
                    if (received - lastProgressBytes >= 1_048_576 || Date.now() - lastProgressAt >= 250) {
                        lastProgressAt = Date.now();
                        lastProgressBytes = received;
                        event.sender.send('voice:model-download-progress', { received, total: expectedBytes });
                    }
                    callback(null, chunk);
                } });
            await (0, promises_1.pipeline)(node_stream_1.Readable.fromWeb(response.body), progress, (0, node_fs_1.createWriteStream)(temporary, { flags: 'wx' }), { signal: controller.signal });
            if (!event.sender.isDestroyed())
                event.sender.send('voice:model-download-progress', { received, total: expectedBytes });
            if (received !== expectedBytes || hash.digest('hex') !== expectedHash)
                throw new Error('Downloaded model failed its size or SHA-256 check.');
            (0, node_fs_1.renameSync)(temporary, destination);
            updateSettings({ whisperModelPath: destination });
            return { ok: true, path: destination, bytes: received };
        }
        finally {
            modelDownload = undefined;
            if ((0, node_fs_1.existsSync)(temporary))
                (0, node_fs_1.unlinkSync)(temporary);
        }
    });
    electron_1.ipcMain.on('voice:cancel-model-download', (event) => { if (isTrustedSender(event))
        modelDownload?.abort(); });
    electron_1.ipcMain.handle('voice:transcribe', async (event, wavBase64, language) => { assertTrustedSender(event); recognitionController?.abort(); recognitionController = new AbortController(); const selectedLanguage = language === 'en' || language === 'ta' ? language : 'auto'; try {
        return await localRecognizer.transcribe(wavBase64, settings.get(), recognitionController.signal, selectedLanguage);
    }
    finally {
        recognitionController = undefined;
    } });
    electron_1.ipcMain.on('voice:cancel-transcription', (event) => { if (isTrustedSender(event))
        recognitionController?.abort(); });
    electron_1.ipcMain.handle('spatial:displays', (event) => { assertTrustedSender(event); return spatial.displays(); });
    electron_1.ipcMain.handle('spatial:cancel', (event) => { assertTrustedSender(event); return interactionController.cancel('Local interaction cancelled.'); });
    // Renderer code can inspect helper availability, but it cannot issue UI
    // actions. Every action must pass through a registered local task, policy
    // evaluation, timeout, cancellation and confirmation gate above.
    electron_1.ipcMain.handle('uia:status', (event) => { assertTrustedSender(event); return uiAutomation.status(); });
    electron_1.ipcMain.on('avatar:ready', () => {
        const window = companion.get();
        if (window)
            window.webContents.send('companion:walk-state', companion.getWalkState());
        if (window)
            window.webContents.send('companion:avatar-position', companion.getAvatarOverlayPosition());
        if (window && developmentUrl)
            captureDevelopmentRenderer(window, developmentUrl);
        if (visualTest === 'idle-window-move' || visualTest === 'drag') {
            setTimeout(() => companion.runVisualMovementTest(visualTest), 500);
        }
    });
    electron_1.ipcMain.on('avatar:turn-complete', (_event, sequence) => {
        if (typeof sequence === 'number' && Number.isInteger(sequence))
            companion.confirmTurn(sequence);
    });
    electron_1.ipcMain.handle('avatar:restore-original', (event) => {
        assertTrustedSender(event);
        updateSettings({ avatarKind: 'observer', avatarPath: undefined });
        companion.get()?.webContents.send('avatar:changed');
        return { ok: true };
    });
    electron_1.ipcMain.handle('avatar:import', async (event) => { assertTrustedSender(event); return importAvatar(); });
}
function validateSettingsPatch(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return {};
    const value = input;
    const patch = {};
    if (typeof value.clickThrough === 'boolean')
        patch.clickThrough = value.clickThrough;
    if (typeof value.autonomousWalking === 'boolean')
        patch.autonomousWalking = value.autonomousWalking;
    if (typeof value.mouseFollow === 'boolean')
        patch.mouseFollow = value.mouseFollow;
    if (typeof value.mouseFollowSpeed === 'number' && Number.isFinite(value.mouseFollowSpeed))
        patch.mouseFollowSpeed = value.mouseFollowSpeed;
    if (typeof value.mouseFollowDistance === 'number' && Number.isFinite(value.mouseFollowDistance))
        patch.mouseFollowDistance = value.mouseFollowDistance;
    if (typeof value.geminiBackupEnabled === 'boolean')
        patch.geminiBackupEnabled = value.geminiBackupEnabled;
    if (typeof value.geminiModel === 'string' && value.geminiModel.length <= 120)
        patch.geminiModel = value.geminiModel;
    if (value.personality === 'friendly' || value.personality === 'playful' || value.personality === 'focused')
        patch.personality = value.personality;
    if (typeof value.conversationHistoryEnabled === 'boolean')
        patch.conversationHistoryEnabled = value.conversationHistoryEnabled;
    if (typeof value.longTermMemoryEnabled === 'boolean')
        patch.longTermMemoryEnabled = value.longTermMemoryEnabled;
    if (typeof value.fileAccessEnabled === 'boolean')
        patch.fileAccessEnabled = value.fileAccessEnabled;
    if (typeof value.browserAutomationEnabled === 'boolean')
        patch.browserAutomationEnabled = value.browserAutomationEnabled;
    if (typeof value.mediaAwarenessEnabled === 'boolean')
        patch.mediaAwarenessEnabled = value.mediaAwarenessEnabled;
    if (typeof value.watchTogetherEnabled === 'boolean')
        patch.watchTogetherEnabled = value.watchTogetherEnabled;
    if (typeof value.activeWindowAwarenessEnabled === 'boolean')
        patch.activeWindowAwarenessEnabled = value.activeWindowAwarenessEnabled;
    if (typeof value.focusModeEnabled === 'boolean')
        patch.focusModeEnabled = value.focusModeEnabled;
    if (value.interactionFrequency === 'low' || value.interactionFrequency === 'normal' || value.interactionFrequency === 'high')
        patch.interactionFrequency = value.interactionFrequency;
    if (typeof value.applicationControlEnabled === 'boolean')
        patch.applicationControlEnabled = value.applicationControlEnabled;
    if (value.executionMode === 'cursor' || value.executionMode === 'automation')
        patch.executionMode = value.executionMode;
    if (typeof value.screenCaptureEnabled === 'boolean')
        patch.screenCaptureEnabled = value.screenCaptureEnabled;
    if (typeof value.visualTaskActionBudget === 'number' && Number.isFinite(value.visualTaskActionBudget))
        patch.visualTaskActionBudget = value.visualTaskActionBudget;
    if (typeof value.microphoneAccessEnabled === 'boolean')
        patch.microphoneAccessEnabled = value.microphoneAccessEnabled;
    if (Array.isArray(value.allowedDirectories) && value.allowedDirectories.every((entry) => typeof entry === 'string'))
        patch.allowedDirectories = value.allowedDirectories.slice(0, 12);
    if (typeof value.localActivityHistoryEnabled === 'boolean')
        patch.localActivityHistoryEnabled = value.localActivityHistoryEnabled;
    if (value.confirmationPreference === 'always' || value.confirmationPreference === 'summary')
        patch.confirmationPreference = value.confirmationPreference;
    if (typeof value.speechEnabled === 'boolean')
        patch.speechEnabled = value.speechEnabled;
    if (typeof value.speechVoiceUri === 'string' && value.speechVoiceUri.length <= 300)
        patch.speechVoiceUri = value.speechVoiceUri;
    if (typeof value.speechRate === 'number' && Number.isFinite(value.speechRate))
        patch.speechRate = value.speechRate;
    if (typeof value.speechVolume === 'number' && Number.isFinite(value.speechVolume))
        patch.speechVolume = value.speechVolume;
    if (typeof value.speechMuted === 'boolean')
        patch.speechMuted = value.speechMuted;
    if (typeof value.autonomousBehaviourEnabled === 'boolean')
        patch.autonomousBehaviourEnabled = value.autonomousBehaviourEnabled;
    if (typeof value.quietMode === 'boolean')
        patch.quietMode = value.quietMode;
    if (value.humourFrequency === 'low' || value.humourFrequency === 'normal' || value.humourFrequency === 'high')
        patch.humourFrequency = value.humourFrequency;
    if (typeof value.pushToTalkShortcut === 'string' && /^[A-Za-z+]+$/.test(value.pushToTalkShortcut) && value.pushToTalkShortcut.length <= 80)
        patch.pushToTalkShortcut = value.pushToTalkShortcut;
    if (typeof value.whisperExecutablePath === 'string' && value.whisperExecutablePath.toLowerCase().endsWith('.exe') && value.whisperExecutablePath.length <= 1024)
        patch.whisperExecutablePath = value.whisperExecutablePath;
    if (typeof value.whisperModelPath === 'string' && /\.(bin|gguf)$/i.test(value.whisperModelPath) && value.whisperModelPath.length <= 1024)
        patch.whisperModelPath = value.whisperModelPath;
    if (typeof value.avatarScale === 'number' && Number.isFinite(value.avatarScale))
        patch.avatarScale = value.avatarScale;
    if (typeof value.startWithWindows === 'boolean')
        patch.startWithWindows = value.startWithWindows;
    return patch;
}
function isTrustedSender(event) {
    const owner = companion?.get();
    return Boolean(owner && !owner.isDestroyed() && (0, ipc_guard_1.isTrustedIpcSender)(event.sender.id, owner.webContents.id));
}
function assertTrustedSender(event) {
    if (!isTrustedSender(event))
        throw new Error('Untrusted IPC sender.');
}
function localIntentResponse(id, intent) {
    const safeId = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : 'local-task';
    if (intent.kind === 'browser-operation')
        return { id: safeId, reply: 'This browser request needs YLWâ€™s local task workflow. No browser action was taken.', emotion: 'curious', intent: 'browser-task' };
    if (intent.kind === 'reminder')
        return { id: safeId, reply: 'This reminder request needs YLWâ€™s local task workflow. No reminder was changed.', emotion: 'curious', intent: 'reminder' };
    if (intent.kind === 'ambiguous-task')
        return { id: safeId, reply: intent.clarification ?? 'Please clarify the local task. It was not sent to a cloud provider.', emotion: 'curious', intent: 'unsupported' };
    return { id: safeId, reply: 'This request needs YLWâ€™s local task workflow. No desktop action was taken.', emotion: 'curious', intent: 'desktop-task' };
}
function activeAvatarPath() {
    const selected = settings.get();
    if (selected.avatarKind === 'vrm' && selected.avatarPath && (0, node_fs_1.existsSync)(selected.avatarPath)) {
        return selected.avatarPath;
    }
    return bundledAvatarPath();
}
function bundledAvatarPath() {
    const path = electron_1.app.isPackaged
        ? (0, node_path_1.join)(process.resourcesPath, 'assets', 'avatar', 'Observer.vrm')
        : (0, node_path_1.join)(electron_1.app.getAppPath(), 'assets', 'avatar', 'Observer.vrm');
    return (0, node_fs_1.existsSync)(path) ? path : undefined;
}
function bundledAnimationRoot() {
    return electron_1.app.isPackaged
        ? (0, node_path_1.join)(process.resourcesPath, 'assets', 'animations')
        : (0, node_path_1.join)(electron_1.app.getAppPath(), 'assets', 'animations');
}
function startupGreeting(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 5 && hour < 12)
        return 'Good morning! Iâ€™m YLW, ready when you are.';
    if (hour >= 12 && hour < 17)
        return 'Good afternoon! Iâ€™m YLW, ready when you are.';
    if (hour >= 17 && hour < 22)
        return 'Good evening! Iâ€™m YLW, ready when you are.';
    return "Hey! I'm YLW. I'm here if you need me.";
}
function safeUrlHost(value) {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) ? url.hostname : undefined;
    }
    catch {
        return undefined;
    }
}
function updateSettings(patch) {
    const next = settings.update(patch);
    if (Object.prototype.hasOwnProperty.call(patch, 'mediaAwarenessEnabled'))
        mediaMonitor?.refresh();
    if (Object.prototype.hasOwnProperty.call(patch, 'activeWindowAwarenessEnabled'))
        contextMonitor?.refresh();
    companion.setClickThrough(next.clickThrough);
    if (Object.prototype.hasOwnProperty.call(patch, 'autonomousWalking'))
        companion.setAutonomousWalking(next.autonomousWalking);
    if (Object.prototype.hasOwnProperty.call(patch, 'mouseFollow'))
        companion.setMouseFollow(next.mouseFollow);
    if (process.platform === 'win32' && Object.prototype.hasOwnProperty.call(patch, 'startWithWindows')) {
        if (isDevelopment) {
            const startupScript = (0, node_path_1.join)(electron_1.app.getAppPath(), 'scripts', 'start-dev.vbs');
            const windowsDirectory = process.env.WINDIR || 'C:\\Windows';
            electron_1.app.setLoginItemSettings({
                openAtLogin: next.startWithWindows,
                path: (0, node_path_1.join)(windowsDirectory, 'System32', 'wscript.exe'),
                args: ['//B', startupScript],
            });
        }
        else
            electron_1.app.setLoginItemSettings({ openAtLogin: next.startWithWindows });
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'pushToTalkShortcut'))
        registerPushToTalkShortcut();
    rebuildTrayMenu();
    companion.get()?.webContents.send('settings:changed');
    return next;
}
function applyDeferredExecutionModeChanges() {
    if (!deferredExecutionModeChanges.length)
        return;
    const pending = deferredExecutionModeChanges.splice(0);
    const mode = pending[pending.length - 1].mode;
    const next = mode === settings.get().executionMode ? settings.get() : updateSettings({ executionMode: mode });
    for (const request of pending)
        request.resolve(next);
}
async function resolveSpatialControlTarget(input, signal = new AbortController().signal) {
    const requestId = () => `spatial-${Date.now()}-${++spatialRequestSequence}`;
    const verification = asRecord(input.verification);
    const expectedWindow = asRecord(verification?.target);
    let handle = typeof input.handle === 'number' && Number.isSafeInteger(input.handle) && input.handle > 0 ? input.handle : undefined;
    if (!handle) {
        const windows = await uiAutomation.request({ id: requestId(), operation: 'windows', maxElements: 200 });
        if (!windows.Ok || !Array.isArray(windows.Data))
            return undefined;
        const available = windows.Data.filter(isRecord);
        const title = typeof expectedWindow?.name === 'string' ? expectedWindow.name.trim().toLocaleLowerCase() : '';
        const application = typeof input.application === 'string' ? input.application.trim().toLocaleLowerCase() : '';
        const matching = title
            ? available.filter((item) => String(item.title ?? item.Title ?? '').trim().toLocaleLowerCase() === title)
            : application
                ? available.filter((item) => `${String(item.title ?? item.Title ?? '')} ${String(item.process ?? item.Process ?? '')}`.toLocaleLowerCase().includes(application))
                : [];
        const foreground = available.filter((item) => item.foreground === true || item.Foreground === true);
        const matchingForeground = matching.filter((item) => item.foreground === true || item.Foreground === true);
        const selected = matching.length === 1 ? matching[0]
            : matchingForeground.length === 1 ? matchingForeground[0]
                : title || application ? undefined
                    : foreground.length === 1 ? foreground[0] : undefined;
        const resolvedHandle = selected?.handle ?? selected?.Handle;
        if (typeof resolvedHandle !== 'number' || !Number.isSafeInteger(resolvedHandle) || resolvedHandle <= 0)
            return undefined;
        handle = resolvedHandle;
    }
    if (typeof input.ocrText === 'string') {
        const region = await locateOcrTarget(handle, input.ocrText, signal);
        return region ? { id: `${handle}:ocr:${normalizeSpatialLabel(input.ocrText)}`, label: `OCR-grounded visible ${input.ocrText}`, bounds: region.bounds, source: 'local-task', revision: Date.now() } : undefined;
    }
    const selector = asRecord(input.target);
    if (!selector)
        return undefined;
    if (selector.controlType === 'window') {
        const requestedState = input.windowState;
        const actionPrefix = requestedState === 'maximize' ? /^maximize\b/i
            : requestedState === 'normal' ? /^restore\b/i
                : requestedState === 'minimize' ? /^minimize\b/i : undefined;
        if (actionPrefix) {
            const controls = await uiAutomation.request({ id: requestId(), operation: 'controls', handle, maxElements: 200 });
            const buttons = controls.Ok && Array.isArray(controls.Data) ? controls.Data.filter(isRecord).filter((item) => {
                const name = String(item.name ?? item.Name ?? '').trim();
                const controlType = String(item.controlType ?? item.ControlType ?? '').split('.').pop()?.toLocaleLowerCase();
                return actionPrefix.test(name) && controlType === 'button' && (item.visible ?? item.Visible) === true && (item.enabled ?? item.Enabled) === true;
            }) : [];
            if (buttons.length === 1) {
                const button = buttons[0];
                const name = String(button.name ?? button.Name ?? '').trim();
                const automationId = String(button.automationId ?? button.AutomationId ?? '').trim();
                const bounds = asRecord(button.bounds ?? button.Bounds);
                const bx = bounds?.x ?? bounds?.X;
                const by = bounds?.y ?? bounds?.Y;
                const bw = bounds?.width ?? bounds?.Width;
                const bh = bounds?.height ?? bounds?.Height;
                if (name && [bx, by, bw, bh].every((value) => typeof value === 'number' && Number.isFinite(value)) && bw > 0 && bh > 0) {
                    // Promote the state action to the actual visible caption button so
                    // Observer contact, physical mouse input, and the independent native
                    // window-state check all refer to one freshly observed control.
                    input.target = { name, ...(automationId ? { automationId } : {}), controlType: 'button' };
                    const pointX = bx + bw * 0.82;
                    const pointY = by + bh * 0.5;
                    return { id: `${handle}:${automationId || 'button'}:${name}`, label: name, bounds: { x: pointX - 1, y: pointY - 1, width: 2, height: 2 }, source: 'uia', revision: Date.now() };
                }
            }
        }
        const observed = await uiAutomation.request({ id: requestId(), operation: 'foreground', handle });
        const window = observed.Ok ? asRecord(observed.Data) : undefined;
        const bounds = asRecord(window?.bounds ?? window?.Bounds);
        const x = bounds?.x ?? bounds?.X;
        const y = bounds?.y ?? bounds?.Y;
        const width = bounds?.width ?? bounds?.Width;
        const height = bounds?.height ?? bounds?.Height;
        if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)) || width <= 0 || height <= 0)
            return undefined;
        // Cursor window-state actions physically click the caption at the top
        // center. Give Observer that same contact point instead of the window's
        // center, so the synchronized mouse contact and OS action share geometry.
        const captionWidth = Math.min(80, width);
        // Use a stable point toward the left side of the caption. Observer's
        // projected contact hand approaches this area naturally on the top-edge
        // path; the native helper receives the same point for its real pointer click.
        const captionCenterX = x + (width - captionWidth) / 2 + captionWidth * 0.26;
        const captionCenterY = y + Math.min(25, height / 2);
        const caption = { x: captionCenterX - 1, y: captionCenterY - 1, width: 2, height: 2 };
        return { id: `${handle}:window:${normalizeSpatialLabel(String(window?.title ?? window?.Title ?? 'window'))}`, label: String(window?.title ?? window?.Title ?? 'application window caption'), bounds: caption, source: 'uia', revision: Date.now() };
    }
    const controls = await uiAutomation.request({ id: requestId(), operation: 'controls', handle, maxElements: 200 });
    if (!controls.Ok || !Array.isArray(controls.Data))
        return undefined;
    const matches = controls.Data.filter(isRecord).filter((item) => {
        const automationId = String(item.automationId ?? item.AutomationId ?? '');
        const name = String(item.name ?? item.Name ?? '');
        const controlType = String(item.controlType ?? item.ControlType ?? '').split('.').pop()?.toLocaleLowerCase() ?? '';
        const targetId = selector.automationId;
        const targetName = selector.name;
        const targetPrefix = selector.namePrefix;
        const targetType = typeof selector.controlType === 'string' ? selector.controlType.toLocaleLowerCase() : '';
        return (targetId === undefined || automationId === targetId)
            && (targetName === undefined || name === targetName)
            && (targetPrefix === undefined || name.toLocaleLowerCase().startsWith(String(targetPrefix).toLocaleLowerCase()))
            && (!targetType || controlType === targetType)
            && (item.visible ?? item.Visible) === true
            && (item.enabled ?? item.Enabled) === true;
    });
    const selected = matches.length === 1
        ? matches[0]
        : selector.controlType === 'window' && matches.length > 1
            ? [...matches].sort((left, right) => {
                const leftBounds = asRecord(left.bounds ?? left.Bounds);
                const rightBounds = asRecord(right.bounds ?? right.Bounds);
                const leftArea = Number(leftBounds?.width ?? leftBounds?.Width ?? 0) * Number(leftBounds?.height ?? leftBounds?.Height ?? 0);
                const rightArea = Number(rightBounds?.width ?? rightBounds?.Width ?? 0) * Number(rightBounds?.height ?? rightBounds?.Height ?? 0);
                return rightArea - leftArea;
            })[0]
            : undefined;
    if (!selected)
        return undefined;
    const rawBounds = asRecord(selected.bounds ?? selected.Bounds);
    if (!rawBounds)
        return undefined;
    const x = rawBounds.x ?? rawBounds.X;
    const y = rawBounds.y ?? rawBounds.Y;
    const width = rawBounds.width ?? rawBounds.Width;
    const height = rawBounds.height ?? rawBounds.Height;
    if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)) || width <= 0 || height <= 0)
        return undefined;
    const requestedX = input.x;
    const requestedY = input.y;
    const contactPoint = typeof requestedX === 'number' && Number.isFinite(requestedX)
        && typeof requestedY === 'number' && Number.isFinite(requestedY)
        && requestedX >= x && requestedX <= x + width
        && requestedY >= y && requestedY <= y + height
        ? { x: requestedX, y: requestedY, width: 2, height: 2 }
        : undefined;
    const name = String(selected.name ?? selected.Name ?? '').trim();
    const automationId = String(selected.automationId ?? selected.AutomationId ?? '').trim();
    const controlType = String(selected.controlType ?? selected.ControlType ?? '').trim();
    const requestedState = input.windowState;
    const actionPrefix = requestedState === 'maximize' ? /^maximize\b/i
        : requestedState === 'normal' ? /^restore\b/i
            : requestedState === 'minimize' ? /^minimize\b/i : undefined;
    if (selector.controlType === 'button' && actionPrefix?.test(name) && typeof x === 'number' && typeof y === 'number' && typeof width === 'number' && typeof height === 'number') {
        const pointX = x + width * 0.82;
        const pointY = y + height * 0.5;
        return { id: `${handle}:${automationId || controlType}:${name}`, label: name, bounds: { x: pointX - 1, y: pointY - 1, width: 2, height: 2 }, source: 'uia', revision: Date.now() };
    }
    return {
        id: `${handle}:${automationId || controlType}:${name}`,
        label: name || automationId || controlType || 'accessible control',
        bounds: contactPoint ?? { x: x, y: y, width: width, height: height },
        source: 'uia',
        revision: Date.now(),
    };
}
async function locateOcrTarget(handle, text, signal) {
    if (signal.aborted || !text.trim())
        return undefined;
    const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
    const window = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).find((item) => Number(item.handle ?? item.Handle) === handle) : undefined;
    if (!window)
        return undefined;
    const surface = `${String(window.process ?? window.Process ?? '')} ${String(window.title ?? window.Title ?? '')} ${String(window.className ?? window.ClassName ?? '')}`;
    if (!/(?:search|startmenu)/i.test(surface) || /shell_traywnd/i.test(String(window.className ?? window.ClassName ?? '')))
        return undefined;
    const bounds = asRecord(window.bounds ?? window.Bounds);
    if (!bounds)
        return undefined;
    const left = bounds.X ?? bounds.x;
    const top = bounds.Y ?? bounds.y;
    const width = bounds.Width ?? bounds.width;
    const height = bounds.Height ?? bounds.height;
    if (![left, top, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)) || width <= 0 || height <= 0)
        return undefined;
    const regions = await screenPerception.locateTextRegions(signal, text);
    const matches = regions.filter((region) => region.physicalBounds.x >= left
        && region.physicalBounds.y >= top
        && region.physicalBounds.x + region.physicalBounds.width <= left + width
        && region.physicalBounds.y + region.physicalBounds.height <= top + height);
    return matches.length === 1 ? matches[0] : undefined;
}
function normalizeSpatialLabel(value) { return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80); }
async function clickFreshUiaControl(handle, target, signal) {
    const located = await resolveSpatialControlTarget({ handle, target }, signal);
    if (!located || signal.aborted)
        return false;
    const point = { x: located.bounds.x + located.bounds.width / 2, y: located.bounds.y + located.bounds.height / 2 };
    if (located.source !== 'uia')
        return false;
    return (await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'click-point', handle, ...point })).Ok;
}
async function executeEmbodiedTargetAction(actionId, input, signal, action) {
    const target = await resolveSpatialControlTarget(input, signal);
    if (!target || signal.aborted)
        return false;
    const gestureWait = registerSpatialGestureWait(actionId, signal);
    try {
        const observerStartedAt = Date.now();
        const approached = await interactionController.approachStableTarget(actionId, () => companion.getAvatarScreenPosition(), target, signal, gestureWait.wait, () => resolveSpatialControlTarget(input, signal), 1, (0, coordinate_engine_1.approachSpacingForAvatarScale)(settings.get().avatarScale));
        const parts = actionId.split(':');
        if (parts.length >= 2)
            taskOrchestrator.recordObserverSync(parts[0], parts[1], Date.now() - observerStartedAt);
        if (!approached.ok || !approached.target || signal.aborted) {
            console.warn(`[YLW] Embodied action ${actionId} did not reach/contact target: ${approached.state.message}`);
            if (parts.length >= 2)
                taskOrchestrator.revokeObserverContact(parts[0], parts[1], approached.state.message);
            interactionController.cancel(approached.state.message);
            return false;
        }
        if (parts.length >= 2 && !taskOrchestrator.recordObserverContact(parts[0], parts[1]))
            return false;
        // The helper dispatches its real click at this same freshly revalidated
        // point, so Observer's hand contact and mouse input share one target.
        if (approached.target.source === 'uia') {
            input.x = approached.target.bounds.x + approached.target.bounds.width / 2;
            input.y = approached.target.bounds.y + approached.target.bounds.height / 2;
        }
        if (parts.length >= 2) {
            const targetSelector = asRecord(input.target);
            const updated = taskOrchestrator.updateStepInput(parts[0], parts[1], {
                ...(targetSelector ? { target: { ...targetSelector } } : {}),
                ...(typeof input.handle === 'number' && Number.isSafeInteger(input.handle) ? { handle: input.handle } : {}),
                ...(typeof input.x === 'number' ? { x: input.x } : {}),
                ...(typeof input.y === 'number' ? { y: input.y } : {}),
            });
            if (!updated) {
                const message = 'The synchronized target could not be committed to the authoritative task before execution.';
                taskOrchestrator.revokeObserverContact(parts[0], parts[1], message);
                interactionController.cancel(message);
                return false;
            }
        }
        interactionController.actionRequested();
        // Observer remains visible over the target, but its transparent always-on-
        // top window must forward the approved real input to the application
        // underneath. Without this short action-boundary pass-through, Windows
        // delivers the click to Observer's avatar hitbox and the target never sees
        // the mouse or keyboard event.
        companion?.setTaskActionPassthrough(true);
        let executed = false;
        try {
            executed = await action();
        }
        finally {
            companion?.setTaskActionPassthrough(false);
        }
        if (executed && !signal.aborted) {
            interactionController.verify();
            interactionController.complete('Observer hand contact, synchronized pointer input, and the accessible-control result were locally verified.');
            return true;
        }
        console.warn(`[YLW] Embodied action ${actionId} was not verified after contact (executed=${executed}, aborted=${signal.aborted}).`);
        if (parts.length >= 2)
            taskOrchestrator.revokeObserverContact(parts[0], parts[1], signal.aborted ? 'Interaction was cancelled after Observer contact.' : 'The UI action did not verify after Observer contact.');
        interactionController.cancel(signal.aborted ? 'Interaction cancelled by the user.' : 'The synchronized accessible-control interaction could not be verified.');
        return false;
    }
    finally {
        gestureWait.dispose();
    }
}
function registerSpatialGestureWait(actionId, signal) {
    let completed;
    let currentWaiter;
    const complete = (reached) => {
        if (completed !== undefined || signal.aborted)
            return;
        completed = reached;
        currentWaiter?.(reached);
    };
    pendingSpatialGestures.set(actionId, complete);
    const wait = () => new Promise((resolve) => {
        if (completed !== undefined) {
            resolve(completed);
            return;
        }
        if (signal.aborted) {
            resolve(false);
            return;
        }
        let settled = false;
        const finish = (finished) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            currentWaiter = undefined;
            resolve(finished);
        };
        const cancel = () => finish(false);
        const timer = setTimeout(() => finish(false), 12_000);
        currentWaiter = finish;
        signal.addEventListener('abort', cancel, { once: true });
    });
    const dispose = () => {
        if (pendingSpatialGestures.get(actionId) === complete)
            pendingSpatialGestures.delete(actionId);
        currentWaiter?.(false);
    };
    return { wait, dispose };
}
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function registerPushToTalkShortcut() {
    if (registeredPushToTalkShortcut)
        electron_1.globalShortcut.unregister(registeredPushToTalkShortcut);
    const shortcut = settings.get().pushToTalkShortcut;
    if (!electron_1.globalShortcut.register(shortcut, () => companion?.get()?.webContents.send('voice:push-to-talk'))) {
        console.warn(`[YLW] Push-to-talk shortcut could not be registered: ${shortcut}`);
    }
    else
        registeredPushToTalkShortcut = shortcut;
}
async function importAvatar() {
    const owner = companion.get();
    if (!owner)
        return { ok: false, error: 'YLW window is not ready.' };
    const result = await electron_1.dialog.showOpenDialog(owner, {
        title: 'Import VRM avatar',
        properties: ['openFile'],
        filters: [{ name: 'VRM avatar', extensions: ['vrm'] }],
    });
    if (result.canceled || !result.filePaths[0])
        return { ok: false };
    const source = result.filePaths[0];
    try {
        validateVrm(source);
        const avatarDirectory = (0, node_path_1.join)(electron_1.app.getPath('userData'), 'avatars');
        (0, node_fs_1.mkdirSync)(avatarDirectory, { recursive: true });
        const destination = (0, node_path_1.join)(avatarDirectory, `imported-${Date.now()}.vrm`);
        (0, node_fs_1.copyFileSync)(source, destination);
        updateSettings({ avatarKind: 'vrm', avatarPath: destination });
        companion.get()?.webContents.send('avatar:changed');
        return { ok: true };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : 'The selected file is not a valid VRM file.';
        await electron_1.dialog.showMessageBox(owner, { type: 'error', title: 'Could not import avatar', message });
        return { ok: false, error: message };
    }
}
function validateVrm(filePath) {
    if ((0, node_path_1.extname)(filePath).toLowerCase() !== '.vrm')
        throw new Error('Please select a .vrm file.');
    const stats = (0, node_fs_1.statSync)(filePath);
    if (!stats.isFile() || stats.size < 24 || stats.size > 150 * 1024 * 1024) {
        throw new Error('VRM files must be between 24 bytes and 150 MB.');
    }
    const signature = (0, node_fs_1.readFileSync)(filePath).subarray(0, 4).toString('ascii');
    if (signature !== 'glTF')
        throw new Error('This file is not a binary glTF/VRM asset.');
}
function createTray() {
    const icon = electron_1.nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
      <circle cx="32" cy="32" r="30" fill="#fff7f3"/><path d="M12 35c0-19 10-27 21-27 13 0 22 11 20 29-4-8-12-16-21-17-8 4-13 11-20 15Z" fill="#45251f"/>
      <circle cx="23" cy="34" r="5" fill="#5d3529"/><circle cx="41" cy="34" r="5" fill="#5d3529"/><path d="M26 45c4 4 8 4 12 0" fill="none" stroke="#d97975" stroke-width="3" stroke-linecap="round"/>
    </svg>`).toString('base64')}`);
    tray = new electron_1.Tray(icon.resize({ width: 20, height: 20 }));
    tray.setToolTip('YLW desktop companion');
    tray.on('click', () => companion.show());
    rebuildTrayMenu();
}
function rebuildTrayMenu() {
    if (!tray)
        return;
    const current = settings.get();
    tray.setContextMenu(electron_1.Menu.buildFromTemplate([
        { label: 'Show YLW', click: () => companion.show() },
        { label: 'Hide YLW', click: () => companion.hide() },
        { type: 'separator' },
        {
            label: 'Click-through mode', type: 'checkbox', checked: current.clickThrough,
            click: () => updateSettings({ clickThrough: !settings.get().clickThrough }),
        },
        {
            label: 'Idle routine (stays in place)', type: 'checkbox', checked: current.autonomousWalking,
            click: () => updateSettings({ autonomousWalking: !settings.get().autonomousWalking }),
        },
        {
            label: 'Follow mouse cursor', type: 'checkbox', checked: current.mouseFollow,
            click: () => updateSettings({ mouseFollow: !settings.get().mouseFollow }),
        },
        {
            label: 'Follow speed', submenu: [
                { label: 'Slow', type: 'radio', checked: current.mouseFollowSpeed === 60, click: () => updateSettings({ mouseFollowSpeed: 60 }) },
                { label: 'Normal', type: 'radio', checked: current.mouseFollowSpeed === 92, click: () => updateSettings({ mouseFollowSpeed: 92 }) },
                { label: 'Fast', type: 'radio', checked: current.mouseFollowSpeed === 135, click: () => updateSettings({ mouseFollowSpeed: 135 }) },
            ],
        },
        {
            label: 'Follow distance', submenu: [
                { label: 'Near', type: 'radio', checked: current.mouseFollowDistance === 110, click: () => updateSettings({ mouseFollowDistance: 110 }) },
                { label: 'Normal', type: 'radio', checked: current.mouseFollowDistance === 155, click: () => updateSettings({ mouseFollowDistance: 155 }) },
                { label: 'Far', type: 'radio', checked: current.mouseFollowDistance === 210, click: () => updateSettings({ mouseFollowDistance: 210 }) },
            ],
        },
        {
            label: 'Character size', submenu: [
                { label: 'Small', type: 'radio', checked: current.avatarScale === 0.8, click: () => updateSettings({ avatarScale: 0.8 }) },
                { label: 'Default', type: 'radio', checked: current.avatarScale === 1, click: () => updateSettings({ avatarScale: 1 }) },
                { label: 'Large', type: 'radio', checked: current.avatarScale === 1.2, click: () => updateSettings({ avatarScale: 1.2 }) },
            ],
        },
        { label: 'Animation test panel', click: () => openAnimationPanel() },
        { type: 'separator' },
        { label: 'Import custom VRMâ€¦', click: () => void importAvatar() },
        { label: 'Use bundled Observer', click: () => { updateSettings({ avatarKind: 'observer', avatarPath: undefined }); companion.get()?.webContents.send('avatar:changed'); } },
        { label: 'Reset position', click: () => companion.resetPosition() },
        {
            label: 'Start with Windows', type: 'checkbox', checked: current.startWithWindows,
            click: () => updateSettings({ startWithWindows: !settings.get().startWithWindows }),
        },
        { label: 'Application settingsâ€¦', click: () => openSettings() },
        { type: 'separator' },
        { label: 'Exit YLW', click: () => electron_1.app.quit() },
    ]));
}
function showContextMenu() {
    const current = settings.get();
    const menu = electron_1.Menu.buildFromTemplate([
        { label: current.clickThrough ? 'Enable interaction' : 'Enable click-through', click: () => updateSettings({ clickThrough: !current.clickThrough }) },
        { label: 'Make smaller', click: () => updateSettings({ avatarScale: current.avatarScale - 0.1 }) },
        { label: 'Make larger', click: () => updateSettings({ avatarScale: current.avatarScale + 0.1 }) },
        { type: 'separator' },
        { label: 'Import VRMâ€¦', click: () => void importAvatar() },
        { label: 'Reset position', click: () => companion.resetPosition() },
        { label: 'Settingsâ€¦', click: () => openSettings() },
        { type: 'separator' },
        { label: 'Hide YLW', click: () => companion.hide() },
    ]);
    menu.popup({ window: companion.get() ?? undefined });
}
function openSettings() {
    companion.show();
    companion.get()?.webContents.send('settings:open');
}
function openAnimationPanel() {
    companion.show();
    companion.get()?.webContents.send('animations:open');
}
