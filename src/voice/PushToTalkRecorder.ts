/** Explicit, one-shot microphone capture that returns a temporary WAV payload. */
export class PushToTalkRecorder {
  private stream?: MediaStream;
  private context?: AudioContext;
  private processor?: ScriptProcessorNode;
  private chunks: Float32Array[] = [];
  async start(deviceId?: string, onLevel?: (level: number) => void): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This Windows device/browser does not expose microphone capture.');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) }, video: false });
    this.context = new AudioContext(); const source = this.context.createMediaStreamSource(this.stream);
    this.processor = this.context.createScriptProcessor(4096, 1, 1); this.chunks = [];
    this.processor.onaudioprocess = (event) => {
      const samples = new Float32Array(event.inputBuffer.getChannelData(0));
      this.chunks.push(samples);
      if (onLevel) { let energy = 0; for (const sample of samples) energy += sample * sample; onLevel(Math.min(1, Math.sqrt(energy / samples.length) * 8)); }
    };
    source.connect(this.processor); this.processor.connect(this.context.destination);
  }
  async stop(): Promise<string> {
    const sampleRate = this.context?.sampleRate ?? 16_000;
    this.processor?.disconnect(); this.stream?.getTracks().forEach((track) => track.stop()); await this.context?.close();
    this.processor = undefined; this.stream = undefined; this.context = undefined;
    const samples = merge(this.chunks); this.chunks = [];
    if (samples.length < sampleRate / 4) throw new Error('Recording was too short. Hold push-to-talk and speak clearly.');
    // Whisper can invent a short word for digital silence. Keep an entirely
    // local energy gate ahead of inference so an empty/quiet capture is not
    // submitted as a spoken chat command.
    let energy = 0; let peak = 0;
    for (const sample of samples) { const magnitude = Math.abs(sample); energy += sample * sample; peak = Math.max(peak, magnitude); }
    const rms = Math.sqrt(energy / samples.length);
    if (rms < 0.008 || peak < 0.025) throw new Error('No clear speech was detected. Check the microphone level and try again.');
    return toBase64(wav(samples, sampleRate));
  }
  cancel(): void { this.processor?.disconnect(); this.stream?.getTracks().forEach((track) => track.stop()); void this.context?.close(); this.chunks = []; this.processor = undefined; this.stream = undefined; this.context = undefined; }
}
function merge(chunks: Float32Array[]): Float32Array { const length = chunks.reduce((total, chunk) => total + chunk.length, 0); const result = new Float32Array(length); let offset = 0; chunks.forEach((chunk) => { result.set(chunk, offset); offset += chunk.length; }); return result; }
function wav(samples: Float32Array, rate: number): Uint8Array { const buffer = new ArrayBuffer(44 + samples.length * 2); const view = new DataView(buffer); const write = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0))); write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples.length * 2, true); samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true)); return new Uint8Array(buffer); }
function toBase64(bytes: Uint8Array): string { let output = ''; const step = 0x8000; for (let index = 0; index < bytes.length; index += step) output += String.fromCharCode(...bytes.subarray(index, index + step)); return btoa(output); }
