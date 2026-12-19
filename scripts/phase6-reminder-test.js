const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ReminderStore } = require('../dist-electron/tasks/reminder-store.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-reminders-'));
  const file = path.join(root, 'reminders.json');
  const delivered = [];
  let store;
  try {
    const router = new LocalIntentRouter();
    const intent = router.route('YLW, remind me to study after 30 seconds');
    assert.equal(intent.kind, 'reminder');
    assert.equal(intent.entities.reminderTitle, 'study');
    store = new ReminderStore(file, (item) => delivered.push(item));
    const skills = new LocalSkills(new RestrictedFilesystemPolicy(), undefined, store);
    const skillResult = await skills.execute('reminder.create', { title: 'via task skill', dueAt: Date.now() + 80_000 }, {}, new AbortController().signal);
    assert.equal(skillResult.verified, true);
    assert.equal(store.list().some((item) => item.title === 'via task skill'), true);
    const cancelled = store.create('cancel this', Date.now() + 500);
    assert.equal(store.cancel(cancelled.id), true);
    const edited = store.create('initial', Date.now() + 60_000);
    store.edit(edited.id, 'updated', Date.now() + 120_000);
    assert.equal(store.list().find((item) => item.id === edited.id).title, 'updated');
    const trigger = store.create('fire once', Date.now() + 350);
    store.dispose();
    store = new ReminderStore(file, (item) => delivered.push(item));
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.deepEqual(delivered.map((item) => item.id), [trigger.id]);
    assert.equal(store.list().some((item) => item.id === trigger.id), false);
    store.dispose();
    store = new ReminderStore(file, (item) => delivered.push(item));
    assert.equal(delivered.length, 1);
    const engine = new WorkflowEngine(new SecurityEngine(), { execute: async () => ({ verified: true, message: 'scheduled' }) }, () => ({ applicationControlEnabled: true }), () => {});
    const planned = engine.plan(intent);
    assert.equal(planned.steps[0].toolId, 'reminder.create');
    assert.equal(typeof planned.steps[0].input.dueAt, 'number');
    console.log('Phase 6 local reminder scheduling: passed');
  } finally { store?.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
