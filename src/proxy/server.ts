/**
 * Nexus Proxy Server — Intercepts Claude Code ↔ Anthropic API traffic.
 *
 * Inspired by: rtk-ai/rtk (fast binary proxy), sliday/tamp (zero-behavior-change),
 * chopratejas/headroom (tool output compression), apolloraines/claudeslim (Flask proxy).
 *
 * This is a transparent HTTP proxy that sits between Claude Code CLI and the
 * Anthropic API. It intercepts request/response payloads and applies compression
 * to tool_result content blocks before they enter the model's context window.
 *
 * Architecture (following nodejs-best-practices skill):
 * - Controller layer: HTTP handling (this file)
 * - Service layer: Compression logic (compressor.ts)
 * - No framework dependency: raw Node.js http for maximum performance
 */

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { URL } from "node:url";
import { compress, type CompressOptions } from "./compressor.js";

// ─── Types ───────────────────────────────────────────────────────

interface ProxyStats {
  totalRequests: number;
  totalBytesBefore: number;
  totalBytesAfter: number;
  totalTokensSaved: number;
  startedAt: Date;
}

interface ContentBlock {
  type: string;
  text?: string;
  content?: string | ContentBlock[];
  tool_use_id?: string;
  [key: string]: unknown;
}

interface Message {
  role: string;
  content: string | ContentBlock[];
}

interface AnthropicRequestBody {
  model?: string;
  messages?: Message[];
  system?: string | Array<{ type: string; text: string }>;
  [key: string]: unknown;
}

// ─── Proxy Configuration ─────────────────────────────────────────

export interface ProxyConfig {
  /** Local port to listen on */
  port: number;
  /** Target API base URL */
  targetUrl: string;
  /** Compression options */
  compressOptions?: CompressOptions;
  /** Whether to log each request */
  verbose?: boolean;
}

const DEFAULT_CONFIG: ProxyConfig = {
  port: 3456,
  targetUrl: "https://api.anthropic.com",
  compressOptions: {
    maxOutputBytes: 8192,
    headLines: 30,
    tailLines: 20,
    stripAnsi: true,
    collapseRepeats: true,
    removeFiller: true,
  },
  verbose: false,
};

// ─── Message Compression ─────────────────────────────────────────
// Compress tool_result content blocks in the messages array.
// This is where the real token savings happen — tool outputs from
// commands like `npm install`, `git log`, `find .` etc. can be 
// thousands of lines that the model has to read.

function compressMessages(
  messages: Message[],
  opts: CompressOptions,
): { messages: Message[]; totalSaved: number } {
  let totalSaved = 0;

  const compressed = messages.map((msg) => {
    if (msg.role !== "user") return msg;
    if (typeof msg.content === "string") return msg;
    if (!Array.isArray(msg.content)) return msg;

    const newContent = msg.content.map((block) => {
      // Only compress tool_result blocks
      if (block.type !== "tool_result") return block;

      // Handle string content
      if (typeof block.content === "string" && block.content.length > 500) {
        const result = compress(block.content, opts);
        totalSaved += result.bytesBefore - result.bytesAfter;
        return { ...block, content: result.compressed };
      }

      // Handle array content (nested content blocks)
      if (Array.isArray(block.content)) {
        const newInner = block.content.map((inner) => {
          if (inner.type === "text" && typeof inner.text === "string" && inner.text.length > 500) {
            const result = compress(inner.text, opts);
            totalSaved += result.bytesBefore - result.bytesAfter;
            return { ...inner, text: result.compressed };
          }
          return inner;
        });
        return { ...block, content: newInner };
      }

      return block;
    });

    return { ...msg, content: newContent };
  });

  return { messages: compressed, totalSaved };
}

// ─── System Prompt Optimization ──────────────────────────────────
// Inspired by nadimtuhin/claude-token-optimizer: restructure the
// system prompt to be more token-efficient.

function compressSystemPrompt(
  system: string | Array<{ type: string; text: string }>,
  opts: CompressOptions,
): { system: string | Array<{ type: string; text: string }>; saved: number } {
  if (typeof system === "string") {
    if (system.length < 500) return { system, saved: 0 };
    const result = compress(system, { ...opts, removeFiller: true, collapseRepeats: true });
    return { system: result.compressed, saved: result.bytesBefore - result.bytesAfter };
  }

  let totalSaved = 0;
  const compressed = system.map((block) => {
    if (block.type === "text" && block.text.length > 500) {
      const result = compress(block.text, opts);
      totalSaved += result.bytesBefore - result.bytesAfter;
      return { ...block, text: result.compressed };
    }
    return block;
  });

  return { system: compressed, saved: totalSaved };
}

// ─── Request Body Processing ─────────────────────────────────────

function processRequestBody(
  body: AnthropicRequestBody,
  opts: CompressOptions,
): { body: AnthropicRequestBody; totalSaved: number } {
  let totalSaved = 0;

  // Compress messages (tool_result blocks)
  if (body.messages && Array.isArray(body.messages)) {
    const { messages, totalSaved: msgSaved } = compressMessages(body.messages, opts);
    body.messages = messages;
    totalSaved += msgSaved;
  }

  // Compress system prompt
  if (body.system) {
    const { system, saved } = compressSystemPrompt(body.system, opts);
    body.system = system;
    totalSaved += saved;
  }

  return { body, totalSaved };
}

// ─── Proxy Server ────────────────────────────────────────────────

export function createProxyServer(config?: Partial<ProxyConfig>) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const targetUrl = new URL(cfg.targetUrl);

  const stats: ProxyStats = {
    totalRequests: 0,
    totalBytesBefore: 0,
    totalBytesAfter: 0,
    totalTokensSaved: 0,
    startedAt: new Date(),
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // Health check endpoint
    if (req.url === "/_nexus/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        uptime: Math.floor((Date.now() - stats.startedAt.getTime()) / 1000),
        stats: {
          requests: stats.totalRequests,
          bytesSaved: stats.totalBytesBefore - stats.totalBytesAfter,
          compressionRatio: stats.totalBytesBefore > 0
            ? ((stats.totalBytesBefore - stats.totalBytesAfter) / stats.totalBytesBefore * 100).toFixed(1) + "%"
            : "0%",
        },
      }));
      return;
    }

    // Stats endpoint
    if (req.url === "/_nexus/stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(stats, null, 2));
      return;
    }

    stats.totalRequests++;

    // Collect request body
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    let rawBody = Buffer.concat(chunks);
    let totalSaved = 0;

    // Only process /v1/messages POST requests (the main API call)
    const isMessagesEndpoint = req.url?.includes("/v1/messages") && req.method === "POST";

    if (isMessagesEndpoint && rawBody.length > 0) {
      try {
        const parsed: AnthropicRequestBody = JSON.parse(rawBody.toString("utf-8"));
        const bytesBefore = rawBody.length;
        stats.totalBytesBefore += bytesBefore;

        const { body: processedBody, totalSaved: saved } = processRequestBody(
          parsed,
          cfg.compressOptions ?? {},
        );
        totalSaved = saved;

        rawBody = Buffer.from(JSON.stringify(processedBody), "utf-8");
        stats.totalBytesAfter += rawBody.length;

        if (cfg.verbose && saved > 0) {
          const pct = ((saved / bytesBefore) * 100).toFixed(1);
          console.log(`  ⚡ Nexus: compressed ${(saved / 1024).toFixed(1)}KB (${pct}%) from request`);
        }
      } catch {
        // If JSON parsing fails, pass through unchanged
        stats.totalBytesAfter += rawBody.length;
      }
    } else {
      stats.totalBytesAfter += rawBody.length;
    }

    // Forward to Anthropic API
    const isHttps = targetUrl.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;

    const proxyHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (key.toLowerCase() === "host") continue;
      if (key.toLowerCase() === "content-length") {
        proxyHeaders[key] = String(rawBody.length);
        continue;
      }
      if (typeof value === "string") proxyHeaders[key] = value;
      if (Array.isArray(value)) proxyHeaders[key] = value.join(", ");
    }

    const proxyReq = requestFn(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: req.url,
        method: req.method,
        headers: proxyHeaders,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      },
    );

    proxyReq.on("error", (err) => {
      console.error("  ✗ Nexus proxy error:", err.message);
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Proxy error", message: err.message }));
    });

    proxyReq.write(rawBody);
    proxyReq.end();
  });

  return {
    server,
    stats,
    start: () => {
      return new Promise<void>((resolve) => {
        server.listen(cfg.port, () => {
          resolve();
        });
      });
    },
    stop: () => {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
