// CLIP's byte-level BPE tokenizer, read from a Hugging Face tokenizer.json.
// Pure code with no imports, so the test script can load it directly.

export const CLIP_CONTEXT_LENGTH = 77;

type TokenizerJson = {
  model?: { vocab?: Record<string, number>; merges?: Array<string | [string, string]> };
  added_tokens?: Array<{ id: number; content: string }>;
};

/** GPT-2/CLIP byte-to-character table: every byte gets a printable character. */
function bytesToUnicode() {
  const bytes: number[] = [];
  for (let b = 33; b <= 126; b += 1) bytes.push(b);
  for (let b = 161; b <= 172; b += 1) bytes.push(b);
  for (let b = 174; b <= 255; b += 1) bytes.push(b);
  const chars = bytes.slice();
  let extra = 0;
  for (let b = 0; b < 256; b += 1) {
    if (!bytes.includes(b)) { bytes.push(b); chars.push(256 + extra); extra += 1; }
  }
  const table = new Map<number, string>();
  bytes.forEach((byte, index) => table.set(byte, String.fromCodePoint(chars[index])));
  return table;
}

// The same split CLIP uses: special tokens, English contractions, letters, single digits, other symbols.
const WORD_PATTERN = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/gu;

function decodeHtmlEntities(text: string) {
  return text
    .replace(/&#(\d+);/g, (_, code) => { const value = Number(code); return value > 0 && value < 0x110000 ? String.fromCodePoint(value) : " "; })
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => { const value = parseInt(code, 16); return value > 0 && value < 0x110000 ? String.fromCodePoint(value) : " "; })
    .replace(/&quot;/g, "\"").replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

export function cleanClipText(text: string) {
  return decodeHtmlEntities(String(text || "").normalize("NFC")).replace(/\s+/g, " ").trim().toLowerCase();
}

export class ClipTokenizer {
  private readonly encoder: Map<string, number>;
  private readonly ranks: Map<string, number>;
  private readonly byteEncoder = bytesToUnicode();
  private readonly cache = new Map<string, string[]>();
  readonly startId: number;
  readonly endId: number;

  constructor(vocab: Record<string, number>, merges: Array<string | [string, string]>) {
    this.encoder = new Map(Object.entries(vocab));
    this.ranks = new Map();
    merges.forEach((merge, rank) => {
      const pair = Array.isArray(merge) ? merge : String(merge).split(" ");
      if (pair.length === 2) this.ranks.set(`${pair[0]} ${pair[1]}`, rank);
    });
    const start = this.encoder.get("<|startoftext|>");
    const end = this.encoder.get("<|endoftext|>");
    if (start === undefined || end === undefined) throw new Error("CLIP_TOKENIZER_INVALID: the vocabulary has no start or end token.");
    this.startId = start;
    this.endId = end;
  }

  static fromTokenizerJson(raw: string | TokenizerJson) {
    const parsed: TokenizerJson = typeof raw === "string" ? JSON.parse(raw) : raw;
    const vocab = { ...(parsed.model?.vocab || {}) };
    for (const token of parsed.added_tokens || []) if (typeof token?.content === "string" && Number.isInteger(token.id)) vocab[token.content] = token.id;
    if (!Object.keys(vocab).length || !Array.isArray(parsed.model?.merges)) throw new Error("CLIP_TOKENIZER_INVALID: tokenizer.json has no BPE vocabulary or merges.");
    return new ClipTokenizer(vocab, parsed.model!.merges!);
  }

  private bpe(word: string): string[] {
    const cached = this.cache.get(word);
    if (cached) return cached;
    const characters = Array.from(word);
    if (!characters.length) return [];
    // The last character of a word carries CLIP's end-of-word marker.
    let parts = [...characters.slice(0, -1), `${characters[characters.length - 1]}</w>`];
    while (parts.length > 1) {
      let best = -1;
      let bestRank = Infinity;
      for (let index = 0; index < parts.length - 1; index += 1) {
        const rank = this.ranks.get(`${parts[index]} ${parts[index + 1]}`);
        if (rank !== undefined && rank < bestRank) { bestRank = rank; best = index; }
      }
      if (best < 0) break;
      const first = parts[best];
      const second = parts[best + 1];
      const merged: string[] = [];
      for (let index = 0; index < parts.length; index += 1) {
        if (index < parts.length - 1 && parts[index] === first && parts[index + 1] === second) { merged.push(first + second); index += 1; }
        else merged.push(parts[index]);
      }
      parts = merged;
    }
    if (this.cache.size > 4096) this.cache.clear();
    this.cache.set(word, parts);
    return parts;
  }

  /** Start token, the text's tokens and the end token, cut to CLIP's 77-token window. */
  encode(text: string, contextLength = CLIP_CONTEXT_LENGTH): number[] {
    const ids: number[] = [this.startId];
    for (const match of cleanClipText(text).matchAll(WORD_PATTERN)) {
      const word = match[0];
      if (word === "<|startoftext|>" || word === "<|endoftext|>") continue;
      const encoded = Array.from(Buffer.from(word, "utf8"), (byte) => this.byteEncoder.get(byte) || "").join("");
      for (const piece of this.bpe(encoded)) {
        const id = this.encoder.get(piece);
        if (id !== undefined) ids.push(id);
      }
      if (ids.length >= contextLength - 1) break;
    }
    return [...ids.slice(0, contextLength - 1), this.endId];
  }
}
