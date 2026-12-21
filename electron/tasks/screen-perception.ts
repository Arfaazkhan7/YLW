import { app, desktopCapturer, screen } from 'electron';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorker, OEM } from 'tesseract.js';
import type { Worker } from 'tesseract.js';

export type ScreenTextSnapshot = {
  displayId: string;
  bounds: { x: number; y: number; width: number; height: number };
  capturedAt: number;
  text: string;
  confidence: number;
};

/** One-shot, local OCR of the primary display. Pixels and recognized text stay on this PC. */
export class ScreenPerceptionService {
  private workerPromise?: Promise<Worker>;

  async inspect(signal: AbortSignal): Promise<ScreenTextSnapshot> {
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const width = Math.min(4096, Math.max(1, Math.round(display.size.width * scale)));
    const height = Math.min(4096, Math.max(1, Math.round(display.size.height * scale)));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false });
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('Windows did not provide a primary-screen image.');
    const worker = await (this.workerPromise ??= this.createWorker());
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const result = await worker.recognize(source.thumbnail.toPNG());
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const text = result.data.text.trim().slice(0, 16_000);
    return { displayId: String(display.id), bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height }, capturedAt: Date.now(), text, confidence: result.data.confidence };
  }

  async dispose(): Promise<void> {
    const worker = await this.workerPromise?.catch(() => undefined);
    this.workerPromise = undefined;
    await worker?.terminate();
  }

  private async createWorker(): Promise<Worker> {
    const cachePath = join(app.getPath('userData'), 'ocr-cache');
    await mkdir(cachePath, { recursive: true });
    return createWorker('eng', OEM.LSTM_ONLY, { cachePath, gzip: true });
  }
}
