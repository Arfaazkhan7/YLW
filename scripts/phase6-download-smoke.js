const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-download-'));
  const destination = path.join(root, 'example.html');
  try {
    const skills = new LocalSkills(new RestrictedFilesystemPolicy());
    const result = await skills.execute('file.download', { url: 'https://example.com/', path: destination }, { fileAccessEnabled: true, allowedDirectories: [root] }, new AbortController().signal);
    assert.equal(result.verified, true, result.message);
    assert.equal(fs.statSync(destination).isFile(), true);
    assert.equal(result.data.size, fs.statSync(destination).size);
    assert.equal(result.data.sha256, createHash('sha256').update(fs.readFileSync(destination)).digest('hex'));
    const refused = await skills.execute('file.download', { url: 'https://example.com/', path: destination }, { fileAccessEnabled: true, allowedDirectories: [root] }, new AbortController().signal);
    assert.equal(refused.verified, false);
    assert.match(refused.message, /already exists/);
    console.log('Live HTTPS download and file/hash verification: passed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
