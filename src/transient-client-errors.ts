const TRANSIENT_CLIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /^Voice mode: Connection lost\. Reconnecting\.\.\.$/,
  /^Message not sent: reconnecting\./,
  /^Sandbox operation .+ was interrupted while the runtime connection was closing$/,
  /^This turn stopped making progress, so My AX ended it\. Send a message to continue\.$/,
  /^Wait for the attachments to finish uploading$/,
  / is larger than \d+ MB$/,
];

export function isTransientClientError(message: string): boolean {
  const trimmed = message.trim();
  return TRANSIENT_CLIENT_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed));
}
