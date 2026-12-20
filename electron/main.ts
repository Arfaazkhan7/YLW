import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  protocol,
  safeStorage,
  Tray,
} from 'electron';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAnimationRegistry, inspectVrm, type AnimationRegistry } from './animation-registry';
import { CloudBrain as AiBrain, AiBrainError } from './ai/cloud-brain';
import { AiSecretStore } from './ai/secret-store';
import { LocalIntentRouter } from './local/intent-router';
import { SecurityEngine } from './local/security-engine';
import { RestrictedFilesystemPolicy } from './local/filesystem-policy';
import { isTrustedIpcSender } from './local/ipc-guard';
import { LocalSkills } from './tasks/local-skills';
import { WorkflowEngine } from './tasks/workflow-engine';
import { ReminderStore } from './tasks/reminder-store';
import { PrivateMemoryStore } from './memory/private-memory';
import { SpatialCoordinateEngine } from './spatial/coordinate-engine';
import { LocalInteractionController } from './spatial/interaction-controller';
import { LocalRecognizer } from './voice/local-recognizer';
import { UiAutomationService } from './native/uia-service';
import { MediaSessionService } from './media/media-session';
import { MediaMonitor } from './media/media-monitor';
import { CompanionContextMonitor } from './companion/context-monitor';
import { SettingsStore } from './settings';
import { CompanionWindow } from './window-manager';

let settings: SettingsStore;
let companion: CompanionWindow;
let tray: Tray | null = null;
let quitting = false;
let developmentUrl: string | undefined;
let animationRegistry: AnimationRegistry;
let aiBrain: AiBrain;
let aiSecrets: AiSecretStore;
let localRouter: LocalIntentRouter;
let securityEngine: SecurityEngine;
let filesystemPolicy: RestrictedFilesystemPolicy;
let workflowEngine: WorkflowEngine;
let spatial: SpatialCoordinateEngine;
let interactionController: LocalInteractionController;
let localRecognizer: LocalRecognizer;
let recognitionController: AbortController | undefined;
let registeredPushToTalkShortcut: string | undefined;
let uiAutomation: UiAutomationService;
let reminders: ReminderStore;
let privateMemory: PrivateMemoryStore;
let mediaMonitor: MediaMonitor;
let contextMonitor: CompanionContextMonitor;
const pendingTaskConfirmations = new Set<string>();

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const visualTest = isDevelopment ? process.env.YLW_VISUAL_TEST : undefined;

// The packaged companion can stay open while its development build runs.
// Electron uses the userData path for both the app lock and Chromium caches,
// so sharing the packaged directory would make the dev process quit at the
// single-instance check (and can produce misleading cache permission errors).
if (isDevelopment) {
  const developmentDataPath = join(app.getPath('appData'), 'YLW-Development');
  mkdirSync(developmentDataPath, { recursive: true });
  app.setPath('userData', developmentDataPath);
}

// Three.js loads the VRM with fetch/XHR, so this scheme must be declared before
// Electron's ready event. Registering only the handler later leaves the scheme
// unsupported in packaged renderers and results in a transparent canvas.
protocol.registerSchemesAsPrivileged([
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

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on('second-instance', () => {
  companion?.show();
  companion?.get()?.focus();
});

app.whenReady().then(() => {
  settings = new SettingsStore();
  aiSecrets = new AiSecretStore();
  aiBrain = new AiBrain(settings, aiSecrets);
  privateMemory = new PrivateMemoryStore(join(app.getPath('userData'), 'ylw-private-memory.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (ciphertext) => safeStorage.decryptString(ciphertext),
  });
  localRouter = new LocalIntentRouter();
  securityEngine = new SecurityEngine();
  filesystemPolicy = new RestrictedFilesystemPolicy();
  uiAutomation = new UiAutomationService();
  reminders = new ReminderStore(join(app.getPath('userData'), 'ylw-reminders.json'), (reminder) => {
    if (Notification.isSupported()) new Notification({ title: reminder.missed ? 'Missed YLW reminder' : 'YLW reminder', body: reminder.title }).show();
    companion?.get()?.webContents.send('reminder:delivered', { title: reminder.title, missed: Boolean(reminder.missed) });
  });
  const mediaSession = new MediaSessionService();
  workflowEngine = new WorkflowEngine(securityEngine, new LocalSkills(filesystemPolicy, uiAutomation, reminders, mediaSession), () => settings.get(), (taskEvent) => companion?.get()?.webContents.send('task:event', taskEvent));
  mediaMonitor = new MediaMonitor(mediaSession, () => settings.get(), (event) => companion?.get()?.webContents.send('media:changed', event));
  contextMonitor = new CompanionContextMonitor(uiAutomation, () => settings.get(), (event) => companion?.get()?.webContents.send('companion:context', event));
  spatial = new SpatialCoordinateEngine();
  interactionController = new LocalInteractionController(spatial, (state) => companion?.get()?.webContents.send('spatial:state', state));
  localRecognizer = new LocalRecognizer();
  animationRegistry = createAnimationRegistry(bundledAnimationRoot());
  const observer = bundledAvatarPath();
  try {
    if (!observer) throw new Error('Observer.vrm is missing.');
    const details = inspectVrm(observer);
    console.info(`[YLW] Bundled Observer asset: VRM ${details.version}${details.name ? ` (${details.name})` : ''}.`);
  } catch (error) {
    console.error('[YLW] Bundled Observer asset is invalid.', error);
  }
  console.info(`[YLW] Animation registry: ${animationRegistry.animations.length} valid VRMA file(s), ${animationRegistry.issues.length} issue(s).`);
  animationRegistry.issues.forEach((issue) => console.warn(`[YLW] Animation asset issue: ${issue.path}: ${issue.message}`));
  protocol.handle('ylw-avatar', (request) => {
    const requestUrl = new URL(request.url);
    if (requestUrl.hostname !== 'active') {
      return new Response('Unknown YLW avatar resource', { status: 404 });
    }
    const avatar = activeAvatarPath();
    if (!avatar) return new Response('Bundled YLW VRM is unavailable', { status: 404 });
    console.info(`[YLW] Serving active VRM: ${avatar}`);
    return net.fetch(pathToFileURL(avatar).toString());
  });
  protocol.handle('ylw-animation', (request) => {
    const requestUrl = new URL(request.url);
    if (requestUrl.hostname !== 'asset') return new Response('Unknown YLW animation resource', { status: 404 });
    const id = requestUrl.searchParams.get('id');
    const animation = id ? animationRegistry.getPath(id) : undefined;
    if (!animation) return new Response('Animation asset is unavailable', { status: 404 });
    return net.fetch(pathToFileURL(animation).toString());
  });

  companion = new CompanionWindow(
    settings,
    (state) => {
      if (isDevelopment) console.info(`[YLW] Autonomous walking state: ${state.phase} ${state.direction ?? ''} #${state.sequence}`);
      companion?.get()?.webContents.send('companion:walk-state', state);
    },
    (position) => companion?.get()?.webContents.send('companion:avatar-position', position),
  );
  const baseUrl = isDevelopment
    ? process.env.VITE_DEV_SERVER_URL!
    : pathToFileURL(join(__dirname, '..', 'dist-renderer', 'index.html')).toString();
  const search = new URLSearchParams();
  if (isDevelopment && process.env.YLW_ANIMATION_TEST === '1') search.set('animationTest', '1');
  if (visualTest) search.set('visualTest', visualTest);
  const url = search.size ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${search}` : baseUrl;
  developmentUrl = url;
  const window = companion.create(url);
  if (visualTest) companion.setAutonomousWalking(false);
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
  window.webContents.on('did-finish-load', () => {
    window.webContents.send('companion:greeting', "Hey! I'm YLW.");
  });
  createTray();
  registerIpc();
  mediaMonitor.start();
  contextMonitor.start();
  globalShortcut.register('CommandOrControl+Shift+Y', () => {
    const overlay = companion.get();
    if (!overlay || overlay.isDestroyed()) return;
    if (settings.get().clickThrough) {
      // Click-through deliberately makes the overlay ignore every mouse
      // event. The global shortcut is therefore the reliable escape hatch:
      // one press restores body interaction without hiding the companion.
      updateSettings({ clickThrough: false });
      companion.show();
    } else if (overlay.isVisible()) companion.hide();
    else companion.show();
  });
  registerPushToTalkShortcut();
});

function captureDevelopmentRenderer(window: BrowserWindow, url: string): void {
  if (!isDevelopment || process.env.YLW_CAPTURE !== '1') return;
  if (process.env.YLW_CAPTURE_SEQUENCE === '1') {
    [2000, 4000, 6000, 8000, 10000].forEach((delay, index) => {
      setTimeout(() => {
        void window.webContents.capturePage().then((image) => {
          if (image.isEmpty()) throw new Error('The renderer frame capture returned an empty image.');
          const output = join(app.getAppPath(), 'docs', 'diagnostics', `overlay-motion-${String(index + 1).padStart(2, '0')}.png`);
          mkdirSync(join(app.getAppPath(), 'docs', 'diagnostics'), { recursive: true });
          writeFileSync(output, image.toPNG());
          console.info(`[YLW] Captured overlay motion frame: ${output}`);
        }).catch((error: unknown) => console.error('[YLW] Overlay motion capture failed', error));
      }, delay);
    });
    return;
  }
  const canvasCapture = process.env.YLW_WALK_TEST === '1';
  const requestedName = process.env.YLW_CAPTURE_NAME;
  const name = requestedName && /^[a-z0-9-]+\.png$/i.test(requestedName)
    ? requestedName
    : canvasCapture ? 'electron-walking-canvas.png' : url.includes('staticAvatar=1') ? 'electron-static.png' : 'electron-animated.png';
  const output = join(app.getAppPath(), 'docs', 'diagnostics', name);
  // This captures only this application's compositor output. It never reads
  // the user's display, other windows, microphone, camera, or network.
  const delay = Math.max(0, Number(process.env.YLW_CAPTURE_DELAY_MS) || 10000);
  setTimeout(() => {
    const capture = canvasCapture
      ? window.webContents.executeJavaScript(`(() => document.querySelector('canvas')?.toDataURL('image/png') ?? '')()`)
        .then((dataUrl) => nativeImage.createFromDataURL(dataUrl))
      : window.webContents.capturePage();
    void capture.then((image) => {
      if (image.isEmpty()) throw new Error('The renderer capture returned an empty image.');
      mkdirSync(join(app.getAppPath(), 'docs', 'diagnostics'), { recursive: true });
      writeFileSync(output, image.toPNG());
      console.info(`[YLW] Captured renderer verification: ${output}`);
    }).catch((error: unknown) => console.error('[YLW] Renderer capture failed', error));
  }, delay);
}

app.on('before-quit', () => { quitting = true; contextMonitor?.dispose(); mediaMonitor?.dispose(); uiAutomation?.dispose(); reminders?.dispose(); });
app.on('will-quit', () => globalShortcut.unregisterAll());

function registerIpc(): void {
  ipcMain.handle('settings:get', (event) => { assertTrustedSender(event); return settings.get(); });
  ipcMain.handle('settings:update', (event, input: unknown) => {
    assertTrustedSender(event);
    const patch = validateSettingsPatch(input);
    return updateSettings(patch);
  });
  ipcMain.on('window:move-by', (_event, x: unknown, y: unknown) => {
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      companion.moveBy(Math.max(-100, Math.min(100, x)), Math.max(-100, Math.min(100, y)));
    }
  });
  ipcMain.on('window:drag-state', (_event, active: unknown) => {
    companion.setDragging(Boolean(active));
  });
  ipcMain.on('window:interaction-paused', (_event, active: unknown) => companion.setAutonomousPaused(Boolean(active)));
  ipcMain.on('window:capture-outside-clicks', (_event, active: unknown) => companion.setCaptureOutsideClicks(Boolean(active)));
  ipcMain.on('window:interaction-regions', (_event, input: unknown) => {
    if (!Array.isArray(input)) return;
    const regions = input
      .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value))
      .map((value) => ({ x: value.x, y: value.y, width: value.width, height: value.height }))
      .filter((value): value is { x: number; y: number; width: number; height: number } => (
        [value.x, value.y, value.width, value.height].every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))
      ));
    companion.setInteractionRegions(regions);
  });
  ipcMain.on('window:hide', () => companion.hide());
  ipcMain.on('window:show-context-menu', () => showContextMenu());
  ipcMain.on('window:test-walk', (_event, direction: unknown) => {
    if (direction === 'LEFT' || direction === 'RIGHT') companion.testWalk(direction);
  });
  ipcMain.handle('window:get-walk-state', () => companion.getWalkState());
  ipcMain.handle('window:get-avatar-position', () => companion.getAvatarOverlayPosition());
  ipcMain.handle('avatar:get-url', () => (activeAvatarPath() ? 'ylw-avatar://active' : null));
  ipcMain.handle('animations:list', () => animationRegistry.animations);
  ipcMain.handle('ai:get-status', (event) => { assertTrustedSender(event); return aiBrain.getStatus(); });
  ipcMain.handle('ai:test-connection', (event) => { assertTrustedSender(event); return aiBrain.testConnection(); });
  ipcMain.handle('ai:test-gemini-backup', (event) => { assertTrustedSender(event); return aiBrain.testGeminiBackup(); });
  ipcMain.handle('ai:set-gemini-key', (event, value: unknown) => { assertTrustedSender(event); return aiSecrets.setGeminiKey(value); });
  ipcMain.handle('ai:clear-history', (event) => {
    assertTrustedSender(event);
    aiBrain.clearConversationHistory();
    return { ok: true };
  });
  ipcMain.handle('ai:clear-memory', (event) => {
    assertTrustedSender(event);
    aiBrain.clearLongTermMemory();
    return { ok: true };
  });
  ipcMain.handle('memory:list', (event) => { assertTrustedSender(event); return privateMemory.list(); });
  ipcMain.handle('memory:add', (event, text: unknown) => {
    assertTrustedSender(event);
    if (!settings.get().longTermMemoryEnabled) throw new Error('Enable local long-term memory first.');
    return privateMemory.add(text);
  });
  ipcMain.handle('memory:edit', (event, id: unknown, text: unknown) => { assertTrustedSender(event); return privateMemory.edit(id, text); });
  ipcMain.handle('memory:delete', (event, id: unknown) => { assertTrustedSender(event); return privateMemory.delete(id); });
  ipcMain.handle('memory:clear', async (event) => {
    assertTrustedSender(event);
    const owner = companion.get();
    const options = { type: 'warning' as const, title: 'Clear private memory', message: 'Delete every saved private memory item?', detail: 'This cannot be undone.', buttons: ['Cancel', 'Delete all'], defaultId: 0, cancelId: 0, noLink: true };
    const choice = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    if (choice.response !== 1) return { ok: false };
    privateMemory.clear(); return { ok: true };
  });
  ipcMain.handle('memory:export', async (event) => {
    assertTrustedSender(event);
    const owner = companion.get();
    const options = { title: 'Export private memory as readable JSON', defaultPath: 'ylw-private-memory-export.json', filters: [{ name: 'JSON', extensions: ['json'] }] };
    const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return { ok: false };
    writeFileSync(choice.filePath, privateMemory.exportJson(), 'utf8');
    return { ok: true };
  });
  ipcMain.handle('memory:command', (event, raw: unknown) => {
    assertTrustedSender(event);
    if (typeof raw !== 'string' || raw.length > 1000) return { handled: false };
    const text = raw.trim();
    const remember = text.match(/^(?:ylw[, ]*)?(?:please\s+)?remember that\s+(.+)$/i);
    if (remember) {
      if (!settings.get().longTermMemoryEnabled) return { handled: true, reply: 'Enable local long-term memory in AI settings first.' };
      const item = privateMemory.add(remember[1]);
      return { handled: true, reply: `I saved that locally. Memory ID: ${item.id}` };
    }
    if (/^(?:ylw[, ]*)?(?:what do you remember|list memories|show memories)\??$/i.test(text)) {
      const items = privateMemory.list();
      return { handled: true, reply: items.length ? items.map((item) => `${item.id}: ${item.text}`).join('\n') : 'I have no saved private memory items.' };
    }
    const forget = text.match(/^(?:ylw[, ]*)?forget memory\s+([0-9a-f-]{36})$/i);
    if (forget) return { handled: true, reply: privateMemory.delete(forget[1]) ? 'I removed that private memory item.' : 'That memory ID was not found.' };
    return { handled: false };
  });
  ipcMain.on('ai:cancel', (event, id: unknown) => { if (isTrustedSender(event)) aiBrain.cancel(id); });
  ipcMain.handle('ai:chat', async (event, input: unknown) => {
    assertTrustedSender(event);
    try {
      const value = input as { id?: unknown; text?: unknown } | null;
      const localIntent = localRouter.route(value?.text);
      if (!localIntent.cloudAllowed) return localIntentResponse(value?.id, localIntent);
      return await aiBrain.chat(input, (delta) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:stream', { id: (input as { id?: unknown })?.id, delta });
      });
    } catch (error) {
      const message = error instanceof AiBrainError ? error.message : 'YLW could not complete that reply.';
      throw new Error(message);
    }
  });
  ipcMain.handle('local:route', (event, text: unknown) => { assertTrustedSender(event); return localRouter.route(text); });
  ipcMain.handle('local:tools', (event) => { assertTrustedSender(event); return securityEngine.tools.list().map(({ validateInput, validateResult, ...tool }) => tool); });
  ipcMain.handle('local:mock-tool', (event, id: unknown, input: unknown) => {
    assertTrustedSender(event);
    const settingsValue = settings.get();
    if (typeof id === 'string' && id.startsWith('file.') && input && typeof input === 'object' && typeof (input as { path?: unknown }).path === 'string') {
      const pathDecision = filesystemPolicy.evaluate((input as { path: string }).path, settingsValue.allowedDirectories, id === 'file.delete' ? 'delete' : id === 'file.search' ? 'search' : 'read');
      if (!pathDecision.allowed) return { decision: { allowed: false, requiresConfirmation: false, reason: pathDecision.reason, risk: 'blocked' } };
    }
    const result = securityEngine.runMock(id, input, settingsValue);
    return result;
  });
  ipcMain.handle('local:activity', (event) => { assertTrustedSender(event); return settings.get().localActivityHistoryEnabled ? securityEngine.getActivity() : []; });
  ipcMain.handle('local:emergency-stop', (event) => { assertTrustedSender(event); securityEngine.emergencyStop(); workflowEngine.cancelAll(); uiAutomation.cancelAll(); return { ok: true }; });
  ipcMain.handle('local:clear-emergency-stop', (event) => { assertTrustedSender(event); securityEngine.clearEmergencyStop(); return { ok: true }; });
  ipcMain.handle('privacy:choose-directory', async (event) => {
    assertTrustedSender(event);
    const owner = companion.get();
    const options = { title: 'Allow a folder for future YLW file tools', properties: ['openDirectory'] as Array<'openDirectory'> };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('local:check-path', (event, path: unknown, operation: unknown) => {
    assertTrustedSender(event);
    const allowedOperation = operation === 'search' || operation === 'read' || operation === 'create' || operation === 'copy' || operation === 'delete' ? operation : 'read';
    return filesystemPolicy.evaluate(path, settings.get().allowedDirectories, allowedOperation);
  });
  ipcMain.handle('task:plan', (event, text: unknown) => { assertTrustedSender(event); return workflowEngine.plan(localRouter.route(text)); });
  ipcMain.handle('task:execute', async (event, id: unknown) => {
    assertTrustedSender(event);
    if (typeof id !== 'string' || pendingTaskConfirmations.has(id)) throw new Error('This task is already awaiting a confirmation.');
    let result = await workflowEngine.execute(id);
    if (result.status !== 'awaiting-confirmation') return result;
    pendingTaskConfirmations.add(id);
    try {
      while (result.status === 'awaiting-confirmation') {
        const step = result.steps.find((item) => item.status === 'awaiting-confirmation');
        if (!step) return result;
        const owner = companion.get();
        const options = {
          type: 'warning' as const,
          title: 'Confirm local action',
          message: `Allow YLW to perform ${step.toolId}?`,
          detail: step.toolId === 'file.delete' && typeof step.input.path === 'string'
            ? `Move this approved item to the recycle bin?\n${step.input.path}`
            : step.toolId === 'browser.close-tab' && typeof step.input.titlePrefix === 'string'
              ? `Close the ${step.input.browser} tab beginning with "${step.input.titlePrefix}"? Unsaved page data may be lost.`
            : step.toolId === 'application.close' && typeof step.input.application === 'string'
              ? `Close the ${step.input.application} window? Unsaved work may require attention.`
            : `This action affects your computer. Requested tool: ${step.toolId}.`,
          buttons: ['Cancel', 'Allow once'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        };
        const choice = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
        if (choice.response !== 1) { workflowEngine.cancelPending(id); return workflowEngine.get(id) ?? result; }
        if (workflowEngine.get(id)?.status !== 'awaiting-confirmation') return workflowEngine.get(id) ?? result;
        result = await workflowEngine.execute(id, step.id);
      }
      return result;
    } finally { pendingTaskConfirmations.delete(id); }
  });
  ipcMain.on('task:cancel', (event, id: unknown) => { if (isTrustedSender(event)) { if (!workflowEngine.cancel(id)) workflowEngine.cancelPending(id); } });
  ipcMain.handle('task:get', (event, id: unknown) => { assertTrustedSender(event); return workflowEngine.get(id) ?? null; });
  ipcMain.handle('voice:recognizer-status', (event) => { assertTrustedSender(event); return localRecognizer.status(settings.get()); });
  ipcMain.handle('voice:choose-whisper-executable', async (event) => { assertTrustedSender(event); const options = { title: 'Select whisper.cpp executable', properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'Executable', extensions: ['exe'] }] }; const owner = companion.get(); const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
  ipcMain.handle('voice:choose-whisper-model', async (event) => { assertTrustedSender(event); const options = { title: 'Select local Whisper model', properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'Whisper model', extensions: ['bin', 'gguf'] }] }; const owner = companion.get(); const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
  ipcMain.handle('voice:transcribe', async (event, wavBase64: unknown) => { assertTrustedSender(event); recognitionController?.abort(); recognitionController = new AbortController(); try { return await localRecognizer.transcribe(wavBase64, settings.get(), recognitionController.signal); } finally { recognitionController = undefined; } });
  ipcMain.on('voice:cancel-transcription', (event) => { if (isTrustedSender(event)) recognitionController?.abort(); });
  ipcMain.handle('spatial:displays', (event) => { assertTrustedSender(event); return spatial.displays(); });
  ipcMain.handle('spatial:cancel', (event) => { assertTrustedSender(event); return interactionController.cancel('Local interaction cancelled.'); });
  // Renderer code can inspect helper availability, but it cannot issue UI
  // actions. Every action must pass through a registered local task, policy
  // evaluation, timeout, cancellation and confirmation gate above.
  ipcMain.handle('uia:status', (event) => { assertTrustedSender(event); return uiAutomation.status(); });
  ipcMain.on('avatar:ready', () => {
    const window = companion.get();
    if (window) window.webContents.send('companion:walk-state', companion.getWalkState());
    if (window) window.webContents.send('companion:avatar-position', companion.getAvatarOverlayPosition());
    if (window && developmentUrl) captureDevelopmentRenderer(window, developmentUrl);
    if (visualTest === 'idle-window-move' || visualTest === 'drag') {
      setTimeout(() => companion.runVisualMovementTest(visualTest), 500);
    }
  });
  ipcMain.on('avatar:turn-complete', (_event, sequence: unknown) => {
    if (typeof sequence === 'number' && Number.isInteger(sequence)) companion.confirmTurn(sequence);
  });
  ipcMain.handle('avatar:restore-original', (event) => {
    assertTrustedSender(event);
    updateSettings({ avatarKind: 'observer', avatarPath: undefined });
    companion.get()?.webContents.send('avatar:changed');
    return { ok: true };
  });
  ipcMain.handle('avatar:import', async (event) => { assertTrustedSender(event); return importAvatar(); });
}

function validateSettingsPatch(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const value = input as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  if (typeof value.clickThrough === 'boolean') patch.clickThrough = value.clickThrough;
  if (typeof value.autonomousWalking === 'boolean') patch.autonomousWalking = value.autonomousWalking;
  if (typeof value.mouseFollow === 'boolean') patch.mouseFollow = value.mouseFollow;
  if (typeof value.mouseFollowSpeed === 'number' && Number.isFinite(value.mouseFollowSpeed)) patch.mouseFollowSpeed = value.mouseFollowSpeed;
  if (typeof value.mouseFollowDistance === 'number' && Number.isFinite(value.mouseFollowDistance)) patch.mouseFollowDistance = value.mouseFollowDistance;
  if (typeof value.geminiBackupEnabled === 'boolean') patch.geminiBackupEnabled = value.geminiBackupEnabled;
  if (typeof value.geminiModel === 'string' && value.geminiModel.length <= 120) patch.geminiModel = value.geminiModel;
  if (value.personality === 'friendly' || value.personality === 'playful' || value.personality === 'focused') patch.personality = value.personality;
  if (typeof value.conversationHistoryEnabled === 'boolean') patch.conversationHistoryEnabled = value.conversationHistoryEnabled;
  if (typeof value.longTermMemoryEnabled === 'boolean') patch.longTermMemoryEnabled = value.longTermMemoryEnabled;
  if (typeof value.fileAccessEnabled === 'boolean') patch.fileAccessEnabled = value.fileAccessEnabled;
  if (typeof value.browserAutomationEnabled === 'boolean') patch.browserAutomationEnabled = value.browserAutomationEnabled;
  if (typeof value.mediaAwarenessEnabled === 'boolean') patch.mediaAwarenessEnabled = value.mediaAwarenessEnabled;
  if (typeof value.watchTogetherEnabled === 'boolean') patch.watchTogetherEnabled = value.watchTogetherEnabled;
  if (typeof value.activeWindowAwarenessEnabled === 'boolean') patch.activeWindowAwarenessEnabled = value.activeWindowAwarenessEnabled;
  if (typeof value.focusModeEnabled === 'boolean') patch.focusModeEnabled = value.focusModeEnabled;
  if (value.interactionFrequency === 'low' || value.interactionFrequency === 'normal' || value.interactionFrequency === 'high') patch.interactionFrequency = value.interactionFrequency;
  if (typeof value.applicationControlEnabled === 'boolean') patch.applicationControlEnabled = value.applicationControlEnabled;
  if (typeof value.screenCaptureEnabled === 'boolean') patch.screenCaptureEnabled = value.screenCaptureEnabled;
  if (typeof value.microphoneAccessEnabled === 'boolean') patch.microphoneAccessEnabled = value.microphoneAccessEnabled;
  if (Array.isArray(value.allowedDirectories) && value.allowedDirectories.every((entry) => typeof entry === 'string')) patch.allowedDirectories = value.allowedDirectories.slice(0, 12);
  if (typeof value.localActivityHistoryEnabled === 'boolean') patch.localActivityHistoryEnabled = value.localActivityHistoryEnabled;
  if (value.confirmationPreference === 'always' || value.confirmationPreference === 'summary') patch.confirmationPreference = value.confirmationPreference;
  if (typeof value.speechEnabled === 'boolean') patch.speechEnabled = value.speechEnabled;
  if (typeof value.speechVoiceUri === 'string' && value.speechVoiceUri.length <= 300) patch.speechVoiceUri = value.speechVoiceUri;
  if (typeof value.speechRate === 'number' && Number.isFinite(value.speechRate)) patch.speechRate = value.speechRate;
  if (typeof value.speechVolume === 'number' && Number.isFinite(value.speechVolume)) patch.speechVolume = value.speechVolume;
  if (typeof value.speechMuted === 'boolean') patch.speechMuted = value.speechMuted;
  if (typeof value.autonomousBehaviourEnabled === 'boolean') patch.autonomousBehaviourEnabled = value.autonomousBehaviourEnabled;
  if (typeof value.quietMode === 'boolean') patch.quietMode = value.quietMode;
  if (value.humourFrequency === 'low' || value.humourFrequency === 'normal' || value.humourFrequency === 'high') patch.humourFrequency = value.humourFrequency;
  if (typeof value.pushToTalkShortcut === 'string' && /^[A-Za-z+]+$/.test(value.pushToTalkShortcut) && value.pushToTalkShortcut.length <= 80) patch.pushToTalkShortcut = value.pushToTalkShortcut;
  if (typeof value.whisperExecutablePath === 'string' && value.whisperExecutablePath.toLowerCase().endsWith('.exe') && value.whisperExecutablePath.length <= 1024) patch.whisperExecutablePath = value.whisperExecutablePath;
  if (typeof value.whisperModelPath === 'string' && /\.(bin|gguf)$/i.test(value.whisperModelPath) && value.whisperModelPath.length <= 1024) patch.whisperModelPath = value.whisperModelPath;
  if (typeof value.avatarScale === 'number' && Number.isFinite(value.avatarScale)) patch.avatarScale = value.avatarScale;
  if (typeof value.startWithWindows === 'boolean') patch.startWithWindows = value.startWithWindows;
  return patch;
}

function isTrustedSender(event: { sender: { id: number } }): boolean {
  const owner = companion?.get();
  return Boolean(owner && !owner.isDestroyed() && isTrustedIpcSender(event.sender.id, owner.webContents.id));
}

function assertTrustedSender(event: { sender: { id: number } }): void {
  if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender.');
}

function localIntentResponse(id: unknown, intent: { kind: string; clarification?: string }): { id: string; reply: string; emotion: 'curious'; intent: 'desktop-task' | 'browser-task' | 'reminder' | 'unsupported'; toolRequest?: { kind: 'desktop-task' | 'browser-task' | 'reminder'; summary: string; executable: false } } {
  const safeId = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : 'local-task';
  if (intent.kind === 'browser-operation') return { id: safeId, reply: 'I recognized a browser task. Local execution is not available yet, so nothing was opened.', emotion: 'curious', intent: 'browser-task', toolRequest: { kind: 'browser-task', summary: 'Local browser task recognized.', executable: false } };
  if (intent.kind === 'reminder') return { id: safeId, reply: 'I recognized a reminder request. The Local Task Engine is not enabled yet, so no reminder was created.', emotion: 'curious', intent: 'reminder', toolRequest: { kind: 'reminder', summary: 'Reminder request recognized.', executable: false } };
  if (intent.kind === 'ambiguous-task') return { id: safeId, reply: intent.clarification ?? 'Please clarify the local task. I will not send it to a cloud provider.', emotion: 'curious', intent: 'unsupported' };
  return { id: safeId, reply: 'I recognized a local task. It stays on this device and was not sent to cloud AI. Phase 2 only plans and validates tasks; nothing was executed.', emotion: 'curious', intent: 'desktop-task', toolRequest: { kind: 'desktop-task', summary: 'Local task recognized.', executable: false } };
}

function activeAvatarPath(): string | undefined {
  const selected = settings.get();
  if (selected.avatarKind === 'vrm' && selected.avatarPath && existsSync(selected.avatarPath)) {
    return selected.avatarPath;
  }
  return bundledAvatarPath();
}

function bundledAvatarPath(): string | undefined {
  const path = app.isPackaged
    ? join(process.resourcesPath, 'assets', 'avatar', 'Observer.vrm')
    : join(app.getAppPath(), 'assets', 'avatar', 'Observer.vrm');
  return existsSync(path) ? path : undefined;
}

function bundledAnimationRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'assets', 'animations')
    : join(app.getAppPath(), 'assets', 'animations');
}

function updateSettings(patch: Record<string, unknown>) {
  const next = settings.update(patch);
  if (Object.prototype.hasOwnProperty.call(patch, 'mediaAwarenessEnabled')) mediaMonitor?.refresh();
  if (Object.prototype.hasOwnProperty.call(patch, 'activeWindowAwarenessEnabled')) contextMonitor?.refresh();
  companion.setClickThrough(next.clickThrough);
  if (Object.prototype.hasOwnProperty.call(patch, 'autonomousWalking')) companion.setAutonomousWalking(next.autonomousWalking);
  if (Object.prototype.hasOwnProperty.call(patch, 'mouseFollow')) companion.setMouseFollow(next.mouseFollow);
  if (process.platform === 'win32' && Object.prototype.hasOwnProperty.call(patch, 'startWithWindows')) {
    if (isDevelopment) {
      const startupScript = join(app.getAppPath(), 'scripts', 'start-dev.vbs');
      const windowsDirectory = process.env.WINDIR || 'C:\\Windows';
      app.setLoginItemSettings({
        openAtLogin: next.startWithWindows,
        path: join(windowsDirectory, 'System32', 'wscript.exe'),
        args: ['//B', startupScript],
      });
    } else app.setLoginItemSettings({ openAtLogin: next.startWithWindows });
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'pushToTalkShortcut')) registerPushToTalkShortcut();
  rebuildTrayMenu();
  companion.get()?.webContents.send('settings:changed');
  return next;
}

function registerPushToTalkShortcut(): void {
  if (registeredPushToTalkShortcut) globalShortcut.unregister(registeredPushToTalkShortcut);
  const shortcut = settings.get().pushToTalkShortcut;
  if (!globalShortcut.register(shortcut, () => companion?.get()?.webContents.send('voice:push-to-talk'))) {
    console.warn(`[YLW] Push-to-talk shortcut could not be registered: ${shortcut}`);
  } else registeredPushToTalkShortcut = shortcut;
}

async function importAvatar(): Promise<{ ok: boolean; error?: string }> {
  const owner = companion.get();
  if (!owner) return { ok: false, error: 'YLW window is not ready.' };
  const result = await dialog.showOpenDialog(owner, {
    title: 'Import VRM avatar',
    properties: ['openFile'],
    filters: [{ name: 'VRM avatar', extensions: ['vrm'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false };

  const source = result.filePaths[0];
  try {
    validateVrm(source);
    const avatarDirectory = join(app.getPath('userData'), 'avatars');
    mkdirSync(avatarDirectory, { recursive: true });
    const destination = join(avatarDirectory, `imported-${Date.now()}.vrm`);
    copyFileSync(source, destination);
    updateSettings({ avatarKind: 'vrm', avatarPath: destination });
    companion.get()?.webContents.send('avatar:changed');
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The selected file is not a valid VRM file.';
    await dialog.showMessageBox(owner, { type: 'error', title: 'Could not import avatar', message });
    return { ok: false, error: message };
  }
}

function validateVrm(filePath: string): void {
  if (extname(filePath).toLowerCase() !== '.vrm') throw new Error('Please select a .vrm file.');
  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size < 24 || stats.size > 150 * 1024 * 1024) {
    throw new Error('VRM files must be between 24 bytes and 150 MB.');
  }
  const signature = readFileSync(filePath).subarray(0, 4).toString('ascii');
  if (signature !== 'glTF') throw new Error('This file is not a binary glTF/VRM asset.');
}

function createTray(): void {
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
      <circle cx="32" cy="32" r="30" fill="#fff7f3"/><path d="M12 35c0-19 10-27 21-27 13 0 22 11 20 29-4-8-12-16-21-17-8 4-13 11-20 15Z" fill="#45251f"/>
      <circle cx="23" cy="34" r="5" fill="#5d3529"/><circle cx="41" cy="34" r="5" fill="#5d3529"/><path d="M26 45c4 4 8 4 12 0" fill="none" stroke="#d97975" stroke-width="3" stroke-linecap="round"/>
    </svg>`).toString('base64')}`);
  tray = new Tray(icon.resize({ width: 20, height: 20 }));
  tray.setToolTip('YLW desktop companion');
  tray.on('click', () => companion.show());
  rebuildTrayMenu();
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const current = settings.get();
  tray.setContextMenu(Menu.buildFromTemplate([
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
    { label: 'Import custom VRM…', click: () => void importAvatar() },
    { label: 'Use bundled Observer', click: () => { updateSettings({ avatarKind: 'observer', avatarPath: undefined }); companion.get()?.webContents.send('avatar:changed'); } },
    { label: 'Reset position', click: () => companion.resetPosition() },
    {
      label: 'Start with Windows', type: 'checkbox', checked: current.startWithWindows,
      click: () => updateSettings({ startWithWindows: !settings.get().startWithWindows }),
    },
    { label: 'Application settings…', click: () => openSettings() },
    { type: 'separator' },
    { label: 'Exit YLW', click: () => app.quit() },
  ]));
}

function showContextMenu(): void {
  const current = settings.get();
  const menu = Menu.buildFromTemplate([
    { label: current.clickThrough ? 'Enable interaction' : 'Enable click-through', click: () => updateSettings({ clickThrough: !current.clickThrough }) },
    { label: 'Make smaller', click: () => updateSettings({ avatarScale: current.avatarScale - 0.1 }) },
    { label: 'Make larger', click: () => updateSettings({ avatarScale: current.avatarScale + 0.1 }) },
    { type: 'separator' },
    { label: 'Import VRM…', click: () => void importAvatar() },
    { label: 'Reset position', click: () => companion.resetPosition() },
    { label: 'Settings…', click: () => openSettings() },
    { type: 'separator' },
    { label: 'Hide YLW', click: () => companion.hide() },
  ]);
  menu.popup({ window: companion.get() ?? undefined });
}

function openSettings(): void {
  companion.show();
  companion.get()?.webContents.send('settings:open');
}

function openAnimationPanel(): void {
  companion.show();
  companion.get()?.webContents.send('animations:open');
}
