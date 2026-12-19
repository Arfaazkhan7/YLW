import type { AiConversationMessage } from './types';

export class AiPrivacyError extends Error {
  constructor(message = 'This message appears to include sensitive or local information. Remove it before sending it to a cloud provider.') {
    super(message);
  }
}

export type CloudMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * The single outbound boundary for every cloud provider. It intentionally
 * accepts only user-entered conversational text and approved short-term
 * context; it has no filesystem, clipboard, browser, screen, or tool inputs.
 */
export class OutboundPrivacyGuard {
  prepare(systemPrompt: string, prompt: string, conversation: AiConversationMessage[]): CloudMessage[] {
    this.assertSafe(prompt);
    const safeHistory = conversation
      .filter((message) => !this.looksSensitive(message.content))
      .slice(-12)
      .map((message) => ({ role: message.role, content: message.content }));
    return [{ role: 'system', content: systemPrompt }, ...safeHistory, { role: 'user', content: prompt }];
  }

  assertSafe(text: string): void {
    if (this.looksSensitive(text)) throw new AiPrivacyError();
  }

  private looksSensitive(text: string): boolean {
    const value = text.trim();
    if (!value) return false;
    const patterns = [
      /(?:^|\s)[a-z]:\\(?:users|windows|program files|documents|desktop|downloads)\\/i,
      /\\\\(?:[^\\\s]+)\\(?:users|shares?|documents?)\\/i,
      /(?:^|\s)\/(?:users|home|private|etc|var|tmp)\//i,
      /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/i,
      /\b(?:password|passphrase|api[_ -]?key|access[_ -]?token|secret|client[_ -]?secret)\b\s*[:=]\s*\S{4,}/i,
      /\bauthorization\s*:\s*bearer\s+\S+/i,
      /\bcookie\s*:\s*[^\s]+/i,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\bAIza[0-9A-Za-z_-]{20,}\b/,
      /\b(?:\d[ -]*?){13,19}\b/,
      /\b\d{3}-\d{2}-\d{4}\b/,
      /\b(?:clipboard contents?|browser (?:cookies?|history)|screenshot|ocr data|file contents?)\b/i,
    ];
    return patterns.some((pattern) => pattern.test(value));
  }
}
