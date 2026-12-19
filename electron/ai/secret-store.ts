import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Stores optional provider secrets encrypted with the operating system store. */
export class AiSecretStore {
  private readonly filePath = join(app.getPath('userData'), 'ylw-ai-secrets.json');

  isEncryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  hasGeminiKey(): boolean {
    return Boolean(this.getGeminiKey());
  }

  getGeminiKey(): string | undefined {
    if (!this.isEncryptionAvailable() || !existsSync(this.filePath)) return undefined;
    try {
      const stored = JSON.parse(readFileSync(this.filePath, 'utf8')) as { geminiApiKey?: unknown };
      if (typeof stored.geminiApiKey !== 'string' || !stored.geminiApiKey) return undefined;
      return safeStorage.decryptString(Buffer.from(stored.geminiApiKey, 'base64')) || undefined;
    } catch {
      return undefined;
    }
  }

  setGeminiKey(value: unknown): { ok: boolean; message: string } {
    const key = typeof value === 'string' ? value.trim() : '';
    if (key.length > 512) return { ok: false, message: 'The Gemini key is too long.' };
    if (!this.isEncryptionAvailable()) {
      return { ok: false, message: 'Windows secure storage is unavailable, so the Gemini key was not saved.' };
    }
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const contents = key
        ? { geminiApiKey: safeStorage.encryptString(key).toString('base64') }
        : {};
      const temporary = `${this.filePath}.tmp`;
      writeFileSync(temporary, JSON.stringify(contents), 'utf8');
      renameSync(temporary, this.filePath);
      return { ok: true, message: key ? 'Gemini key saved in Windows secure storage.' : 'Saved Gemini key removed.' };
    } catch {
      return { ok: false, message: 'YLW could not save the Gemini key securely.' };
    }
  }
}
