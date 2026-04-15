/**
 * Compressor Engine — The heart of token savings.
 *
 * Inspired by: headroom (smart truncation), caveman (output style),
 * context-mode (sandbox output capping), entroly (context ingestion).
 *
 * This module provides multiple compression strategies that can be
 * layered together for maximum token reduction.
 */

// ─── Types ───────────────────────────────────────────────────────

export interface CompressResult {
  original: string;
  compressed: string;
  bytesBefore: number;
  bytesAfter: number;
  ratio: number; // 0.0 = no savings, 1.0 = 100% removed
  strategiesApplied: string[];
}

export interface CompressOptions {
  /** Max output bytes before truncation kicks in (default: 8KB) */
  maxOutputBytes?: number;
  /** Number of head lines to keep when truncating */
  headLines?: number;
  /** Number of tail lines to keep when truncating */
  tailLines?: number;
  /** Strip ANSI color codes */
  stripAnsi?: boolean;
  /** Collapse repeated/similar lines */
  collapseRepeats?: boolean;
  /** Remove common filler lines (blank lines, dividers, etc.) */
  removeFiller?: boolean;
  /** Apply caveman-style output compression to assistant messages */
  cavemanMode?: boolean;
}

const DEFAULT_OPTIONS: Required<CompressOptions> = {
  maxOutputBytes: 8192,
  headLines: 30,
  tailLines: 20,
  stripAnsi: true,
  collapseRepeats: true,
  removeFiller: true,
  cavemanMode: false,
};

// ─── ANSI Strip ──────────────────────────────────────────────────

const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]|\x1B\].*?\x07/g;

function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

// ─── Repeat Collapser ────────────────────────────────────────────
// Inspired by headroom's dedup logic: if the same line appears 3+
// times in a row, collapse to "[line] (×N)"

function collapseRepeatedLines(text: string): string {
  const lines = text.split("\n");
  const result: string[] = [];
  let prevLine = "";
  let count = 1;

  for (const line of lines) {
    if (line === prevLine) {
      count++;
    } else {
      if (count > 2) {
        result.push(`  ... (×${count} identical lines)`);
      } else if (count === 2) {
        result.push(prevLine);
      }
      result.push(line);
      prevLine = line;
      count = 1;
    }
  }
  // Flush last group
  if (count > 2) {
    result.push(`  ... (×${count} identical lines)`);
  } else if (count === 2) {
    result.push(prevLine);
  }

  return result.join("\n");
}

// ─── Filler Remover ──────────────────────────────────────────────

const FILLER_PATTERNS = [
  /^[\s─━═─\-=]{4,}$/, // divider lines
  /^\s*$/, // blank lines (we'll keep max 1 consecutive)
  /^npm warn/i, // npm warnings
  /^npm notice/i, // npm notices
  /^Downloading /i, // download progress
  /^\s*\d+\s+(packages?|modules?)\s/i, // "added 163 packages"
  /^npm fund/i, // funding notices
];

function removeFillerLines(text: string): string {
  const lines = text.split("\n");
  const result: string[] = [];
  let lastWasBlank = false;

  for (const line of lines) {
    const isBlank = line.trim() === "";
    if (isBlank) {
      if (!lastWasBlank) result.push("");
      lastWasBlank = true;
      continue;
    }
    lastWasBlank = false;

    const isFiller = FILLER_PATTERNS.some((p) => p.test(line));
    if (!isFiller) {
      result.push(line);
    }
  }

  return result.join("\n");
}

// ─── Smart Truncation ────────────────────────────────────────────
// Inspired by context-mode: keep head + tail, drop the middle.
// This is the single most impactful strategy for massive CLI outputs.

function smartTruncate(
  text: string,
  maxBytes: number,
  headLines: number,
  tailLines: number,
): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(text, "utf-8");
  if (bytes <= maxBytes) {
    return { text, truncated: false };
  }

  const lines = text.split("\n");
  const totalLines = lines.length;

  if (totalLines <= headLines + tailLines + 2) {
    // Not enough lines to meaningfully truncate
    return { text: text.slice(0, maxBytes), truncated: true };
  }

  const head = lines.slice(0, headLines).join("\n");
  const tail = lines.slice(-tailLines).join("\n");
  const droppedCount = totalLines - headLines - tailLines;
  const droppedBytes = bytes - Buffer.byteLength(head, "utf-8") - Buffer.byteLength(tail, "utf-8");

  const marker = `\n\n... [${droppedCount} lines / ${(droppedBytes / 1024).toFixed(1)}KB truncated by Nexus] ...\n\n`;

  return {
    text: head + marker + tail,
    truncated: true,
  };
}

// ─── Caveman Output Compressor ───────────────────────────────────
// Inspired by juliusbrussee/caveman: strip linguistic pleasantries
// from assistant output prompts to save output tokens.

const CAVEMAN_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bI'll\b/g, "I"],
  [/\bI will\b/g, "I"],
  [/\bI would\b/g, "I"],
  [/\bI am going to\b/g, "I"],
  [/\bLet me\b/g, ""],
  [/\bLet's\b/g, ""],
  [/\bplease\b/gi, ""],
  [/\bSure,?\s*/gi, ""],
  [/\bCertainly[!.]?\s*/gi, ""],
  [/\bAbsolutely[!.]?\s*/gi, ""],
  [/\bOf course[!.]?\s*/gi, ""],
  [/\bGreat question[!.]?\s*/gi, ""],
  [/\bThat's a great\b/gi, "Good"],
  [/\bI'd be happy to\b/gi, ""],
  [/\bHere's what I\b/gi, "What I"],
  [/\bI hope this helps[!.]?\s*/gi, ""],
  [/\bFeel free to\b/gi, "Can"],
  [/\bDon't hesitate to\b/gi, "Can"],
  // Collapse multiple spaces
  [/ {2,}/g, " "],
];

function applyCavemanCompression(text: string): string {
  let result = text;
  for (const [pattern, replacement] of CAVEMAN_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }
  return result.trim();
}

// ─── Main Compress Function ──────────────────────────────────────

export function compress(
  input: string,
  options?: CompressOptions,
): CompressResult {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const strategies: string[] = [];
  let text = input;
  const bytesBefore = Buffer.byteLength(text, "utf-8");

  // Strategy 1: Strip ANSI
  if (opts.stripAnsi) {
    const before = text.length;
    text = stripAnsiCodes(text);
    if (text.length < before) strategies.push("strip-ansi");
  }

  // Strategy 2: Remove filler
  if (opts.removeFiller) {
    const before = text.length;
    text = removeFillerLines(text);
    if (text.length < before) strategies.push("remove-filler");
  }

  // Strategy 3: Collapse repeats
  if (opts.collapseRepeats) {
    const before = text.length;
    text = collapseRepeatedLines(text);
    if (text.length < before) strategies.push("collapse-repeats");
  }

  // Strategy 4: Smart truncation (the big gun)
  const truncResult = smartTruncate(
    text,
    opts.maxOutputBytes,
    opts.headLines,
    opts.tailLines,
  );
  text = truncResult.text;
  if (truncResult.truncated) strategies.push("smart-truncate");

  // Strategy 5: Caveman mode
  if (opts.cavemanMode) {
    const before = text.length;
    text = applyCavemanCompression(text);
    if (text.length < before) strategies.push("caveman");
  }

  const bytesAfter = Buffer.byteLength(text, "utf-8");
  const saved = bytesBefore - bytesAfter;
  const ratio = bytesBefore > 0 ? saved / bytesBefore : 0;

  return {
    original: input,
    compressed: text,
    bytesBefore,
    bytesAfter,
    ratio,
    strategiesApplied: strategies,
  };
}
