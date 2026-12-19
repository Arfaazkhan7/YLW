const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');

app.whenReady().then(async () => {
  const temporaryRoot = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-files-smoke-')));
  const allowedRoot = path.resolve(os.tmpdir()) + path.sep;
  if (!temporaryRoot.startsWith(allowedRoot)) throw new Error('Unsafe temporary test path.');
  const skill = new LocalSkills(new RestrictedFilesystemPolicy());
  const settings = { allowedDirectories: [temporaryRoot] };
  const signal = new AbortController().signal;
  const run = (id, input) => skill.execute(id, input, settings, signal);
  try {
    const folder = path.join(temporaryRoot, 'test-folder');
    const source = path.join(folder, 'source.txt');
    const copied = path.join(folder, 'copied.txt');
    const moved = path.join(folder, 'moved.txt');
    const renamed = path.join(folder, 'renamed.txt');
    assert.equal((await run('file.create-folder', { path: folder })).verified, true);
    assert.equal((await run('file.create-empty', { path: source })).verified, true);
    assert.equal((await run('file.copy', { source, destination: copied })).verified, true);
    assert.equal((await run('file.move', { source: copied, destination: moved })).verified, true);
    assert.equal((await run('file.rename', { source: moved, destination: renamed })).verified, true);
    assert.equal(fs.existsSync(copied), false);
    assert.equal(fs.existsSync(moved), false);
    assert.equal((await run('file.delete', { path: renamed })).verified, true);
    assert.equal(fs.existsSync(renamed), false);
    assert.equal((await run('file.delete', { path: folder })).verified, true);
    assert.equal(fs.existsSync(folder), false);
    console.log('Phase 6 Electron temporary file and recycle-bin skills: passed');
  } finally { fs.rmSync(temporaryRoot, { recursive: true, force: true }); }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
