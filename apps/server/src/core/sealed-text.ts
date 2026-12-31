import { decryptClusterValue, encryptClusterValue, isClusterEncryptedValue } from "./crypto-service.js";

/**
 * Text that is only readable with the server's secret key, which is kept in
 * the server's configuration and not in the database: chat messages, notes in
 * a chat and what people write in tickets.
 */
const PURPOSE = "chat-text";
// Marks text this module wrote, so a message that happens to look encrypted stays a message.
const MARK = "\u0001";

export const sealText = (text: string) => text ? encryptClusterValue(PURPOSE, MARK + text) : "";
export const isSealedText = (value: string | null | undefined) => isClusterEncryptedValue(value);

export function openText(value: string | null | undefined): string {
  if (!value || !isClusterEncryptedValue(value)) return value || "";
  try {
    const text = decryptClusterValue(PURPOSE, value);
    return text.startsWith(MARK) ? text.slice(1) : text;
  } catch { return "This message needs the server's earlier recovery key."; }
}
