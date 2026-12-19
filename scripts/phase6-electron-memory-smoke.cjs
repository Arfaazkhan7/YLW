const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { PrivateMemoryStore } = require('../dist-electron/memory/private-memory.js');

app.whenReady().then(() => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows protected storage is unavailable on this device.');
  const temporaryRoot = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-dpapi-smoke-')));
  const allowedRoot = path.resolve(os.tmpdir()) + path.sep;
  if (!temporaryRoot.startsWith(allowedRoot)) throw new Error('Unsafe temporary test path.');
  try {
    const file = path.join(temporaryRoot, 'memory.json');
    const cipher = { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (value) => safeStorage.decryptString(value) };
    const store = new PrivateMemoryStore(file, cipher);
    const item = store.add('local encrypted smoke record');
    assert.equal(fs.readFileSync(file, 'utf8').includes(item.text), false);
    assert.equal(new PrivateMemoryStore(file, cipher).list()[0].text, item.text);
    store.delete(item.id);
    assert.equal(new PrivateMemoryStore(file, cipher).list().length, 0);
    console.log('Phase 6 Electron Windows protected-memory round trip: passed');
  } finally { fs.rmSync(temporaryRoot, { recursive: true, force: true }); }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
