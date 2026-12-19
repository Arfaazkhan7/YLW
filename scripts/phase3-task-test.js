const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SafeToolRegistry } = require('../dist-electron/local/tool-registry.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { discoverBrowserProfiles, isSafeProfileId } = require('../dist-electron/tasks/browser-profiles.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-phase3-'));
  const settings = { allowedDirectories: [root] };
  try {
    fs.writeFileSync(path.join(root, 'alpha.txt'), 'local only');
    const skills = new LocalSkills(new RestrictedFilesystemPolicy());
    const controller = new AbortController();
    const search = await skills.execute('file.search', { root, query: 'alpha' }, settings, controller.signal);
    assert.equal(search.verified, true); assert.equal(search.data.results.length, 1);
    const read = await skills.execute('file.read-selected', { path: path.join(root, 'alpha.txt') }, settings, controller.signal);
    assert.equal(read.data.content, 'local only');
    const copy = await skills.execute('file.copy', { source: path.join(root, 'alpha.txt'), destination: path.join(root, 'copy.txt') }, settings, controller.signal);
    assert.equal(copy.verified, true); assert.equal(fs.readFileSync(path.join(root, 'copy.txt'), 'utf8'), 'local only');
    const created = await skills.execute('file.create-empty', { path: path.join(root, 'new.txt') }, settings, controller.signal);
    assert.equal(created.verified, true); assert.equal(fs.statSync(path.join(root, 'new.txt')).size, 0);
    await assert.rejects(() => skills.execute('file.create-empty', { path: path.join(root, 'new.txt') }, settings, controller.signal));
    const policy = new RestrictedFilesystemPolicy();
    assert.equal(policy.evaluate(root, [root], 'delete').allowed, false);
    assert.equal(policy.evaluate(path.join(root, 'new.txt'), [root], 'delete').allowed, true);
    assert.equal(policy.evaluate(path.join(root, '..', 'outside.txt'), [root], 'delete').allowed, false);
    const fileIntent = new LocalIntentRouter().route('create file "D:\\Work\\notes.txt"');
    assert.equal(fileIntent.kind, 'file-operation');
    assert.equal(fileIntent.entities.fileName, 'D:\\Work\\notes.txt');
    const windowPlan = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'ok' }) }, () => ({ applicationControlEnabled: true }), () => {}).plan(new LocalIntentRouter().route('maximize active window'));
    assert.equal(windowPlan.steps[0].toolId, 'automation.window-state');
    const windowRouter = new LocalIntentRouter();
    assert.equal(windowRouter.route('list open windows').entities.action, 'list-windows');
    assert.equal(windowRouter.route('what windows are open').cloudAllowed, false);
    assert.equal(windowRouter.route('switch to notepad').entities.application, 'notepad');
    const windowWorkflow = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ applicationControlEnabled: true }), () => {});
    assert.equal(windowWorkflow.plan(windowRouter.route('list open windows')).steps[0].toolId, 'application.list-windows');
    assert.equal(windowWorkflow.plan(windowRouter.route('switch to notepad')).steps[0].toolId, 'application.switch');
    const closePlan = windowWorkflow.plan(windowRouter.route('close notepad'));
    assert.equal(closePlan.steps[0].toolId, 'application.close');
    assert.equal((await windowWorkflow.execute(closePlan.id)).status, 'awaiting-confirmation');
    assert.equal((await windowWorkflow.execute(closePlan.id, closePlan.steps[0].id)).status, 'completed');
    const doubleClose = windowWorkflow.plan(windowRouter.route('close notepad then close calculator'));
    assert.equal((await windowWorkflow.execute(doubleClose.id)).status, 'awaiting-confirmation');
    const afterFirstApproval = await windowWorkflow.execute(doubleClose.id, doubleClose.steps[0].id);
    assert.equal(afterFirstApproval.status, 'awaiting-confirmation');
    assert.equal(afterFirstApproval.steps[1].status, 'awaiting-confirmation');
    assert.equal((await windowWorkflow.execute(doubleClose.id, doubleClose.steps[1].id)).status, 'completed');
    const blocked = await skills.execute('file.read-selected', { path: path.join(root, '..', 'outside.txt') }, settings, controller.signal);
    assert.equal(blocked.verified, false);
    assert.equal(new SafeToolRegistry().validate('shell.exec', {}).tool, undefined);
    const registry = new SafeToolRegistry();
    assert.equal(registry.validate('browser.open-public', { url: 'https://example.com', browser: 'chrome', profileId: '../Default' }).tool, undefined);
    assert.equal(registry.validate('browser.open-public', { url: 'file:///private', browser: 'chrome' }).tool, undefined);
    assert.equal(isSafeProfileId('Profile 3'), true);
    assert.equal(isSafeProfileId('../Profile 3'), false);
    const browserIntent = new LocalIntentRouter().route('Open youtube.com in Chrome profile 3');
    assert.equal(browserIntent.kind, 'browser-operation');
    assert.equal(browserIntent.entities.browser, 'chrome');
    assert.equal(browserIntent.entities.profileId, 'Profile 3');
    const tabRouter = new LocalIntentRouter();
    assert.equal(tabRouter.route('list Chrome tabs').entities.action, 'list-tabs');
    assert.equal(tabRouter.route('open new Chrome tab').entities.action, 'new-tab');
    assert.equal(tabRouter.route('navigate Chrome to example.com').entities.action, 'navigate');
    assert.equal(tabRouter.route('switch to Chrome tab YLW').entities.tabTitlePrefix, 'YLW');
    const closeTabIntent = tabRouter.route('close Chrome tab New Tab');
    assert.equal(closeTabIntent.entities.tabTitlePrefix, 'New Tab');
    assert.equal(closeTabIntent.cloudAllowed, false);
    const tabRegistry = new SafeToolRegistry();
    assert.ok(tabRegistry.validate('browser.close-tab', { browser: 'chrome', titlePrefix: 'New Tab' }).tool);
    assert.equal(tabRegistry.validate('browser.close-tab', { browser: 'chrome' }).tool, undefined);
    const tabEngine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'verified' }) }, () => ({ browserAutomationEnabled: true }), () => {});
    const closeTabPlan = tabEngine.plan(closeTabIntent);
    assert.equal(closeTabPlan.steps[0].toolId, 'browser.close-tab');
    assert.equal((await tabEngine.execute(closeTabPlan.id)).status, 'awaiting-confirmation');
    const mediaRouter = new LocalIntentRouter();
    const mediaIntent = mediaRouter.route("what's playing");
    assert.equal(mediaIntent.cloudAllowed, false);
    const mediaEngine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'observed' }) }, () => ({ mediaAwarenessEnabled: false }), () => {});
    const deniedMedia = mediaEngine.plan(mediaIntent);
    assert.equal(deniedMedia.steps[0].toolId, 'media.current');
    assert.equal((await mediaEngine.execute(deniedMedia.id)).status, 'failed');
    assert.equal(mediaRouter.route('pause media').entities.action, 'media-pause');
    assert.equal(mediaRouter.route('resume media').entities.action, 'media-play');
    assert.equal(new SafeToolRegistry().validate('media.pause', {}).tool?.permission, 'media-awareness');
    const youtubeRouter = new LocalIntentRouter();
    const latestYoutube = youtubeRouter.route('play the latest video from OpenAI on YouTube in Chrome');
    assert.equal(latestYoutube.cloudAllowed, false);
    assert.equal(latestYoutube.entities.channelName, 'OpenAI');
    assert.equal(tabEngine.plan(latestYoutube).steps[0].toolId, 'browser.youtube-latest');
    const videoYoutube = youtubeRouter.route('play GPT-Live 1.2 on YouTube');
    assert.equal(videoYoutube.entities.videoTitle, 'GPT-Live 1.2');
    assert.equal(tabEngine.plan(videoYoutube).steps[0].toolId, 'browser.youtube-play-video');
    assert.equal(youtubeRouter.route('search YouTube for OpenAI').entities.searchQuery, 'OpenAI');
    assert.equal(new SafeToolRegistry().validate('browser.youtube-search', { browser: 'chrome', query: 'C:\\private\\file.txt' }).tool, undefined);
    const browserRoot = path.join(root, 'Google', 'Chrome', 'User Data');
    fs.mkdirSync(path.join(browserRoot, 'Default'), { recursive: true });
    fs.mkdirSync(path.join(browserRoot, 'Profile 2'), { recursive: true });
    fs.mkdirSync(path.join(browserRoot, 'Not a profile'), { recursive: true });
    assert.deepEqual(await discoverBrowserProfiles(root), [
      { browser: 'chrome', profileId: 'Default' },
      { browser: 'chrome', profileId: 'Profile 2' },
    ]);
    let calls = 0;
    const workflow = new WorkflowEngine(new SecurityEngine(), {
      execute: async () => { calls += 1; return { verified: true, message: 'Observed.' }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const planned = workflow.plan(new LocalIntentRouter().route('inspect active window'));
    assert.equal((await workflow.execute(planned.id)).status, 'completed');
    await assert.rejects(() => workflow.execute(planned.id), /cannot be executed again/);
    assert.equal(calls, 1);
    const multiCalls = [];
    const multi = new WorkflowEngine(new SecurityEngine(), {
      execute: async (tool, input) => { multiCalls.push({ tool, application: input.application }); return { verified: true, message: `${input.application} launched.` }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const multiPlan = multi.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    assert.equal(multiPlan.steps.length, 2);
    assert.deepEqual(multiPlan.steps[1].dependsOn, [multiPlan.steps[0].id]);
    assert.equal((await multi.execute(multiPlan.id)).status, 'completed');
    assert.deepEqual(multiCalls.map((item) => item.application), ['calculator', 'notepad']);
    const partial = new WorkflowEngine(new SecurityEngine(), {
      execute: async (_tool, input) => input.application === 'notepad' ? { verified: false, message: 'Notepad unavailable.' } : { verified: true, message: 'Calculator launched.' },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const partialPlan = partial.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    assert.equal((await partial.execute(partialPlan.id)).status, 'partial');
    let blockedFollowupCalls = 0;
    const unverified = new WorkflowEngine(new SecurityEngine(), {
      execute: async () => { blockedFollowupCalls += 1; return { verified: false, partial: true, message: 'Request sent; outcome unknown.' }; },
    }, () => ({ applicationControlEnabled: true }), () => {});
    const unverifiedPlan = unverified.plan(new LocalIntentRouter().route('open calculator then open notepad'));
    assert.equal((await unverified.execute(unverifiedPlan.id)).status, 'partial');
    assert.equal(blockedFollowupCalls, 1);
    const cancelling = new WorkflowEngine(new SecurityEngine(), {
      execute: (_id, _input, _settings, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
    }, () => ({ applicationControlEnabled: true }), () => {});
    const pending = cancelling.plan(new LocalIntentRouter().route('inspect active window'));
    const running = cancelling.execute(pending.id);
    assert.equal(cancelling.cancel(pending.id), true);
    assert.equal((await running).status, 'cancelled');
    console.log('Phase 3 local task regression: passed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
