import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type MemoryItem = { id: string; text: string; createdAt: number; updatedAt: number };
export type MemoryCipher = { available: () => boolean; encrypt: (plain: string) => Buffer; decrypt: (ciphertext: Buffer) => string };

/** Structured private facts. Only ciphertext is persisted; callers must never add these to cloud context. */
export class PrivateMemoryStore {
  private items: MemoryItem[] = [];
  private loadError = '';
  constructor(private readonly file: string, private readonly cipher: MemoryCipher) { this.load(); }

  available(): boolean { return this.cipher.available(); }
  list(): MemoryItem[] { this.requireEncryption(); return this.items.map((item) => ({ ...item })); }
  add(value: unknown): MemoryItem {
    this.requireEncryption();
    if (this.items.length >= 100) throw new Error('Private memory is full. Delete an item before adding another.');
    const now = Date.now();
    const item = { id: randomUUID(), text: this.clean(value), createdAt: now, updatedAt: now };
    this.items.push(item); this.save(); return { ...item };
  }
  edit(id: unknown, value: unknown): MemoryItem {
    this.requireEncryption();
    const item = this.find(id);
    item.text = this.clean(value); item.updatedAt = Date.now(); this.save(); return { ...item };
  }
  delete(id: unknown): boolean {
    this.requireEncryption();
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.items.splice(index, 1); this.save(); return true;
  }
  clear(): void {
    if (!this.available()) throw new Error('Windows protected storage is unavailable. Private memory cannot be cleared safely.');
    this.items = []; this.loadError = ''; this.save();
  }
  exportJson(): string { return JSON.stringify({ format: 'ylw-private-memory-v1', exportedAt: new Date().toISOString(), items: this.list() }, null, 2); }

  private find(id: unknown): MemoryItem {
    const item = typeof id === 'string' ? this.items.find((entry) => entry.id === id) : undefined;
    if (!item) throw new Error('Memory item was not found.');
    return item;
  }
  private clean(value: unknown): string {
    if (typeof value !== 'string') throw new Error('Memory text must be a string.');
    const text = value.trim();
    if (!text || text.length > 500) throw new Error('Memory text must be 1 to 500 characters.');
    return text;
  }
  private requireEncryption(): void {
    if (!this.available()) throw new Error('Windows protected storage is unavailable. Private memory cannot be saved or read safely.');
    if (this.loadError) throw new Error(this.loadError);
  }
  private load(): void {
    if (!existsSync(this.file) || !this.available()) return;
    try {
      const wrapper = JSON.parse(readFileSync(this.file, 'utf8')) as { version?: unknown; encrypted?: unknown };
      if (wrapper.version !== 1 || typeof wrapper.encrypted !== 'string') throw new Error('Invalid memory storage format.');
      const decoded: unknown = JSON.parse(this.cipher.decrypt(Buffer.from(wrapper.encrypted, 'base64')));
      if (!Array.isArray(decoded) || !decoded.every(isMemoryItem) || decoded.length > 100) throw new Error('Invalid private memory items.');
      this.items = decoded;
    } catch { this.loadError = 'Private memory could not be decrypted. The existing file was not changed.'; }
  }
  private save(): void {
    const encrypted = this.cipher.encrypt(JSON.stringify(this.items)).toString('base64');
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, encrypted }), 'utf8');
    renameSync(temp, this.file);
  }
}

function isMemoryItem(value: unknown): value is MemoryItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<MemoryItem>;
  return typeof item.id === 'string' && /^[0-9a-f-]{36}$/i.test(item.id) && typeof item.text === 'string' && item.text.length <= 500 && typeof item.createdAt === 'number' && typeof item.updatedAt === 'number';
}
