export interface TruncateOptions {
  maxBytes?: number;
  maxLines?: number;
  mode?: "head_tail" | "head";
}

export interface TruncateResult {
  text: string;
  truncated: boolean;
  droppedBytes: number;
  droppedLines: number;
  originalBytes: number;
  originalLines: number;
}

export const DEFAULT_TOOL_OUTPUT_MAX_BYTES = 64 * 1024;
export const DEFAULT_TOOL_OUTPUT_MAX_LINES = 2_000;

const encoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength;
}

function sliceToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (utf8Bytes(text.slice(0, mid)) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // Avoid splitting a UTF-16 surrogate pair
  if (low > 0) {
    const code = text.charCodeAt(low - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      low--;
    }
  }
  return text.slice(0, low);
}

function sliceTailToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (utf8Bytes(text.slice(mid)) <= maxBytes) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  if (low < text.length) {
    const code = text.charCodeAt(low);
    if (code >= 0xdc00 && code <= 0xdfff) {
      low++;
    }
  }
  return text.slice(low);
}

/**
 * Bound tool output by UTF-8 bytes and line count.
 * Guarantees the returned text never exceeds `maxBytes` UTF-8 bytes.
 */
export function truncateToolOutput(text: string, options: TruncateOptions = {}): TruncateResult {
  const maxBytes = options.maxBytes ?? DEFAULT_TOOL_OUTPUT_MAX_BYTES;
  const maxLines = options.maxLines ?? DEFAULT_TOOL_OUTPUT_MAX_LINES;
  const mode = options.mode ?? "head_tail";

  const originalBytes = utf8Bytes(text);
  const lines = text.split("\n");
  const originalLines = lines.length;

  if (originalBytes <= maxBytes && originalLines <= maxLines) {
    return {
      text,
      truncated: false,
      droppedBytes: 0,
      droppedLines: 0,
      originalBytes,
      originalLines,
    };
  }

  // First apply line cap if exceeded
  let candidate = text;
  let droppedLines = 0;
  if (originalLines > maxLines) {
    const keptLines = Math.max(2, maxLines);
    if (mode === "head") {
      const head = lines.slice(0, keptLines);
      droppedLines = originalLines - head.length;
      const notice = `\n[... ${droppedLines} lines truncated]`;
      candidate = `${head.join("\n")}${notice}`;
    } else {
      const headCount = Math.ceil(keptLines / 2);
      const tailCount = Math.floor(keptLines / 2);
      const head = lines.slice(0, headCount);
      const tail = tailCount > 0 ? lines.slice(-tailCount) : [];
      droppedLines = originalLines - head.length - tail.length;
      const notice = `\n[... ${droppedLines} lines truncated ...]\n`;
      candidate = `${head.join("\n")}${notice}${tail.join("\n")}`;
    }
  }

  // Then enforce UTF-8 byte cap strictly
  if (utf8Bytes(candidate) > maxBytes) {
    const noticeTemplate = (dropped: number) => `\n[... ${dropped} bytes truncated ...]\n`;
    const reserve = utf8Bytes(noticeTemplate(originalBytes));
    const available = maxBytes - reserve;

    if (available <= 0) {
      const clipped = sliceToMaxBytes(text, maxBytes);
      return {
        text: clipped,
        truncated: true,
        droppedBytes: Math.max(0, originalBytes - utf8Bytes(clipped)),
        droppedLines: Math.max(droppedLines, originalLines - clipped.split("\n").length),
        originalBytes,
        originalLines,
      };
    }

    if (mode === "head") {
      const head = sliceToMaxBytes(candidate, available);
      const droppedBytes = Math.max(0, originalBytes - utf8Bytes(head));
      const notice = `\n[... ${droppedBytes} bytes truncated]`;
      const finalHead = sliceToMaxBytes(head, Math.max(0, maxBytes - utf8Bytes(notice)));
      candidate = `${finalHead}${notice}`;
    } else {
      const headBudget = Math.ceil(available / 2);
      const tailBudget = Math.floor(available / 2);
      const head = sliceToMaxBytes(candidate, headBudget);
      const tail = sliceTailToMaxBytes(candidate, tailBudget);
      const keptBytes = utf8Bytes(head) + utf8Bytes(tail);
      const droppedBytes = Math.max(0, originalBytes - keptBytes);
      const notice = noticeTemplate(droppedBytes);
      const remainingForParts = Math.max(0, maxBytes - utf8Bytes(notice));
      const finalHead = sliceToMaxBytes(head, Math.ceil(remainingForParts / 2));
      const finalTail = sliceTailToMaxBytes(tail, Math.floor(remainingForParts / 2));
      candidate = `${finalHead}${notice}${finalTail}`;
    }
  }

  const finalBytes = utf8Bytes(candidate);
  const finalLines = candidate.split("\n").length;
  return {
    text: candidate,
    truncated: true,
    droppedBytes: Math.max(0, originalBytes - finalBytes),
    droppedLines: Math.max(droppedLines, Math.max(0, originalLines - finalLines)),
    originalBytes,
    originalLines,
  };
}
