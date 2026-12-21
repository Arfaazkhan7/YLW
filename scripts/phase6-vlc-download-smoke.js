const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-vlc-acceptance-'));
  const destination = path.join(root, 'vlc-3.0.24-win64.exe');
  const expectedSha256 = 'd711e1e1fe52052748c39080c7dce63f6b7e4c315efedf1774a3f1957b782ff3';
  try {
    const engine = new WorkflowEngine(new SecurityEngine(), new LocalSkills(new RestrictedFilesystemPolicy()), () => ({ fileAccessEnabled: true, allowedDirectories: [root] }), () => {});
    const task = engine.planProposal({ steps: [{ toolId: 'file.download', input: {
      url: 'https://get.videolan.org/vlc/last/win64/vlc-3.0.24-win64.exe', path: destination, expectedSha256,
    }, verification: 'The downloaded Windows installer matches VideoLAN published SHA-256.' }] }, 'Download the official VLC 64-bit Windows installer and verify its published checksum.');
    const result = await engine.execute(task.id);
    if (result.status !== 'completed') throw new Error(`${result.message} ${JSON.stringify(result.state.lastObservation?.data ?? {})}`);
    const installer = fs.readFileSync(destination);
    const actualSha256 = createHash('sha256').update(installer).digest('hex');
    assert.equal(installer.subarray(0, 2).toString('ascii'), 'MZ');
    assert.equal(actualSha256, expectedSha256);
    assert.equal(result.state.lastObservation.data.sha256, actualSha256);
    const signature = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$signature = Get-AuthenticodeSignature -LiteralPath '${destination}'; @($signature.Status.ToString(), $signature.SignerCertificate.Subject) -join "|"`], { encoding: 'utf8', windowsHide: true }).trim().split('|');
    assert.equal(signature[0], 'Valid', `Authenticode validation failed: ${signature.join('|')}`);
    assert.match(signature[1], /VideoLAN/i, `Unexpected Authenticode signer: ${signature[1]}`);
    console.log(JSON.stringify({ result: 'passed', version: '3.0.24', architecture: 'Windows x64', verifiedSize: installer.length, sha256: actualSha256, authenticode: 'Valid', signer: signature[1], installerLaunch: 'not attempted' }));
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
