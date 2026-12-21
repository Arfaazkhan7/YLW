const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const entry = process.argv[2];
if (!entry) throw new Error('Pass an Electron smoke script path.');
const entryPath = path.resolve(entry);
const prefix = process.argv[3] ?? 'ylw-electron-smoke-';
if (!/^ylw-[a-z0-9-]+-$/.test(prefix)) throw new Error('The disposable smoke directory prefix is invalid.');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const electron = require('electron');
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [entryPath, userData], { windowsHide: true, stdio: 'inherit', env: environment });
let cleaned = false;
function finish(code) {
  if (cleaned) return;
  cleaned = true;
  try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); }
  catch (error) { console.error(`Disposable Electron test data cleanup failed: ${error instanceof Error ? error.message : String(error)}`); code ||= 1; }
  process.exitCode = code;
}
child.once('error', (error) => { console.error(error); finish(1); });
child.once('exit', (code, signal) => finish(signal ? 1 : code ?? 1));
