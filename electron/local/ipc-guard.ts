/** Minimal, testable sender identity guard for privileged IPC routes. */
export function isTrustedIpcSender(senderId: unknown, trustedWebContentsId: unknown): boolean {
  return typeof senderId === 'number' && Number.isInteger(senderId)
    && typeof trustedWebContentsId === 'number' && senderId === trustedWebContentsId;
}
