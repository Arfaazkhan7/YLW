const assert = require('node:assert/strict');
const { LocalRecognizer } = require('../dist-electron/voice/local-recognizer.js');
const recognizer = new LocalRecognizer();
const unavailable = recognizer.status({ whisperExecutablePath: 'C:\\missing\\whisper.exe', whisperModelPath: 'C:\\missing\\model.bin' });
assert.equal(unavailable.available, false);
assert.match(unavailable.message, /Choose a local whisper/i);
console.log('Phase 5B local recognizer availability/security test: passed');
