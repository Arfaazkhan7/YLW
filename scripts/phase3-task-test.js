const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SafeToolRegistry } = require('../dist-electron/local/tool-registry.js');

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
    const blocked = await skills.execute('file.read-selected', { path: path.join(root, '..', 'outside.txt') }, settings, controller.signal);
    assert.equal(blocked.verified, false);
    assert.equal(new SafeToolRegistry().validate('shell.exec', {}).tool, undefined);
    console.log('Phase 3 local file demonstration: passed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
