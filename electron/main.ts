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
  screen,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { createWriteStream, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAnimationRegistry, inspectVrm, type AnimationRegistry } from './animation-registry';
import { CloudBrain as AiBrain, AiBrainError } from './ai/cloud-brain';
import { AiSecretStore } from './ai/secret-store';
import { LocalIntentRouter } from './local/intent-router';
import { SecurityEngine } from './local/security-engine';
import { accessibleControlConfirmation, isAccessibleControlAction } from './local/control-confirmation';
import { RestrictedFilesystemPolicy } from './local/filesystem-policy';
import { isTrustedIpcSender } from './local/ipc-guard';
import { LocalSkills } from './tasks/local-skills';
import { WorkflowEngine } from './tasks/workflow-engine';
import { TaskPlanningService } from './tasks/task-planning-service';
import { ReminderStore } from './tasks/reminder-store';
import { ScreenPerceptionService } from './tasks/screen-perception';
import { PrivateMemoryStore } from './memory/private-memory';
import { approachSpacingForAvatarScale, SpatialCoordinateEngine, type SpatialTarget } from './spatial/coordinate-engine';
import { LocalInteractionController } from './spatial/interaction-controller';
import { EmbodiedApplicationLauncher } from './spatial/application-launcher';
import { selectVideoTarget } from './spatial/video-target';
import { watchUserInputInterference } from './spatial/user-interference';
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
let taskPlanningService: TaskPlanningService;
let screenPerception: ScreenPerceptionService;
let spatial: SpatialCoordinateEngine;
let interactionController: LocalInteractionController;
let localRecognizer: LocalRecognizer;
let recognitionController: AbortController | undefined;
let registeredPushToTalkShortcut: string | undefined;
let uiAutomation: UiAutomationService;
let reminders: ReminderStore;
let modelDownload: AbortController | undefined;
let privateMemory: PrivateMemoryStore;
let mediaMonitor: MediaMonitor;
let contextMonitor: CompanionContextMonitor;
const pendingTaskConfirmations = new Set<string>();
const activeSpatialWalks = new Map<string, AbortController>();
const pendingSpatialGestures = new Map<string, (reached: boolean) => void>();
let spatialRequestSequence = 0;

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
  // Windows UI Automation drives the embodied target-discovery pipeline.
  // Electron otherwise exposes only Chromium pane placeholders to UIA.
  app.setAccessibilitySupportEnabled(true);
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
  screenPerception = new ScreenPerceptionService();
  workflowEngine = new WorkflowEngine(securityEngine, new LocalSkills(filesystemPolicy, uiAutomation, reminders, mediaSession, screenPerception), () => settings.get(), (taskEvent) => companion?.get()?.webContents.send('task:event', taskEvent), (context, signal) => taskPlanningService ? taskPlanningService.recover(context, signal) : Promise.resolve(null));
  taskPlanningService = new TaskPlanningService(localRouter, aiBrain, securityEngine, workflowEngine);
  mediaMonitor = new MediaMonitor(mediaSession, () => settings.get(), (event) => companion?.get()?.webContents.send('media:changed', event));
  contextMonitor = new CompanionContextMonitor(uiAutomation, () => settings.get(), (event) => companion?.get()?.webContents.send('companion:context', event));
  spatial = new SpatialCoordinateEngine();
  interactionController = new LocalInteractionController(
    spatial,
    (state) => {
      const owner = companion?.get();
      if (!owner) return;
      const bounds = state.target ? spatial.toDipBounds(state.target.bounds, state.target.source) : undefined;
      const overlay = owner.getBounds();
      const targetPoint = bounds ? { x: bounds.x + bounds.width / 2 - overlay.x, y: bounds.y + bounds.height / 2 - overlay.y } : undefined;
      owner.webContents.send('spatial:state', { ...state, ...(targetPoint ? { targetPoint } : {}) });
    },
    (destination, facingAngle, signal) => companion?.walkToTarget(destination, facingAngle, signal) ?? Promise.resolve(false),
  );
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

app.on('before-quit', () => { quitting = true; modelDownload?.abort(); contextMonitor?.dispose(); mediaMonitor?.dispose(); uiAutomation?.dispose(); reminders?.dispose(); void screenPerception?.dispose(); });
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
  ipcMain.handle('companion:get-greeting', (event) => {
    assertTrustedSender(event);
    const current = settings.get();
    return current.autonomousBehaviourEnabled && !current.quietMode && !current.focusModeEnabled ? startupGreeting() : null;
  });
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
  ipcMain.handle('task:plan', async (event, text: unknown) => {
    assertTrustedSender(event);
    return taskPlanningService.plan(text);
  });
  ipcMain.handle('task:resume', async (event, id: unknown, choiceId: unknown) => { assertTrustedSender(event); const result = await workflowEngine.resume(id, choiceId); return result; });
  ipcMain.handle('task:clarify', async (event, id: unknown, answer: unknown) => {
    assertTrustedSender(event);
    if (typeof answer !== 'string' || answer.length > 4_000) throw new Error('Clarification must be a short text response.');
    const current = workflowEngine.get(id);
    if (!current?.originalRequest) throw new Error('The original task request is unavailable.');
    const combined = `${current.originalRequest}\nClarification: ${answer}`;
    const proposal = await aiBrain.proposeTask(combined, securityEngine.tools.list().map(({ id: toolId, title, permission, risk }) => ({ id: toolId, title, permission, risk })));
    if (proposal && (proposal.steps.length || proposal.clarification)) return workflowEngine.clarifyProposal(id, answer, proposal);
    return workflowEngine.clarify(id, answer, localRouter.route(`${current.originalRequest} ${answer}`));
  });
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
            : isAccessibleControlAction(step.toolId)
              ? accessibleControlConfirmation(step.toolId, step.input)
              : `This action affects your computer. Requested tool: ${step.toolId}.`,
          buttons: ['Cancel', 'Allow once'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        };
        const choice = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
        if (choice.response !== 1) { workflowEngine.cancelPending(id); return workflowEngine.get(id) ?? result; }
        if (workflowEngine.get(id)?.status !== 'awaiting-confirmation') return workflowEngine.get(id) ?? result;
        if (isAccessibleControlAction(step.toolId) || step.toolId === 'application.open' || step.toolId === 'browser.navigate' || step.toolId === 'browser.youtube-play-first' || step.toolId === 'browser.youtube-play-video') {
          const controller = new AbortController();
          let disposeGestureWait: (() => void) | undefined;
          let stopUserInputWatch: (() => void) | undefined;
          const cancelForUserInput = (message: string) => {
            if (controller.signal.aborted) return;
            console.info(`[YLW] Stopping task ${id} for user input: ${message}`);
            interactionController.cancel(message);
            controller.abort();
            if (!workflowEngine.cancel(id)) workflowEngine.cancelPending(id);
          };
          const startUserInputWatch = async () => watchUserInputInterference(
            async () => {
              const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'user-context' });
              if (!observed.Ok) throw new Error(observed.Message || 'Windows input state could not be read.');
              const state = asRecord(observed.Data);
              const tick = state?.lastInputTick ?? state?.LastInputTick;
              if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick < 0) throw new Error('Windows did not return a valid last-input tick.');
              return tick;
            },
            () => cancelForUserInput('Keyboard or mouse input was detected during the approved interaction. YLW stopped so the user can take control.'),
            { intervalMs: 250, onUnavailable: () => cancelForUserInput('Windows input monitoring became unavailable; YLW stopped the pending interaction.') },
          );
          activeSpatialWalks.set(id, controller);
          try {
            // Let Windows finish dispatching the user's approval click before
            // taking the input-monitor baseline. Otherwise that same click can
            // arrive one polling turn late and cancel the task immediately.
            await new Promise<void>((resolve) => setTimeout(resolve, 350));
            stopUserInputWatch = await startUserInputWatch();
            if (step.toolId === 'application.open') {
              const application = typeof step.input.application === 'string' ? step.input.application : '';
              const launcher = new EmbodiedApplicationLauncher(
                uiAutomation,
                async (interactionId, input, action, signal, mayMovePointer) => executeEmbodiedTargetAction(interactionId, input, signal, async () => {
                  if (mayMovePointer) { stopUserInputWatch?.(); stopUserInputWatch = undefined; }
                  try { return await action(); }
                  finally {
                    if (mayMovePointer && !signal.aborted) {
                      stopUserInputWatch = await startUserInputWatch();
                    }
                  }
                }),
              );
              const opened = await launcher.launch(application, `${id}:${step.id}`, controller.signal);
              if (!opened.ok) {
                console.warn(`[YLW] Application launch stopped: ${opened.message}`);
                // Windows can expose its taskbar Search button through UIA
                // while refusing the synthetic activation (for example when
                // the shell owns the click region). The task already received
                // local user approval, so use the existing verified local
                // application launcher as a recovery path instead of leaving
                // ordinary app-open chat requests cancelled.
                result = await workflowEngine.execute(id, step.id);
                const fallbackVerified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
                if (!fallbackVerified) {
                  interactionController.cancel(`Windows Search did not open and the local application launch could not be verified: ${opened.message}`);
                  workflowEngine.cancelPending(id);
                  return workflowEngine.get(id) ?? result;
                }
                interactionController.complete('The application opened and was verified through the local Windows launcher after taskbar Search did not respond.');
                continue;
              }
              result = await workflowEngine.execute(id, step.id);
              const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
              if (!verified) interactionController.cancel('Windows Search opened an application window, but the task handler could not verify the requested application.');
              continue;
            }
            if (step.toolId === 'browser.navigate' || step.toolId === 'browser.youtube-search') {
              const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
              const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
              const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) =>
                String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
              const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
              const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
              const handle = selected?.handle ?? selected?.Handle;
              if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                interactionController.cancel('The requested browser window could not be uniquely identified for embodied navigation.');
                workflowEngine.cancelPending(id);
                return workflowEngine.get(id) ?? result;
              }
              const addressInput = { handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } };
              const query = typeof step.input.query === 'string' ? step.input.query.trim() : '';
              const destination = step.toolId === 'browser.youtube-search'
                ? query ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` : ''
                : typeof step.input.url === 'string' ? step.input.url : '';
              if (!destination) {
                interactionController.cancel('The approved browser action did not contain a valid destination.');
                workflowEngine.cancelPending(id);
                return workflowEngine.get(id) ?? result;
              }
              const entered = await executeEmbodiedTargetAction(`${id}:${step.id}:address-entry`, addressInput, controller.signal, async () => {
                const set = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'set-value', handle, target: addressInput.target, text: destination });
                if (!set.Ok) return false;
                const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'read-value', handle, target: addressInput.target });
                const value = asRecord(observed.Data)?.value ?? asRecord(observed.Data)?.Value;
                return observed.Ok && typeof value === 'string' && value === destination;
              });
              const submitted = entered && await executeEmbodiedTargetAction(`${id}:${step.id}:address-submit`, addressInput, controller.signal, async () => {
                stopUserInputWatch?.(); stopUserInputWatch = undefined;
                try { return (await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'press-enter', handle, target: addressInput.target })).Ok; }
                finally { if (!controller.signal.aborted) stopUserInputWatch = await startUserInputWatch(); }
              });
              if (!submitted) {
                interactionController.cancel('Browser address entry or submission did not complete after the synchronized Observer gesture.');
                workflowEngine.cancelPending(id);
                return workflowEngine.get(id) ?? result;
              }
              result = await workflowEngine.execute(id, step.id);
              const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
              if (!verified) interactionController.cancel('The browser address/search action ran, but its visible destination and page state could not be verified.');
              continue;
            }
            if (step.toolId === 'browser.youtube-play-first' || step.toolId === 'browser.youtube-play-video') {
              const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
              const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
              const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) =>
                String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
              const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
              const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
              const handle = selected?.handle ?? selected?.Handle;
              if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                interactionController.cancel('The requested browser window could not be uniquely identified for embodied video selection.');
                workflowEngine.cancelPending(id);
                return workflowEngine.get(id) ?? result;
              }

              // A title-specific play request first searches through the real
              // address bar. Each visible control gets its own Observer cycle;
              // the video result is discovered only after the results page is
              // actually visible.
              if (step.toolId === 'browser.youtube-play-video') {
                const titlePrefix = typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix.trim() : '';
                if (!titlePrefix) {
                  interactionController.cancel('The approved video request did not contain a title.');
                  workflowEngine.cancelPending(id);
                  return workflowEngine.get(id) ?? result;
                }
                const addressInput = { handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } };
                const destination = `https://www.youtube.com/results?search_query=${encodeURIComponent(titlePrefix)}`;
                const entered = await executeEmbodiedTargetAction(`${id}:${step.id}:search-entry`, addressInput, controller.signal, async () => {
                  const set = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'set-value', handle, target: addressInput.target, text: destination });
                  if (!set.Ok) return false;
                  const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'read-value', handle, target: addressInput.target });
                  const value = asRecord(observed.Data)?.value ?? asRecord(observed.Data)?.Value;
                  return observed.Ok && typeof value === 'string' && value === destination;
                });
                const submitted = entered && await executeEmbodiedTargetAction(`${id}:${step.id}:search-submit`, addressInput, controller.signal, async () => {
                  stopUserInputWatch?.(); stopUserInputWatch = undefined;
                  try { return (await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'press-enter', handle, target: addressInput.target })).Ok; }
                  finally { if (!controller.signal.aborted) stopUserInputWatch = await startUserInputWatch(); }
                });
                if (!submitted) {
                  interactionController.cancel('YouTube search entry or submission did not complete after the synchronized Observer gesture.');
                  workflowEngine.cancelPending(id);
                  return workflowEngine.get(id) ?? result;
                }
              }

              let selection: ReturnType<typeof selectVideoTarget> = { status: 'missing' };
              const mode = step.toolId === 'browser.youtube-play-first' ? 'first' : 'title-prefix';
              const prefix = step.toolId === 'browser.youtube-play-video' && typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix : '';
              for (let attempt = 0; attempt < 32 && !controller.signal.aborted; attempt += 1) {
                const observed = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'controls', handle, maxElements: 200 });
                const controls = observed.Ok && Array.isArray(observed.Data) ? observed.Data.filter(isRecord) : [];
                selection = selectVideoTarget(controls, mode, prefix);
                if (selection.status !== 'missing') break;
                await new Promise((resolve) => setTimeout(resolve, 250));
              }
              if (selection.status !== 'selected') {
                // Let the skill return its normal no-result/ambiguous-result
                // explanation. It performs no click in either case.
                result = await workflowEngine.execute(id, step.id);
                interactionController.cancel('YouTube did not expose one visible, uniquely identified video result for the requested action.');
                continue;
              }
              const chosen = selection.control;
              const videoName = String(chosen.name ?? chosen.Name ?? '').trim();
              const videoTarget = { handle, target: { automationId: 'video-title', name: videoName, controlType: 'hyperlink' } };
              const synchronized = await executeEmbodiedTargetAction(`${id}:${step.id}:video-result`, videoTarget, controller.signal, async () => {
                result = await workflowEngine.execute(id, step.id);
                return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
              });
              if (!synchronized) interactionController.cancel('The YouTube result action did not complete and verify after Observer contact.');
              continue;
            }
            if (step.toolId === 'browser.new-tab' || step.toolId === 'browser.select-tab' || step.toolId === 'browser.close-tab') {
              const browser = step.input.browser === 'edge' ? 'msedge' : 'chrome';
              const windows = await uiAutomation.request({ id: `spatial-${Date.now()}-${++spatialRequestSequence}`, operation: 'windows', maxElements: 200 });
              const matching = windows.Ok && Array.isArray(windows.Data) ? windows.Data.filter(isRecord).filter((window) =>
                String(window.process ?? window.Process ?? '').toLocaleLowerCase() === browser
                && (step.input.handle === undefined || Number(window.handle ?? window.Handle) === step.input.handle)) : [];
              const foreground = matching.filter((window) => window.foreground === true || window.Foreground === true);
              const selected = matching.length === 1 ? matching[0] : foreground.length === 1 ? foreground[0] : undefined;
              const handle = selected?.handle ?? selected?.Handle;
              if (typeof handle !== 'number' || !Number.isSafeInteger(handle) || handle <= 0) {
                interactionController.cancel('The requested browser window could not be uniquely identified for embodied tab interaction.');
                workflowEngine.cancelPending(id);
                return workflowEngine.get(id) ?? result;
              }
              const titlePrefix = typeof step.input.titlePrefix === 'string' ? step.input.titlePrefix.trim() : '';
              if (step.toolId !== 'browser.new-tab' && !titlePrefix) {
                result = await workflowEngine.execute(id, step.id);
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
                result = await workflowEngine.execute(id, step.id);
                return result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
              });
              if (!synchronized) interactionController.cancel('The browser tab action did not complete and verify after Observer contact.');
              continue;
            }
            let target = await resolveSpatialControlTarget(step.input);
            if (!target) {
              interactionController.cancel('The approved UI control could not be uniquely located or was not visible and enabled.');
              workflowEngine.cancelPending(id);
              return workflowEngine.get(id) ?? result;
            }
            const interactionId = `${id}:${step.id}`;
            const stableApproach = await interactionController.approachStableTarget(
              interactionId,
              () => companion.getAvatarScreenPosition(),
              target,
              controller.signal,
              async () => {
                const gestureWait = registerSpatialGestureWait(interactionId, controller.signal);
                disposeGestureWait = gestureWait.dispose;
                const finished = await gestureWait.wait();
                gestureWait.dispose();
                disposeGestureWait = undefined;
                return finished;
              },
              () => resolveSpatialControlTarget(step.input),
              1,
              approachSpacingForAvatarScale(settings.get().avatarScale),
              isReservedDisplayAreaTarget(target),
            );
            if (!stableApproach.ok || !stableApproach.target) {
              interactionController.cancel(stableApproach.state.message);
              workflowEngine.cancelPending(id);
              return workflowEngine.get(id) ?? result;
            }
            interactionController.actionRequested();
            const suspendsInputWatch = step.toolId === 'automation.invoke' || step.toolId === 'automation.click' || step.toolId === 'automation.drag-drop' || step.toolId === 'automation.key-chord' || step.toolId === 'automation.move-pointer';
            if (suspendsInputWatch) { stopUserInputWatch?.(); stopUserInputWatch = undefined; }
            result = await workflowEngine.execute(id, step.id);
            if (suspendsInputWatch && !controller.signal.aborted) stopUserInputWatch = await startUserInputWatch();
            const verified = result.steps.find((candidate) => candidate.id === step.id)?.status === 'completed';
            if (verified) { interactionController.verify(); interactionController.complete('The approved accessible control action completed and its local result was verified.'); }
            else interactionController.cancel('The accessible control action did not complete successfully.');
          } catch (error) {
            interactionController.cancel(error instanceof Error ? error.message : 'Target approach failed.');
            workflowEngine.cancelPending(id);
            return workflowEngine.get(id) ?? result;
          } finally {
            disposeGestureWait?.();
            stopUserInputWatch?.();
            if (activeSpatialWalks.get(id) === controller) activeSpatialWalks.delete(id);
          }
          continue;
        }
        result = await workflowEngine.execute(id, step.id);
      }
      return result;
    } finally { pendingTaskConfirmations.delete(id); }
  });
  ipcMain.on('task:cancel', (event, id: unknown) => { if (isTrustedSender(event)) { if (typeof id === 'string') activeSpatialWalks.get(id)?.abort(); if (!workflowEngine.cancel(id)) workflowEngine.cancelPending(id); } });
  ipcMain.on('spatial:gesture-complete', (event, id: unknown, reached: unknown) => {
    if (!isTrustedSender(event) || typeof id !== 'string' || id.length > 160 || typeof reached !== 'boolean') return;
    const complete = pendingSpatialGestures.get(id);
    if (!complete) return;
    // Consume the action-ID acknowledgement before resolving its waiter. A
    // duplicate renderer event can never release a later stage of the task.
    pendingSpatialGestures.delete(id);
    complete(reached);
  });
  ipcMain.handle('task:get', (event, id: unknown) => { assertTrustedSender(event); return workflowEngine.get(id) ?? null; });
  ipcMain.handle('voice:recognizer-status', (event) => { assertTrustedSender(event); return localRecognizer.status(settings.get()); });
  ipcMain.handle('voice:choose-whisper-executable', async (event) => { assertTrustedSender(event); const options = { title: 'Select whisper.cpp executable', properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'Executable', extensions: ['exe'] }] }; const owner = companion.get(); const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
  ipcMain.handle('voice:choose-whisper-model', async (event) => { assertTrustedSender(event); const options = { title: 'Select local Whisper model', properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'Whisper model', extensions: ['bin', 'gguf'] }] }; const owner = companion.get(); const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options); return result.canceled ? null : result.filePaths[0] ?? null; });
  ipcMain.handle('voice:open-release-page', (event) => { assertTrustedSender(event); return shell.openExternal('https://github.com/ggml-org/whisper.cpp/releases/tag/b5907'); });
  ipcMain.handle('voice:download-model', async (event) => {
    assertTrustedSender(event);
    if (modelDownload) throw new Error('An offline voice model download is already running.');
    const owner = companion.get();
    const options = { type: 'question' as const, title: 'Download offline speech model?', message: 'Download the multilingual Whisper small model for local English and Tamil transcription?', detail: 'Source: Hugging Face, ggerganov/whisper.cpp. Size: 465 MiB. License: MIT (OpenAI Whisper). The model stays on this PC. This does not download or install an executable.', buttons: ['Download 465 MiB', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true };
    const approval = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    if (approval.response !== 0) return { ok: false, cancelled: true };
    const controller = new AbortController(); modelDownload = controller;
    const directory = join(app.getPath('userData'), 'models');
    const destination = join(directory, 'ggml-small.bin');
    const temporary = `${destination}.${Date.now()}.download`;
    const expectedBytes = 487_601_967;
    const expectedHash = '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b';
    try {
      mkdirSync(directory, { recursive: true });
      const response = await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin?download=true', { signal: controller.signal, redirect: 'follow' });
      if (!response.ok || !response.body) throw new Error(`Model download failed (HTTP ${response.status}).`);
      const headerSize = Number(response.headers.get('content-length'));
      if (Number.isFinite(headerSize) && headerSize !== expectedBytes) throw new Error('The model host returned an unexpected file size.');
      const hash = createHash('sha256'); let received = 0; let lastProgressAt = 0; let lastProgressBytes = 0;
      const progress = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length; hash.update(chunk);
        if (received > expectedBytes) { controller.abort(); callback(new Error('Model download exceeded its verified size.')); return; }
        if (event.sender.isDestroyed()) { controller.abort(); callback(new Error('Download window closed.')); return; }
        if (received - lastProgressBytes >= 1_048_576 || Date.now() - lastProgressAt >= 250) {
          lastProgressAt = Date.now(); lastProgressBytes = received;
          event.sender.send('voice:model-download-progress', { received, total: expectedBytes });
        }
        callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), progress, createWriteStream(temporary, { flags: 'wx' }), { signal: controller.signal });
      if (!event.sender.isDestroyed()) event.sender.send('voice:model-download-progress', { received, total: expectedBytes });
      if (received !== expectedBytes || hash.digest('hex') !== expectedHash) throw new Error('Downloaded model failed its size or SHA-256 check.');
      renameSync(temporary, destination);
      updateSettings({ whisperModelPath: destination });
      return { ok: true, path: destination, bytes: received };
    } finally {
      modelDownload = undefined;
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  });
  ipcMain.on('voice:cancel-model-download', (event) => { if (isTrustedSender(event)) modelDownload?.abort(); });
  ipcMain.handle('voice:transcribe', async (event, wavBase64: unknown, language: unknown) => { assertTrustedSender(event); recognitionController?.abort(); recognitionController = new AbortController(); const selectedLanguage = language === 'en' || language === 'ta' ? language : 'auto'; try { return await localRecognizer.transcribe(wavBase64, settings.get(), recognitionController.signal, selectedLanguage); } finally { recognitionController = undefined; } });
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

function localIntentResponse(id: unknown, intent: { kind: string; clarification?: string }): { id: string; reply: string; emotion: 'curious'; intent: 'desktop-task' | 'browser-task' | 'reminder' | 'unsupported' } {
  const safeId = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : 'local-task';
  if (intent.kind === 'browser-operation') return { id: safeId, reply: 'This browser request needs YLWâ€™s local task workflow. No browser action was taken.', emotion: 'curious', intent: 'browser-task' };
  if (intent.kind === 'reminder') return { id: safeId, reply: 'This reminder request needs YLWâ€™s local task workflow. No reminder was changed.', emotion: 'curious', intent: 'reminder' };
  if (intent.kind === 'ambiguous-task') return { id: safeId, reply: intent.clarification ?? 'Please clarify the local task. It was not sent to a cloud provider.', emotion: 'curious', intent: 'unsupported' };
  return { id: safeId, reply: 'This request needs YLWâ€™s local task workflow. No desktop action was taken.', emotion: 'curious', intent: 'desktop-task' };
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

function startupGreeting(date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning! Iâ€™m YLW, ready when you are.';
  if (hour >= 12 && hour < 17) return 'Good afternoon! Iâ€™m YLW, ready when you are.';
  if (hour >= 17 && hour < 22) return 'Good evening! Iâ€™m YLW, ready when you are.';
  return "Hey! I'm YLW. I'm here if you need me.";
}

function safeUrlHost(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.hostname : undefined;
  } catch { return undefined; }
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

async function resolveSpatialControlTarget(input: Record<string, unknown>): Promise<SpatialTarget | undefined> {
  const requestId = () => `spatial-${Date.now()}-${++spatialRequestSequence}`;
  const verification = asRecord(input.verification);
  const expectedWindow = asRecord(verification?.target);
  let handle = typeof input.handle === 'number' && Number.isSafeInteger(input.handle) && input.handle > 0 ? input.handle : undefined;
  if (!handle) {
    const windows = await uiAutomation.request({ id: requestId(), operation: 'windows', maxElements: 200 });
    if (!windows.Ok || !Array.isArray(windows.Data)) return undefined;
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
    if (typeof resolvedHandle !== 'number' || !Number.isSafeInteger(resolvedHandle) || resolvedHandle <= 0) return undefined;
    handle = resolvedHandle;
  }
  const selector = asRecord(input.target);
  if (!selector) return undefined;
  const controls = await uiAutomation.request({ id: requestId(), operation: 'controls', handle, maxElements: 200 });
  if (!controls.Ok || !Array.isArray(controls.Data)) return undefined;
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
  if (!selected) return undefined;
  const rawBounds = asRecord(selected.bounds ?? selected.Bounds);
  if (!rawBounds) return undefined;
  const x = rawBounds.x ?? rawBounds.X; const y = rawBounds.y ?? rawBounds.Y;
  const width = rawBounds.width ?? rawBounds.Width; const height = rawBounds.height ?? rawBounds.Height;
  if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value)) || (width as number) <= 0 || (height as number) <= 0) return undefined;
  const name = String(selected.name ?? selected.Name ?? '').trim();
  const automationId = String(selected.automationId ?? selected.AutomationId ?? '').trim();
  const controlType = String(selected.controlType ?? selected.ControlType ?? '').trim();
  return {
    id: `${handle}:${automationId || controlType}:${name}`,
    label: name || automationId || controlType || 'accessible control',
    bounds: { x: x as number, y: y as number, width: width as number, height: height as number },
    source: 'uia',
    revision: Date.now(),
  };
}

function isReservedDisplayAreaTarget(target: SpatialTarget): boolean {
  const bounds = spatial.toDipBounds(target.bounds, target.source);
  const display = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
  const inside = (area: Electron.Rectangle) => bounds.x >= area.x && bounds.y >= area.y
    && bounds.x + bounds.width <= area.x + area.width
    && bounds.y + bounds.height <= area.y + area.height;
  return inside(display.bounds) && !inside(display.workArea);
}

async function executeEmbodiedTargetAction(
  actionId: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  action: () => Promise<boolean>,
): Promise<boolean> {
  const target = await resolveSpatialControlTarget(input);
  if (!target || signal.aborted) return false;
  const edgeContactUnavailable = isReservedDisplayAreaTarget(target);
  const gestureWait = registerSpatialGestureWait(actionId, signal);
  try {
    const approached = await interactionController.approachStableTarget(
      actionId,
      () => companion.getAvatarScreenPosition(),
      target,
      signal,
      gestureWait.wait,
      () => resolveSpatialControlTarget(input),
      1,
      approachSpacingForAvatarScale(settings.get().avatarScale),
      edgeContactUnavailable,
    );
    if (!approached.ok || !approached.target || signal.aborted) {
      console.warn(`[YLW] Embodied action ${actionId} did not reach/contact target: ${approached.state.message}`);
      interactionController.cancel(approached.state.message);
      return false;
    }
    interactionController.actionRequested();
    const executed = await action();
    if (executed && !signal.aborted) {
      interactionController.verify();
      interactionController.complete(edgeContactUnavailable
        ? 'The approved display-edge control was activated and locally verified; exact hand contact was unavailable because Windows keeps this control above the overlay.'
        : 'The synchronized accessible-control interaction was locally verified.');
      return true;
    }
    console.warn(`[YLW] Embodied action ${actionId} was not verified after contact (executed=${executed}, aborted=${signal.aborted}).`);
    interactionController.cancel(signal.aborted ? 'Interaction cancelled by the user.' : 'The synchronized accessible-control interaction could not be verified.');
    return false;
  } finally {
    gestureWait.dispose();
  }
}

function registerSpatialGestureWait(actionId: string, signal: AbortSignal): { wait: () => Promise<boolean>; dispose: () => void } {
  let completed: boolean | undefined;
  let currentWaiter: ((finished: boolean) => void) | undefined;
  const complete = (reached: boolean) => {
    if (completed !== undefined || signal.aborted) return;
    completed = reached;
    currentWaiter?.(reached);
  };
  pendingSpatialGestures.set(actionId, complete);
  const wait = () => new Promise<boolean>((resolve) => {
    if (completed !== undefined) { resolve(completed); return; }
    if (signal.aborted) { resolve(false); return; }
    let settled = false;
    const finish = (finished: boolean) => {
      if (settled) return;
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
    if (pendingSpatialGestures.get(actionId) === complete) pendingSpatialGestures.delete(actionId);
    currentWaiter?.(false);
  };
  return { wait, dispose };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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
    { label: 'Import custom VRMâ€¦', click: () => void importAvatar() },
    { label: 'Use bundled Observer', click: () => { updateSettings({ avatarKind: 'observer', avatarPath: undefined }); companion.get()?.webContents.send('avatar:changed'); } },
    { label: 'Reset position', click: () => companion.resetPosition() },
    {
      label: 'Start with Windows', type: 'checkbox', checked: current.startWithWindows,
      click: () => updateSettings({ startWithWindows: !settings.get().startWithWindows }),
    },
    { label: 'Application settingsâ€¦', click: () => openSettings() },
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
    { label: 'Import VRMâ€¦', click: () => void importAvatar() },
    { label: 'Reset position', click: () => companion.resetPosition() },
    { label: 'Settingsâ€¦', click: () => openSettings() },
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
