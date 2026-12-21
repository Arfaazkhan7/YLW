import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Reminder = { id: string; title: string; dueAt: number; createdAt: number; status: 'pending' | 'delivered' | 'cancelled'; recurrence?: 'daily'; deliveredAt?: number; missed?: boolean };

/** Local, atomic JSON store. The timer is capped so long reminders survive restarts. */
export class ReminderStore {
  private reminders: Reminder[] = [];
  private timer?: NodeJS.Timeout;
  constructor(private readonly file: string, private readonly notify: (reminder: Reminder) => void, private readonly now = () => Date.now()) {
    this.read();
    this.tick();
  }
  list(): Reminder[] { return this.reminders.filter((item) => item.status === 'pending').map((item) => ({ ...item })); }
  create(title: unknown, dueAt: unknown, recurrence?: unknown): Reminder {
    const clean = this.validateTitle(title); const due = this.validateDue(dueAt);
    const item: Reminder = { id: randomUUID(), title: clean, dueAt: due, createdAt: this.now(), status: 'pending', recurrence: this.validateRecurrence(recurrence) };
    this.reminders.push(item); this.write(); this.schedule(); return { ...item };
  }
  edit(id: unknown, title: unknown, dueAt: unknown, recurrence?: unknown): Reminder {
    const item = this.pending(id); if (!item) throw new Error('Reminder not found.');
    item.title = this.validateTitle(title); item.dueAt = this.validateDue(dueAt);
    if (recurrence !== undefined) item.recurrence = this.validateRecurrence(recurrence);
    this.write(); this.schedule(); return { ...item };
  }
  cancel(id: unknown): boolean {
    const item = this.pending(id); if (!item) return false;
    item.status = 'cancelled'; this.write(); this.schedule(); return true;
  }
  dispose(): void { if (this.timer) clearTimeout(this.timer); this.timer = undefined; }
  private pending(id: unknown): Reminder | undefined { return typeof id === 'string' ? this.reminders.find((item) => item.id === id && item.status === 'pending') : undefined; }
  private validateTitle(value: unknown): string { if (typeof value !== 'string' || !value.trim() || value.length > 240) throw new Error('Reminder title must be 1 to 240 characters.'); return value.trim(); }
  private validateRecurrence(value: unknown): 'daily' | undefined { if (value === undefined || value === null || value === '') return undefined; if (value === 'daily') return value; throw new Error('Only daily reminder recurrence is supported.'); }
  private validateDue(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= this.now() || value > this.now() + 366 * 24 * 60 * 60 * 1000) throw new Error('Reminder time must be in the future and within one year.'); return value; }
  private read(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(parsed)) return;
      this.reminders = parsed.filter((item): item is Reminder => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.dueAt === 'number' && ['pending', 'delivered', 'cancelled'].includes(item.status)).slice(-500);
    } catch { this.reminders = []; }
  }
  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.reminders), 'utf8');
    renameSync(temp, this.file);
  }
  private tick(): void {
    if (this.timer) clearTimeout(this.timer);
    const now = this.now();
    const deliveries: Reminder[] = [];
    for (const item of this.reminders) {
      if (item.status !== 'pending' || item.dueAt > now) continue;
      const delivery = { ...item, deliveredAt: now, missed: now - item.dueAt > 60_000 };
      if (item.recurrence === 'daily') {
        do { const next = new Date(item.dueAt); next.setDate(next.getDate() + 1); item.dueAt = next.getTime(); } while (item.dueAt <= now);
        item.deliveredAt = now;
      } else { item.status = 'delivered'; item.deliveredAt = now; item.missed = delivery.missed; }
      deliveries.push(delivery);
    }
    this.write();
    for (const reminder of deliveries) { try { this.notify(reminder); } catch { /* Delivery state remains durable. */ } }
    this.schedule();
  }
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    const next = this.reminders.filter((item) => item.status === 'pending').reduce((earliest, item) => Math.min(earliest, item.dueAt), Infinity);
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.tick(), Math.max(1, Math.min(next - this.now(), 60_000)));
  }
}
