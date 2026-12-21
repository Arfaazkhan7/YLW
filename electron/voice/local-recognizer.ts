import { app } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AppSettings } from '../settings';

export type RecognizerStatus = { available: boolean; executableConfigured: boolean; modelConfigured: boolean; message: string };

/** Runs an explicitly selected local whisper.cpp executable. No network path exists here. */
export class LocalRecognizer {
  status(settings: AppSettings): RecognizerStatus {
    const executableConfigured = Boolean(settings.whisperExecutablePath && existsSync(settings.whisperExecutablePath));
    const modelConfigured = Boolean(settings.whisperModelPath && existsSync(settings.whisperModelPath));
    return { available: executableConfigured && modelConfigured, executableConfigured, modelConfigured, message: executableConfigured && modelConfigured ? 'Local whisper.cpp is ready.' : 'Choose a local whisper.cpp executable and model to enable push-to-talk.' };
  }
  async transcribe(wavBase64: unknown, settings: AppSettings, signal: AbortSignal, language: 'auto' | 'en' | 'ta' = 'auto'): Promise<{ text: string; language: string }> {
    const status = this.status(settings);
    if (!status.available || !settings.whisperExecutablePath || !settings.whisperModelPath) throw new Error(status.message);
    if (typeof wavBase64 !== 'string' || wavBase64.length < 100 || wavBase64.length > 32 * 1024 * 1024) throw new Error('Recording data is invalid or exceeds the local 24 MB limit.');
    const directory = mkdtempSync(join(tmpdir(), 'ylw-whisper-')); const wav = join(directory, 'speech.wav'); const output = join(directory, 'speech');
    try {
      writeFileSync(wav, Buffer.from(wavBase64, 'base64'));
      await run(settings.whisperExecutablePath, ['-m', settings.whisperModelPath, '-f', wav, '-otxt', '-of', output, '-l', language], signal);
      const transcript = readFileSync(`${output}.txt`, 'utf8').replace(/[\r\n]+/g, ' ').trim();
      if (!transcript) throw new Error('The local recognizer returned no speech.');
      return { text: transcript.slice(0, 4_000), language };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}
function run(file: string, args: string[], signal: AbortSignal): Promise<void> { return new Promise((resolve, reject) => { const process = execFile(file, args, { windowsHide: true, timeout: 120_000 }, (error) => error ? reject(error) : resolve()); signal.addEventListener('abort', () => { process.kill(); reject(new Error('Recognition cancelled.')); }, { once: true }); }); }
