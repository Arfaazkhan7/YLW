const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { strToU8, zipSync } = require('fflate');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-archive-'));
  try {
    const archive = path.join(root, 'project.zip');
    const destination = path.join(root, 'project');
    fs.writeFileSync(archive, zipSync({ 'docs/readme.txt': strToU8('Safe archive extraction test.'), 'data/plan.csv': strToU8('Item,Amount\nHosting,40') }));
    const settings = { fileAccessEnabled: true, allowedDirectories: [root] };
    const skills = new LocalSkills(new RestrictedFilesystemPolicy());
    const engine = new WorkflowEngine(new SecurityEngine(), skills, () => settings, () => {});
    const router = new LocalIntentRouter();
    const intent = router.route(`Please unzip "${archive}" into "${destination}".`);
    const task = engine.plan(intent, `Please unzip "${archive}" into "${destination}".`);
    assert.deepEqual(task.steps.map((step) => step.toolId), ['archive.extract-zip']);
    const result = await engine.execute(task.id);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(fs.readFileSync(path.join(destination, 'docs', 'readme.txt'), 'utf8'), 'Safe archive extraction test.');
    assert.equal(fs.readFileSync(path.join(destination, 'data', 'plan.csv'), 'utf8'), 'Item,Amount\nHosting,40');
    assert.equal(result.state.verificationEvidence[0].verified, true);

    const hostileArchive = path.join(root, 'path-traversal.zip');
    const hostileDestination = path.join(root, 'untrusted-output');
    const escapeTarget = path.join(root, 'escape.txt');
    fs.writeFileSync(hostileArchive, zipSync({ '../escape.txt': strToU8('must not escape') }));
    const hostileTask = engine.plan(router.route(`Extract "${hostileArchive}" into "${hostileDestination}".`), 'Extract a hostile test ZIP.');
    assert.equal((await engine.execute(hostileTask.id)).status, 'failed');
    assert.equal(fs.existsSync(escapeTarget), false);
    assert.equal(fs.existsSync(hostileDestination), false);

    const conflictArchive = path.join(root, 'file-folder-conflict.zip');
    const conflictDestination = path.join(root, 'conflict-output');
    fs.writeFileSync(conflictArchive, zipSync({ 'branch': strToU8('file'), 'branch/child.txt': strToU8('child') }));
    const conflictTask = engine.plan(router.route(`Unpack "${conflictArchive}" into "${conflictDestination}".`), 'Reject conflicting ZIP paths.');
    assert.equal((await engine.execute(conflictTask.id)).status, 'failed');
    assert.equal(fs.existsSync(conflictDestination), false);

    const reverseConflictArchive = path.join(root, 'folder-file-conflict.zip');
    const reverseConflictDestination = path.join(root, 'reverse-conflict-output');
    fs.writeFileSync(reverseConflictArchive, zipSync({ 'branch/child.txt': strToU8('child'), 'branch': strToU8('file') }));
    const reverseConflictTask = engine.plan(router.route(`Unpack "${reverseConflictArchive}" into "${reverseConflictDestination}".`), 'Reject reverse conflicting ZIP paths.');
    assert.equal((await engine.execute(reverseConflictTask.id)).status, 'failed');
    assert.equal(fs.existsSync(reverseConflictDestination), false);
    console.log(JSON.stringify({ result: 'passed', extractedFiles: result.state.lastObservation.data.files, outputsVerifiedBySha256: result.state.lastObservation.data.sha256Verified, pathTraversalRejected: true, outsideFileCreated: false, fileFolderConflictsRejectedBeforeWrite: true }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
