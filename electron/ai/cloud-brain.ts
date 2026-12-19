import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AppSettings, SettingsStore } from '../settings';
import { AiPrivacyError, OutboundPrivacyGuard, type CloudMessage } from './privacy-guard';
import { AiSecretStore } from './secret-store';
import type { AiConnectionResult, AiConversationMessage, AiEmotion, AiIntent, AiResponse, AiStatus, AiToolRequest } from './types';

const VIREONIX_CHAT = 'https://vireonix.ai/v1/chat/completions';
const VIREONIX_MODELS = 'https://vireonix.ai/v1/models';
const MAX_INPUT = 4_000;
const MAX_REPLY = 12_000;
const MAX_SESSION = 16;
const MAX_MEMORY = 30;

export class AiBrainError extends Error {
  constructor(readonly code: 'cancelled' | 'configuration' | 'connection' | 'provider' | 'invalid' | 'sensitive' | 'rate-limit', message: string) { super(message); }
}

/** Primary cloud chat service. It deliberately has no OS, file, browser, or shell capability. */
export class CloudBrain {
  private readonly memoryPath = join(app.getPath('userData'), 'ylw-ai-memory.json');
  private readonly active = new Map<string, AbortController>();
  private readonly privacy = new OutboundPrivacyGuard();
  private session: AiConversationMessage[] = [];
  private memory: AiConversationMessage[];

  constructor(private readonly settings: SettingsStore, private readonly secrets: AiSecretStore) { this.memory = this.readMemory(); }

  getStatus(): AiStatus {
    const settings = this.settings.get();
    return { provider: 'vireonix', model: 'auto', geminiBackupEnabled: settings.geminiBackupEnabled, geminiKeyConfigured: this.secrets.hasGeminiKey(), secureStorageAvailable: this.secrets.isEncryptionAvailable() };
  }

  async testConnection(): Promise<AiConnectionResult> {
    const base = this.connectionBase();
    try {
      const response = await fetch(VIREONIX_MODELS, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) return { ok: false, message: vireonixStatus(response.status), ...base };
      const data = await response.json() as { data?: Array<{ id?: unknown }> };
      const models = Array.isArray(data.data) ? data.data.map((item) => typeof item.id === 'string' ? item.id : '').filter(Boolean).slice(0, 20) : ['auto'];
      return { ok: true, message: 'Connected to Vireonix. Cloud chat is ready.', models, ...base };
    } catch (error) { return { ok: false, message: providerError(error, 'vireonix'), ...base }; }
  }

  async testGeminiBackup(): Promise<AiConnectionResult> {
    const base = this.connectionBase();
    const key = this.secrets.getGeminiKey();
    if (!key) return { ok: false, message: 'Add and save a Gemini API key before testing the backup.', ...base };
    const model = this.settings.get().geminiModel;
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(8_000) });
      return response.ok
        ? { ok: true, message: `Gemini backup is reachable (${model}). Billing is not inferred from an API key.`, ...base }
        : { ok: false, message: `Gemini returned HTTP ${response.status}. Check the key and model name.`, ...base };
    } catch (error) { return { ok: false, message: providerError(error, 'gemini'), ...base }; }
  }

  async chat(input: unknown, onDelta: (delta: string) => void): Promise<AiResponse> {
    const request = validateRequest(input);
    this.cancel(request.id);
    const controller = new AbortController();
    this.active.set(request.id, controller);
    const current = this.settings.get();
    try {
      const messages = this.privacy.prepare(personalityPrompt(current.personality), request.text, current.conversationHistoryEnabled ? this.session.slice(-MAX_SESSION) : []);
      let emitted = false;
      const forward = (delta: string) => { emitted = true; onDelta(delta); };
      let reply: string;
      try { reply = await this.streamVireonix(messages, controller.signal, forward); }
      catch (error) {
        const eligible = error instanceof AiBrainError && (error.code === 'connection' || error.code === 'rate-limit');
        if (!eligible || emitted || !current.geminiBackupEnabled || !this.secrets.hasGeminiKey()) throw error;
        reply = await this.streamGemini(messages, current.geminiModel, controller.signal, forward);
      }
      if (controller.signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      const response = safeResponse(request.id, reply, request.text);
      this.remember(request.text, response.reply, current);
      return response;
    } catch (error) {
      if (controller.signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      if (error instanceof AiPrivacyError) throw new AiBrainError('sensitive', error.message);
      if (error instanceof AiBrainError) throw error;
      throw new AiBrainError('provider', providerError(error, 'vireonix'));
    } finally { if (this.active.get(request.id) === controller) this.active.delete(request.id); }
  }

  cancel(id: unknown): boolean { if (typeof id !== 'string') return false; const controller = this.active.get(id); if (!controller) return false; controller.abort(); return true; }
  clearConversationHistory(): void { this.session = []; }
  clearLongTermMemory(): void { this.memory = []; if (safeStorage.isEncryptionAvailable()) this.writeMemory(); else if (existsSync(this.memoryPath)) unlinkSync(this.memoryPath); }

  private connectionBase(): Pick<AiConnectionResult, 'geminiKeyConfigured' | 'secureStorageAvailable' | 'backupAvailable'> {
    const configured = this.secrets.hasGeminiKey();
    return { geminiKeyConfigured: configured, secureStorageAvailable: this.secrets.isEncryptionAvailable(), backupAvailable: this.settings.get().geminiBackupEnabled && configured };
  }

  private async streamVireonix(messages: CloudMessage[], signal: AbortSignal, onDelta: (delta: string) => void): Promise<string> {
    const response = await retryVireonix(messages, signal);
    return parseSse(response.body!, signal, onDelta, (value) => {
      const data = value as { choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }> };
      const choice = data.choices?.[0];
      return typeof choice?.delta?.content === 'string' ? choice.delta.content : typeof choice?.message?.content === 'string' ? choice.message.content : '';
    });
  }

  private async streamGemini(messages: CloudMessage[], model: string, signal: AbortSignal, onDelta: (delta: string) => void): Promise<string> {
    const key = this.secrets.getGeminiKey();
    if (!key) throw new AiBrainError('configuration', 'Gemini backup was enabled but no secure API key is available.');
    const system = messages.find((message) => message.role === 'system')?.content;
    const contents = messages.filter((message) => message.role !== 'system').map((message) => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] }));
    let response: Response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, signal, body: JSON.stringify({ systemInstruction: system ? { parts: [{ text: system }] } : undefined, contents, generationConfig: { temperature: 0.72, maxOutputTokens: 1024 } }) });
    } catch (error) { throw new AiBrainError('connection', providerError(error, 'gemini')); }
    if (!response.ok || !response.body) throw new AiBrainError('provider', `Gemini backup returned HTTP ${response.status}.`);
    return parseSse(response.body, signal, onDelta, (value) => {
      const data = value as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
      return data.candidates?.[0]?.content?.parts?.map((part) => typeof part.text === 'string' ? part.text : '').join('') ?? '';
    });
  }

  private remember(user: string, assistant: string, current: AppSettings): void {
    const timestamp = Date.now();
    if (current.conversationHistoryEnabled) this.session = trim([...this.session, { role: 'user', content: user, timestamp }, { role: 'assistant', content: assistant, timestamp }], MAX_SESSION);
    else this.session = [];
    // Optional long-term memory stays on this device and is never sent to a cloud provider.
    if (current.longTermMemoryEnabled) { this.memory = trim([...this.memory, { role: 'user', content: user, timestamp }, { role: 'assistant', content: assistant, timestamp }], MAX_MEMORY); this.writeMemory(); }
  }
  private readMemory(): AiConversationMessage[] {
    try {
      if (!existsSync(this.memoryPath) || !safeStorage.isEncryptionAvailable()) return [];
      const value = JSON.parse(readFileSync(this.memoryPath, 'utf8')) as { encrypted?: unknown; messages?: unknown };
      if (typeof value.encrypted === 'string') {
        const decoded = JSON.parse(safeStorage.decryptString(Buffer.from(value.encrypted, 'base64'))) as { messages?: unknown };
        return Array.isArray(decoded.messages) ? trim(decoded.messages.filter(isMessage), MAX_MEMORY) : [];
      }
      // Migrate older unencrypted conversation history on the same machine.
      const legacy = Array.isArray(value.messages) ? trim(value.messages.filter(isMessage), MAX_MEMORY) : [];
      this.writeMemory(legacy);
      return legacy;
    } catch { return []; }
  }
  private writeMemory(messages = this.memory): void {
    if (!safeStorage.isEncryptionAvailable()) return;
    try {
      mkdirSync(dirname(this.memoryPath), { recursive: true });
      const temporary = `${this.memoryPath}.tmp`;
      const encrypted = safeStorage.encryptString(JSON.stringify({ messages })).toString('base64');
      writeFileSync(temporary, JSON.stringify({ encrypted }), 'utf8');
      renameSync(temporary, this.memoryPath);
    } catch { /* optional memory */ }
  }
}

async function retryVireonix(messages: CloudMessage[], signal: AbortSignal): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await timedFetch(VIREONIX_CHAT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'auto', messages, stream: true, temperature: 0.72 }) }, signal);
      if (response.ok && response.body) return response;
      const error = response.status === 429 ? new AiBrainError('rate-limit', 'Vireonix is rate-limiting this connection. Please wait and try again.') : response.status >= 500 ? new AiBrainError('connection', `Vireonix is temporarily unavailable (HTTP ${response.status}).`) : new AiBrainError('provider', `Vireonix returned HTTP ${response.status}.`);
      if (error.code === 'provider' || attempt === 2) throw error;
      last = error;
      await wait(350 * 2 ** attempt, signal);
    } catch (error) {
      if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      if (error instanceof AiBrainError && error.code !== 'connection' && error.code !== 'rate-limit') throw error;
      if (attempt === 2) throw error;
      last = error;
      await wait(350 * 2 ** attempt, signal);
    }
  }
  throw last instanceof Error ? last : new AiBrainError('connection', 'Vireonix is unavailable. Please try again later.');
}

async function timedFetch(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const timeout = new AbortController(); const timer = setTimeout(() => timeout.abort(), 30_000); const abort = () => timeout.abort(); signal.addEventListener('abort', abort, { once: true });
  try { return await fetch(url, { ...init, signal: timeout.signal }); }
  catch (error) { if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.'); if (timeout.signal.aborted) throw new AiBrainError('connection', 'Vireonix timed out. Please try again.'); throw new AiBrainError('connection', providerError(error, 'vireonix')); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}
function wait(milliseconds: number, signal: AbortSignal): Promise<void> { return new Promise((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(new AiBrainError('cancelled', 'Reply cancelled.')); }; const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, milliseconds); signal.addEventListener('abort', abort, { once: true }); }); }
async function parseSse(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onDelta: (delta: string) => void, extract: (value: unknown) => string): Promise<string> {
  const reader = stream.getReader(); const decoder = new TextDecoder(); let pending = ''; let reply = '';
  const consume = (line: string) => { const text = line.replace(/^data:\s?/, ''); if (!text || text === '[DONE]') return; try { const delta = extract(JSON.parse(text)); const limited = delta.slice(0, Math.max(0, MAX_REPLY - reply.length)); if (limited) { reply += limited; onDelta(limited); } } catch { /* non-data SSE line */ } };
  try { while (true) { if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.'); const chunk = await reader.read(); if (chunk.done) break; pending += decoder.decode(chunk.value, { stream: true }); const lines = pending.split(/\r?\n/); pending = lines.pop() ?? ''; lines.forEach(consume); } if (pending.trim()) consume(pending); } finally { reader.releaseLock(); }
  if (!reply.trim()) throw new AiBrainError('provider', 'The cloud provider returned an empty reply.'); return reply.trim();
}
function validateRequest(input: unknown): { id: string; text: string } { if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AiBrainError('invalid', 'Message request is invalid.'); const value = input as Record<string, unknown>; const id = typeof value.id === 'string' ? value.id : ''; const text = typeof value.text === 'string' ? value.text.trim() : ''; if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new AiBrainError('invalid', 'Message identifier is invalid.'); if (!text) throw new AiBrainError('invalid', 'Type a message first.'); if (text.length > MAX_INPUT) throw new AiBrainError('invalid', `Messages are limited to ${MAX_INPUT} characters.`); return { id, text }; }
function trim(messages: AiConversationMessage[], maximum: number): AiConversationMessage[] { return messages.slice(-maximum).map((message) => ({ ...message, content: message.content.slice(0, MAX_INPUT) })); }
function isMessage(value: unknown): value is AiConversationMessage { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const message = value as Record<string, unknown>; return (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.length > 0 && typeof message.timestamp === 'number' && Number.isFinite(message.timestamp); }
function personalityPrompt(personality: AppSettings['personality']): string { const style = personality === 'playful' ? 'Be lightly playful and occasionally mischievous, but never rude or distracting.' : personality === 'focused' ? 'Be calm, concise, and especially respectful when the user seems to be working.' : 'Be warm, friendly, curious, caring, and helpful without being intrusive.'; return `You are YLW, a desktop AI companion. ${style} Adapt naturally to English, Tamil, and Tanglish. Give accurate answers, explanations, reasoning help, jokes, and coding assistance. You are an AI, not a human. Identify desktop, browser, and reminder requests but never claim they were executed: this application has no execution tools in this phase. Do not emit shell commands, scripts, tool calls, or hidden structured output.`; }
function safeResponse(id: string, reply: string, prompt: string): AiResponse { const intent = routeIntent(prompt); const toolRequest = intent === 'desktop-task' || intent === 'browser-task' || intent === 'reminder' ? { kind: intent, summary: prompt.slice(0, 240), executable: false } as AiToolRequest : undefined; const emotion: AiEmotion = intent === 'joke' ? 'playful' : intent === 'information' ? 'thoughtful' : /\b(sad|tired|upset|stress|worried)\b/i.test(prompt) ? 'supportive' : intent === 'conversation' ? 'happy' : 'curious'; return { id, reply: reply.slice(0, MAX_REPLY).trim(), intent, emotion, animationSuggestion: intent === 'joke' ? 'reaction/happy.vrma' : intent === 'information' ? 'reaction/thinking.vrma' : undefined, ...(toolRequest ? { toolRequest } : {}) }; }
function routeIntent(text: string): AiIntent { const value = text.toLowerCase(); if (/\b(joke|funny|make me laugh|comed(y|ic))\b/.test(value)) return 'joke'; if (/\b(remind|reminder|remind me)\b/.test(value)) return 'reminder'; if (/\b(browser|website|web page|open (a )?site|search (the )?web|tab)\b/.test(value)) return 'browser-task'; if (/\b(open|close|launch|folder|file|volume|desktop|application|app)\b/.test(value)) return 'desktop-task'; if (/\?|\b(what|why|how|who|when|where|explain|meaning|code|debug|program|help)\b/.test(value)) return 'information'; return 'conversation'; }
function vireonixStatus(status: number): string { return status === 429 ? 'Vireonix is rate-limiting this connection. Please try later.' : status >= 500 ? 'Vireonix is temporarily unavailable. Please try again later.' : `Vireonix returned HTTP ${status}.`; }
function providerError(error: unknown, provider: 'vireonix' | 'gemini'): string { if (error instanceof AiBrainError) return error.message; if (error instanceof Error && error.name === 'AbortError') return 'Reply cancelled.'; return provider === 'vireonix' ? 'Could not reach Vireonix. Check your internet connection and try again.' : 'Could not reach Gemini backup. Check the API key and connection.'; }
