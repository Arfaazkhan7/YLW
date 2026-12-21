const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const executable = process.env.YLW_VOICE_EXECUTABLE;
const model = process.env.YLW_VOICE_MODEL;
assert.ok(executable && model, 'Set YLW_VOICE_EXECUTABLE and YLW_VOICE_MODEL.');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-voice-load-'));
try {
  const wav = Buffer.alloc(44 + 16_000);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const input = path.join(directory, 'silence.wav'); fs.writeFileSync(input, wav);
  const result = spawnSync(executable, ['-m', model, '-f', input, '-t', '2', '-l', 'en', '-nt'], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  console.log('Whisper multilingual model load with disposable silent WAV: passed');
} finally { fs.rmSync(directory, { recursive: true, force: true }); }
