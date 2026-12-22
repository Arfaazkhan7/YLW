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
export type ReasoningScreenSnapshot = ScreenTextSnapshot & { imageBase64: string };
export type ScreenTextRegion = { text: string; confidence: number; physicalBounds: { x: number; y: number; width: number; height: number }; bounds: { x: number; y: number; width: number; height: number } };

/** One-shot, local OCR of the primary display. Pixels and recognized text stay on this PC. */
export class ScreenPerceptionService {
  private workerPromise?: Promise<Worker>;

  async inspect(signal: AbortSignal): Promise<ScreenTextSnapshot> {
    const { snapshot } = await this.capture(signal);
    return snapshot;
  }

  async inspectForReasoning(signal: AbortSignal, recognizeText = true): Promise<ReasoningScreenSnapshot> {
    const { snapshot, imageBase64 } = await this.capture(signal, recognizeText);
    return { ...snapshot, imageBase64 };
  }

  async locateTextRegions(signal: AbortSignal, requestedText: string): Promise<ScreenTextRegion[]> {
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const requested = normalizeText(requestedText);
    if (!requested) return [];
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const width = Math.min(4096, Math.max(1, Math.round(display.size.width * scale)));
    const height = Math.min(4096, Math.max(1, Math.round(display.size.height * scale)));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false });
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('Windows did not provide a primary-screen image.');
    const size = source.thumbnail.getSize();
    const worker = await (this.workerPromise ??= this.createWorker());
    const result = await worker.recognize(source.thumbnail.toPNG());
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const words = (result.data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words)));
    const candidates = words
      .filter((word) => normalizeText(word.text) === requested && word.confidence >= 45)
      .map((word) => {
        const physicalBounds = { x: word.bbox.x0, y: word.bbox.y0, width: word.bbox.x1 - word.bbox.x0, height: word.bbox.y1 - word.bbox.y0 };
        const bounds = {
          x: display.bounds.x + physicalBounds.x / size.width * display.size.width,
          y: display.bounds.y + physicalBounds.y / size.height * display.size.height,
          width: physicalBounds.width / size.width * display.size.width,
          height: physicalBounds.height / size.height * display.size.height,
        };
        return { text: word.text, confidence: word.confidence, physicalBounds, bounds };
      })
      .filter((region) => [region.bounds.x, region.bounds.y, region.bounds.width, region.bounds.height].every(Number.isFinite) && region.bounds.width > 0 && region.bounds.height > 0);
    return candidates;
  }

  private async capture(signal: AbortSignal, recognizeText = true): Promise<{ snapshot: ScreenTextSnapshot; imageBase64: string }> {
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const width = Math.min(4096, Math.max(1, Math.round(display.size.width * scale)));
    const height = Math.min(4096, Math.max(1, Math.round(display.size.height * scale)));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false });
    if (signal.aborted) throw new Error('Screen inspection cancelled.');
    const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('Windows did not provide a primary-screen image.');
    const fullPng = source.thumbnail.toPNG();
    const size = source.thumbnail.getSize();
    const modelPng = size.width > 640 ? source.thumbnail.resize({ width: 640 }).toPNG() : fullPng;
    let text = ''; let confidence = 0;
    if (recognizeText) {
      const worker = await (this.workerPromise ??= this.createWorker());
      if (signal.aborted) throw new Error('Screen inspection cancelled.');
      const result = await worker.recognize(fullPng);
      if (signal.aborted) throw new Error('Screen inspection cancelled.');
      text = result.data.text.trim().slice(0, 16_000);
      confidence = result.data.confidence;
    }
    return { snapshot: { displayId: String(display.id), bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height }, capturedAt: Date.now(), text, confidence }, imageBase64: modelPng.toString('base64') };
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

function normalizeText(value: string): string { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').trim(); }
