const assert = require('node:assert/strict');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PrivateMemoryStore } = require('../dist-electron/memory/private-memory.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-memory-'));
const file = path.join(root, 'private.json');
const key = randomBytes(32);
const cipher = {
  available: () => true,
  encrypt(plain) {
    const iv = randomBytes(12);
    const crypto = createCipheriv('aes-256-gcm', key, iv);
    const payload = Buffer.concat([crypto.update(plain, 'utf8'), crypto.final()]);
    return Buffer.concat([iv, crypto.getAuthTag(), payload]);
  },
  decrypt(value) {
    const crypto = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
    crypto.setAuthTag(value.subarray(12, 28));
    return Buffer.concat([crypto.update(value.subarray(28)), crypto.final()]).toString('utf8');
  },
};
try {
  const store = new PrivateMemoryStore(file, cipher);
  const item = store.add('I prefer working at night');
  assert.equal(store.list()[0].text, item.text);
  assert.equal(fs.readFileSync(file, 'utf8').includes('working at night'), false);
  const restored = new PrivateMemoryStore(file, cipher);
  assert.equal(restored.list()[0].text, item.text);
  restored.edit(item.id, 'I prefer mornings');
  assert.match(restored.exportJson(), /prefer mornings/);
  assert.equal(restored.delete(item.id), true);
  assert.equal(restored.list().length, 0);
  restored.add('temporary');
  restored.clear();
  assert.equal(new PrivateMemoryStore(file, cipher).list().length, 0);
  assert.throws(() => new PrivateMemoryStore(file, { ...cipher, available: () => false }).add('blocked'), /protected storage/);
  const router = new LocalIntentRouter();
  for (const phrase of ['remember that I prefer working at night', 'please remember that I prefer working at night', 'what do you remember', `forget memory ${item.id}`]) {
    assert.equal(router.route(phrase).cloudAllowed, false, phrase);
  }
  fs.writeFileSync(file, '{"version":1,"encrypted":"broken"}', 'utf8');
  const corrupted = new PrivateMemoryStore(file, cipher);
  assert.throws(() => corrupted.list(), /could not be decrypted/);
  assert.match(fs.readFileSync(file, 'utf8'), /broken/);
  corrupted.clear();
  assert.equal(corrupted.list().length, 0);
  console.log('Phase 6 structured private memory: passed');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
