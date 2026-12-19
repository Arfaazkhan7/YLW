export type SpeechSettings = { enabled: boolean; muted: boolean; rate: number; volume: number; voiceUri?: string };

/** Uses Chromium's local Web Speech / Windows installed voices only. */
export class LocalSpeechController {
  private current: SpeechSynthesisUtterance | undefined;
  private queue: Array<{ text: string; priority: number }> = [];
  constructor(private readonly getSettings: () => SpeechSettings) {}
  available(): SpeechSynthesisVoice[] { return typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices(); }
  speak(text: string, priority = 0): void {
    const settings = this.getSettings();
    const safe = text.replace(/[\r\n]+/g, ' ').trim().slice(0, 1_000);
    if (!safe || !settings.enabled || settings.muted || typeof speechSynthesis === 'undefined') return;
    if (priority > 0) this.stop();
    this.queue.push({ text: safe, priority }); this.queue.sort((a, b) => b.priority - a.priority);
    if (!this.current) this.next();
  }
  stop(): void { this.queue = []; this.current = undefined; if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); }
  private next(): void {
    const item = this.queue.shift(); if (!item) return;
    const settings = this.getSettings(); const utterance = new SpeechSynthesisUtterance(item.text);
    utterance.rate = settings.rate; utterance.volume = settings.volume;
    const voice = this.available().find((candidate) => candidate.voiceURI === settings.voiceUri);
    if (voice) utterance.voice = voice;
    utterance.onend = utterance.onerror = () => { if (this.current === utterance) { this.current = undefined; this.next(); } };
    this.current = utterance; speechSynthesis.speak(utterance);
  }
}
