import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AppSettings, SettingsStore } from '../settings';
import { AiSecretStore } from './secret-store';
import type { AiConnectionResult, AiConversationMessage, AiEmotion, AiIntent, AiResponse, AiStatus, AiToolRequest } from './types';

const MAX_INPUT_LENGTH = 4_000;
const MAX_REPLY_LENGTH = 12_000;
const MAX_SESSION_MESSAGES = 16;
const MAX_PERSISTED_MESSAGES = 30;

type ProviderMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export class AiBrainError extends Error {
  constructor(readonly code: 'cancelled' | 'configuration' | 'connection' | 'provider' | 'invalid', message: string) {
    super(message);
  }
}

/**
 * Small, deliberately constrained local conversation service. The only
 * capability it has is talking to an opted-in model endpoint; it contains no
 * shell, file, browser, or desktop automation hooks.
 */
export class AiBrain {
  private readonly memoryPath = join(app.getPath('userData'), 'ylw-ai-memory.json');
  private readonly activeRequests = new Map<string, AbortController>();
  private session: AiConversationMessage[] = [];
  private longTermMemory: AiConversationMessage[];

  constructor(private readonly settings: SettingsStore, private readonly secrets: AiSecretStore) {
    this.longTermMemory = this.readLongTermMemory();
  }

  getStatus(): AiStatus {
    const current = this.settings.get();
    return {
      provider: current.aiProvider,
      model: current.aiModel,
      geminiKeyConfigured: this.secrets.hasGeminiKey(),
      secureStorageAvailable: this.secrets.isEncryptionAvailable(),
    };
  }

  async testConnection(): Promise<AiConnectionResult> {
    const current = this.settings.get();
    const base = {
      geminiKeyConfigured: this.secrets.hasGeminiKey(),
      secureStorageAvailable: this.secrets.isEncryptionAvailable(),
    };
    try {
      if (current.aiProvider === 'ollama') {
        const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(4_000) });
        if (!response.ok) throw new AiBrainError('connection', `Ollama returned HTTP ${response.status}.`);
        const data = await response.json() as { models?: Array<{ name?: unknown }> };
        const models = Array.isArray(data.models)
          ? data.models.map((model) => typeof model.name === 'string' ? model.name : '').filter(Boolean).slice(0, 40)
          : [];
        if (!models.length) return { ok: false, message: 'Ollama is running but has no installed models. Run: ollama pull llama3.2:3b', models, ...base };
        const configured = models.some((model) => model === current.aiModel || model.startsWith(`${current.aiModel}:`));
        return {
          ok: configured,
          message: configured ? `Connected to Ollama (${current.aiModel}).` : `Ollama is connected, but “${current.aiModel}” is not installed.`,
          models,
          ...base,
        };
      }
      const key = this.secrets.getGeminiKey();
      if (!key) return { ok: false, message: 'Enter and save a Gemini API key before testing Gemini.', ...base };
      const model = encodeURIComponent(current.aiModel);
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        headers: { 'x-goog-api-key': key },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new AiBrainError('connection', `Gemini returned HTTP ${response.status}. Check the key and model name.`);
      return { ok: true, message: `Connected to Gemini (${current.aiModel}).`, ...base };
    } catch (error) {
      return { ok: false, message: formatProviderError(error, current.aiProvider), ...base };
    }
  }

  async chat(input: unknown, onDelta: (delta: string) => void): Promise<AiResponse> {
    const request = validateChatRequest(input);
    this.cancel(request.id);
    const controller = new AbortController();
    this.activeRequests.set(request.id, controller);
    const current = this.settings.get();
    try {
      const messages = this.buildMessages(request.text, current);
      const reply = current.aiProvider === 'ollama'
        ? await this.streamOllama(messages, current, controller.signal, onDelta)
        : await this.streamGemini(messages, current, controller.signal, onDelta);
      if (controller.signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      const response = buildSafeResponse(request.id, reply, request.text);
      this.remember(request.text, response.reply, current);
      return response;
    } catch (error) {
      if (controller.signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      if (error instanceof AiBrainError) throw error;
      throw new AiBrainError('provider', formatProviderError(error, current.aiProvider));
    } finally {
      if (this.activeRequests.get(request.id) === controller) this.activeRequests.delete(request.id);
    }
  }

  cancel(id: unknown): boolean {
    if (typeof id !== 'string') return false;
    const active = this.activeRequests.get(id);
    if (!active) return false;
    active.abort();
    return true;
  }

  clearConversationHistory(): void {
    this.session = [];
  }

  clearLongTermMemory(): void {
    this.longTermMemory = [];
    this.writeLongTermMemory();
  }

  private buildMessages(text: string, current: AppSettings): ProviderMessage[] {
    const messages: ProviderMessage[] = [{ role: 'system', content: personalityPrompt(current.personality) }];
    if (current.longTermMemoryEnabled) messages.push(...this.longTermMemory.slice(-10).map(toProviderMessage));
    if (current.conversationHistoryEnabled) messages.push(...this.session.slice(-MAX_SESSION_MESSAGES).map(toProviderMessage));
    messages.push({ role: 'user', content: text });
    return messages;
  }

  private async streamOllama(messages: ProviderMessage[], current: AppSettings, signal: AbortSignal, onDelta: (delta: string) => void): Promise<string> {
    let response: Response;
    try {
      response = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal,
        body: JSON.stringify({ model: current.aiModel, stream: true, messages, options: { temperature: 0.72, num_ctx: 4096 }, keep_alive: '5m' }),
      });
    } catch (error) {
      if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      throw new AiBrainError('connection', formatProviderError(error, 'ollama'));
    }
    if (!response.ok || !response.body) throw new AiBrainError('provider', `Ollama returned HTTP ${response.status}. Is “${current.aiModel}” installed?`);
    return readNdjson(response.body, signal, onDelta, (value) => {
      const object = value as { message?: { content?: unknown }; error?: unknown };
      if (typeof object.error === 'string') throw new AiBrainError('provider', object.error);
      return typeof object.message?.content === 'string' ? object.message.content : '';
    });
  }

  private async streamGemini(messages: ProviderMessage[], current: AppSettings, signal: AbortSignal, onDelta: (delta: string) => void): Promise<string> {
    const key = this.secrets.getGeminiKey();
    if (!key) throw new AiBrainError('configuration', 'Add a Gemini API key in AI settings first.');
    const system = messages.find((message) => message.role === 'system')?.content;
    const contents = messages.filter((message) => message.role !== 'system').map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    }));
    let response: Response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(current.aiModel)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        signal,
        body: JSON.stringify({ systemInstruction: system ? { parts: [{ text: system }] } : undefined, contents, generationConfig: { temperature: 0.72, maxOutputTokens: 1024 } }),
      });
    } catch (error) {
      if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      throw new AiBrainError('connection', formatProviderError(error, 'gemini'));
    }
    if (!response.ok || !response.body) throw new AiBrainError('provider', `Gemini returned HTTP ${response.status}. Check the API key and model.`);
    return readSse(response.body, signal, onDelta, (value) => {
      const data = value as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
      return data.candidates?.[0]?.content?.parts?.map((part) => typeof part.text === 'string' ? part.text : '').join('') ?? '';
    });
  }

  private remember(userText: string, assistantText: string, current: AppSettings): void {
    const timestamp = Date.now();
    if (current.conversationHistoryEnabled) {
      this.session = trimMessages([...this.session, { role: 'user', content: userText, timestamp }, { role: 'assistant', content: assistantText, timestamp }], MAX_SESSION_MESSAGES);
    } else {
      this.session = [];
    }
    if (current.longTermMemoryEnabled) {
      this.longTermMemory = trimMessages([...this.longTermMemory, { role: 'user', content: userText, timestamp }, { role: 'assistant', content: assistantText, timestamp }], MAX_PERSISTED_MESSAGES);
      this.writeLongTermMemory();
    }
  }

  private readLongTermMemory(): AiConversationMessage[] {
    try {
      if (!existsSync(this.memoryPath)) return [];
      const parsed = JSON.parse(readFileSync(this.memoryPath, 'utf8')) as { messages?: unknown };
      if (!Array.isArray(parsed.messages)) return [];
      return trimMessages(parsed.messages.filter(isConversationMessage), MAX_PERSISTED_MESSAGES);
    } catch {
      return [];
    }
  }

  private writeLongTermMemory(): void {
    try {
      mkdirSync(dirname(this.memoryPath), { recursive: true });
      const temporary = `${this.memoryPath}.tmp`;
      writeFileSync(temporary, JSON.stringify({ messages: this.longTermMemory }), 'utf8');
      renameSync(temporary, this.memoryPath);
    } catch {
      // Memory is optional. A write failure must never interrupt a reply.
    }
  }
}

function validateChatRequest(input: unknown): { id: string; text: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AiBrainError('invalid', 'Message request is invalid.');
  const value = input as Record<string, unknown>;
  const id = typeof value.id === 'string' ? value.id : '';
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new AiBrainError('invalid', 'Message identifier is invalid.');
  if (!text) throw new AiBrainError('invalid', 'Type a message first.');
  if (text.length > MAX_INPUT_LENGTH) throw new AiBrainError('invalid', `Messages are limited to ${MAX_INPUT_LENGTH} characters.`);
  return { id, text };
}

async function readNdjson(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onDelta: (delta: string) => void, extract: (value: unknown) => string): Promise<string> {
  return readStream(stream, signal, onDelta, extract, false);
}

async function readSse(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onDelta: (delta: string) => void, extract: (value: unknown) => string): Promise<string> {
  return readStream(stream, signal, onDelta, extract, true);
}

async function readStream(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onDelta: (delta: string) => void, extract: (value: unknown) => string, sse: boolean): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let reply = '';
  try {
    while (true) {
      if (signal.aborted) throw new AiBrainError('cancelled', 'Reply cancelled.');
      const next = await reader.read();
      if (next.done) break;
      pending += decoder.decode(next.value, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const raw of lines) {
        const line = sse ? raw.replace(/^data:\s?/, '') : raw;
        if (!line || line === '[DONE]') continue;
        let value: unknown;
        try { value = JSON.parse(line); } catch { continue; }
        const delta = extract(value);
        if (!delta) continue;
        const available = MAX_REPLY_LENGTH - reply.length;
        if (available <= 0) return reply;
        const limited = delta.slice(0, available);
        reply += limited;
        onDelta(limited);
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!reply.trim()) throw new AiBrainError('provider', 'The model returned an empty reply.');
  return reply.trim();
}

function personalityPrompt(personality: AppSettings['personality']): string {
  const style = personality === 'playful'
    ? 'Be lightly playful and occasionally mischievous, but never distracting or rude.'
    : personality === 'focused'
      ? 'Be calm, concise, and especially respectful when the user seems to be working.'
      : 'Be warm, friendly, curious, caring, and helpful without being intrusive.';
  return `You are YLW, a desktop AI companion. ${style} Adapt naturally to the user’s language and tone, including English, Tamil, and Tanglish. Give accurate, practical answers; explain reasoning when helpful, tell jokes when asked, and assist with coding. You are an AI, not a human. Never claim that you performed a real-world, desktop, browser, reminder, or other task unless the application actually confirms it. This Phase 1 companion has no automation tools: if asked to perform a task, identify it helpfully but say it has not been executed. Do not provide executable tool calls, shell commands to the host, or hidden structured output. Keep answers conversational and usually concise.`;
}

function buildSafeResponse(id: string, reply: string, prompt: string): AiResponse {
  const intent = routeIntent(prompt);
  const emotion = emotionFor(intent, prompt);
  const toolRequest = taskRequestFor(intent, prompt);
  const candidate: AiResponse = {
    id,
    reply: reply.slice(0, MAX_REPLY_LENGTH).trim(),
    intent,
    emotion,
    animationSuggestion: animationFor(intent),
    ...(toolRequest ? { toolRequest } : {}),
  };
  return validateResponse(candidate);
}

function validateResponse(candidate: AiResponse): AiResponse {
  const intents: AiIntent[] = ['conversation', 'information', 'joke', 'desktop-task', 'browser-task', 'reminder', 'unsupported'];
  const emotions: AiEmotion[] = ['neutral', 'happy', 'curious', 'thoughtful', 'supportive', 'playful'];
  const reply = typeof candidate.reply === 'string' ? candidate.reply.trim().slice(0, MAX_REPLY_LENGTH) : '';
  if (!reply) throw new AiBrainError('provider', 'The model returned an invalid reply.');
  const response: AiResponse = {
    id: candidate.id,
    reply,
    intent: intents.includes(candidate.intent) ? candidate.intent : 'unsupported',
    emotion: emotions.includes(candidate.emotion) ? candidate.emotion : 'neutral',
  };
  if (typeof candidate.animationSuggestion === 'string' && /^[a-zA-Z0-9_./ -]{1,120}$/.test(candidate.animationSuggestion)) response.animationSuggestion = candidate.animationSuggestion;
  if (candidate.toolRequest && ['desktop-task', 'browser-task', 'reminder'].includes(candidate.toolRequest.kind) && typeof candidate.toolRequest.summary === 'string') {
    response.toolRequest = { kind: candidate.toolRequest.kind, summary: candidate.toolRequest.summary.slice(0, 240), executable: false };
  }
  return response;
}

function routeIntent(text: string): AiIntent {
  const value = text.toLowerCase();
  if (/\b(joke|funny|make me laugh|comed(y|ic))\b/.test(value)) return 'joke';
  if (/\b(remind|reminder|remind me)\b/.test(value)) return 'reminder';
  if (/\b(browser|website|web page|open (a )?site|search (the )?web|tab)\b/.test(value)) return 'browser-task';
  if (/\b(open|close|launch|folder|file|volume|desktop|application|app)\b/.test(value)) return 'desktop-task';
  if (/\?|\b(what|why|how|who|when|where|explain|meaning|code|debug|program|help)\b/.test(value)) return 'information';
  return 'conversation';
}

function emotionFor(intent: AiIntent, prompt: string): AiEmotion {
  if (intent === 'joke') return 'playful';
  if (intent === 'information') return 'thoughtful';
  if (/\b(sad|tired|upset|stress|worried)\b/i.test(prompt)) return 'supportive';
  return intent === 'conversation' ? 'happy' : 'curious';
}

function animationFor(intent: AiIntent): string | undefined {
  if (intent === 'joke') return 'reaction/happy.vrma';
  if (intent === 'information') return 'reaction/thinking.vrma';
  return undefined;
}

function taskRequestFor(intent: AiIntent, prompt: string): AiToolRequest | undefined {
  if (intent !== 'desktop-task' && intent !== 'browser-task' && intent !== 'reminder') return undefined;
  return { kind: intent, summary: prompt.slice(0, 240), executable: false };
}

function toProviderMessage(message: AiConversationMessage): ProviderMessage {
  return { role: message.role, content: message.content };
}

function trimMessages(messages: AiConversationMessage[], maximum: number): AiConversationMessage[] {
  return messages.slice(-maximum).map((message) => ({ ...message, content: message.content.slice(0, MAX_INPUT_LENGTH) }));
}

function isConversationMessage(value: unknown): value is AiConversationMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return (message.role === 'user' || message.role === 'assistant')
    && typeof message.content === 'string' && message.content.length > 0 && message.content.length <= MAX_REPLY_LENGTH
    && typeof message.timestamp === 'number' && Number.isFinite(message.timestamp);
}

function formatProviderError(error: unknown, provider: 'ollama' | 'gemini'): string {
  if (error instanceof AiBrainError) return error.message;
  if (error instanceof Error && error.name === 'AbortError') return 'Reply cancelled.';
  if (provider === 'ollama') return 'Could not reach Ollama at http://127.0.0.1:11434. Start Ollama, then install the selected model.';
  return 'Could not reach Gemini. Check your internet connection, API key, and selected model.';
}
