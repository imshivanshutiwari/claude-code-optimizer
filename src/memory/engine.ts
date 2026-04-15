/**
 * Nexus Memory Engine — Persistent cross-session project memory.
 *
 * Inspired by: doobidoo/mcp-memory-service (SQLite + embeddings),
 * thedotmack/claude-mem (session compression + injection),
 * tirth8205/code-review-graph (knowledge graph approach).
 *
 * Instead of Claude re-reading 50 files every time you start a new session,
 * the Memory Engine stores a compact summary of what was done, what files
 * were touched, and what decisions were made. On next session boot, this
 * tiny summary is injected into context instead of massive file reads.
 *
 * Uses SQLite (via better-sqlite3) for zero-config persistence.
 */

import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

// ─── Types ───────────────────────────────────────────────────────

export interface MemoryEntry {
  id?: number;
  projectPath: string;
  sessionId: string;
  timestamp: string;
  category: "decision" | "file_change" | "error" | "summary" | "context";
  content: string;
  metadata?: string; // JSON string for extra data
}

export interface SessionSummary {
  sessionId: string;
  projectPath: string;
  startTime: string;
  endTime: string;
  entriesCount: number;
  summary: string;
  filesChanged: string[];
  decisions: string[];
}

// ─── Database Setup ──────────────────────────────────────────────

function getDbPath(): string {
  const nexusDir = join(homedir(), ".nexus");
  if (!existsSync(nexusDir)) {
    mkdirSync(nexusDir, { recursive: true });
  }
  return join(nexusDir, "memory.db");
}

function initDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath);

  // WAL mode for better concurrent read performance
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_path TEXT NOT NULL,
      session_id TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      category TEXT NOT NULL CHECK (category IN ('decision', 'file_change', 'error', 'summary', 'context')),
      content TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project_path);
    CREATE INDEX IF NOT EXISTS idx_memories_session ON memories(session_id);
    CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
    CREATE INDEX IF NOT EXISTS idx_memories_timestamp ON memories(timestamp DESC);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL,
      start_time TEXT NOT NULL DEFAULT (datetime('now')),
      end_time TEXT,
      summary TEXT,
      files_changed TEXT, -- JSON array
      decisions TEXT,     -- JSON array
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_path);
    CREATE INDEX IF NOT EXISTS idx_sessions_active ON sessions(is_active);
  `);

  return db;
}

// ─── Memory Engine Class ─────────────────────────────────────────

export class MemoryEngine {
  private db: Database.Database;
  private currentSessionId: string | null = null;

  constructor(dbPath?: string) {
    this.db = initDatabase(dbPath ?? getDbPath());
  }

  // ── Session Management ───────────────────────────────────────

  startSession(projectPath: string): string {
    const sessionId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    
    // Close any active sessions for this project
    this.db.prepare(`
      UPDATE sessions SET is_active = 0, end_time = datetime('now')
      WHERE project_path = ? AND is_active = 1
    `).run(projectPath);

    // Start new session
    this.db.prepare(`
      INSERT INTO sessions (id, project_path) VALUES (?, ?)
    `).run(sessionId, projectPath);

    this.currentSessionId = sessionId;
    return sessionId;
  }

  endSession(sessionId: string, summary?: string): void {
    const filesChanged = this.getFilesChanged(sessionId);
    const decisions = this.getDecisions(sessionId);

    this.db.prepare(`
      UPDATE sessions
      SET is_active = 0,
          end_time = datetime('now'),
          summary = ?,
          files_changed = ?,
          decisions = ?
      WHERE id = ?
    `).run(
      summary ?? this.generateAutoSummary(sessionId),
      JSON.stringify(filesChanged),
      JSON.stringify(decisions),
      sessionId,
    );

    if (this.currentSessionId === sessionId) {
      this.currentSessionId = null;
    }
  }

  // ── Memory Storage ───────────────────────────────────────────

  store(entry: Omit<MemoryEntry, "id" | "timestamp">): number {
    const result = this.db.prepare(`
      INSERT INTO memories (project_path, session_id, category, content, metadata)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      entry.projectPath,
      entry.sessionId,
      entry.category,
      entry.content,
      entry.metadata ?? null,
    );

    return Number(result.lastInsertRowid);
  }

  storeFileChange(projectPath: string, sessionId: string, filePath: string, description: string): void {
    this.store({
      projectPath,
      sessionId,
      category: "file_change",
      content: `${filePath}: ${description}`,
      metadata: JSON.stringify({ file: filePath }),
    });
  }

  storeDecision(projectPath: string, sessionId: string, decision: string): void {
    this.store({
      projectPath,
      sessionId,
      category: "decision",
      content: decision,
    });
  }

  storeError(projectPath: string, sessionId: string, error: string): void {
    this.store({
      projectPath,
      sessionId,
      category: "error",
      content: error,
    });
  }

  // ── Memory Retrieval ─────────────────────────────────────────

  /**
   * Get the context injection string for a new session.
   * This is the tiny summary that replaces 50 file reads.
   */
  getContextInjection(projectPath: string, maxEntries: number = 50): string {
    // Get last 3 session summaries
    const sessions = this.db.prepare(`
      SELECT id, start_time, end_time, summary, files_changed, decisions
      FROM sessions
      WHERE project_path = ? AND is_active = 0 AND summary IS NOT NULL
      ORDER BY end_time DESC
      LIMIT 3
    `).all(projectPath) as Array<{
      id: string;
      start_time: string;
      end_time: string;
      summary: string;
      files_changed: string;
      decisions: string;
    }>;

    if (sessions.length === 0) {
      return ""; // No previous sessions
    }

    const parts: string[] = [
      "=== NEXUS PROJECT MEMORY ===",
      `Project: ${projectPath}`,
      `Previous sessions: ${sessions.length}`,
      "",
    ];

    for (const session of sessions) {
      parts.push(`--- Session (${session.start_time} → ${session.end_time}) ---`);
      parts.push(session.summary);

      try {
        const files = JSON.parse(session.files_changed || "[]") as string[];
        if (files.length > 0) {
          parts.push(`Files changed: ${files.join(", ")}`);
        }
      } catch { /* ignore parse errors */ }

      try {
        const decisions = JSON.parse(session.decisions || "[]") as string[];
        if (decisions.length > 0) {
          parts.push(`Key decisions: ${decisions.join("; ")}`);
        }
      } catch { /* ignore parse errors */ }

      parts.push("");
    }

    // Get recent errors (they're valuable context)
    const recentErrors = this.db.prepare(`
      SELECT content FROM memories
      WHERE project_path = ? AND category = 'error'
      ORDER BY timestamp DESC
      LIMIT 5
    `).all(projectPath) as Array<{ content: string }>;

    if (recentErrors.length > 0) {
      parts.push("--- Recent Errors (watch for these) ---");
      for (const err of recentErrors) {
        parts.push(`⚠ ${err.content}`);
      }
    }

    parts.push("=== END NEXUS MEMORY ===");

    return parts.join("\n");
  }

  // ── Helper Methods ───────────────────────────────────────────

  private getFilesChanged(sessionId: string): string[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT json_extract(metadata, '$.file') as file
      FROM memories
      WHERE session_id = ? AND category = 'file_change' AND metadata IS NOT NULL
    `).all(sessionId) as Array<{ file: string | null }>;

    return rows.filter((r) => r.file !== null).map((r) => r.file!);
  }

  private getDecisions(sessionId: string): string[] {
    const rows = this.db.prepare(`
      SELECT content FROM memories
      WHERE session_id = ? AND category = 'decision'
      ORDER BY timestamp ASC
    `).all(sessionId) as Array<{ content: string }>;

    return rows.map((r) => r.content);
  }

  private generateAutoSummary(sessionId: string): string {
    const counts = this.db.prepare(`
      SELECT category, COUNT(*) as cnt
      FROM memories
      WHERE session_id = ?
      GROUP BY category
    `).all(sessionId) as Array<{ category: string; cnt: number }>;

    const countMap = new Map(counts.map((c) => [c.category, c.cnt]));
    const parts: string[] = [];

    const fileCount = countMap.get("file_change") ?? 0;
    const decisionCount = countMap.get("decision") ?? 0;
    const errorCount = countMap.get("error") ?? 0;

    if (fileCount > 0) parts.push(`${fileCount} files modified`);
    if (decisionCount > 0) parts.push(`${decisionCount} decisions made`);
    if (errorCount > 0) parts.push(`${errorCount} errors encountered`);

    return parts.length > 0
      ? `Session activity: ${parts.join(", ")}.`
      : "Minimal session activity.";
  }

  // ── Cleanup ──────────────────────────────────────────────────

  /**
   * Prune old memories to prevent unbounded growth.
   * Keeps the last N sessions per project.
   */
  prune(projectPath: string, keepSessions: number = 10): number {
    const oldSessions = this.db.prepare(`
      SELECT id FROM sessions
      WHERE project_path = ? AND is_active = 0
      ORDER BY end_time DESC
      LIMIT -1 OFFSET ?
    `).all(projectPath, keepSessions) as Array<{ id: string }>;

    if (oldSessions.length === 0) return 0;

    const ids = oldSessions.map((s) => s.id);
    const placeholders = ids.map(() => "?").join(",");

    const deleted = this.db.prepare(`
      DELETE FROM memories WHERE session_id IN (${placeholders})
    `).run(...ids);

    this.db.prepare(`
      DELETE FROM sessions WHERE id IN (${placeholders})
    `).run(...ids);

    return deleted.changes;
  }

  getStats(): { totalMemories: number; totalSessions: number; dbSizeBytes: number } {
    const memories = this.db.prepare("SELECT COUNT(*) as cnt FROM memories").get() as { cnt: number };
    const sessions = this.db.prepare("SELECT COUNT(*) as cnt FROM sessions").get() as { cnt: number };

    const dbPath = this.db.name;
    let dbSize = 0;
    try {
      const { statSync } = require("node:fs");
      dbSize = statSync(dbPath).size;
    } catch { /* ignore */ }

    return {
      totalMemories: memories.cnt,
      totalSessions: sessions.cnt,
      dbSizeBytes: dbSize,
    };
  }

  close(): void {
    this.db.close();
  }
}
