/**
 * Nexus MCP Server — Unified Model Context Protocol server.
 *
 * Inspired by: modernops888/mcplex (tool consolidation),
 * doobidoo/MCP-Context-Provider (context rules),
 * doobidoo/mcp-memory-service (persistent memory),
 * ooples/token-optimizer-mcp (intelligent tool mapping).
 *
 * Instead of installing 5 separate MCP servers, this one server provides:
 * 1. Memory tools (store/recall project context)
 * 2. Compressed file reading (smart truncation for large files)
 * 3. Session management (start/end/summarize sessions)
 *
 * Uses the official @modelcontextprotocol/sdk for STDIO transport.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { readFileSync, statSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { MemoryEngine } from "../memory/engine.js";
import { compress } from "../proxy/compressor.js";

// ─── Tool Definitions ────────────────────────────────────────────

const TOOLS = [
  {
    name: "nexus_memory_store",
    description:
      "Store a memory entry (decision, file change, error, or context note) for the current project. Used to persist knowledge across sessions.",
    inputSchema: {
      type: "object" as const,
      properties: {
        category: {
          type: "string",
          enum: ["decision", "file_change", "error", "context"],
          description: "Type of memory to store.",
        },
        content: {
          type: "string",
          description: "The memory content to store.",
        },
        filePath: {
          type: "string",
          description: "Relevant file path (for file_change category).",
        },
      },
      required: ["category", "content"],
    },
  },
  {
    name: "nexus_memory_recall",
    description:
      "Recall stored memories and context from previous sessions for this project. Returns a compact summary instead of re-reading files.",
    inputSchema: {
      type: "object" as const,
      properties: {
        maxEntries: {
          type: "number",
          description: "Maximum memory entries to return (default: 50).",
        },
      },
    },
  },
  {
    name: "nexus_read_file_compressed",
    description:
      "Read a file with smart compression. Large files are automatically truncated with head+tail preservation. Use instead of reading huge files directly.",
    inputSchema: {
      type: "object" as const,
      properties: {
        path: {
          type: "string",
          description: "Absolute or relative file path to read.",
        },
        maxBytes: {
          type: "number",
          description: "Maximum output bytes (default: 8192).",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "nexus_dir_summary",
    description:
      "Get a compact summary of a directory tree. Returns file names, sizes, and types without reading file contents. Much cheaper than listing + reading files individually.",
    inputSchema: {
      type: "object" as const,
      properties: {
        path: {
          type: "string",
          description: "Directory path to summarize.",
        },
        maxDepth: {
          type: "number",
          description: "Maximum directory depth (default: 3).",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "nexus_session_start",
    description: "Start a new Nexus session for the current project. Call at the beginning of a work session.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectPath: {
          type: "string",
          description: "Absolute path to the project root.",
        },
      },
      required: ["projectPath"],
    },
  },
  {
    name: "nexus_session_end",
    description: "End the current Nexus session and generate a summary. Call when wrapping up work.",
    inputSchema: {
      type: "object" as const,
      properties: {
        sessionId: {
          type: "string",
          description: "Session ID returned by nexus_session_start.",
        },
        summary: {
          type: "string",
          description: "Optional manual summary of the session.",
        },
      },
      required: ["sessionId"],
    },
  },
  {
    name: "nexus_stats",
    description: "Get Nexus memory and compression statistics.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
];

// ─── Directory Scanner ───────────────────────────────────────────

function scanDirectory(
  dirPath: string,
  maxDepth: number,
  currentDepth: number = 0,
  prefix: string = "",
): string[] {
  const lines: string[] = [];
  const IGNORED = new Set([
    "node_modules", ".git", ".next", "dist", "build",
    "__pycache__", ".venv", "venv", ".tox", "target",
    ".gradle", ".idea", ".vscode",
  ]);

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => !IGNORED.has(e.name) && !e.name.startsWith("."))
      .sort((a, b) => {
        // Dirs first, then files
        if (a.isDirectory() && !b.isDirectory()) return -1;
        if (!a.isDirectory() && b.isDirectory()) return 1;
        return a.name.localeCompare(b.name);
      });

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const isLast = i === entries.length - 1;
      const connector = isLast ? "└── " : "├── ";
      const childPrefix = isLast ? "    " : "│   ";

      if (entry.isDirectory()) {
        lines.push(`${prefix}${connector}${entry.name}/`);
        if (currentDepth < maxDepth) {
          const childLines = scanDirectory(
            join(dirPath, entry.name),
            maxDepth,
            currentDepth + 1,
            prefix + childPrefix,
          );
          lines.push(...childLines);
        }
      } else {
        try {
          const stats = statSync(join(dirPath, entry.name));
          const sizeStr = stats.size < 1024
            ? `${stats.size}B`
            : stats.size < 1024 * 1024
              ? `${(stats.size / 1024).toFixed(1)}KB`
              : `${(stats.size / 1024 / 1024).toFixed(1)}MB`;
          lines.push(`${prefix}${connector}${entry.name} (${sizeStr})`);
        } catch {
          lines.push(`${prefix}${connector}${entry.name}`);
        }
      }
    }
  } catch (err) {
    lines.push(`${prefix}[error reading directory: ${(err as Error).message}]`);
  }

  return lines;
}

// ─── MCP Server ──────────────────────────────────────────────────

export async function startMcpServer(): Promise<void> {
  const memory = new MemoryEngine();
  let currentSessionId: string | null = null;
  let currentProjectPath: string | null = null;

  const server = new Server(
    {
      name: "claude-nexus",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // List tools
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    switch (name) {
      // ── Memory Store ─────────────────────────────────────────
      case "nexus_memory_store": {
        const category = (args?.category as string) ?? "context";
        const content = (args?.content as string) ?? "";
        const filePath = args?.filePath as string | undefined;

        if (!currentSessionId || !currentProjectPath) {
          return {
            content: [{ type: "text", text: "⚠ No active session. Call nexus_session_start first." }],
          };
        }

        if (category === "file_change" && filePath) {
          memory.storeFileChange(currentProjectPath, currentSessionId, filePath, content);
        } else if (category === "decision") {
          memory.storeDecision(currentProjectPath, currentSessionId, content);
        } else if (category === "error") {
          memory.storeError(currentProjectPath, currentSessionId, content);
        } else {
          memory.store({
            projectPath: currentProjectPath,
            sessionId: currentSessionId,
            category: category as "context",
            content,
          });
        }

        return {
          content: [{ type: "text", text: `✓ Stored ${category} memory.` }],
        };
      }

      // ── Memory Recall ────────────────────────────────────────
      case "nexus_memory_recall": {
        const maxEntries = (args?.maxEntries as number) ?? 50;
        const projectPath = currentProjectPath ?? process.cwd();
        const context = memory.getContextInjection(projectPath, maxEntries);

        return {
          content: [{
            type: "text",
            text: context || "No previous session memories found for this project.",
          }],
        };
      }

      // ── Compressed File Read ─────────────────────────────────
      case "nexus_read_file_compressed": {
        const filePath = args?.path as string;
        const maxBytes = (args?.maxBytes as number) ?? 8192;

        if (!filePath) {
          return {
            content: [{ type: "text", text: "⚠ path is required." }],
          };
        }

        try {
          const absolutePath = resolve(currentProjectPath ?? process.cwd(), filePath);
          const raw = readFileSync(absolutePath, "utf-8");
          const result = compress(raw, { maxOutputBytes: maxBytes });

          const header = result.ratio > 0
            ? `[Nexus: compressed ${(result.ratio * 100).toFixed(0)}% — ${result.bytesBefore}B → ${result.bytesAfter}B]\n\n`
            : "";

          return {
            content: [{ type: "text", text: header + result.compressed }],
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `⚠ Failed to read file: ${(err as Error).message}` }],
          };
        }
      }

      // ── Directory Summary ────────────────────────────────────
      case "nexus_dir_summary": {
        const dirPath = args?.path as string;
        const maxDepth = (args?.maxDepth as number) ?? 3;

        if (!dirPath) {
          return {
            content: [{ type: "text", text: "⚠ path is required." }],
          };
        }

        try {
          const absolutePath = resolve(currentProjectPath ?? process.cwd(), dirPath);
          const lines = scanDirectory(absolutePath, maxDepth);
          return {
            content: [{ type: "text", text: lines.join("\n") }],
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `⚠ Failed to scan directory: ${(err as Error).message}` }],
          };
        }
      }

      // ── Session Start ────────────────────────────────────────
      case "nexus_session_start": {
        const projectPath = (args?.projectPath as string) ?? process.cwd();
        currentProjectPath = projectPath;
        currentSessionId = memory.startSession(projectPath);

        // Auto-inject previous memory
        const context = memory.getContextInjection(projectPath);

        return {
          content: [{
            type: "text",
            text: [
              `✓ Session started: ${currentSessionId}`,
              `Project: ${projectPath}`,
              "",
              context || "No previous session memories.",
            ].join("\n"),
          }],
        };
      }

      // ── Session End ──────────────────────────────────────────
      case "nexus_session_end": {
        const sessionId = (args?.sessionId as string) ?? currentSessionId;
        const summary = args?.summary as string | undefined;

        if (!sessionId) {
          return {
            content: [{ type: "text", text: "⚠ No active session to end." }],
          };
        }

        memory.endSession(sessionId, summary);
        currentSessionId = null;

        return {
          content: [{ type: "text", text: `✓ Session ${sessionId} ended and summarized.` }],
        };
      }

      // ── Stats ────────────────────────────────────────────────
      case "nexus_stats": {
        const stats = memory.getStats();
        return {
          content: [{
            type: "text",
            text: [
              "=== NEXUS STATS ===",
              `Total memories: ${stats.totalMemories}`,
              `Total sessions: ${stats.totalSessions}`,
              `DB size: ${(stats.dbSizeBytes / 1024).toFixed(1)}KB`,
              `Active session: ${currentSessionId ?? "none"}`,
              `Active project: ${currentProjectPath ?? "none"}`,
            ].join("\n"),
          }],
        };
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
        };
    }
  });

  // Start STDIO transport
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
