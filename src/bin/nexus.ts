#!/usr/bin/env node
/**
 * Nexus CLI — The command-line interface.
 *
 * Commands:
 *   nexus start     — Boot the proxy daemon
 *   nexus mcp       — Start the MCP server (STDIO mode, for Claude config)
 *   nexus install    — Auto-configure Claude Code to use Nexus
 *   nexus stats     — Show compression statistics
 *   nexus uninstall — Remove Nexus from Claude Code config
 */

import { Command } from "commander";
import chalk from "chalk";
import { startNexus } from "../index.js";
import { startMcpServer } from "../mcp/server.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const VERSION = "1.0.0";

const BANNER = `
${chalk.hex("#7C3AED").bold("╔══════════════════════════════════════════════╗")}
${chalk.hex("#7C3AED").bold("║")}  ${chalk.hex("#A78BFA").bold("⚡ CLAUDE NEXUS")} ${chalk.dim("v" + VERSION)}                       ${chalk.hex("#7C3AED").bold("║")}
${chalk.hex("#7C3AED").bold("║")}  ${chalk.dim("The Ultimate Token Optimizer")}                ${chalk.hex("#7C3AED").bold("║")}
${chalk.hex("#7C3AED").bold("║")}  ${chalk.dim("Proxy + MCP + Memory — One Daemon")}           ${chalk.hex("#7C3AED").bold("║")}
${chalk.hex("#7C3AED").bold("╚══════════════════════════════════════════════╝")}
`;

// ─── Claude Code Config Paths ────────────────────────────────────

function getClaudeConfigDir(): string {
  const platform = process.platform;
  if (platform === "win32") {
    return join(process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"), "Claude");
  }
  if (platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Claude");
  }
  return join(homedir(), ".config", "claude");
}

function getClaudeConfigPath(): string {
  return join(getClaudeConfigDir(), "claude_desktop_config.json");
}

// ─── Program ─────────────────────────────────────────────────────

const program = new Command();

program
  .name("nexus")
  .description("Claude Nexus — Unified Claude Code Token Optimizer")
  .version(VERSION);

// ── nexus start ──────────────────────────────────────────────────
program
  .command("start")
  .description("Start the Nexus proxy daemon")
  .option("-p, --port <number>", "Proxy port", "3456")
  .option("-t, --target <url>", "Target API URL", "https://api.anthropic.com")
  .option("-v, --verbose", "Enable verbose logging", false)
  .action(async (options) => {
    console.log(BANNER);

    const port = parseInt(options.port, 10);
    const targetUrl = options.target as string;

    console.log(chalk.dim("  Starting Nexus daemon..."));
    console.log(chalk.dim(`  Proxy:  http://localhost:${port} → ${targetUrl}`));
    console.log();

    const nexus = await startNexus({
      proxy: { port, targetUrl },
      verbose: options.verbose as boolean,
    });

    console.log(chalk.green("  ✓ Proxy server running"));
    console.log();
    console.log(chalk.hex("#A78BFA")("  To use with Claude Code, set:"));
    console.log(chalk.white(`    ANTHROPIC_BASE_URL=http://localhost:${port}`));
    console.log();
    console.log(chalk.dim("  Or run: nexus install"));
    console.log();
    console.log(chalk.dim("  Stats:  curl http://localhost:" + port + "/_nexus/stats"));
    console.log(chalk.dim("  Health: curl http://localhost:" + port + "/_nexus/health"));
    console.log();

    // Graceful shutdown
    const shutdown = async () => {
      console.log(chalk.dim("\n  Shutting down Nexus..."));
      await nexus.stop();
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

// ── nexus mcp ────────────────────────────────────────────────────
program
  .command("mcp")
  .description("Start the MCP server (STDIO mode, used by Claude Code config)")
  .action(async () => {
    // MCP server runs in STDIO mode — no console output
    await startMcpServer();
  });

// ── nexus install ────────────────────────────────────────────────
program
  .command("install")
  .description("Auto-configure Claude Code to use Nexus proxy and MCP server")
  .option("-p, --port <number>", "Proxy port", "3456")
  .action((options) => {
    console.log(BANNER);
    const port = options.port as string;

    // 1. Find the nexus binary path
    const nexusBin = process.argv[1] ?? "nexus";

    // 2. Write/update Claude config
    const configPath = getClaudeConfigPath();
    const configDir = getClaudeConfigDir();

    let config: Record<string, unknown> = {};
    if (existsSync(configPath)) {
      try {
        config = JSON.parse(readFileSync(configPath, "utf-8"));
      } catch {
        console.log(chalk.yellow("  ⚠ Could not parse existing config, creating new one."));
      }
    } else {
      if (!existsSync(configDir)) {
        mkdirSync(configDir, { recursive: true });
      }
    }

    // Add MCP server config
    const mcpServers = (config["mcpServers"] ?? {}) as Record<string, unknown>;
    mcpServers["claude-nexus"] = {
      command: "npx",
      args: ["tsx", nexusBin, "mcp"],
    };
    config["mcpServers"] = mcpServers;

    writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

    console.log(chalk.green("  ✓ Claude Code config updated:"));
    console.log(chalk.dim(`    ${configPath}`));
    console.log();
    console.log(chalk.hex("#A78BFA")("  MCP server 'claude-nexus' registered."));
    console.log();
    console.log(chalk.hex("#A78BFA")("  To also use the proxy, add this to your shell profile:"));
    console.log(chalk.white(`    export ANTHROPIC_BASE_URL=http://localhost:${port}`));
    console.log();
    console.log(chalk.dim("  Then run: nexus start"));
  });

// ── nexus uninstall ──────────────────────────────────────────────
program
  .command("uninstall")
  .description("Remove Nexus from Claude Code config")
  .action(() => {
    const configPath = getClaudeConfigPath();

    if (!existsSync(configPath)) {
      console.log(chalk.yellow("  No Claude Code config found."));
      return;
    }

    try {
      const config = JSON.parse(readFileSync(configPath, "utf-8"));
      const mcpServers = config["mcpServers"] ?? {};
      delete mcpServers["claude-nexus"];
      config["mcpServers"] = mcpServers;

      writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
      console.log(chalk.green("  ✓ Nexus removed from Claude Code config."));
      console.log(chalk.dim("  Remember to unset ANTHROPIC_BASE_URL if you set it."));
    } catch (err) {
      console.error(chalk.red("  ✗ Error:"), (err as Error).message);
    }
  });

// ── nexus stats ──────────────────────────────────────────────────
program
  .command("stats")
  .description("Show Nexus memory and session statistics")
  .action(async () => {
    console.log(BANNER);

    const { MemoryEngine } = await import("../memory/engine.js");
    const memory = new MemoryEngine();
    const stats = memory.getStats();
    memory.close();

    console.log(chalk.hex("#A78BFA")("  Memory Statistics:"));
    console.log(`    Total memories:  ${stats.totalMemories}`);
    console.log(`    Total sessions:  ${stats.totalSessions}`);
    console.log(`    Database size:   ${(stats.dbSizeBytes / 1024).toFixed(1)}KB`);
    console.log();

    // Try to get proxy stats
    try {
      const res = await fetch("http://localhost:3456/_nexus/health");
      const data = await res.json() as Record<string, unknown>;
      const proxyStats = data["stats"] as Record<string, unknown> | undefined;
      console.log(chalk.hex("#A78BFA")("  Proxy Statistics:"));
      console.log(`    Requests:        ${proxyStats?.["requests"] ?? "N/A"}`);
      console.log(`    Bytes saved:     ${proxyStats?.["bytesSaved"] ?? "N/A"}`);
      console.log(`    Compression:     ${proxyStats?.["compressionRatio"] ?? "N/A"}`);
    } catch {
      console.log(chalk.dim("  Proxy not running (start with: nexus start)"));
    }
  });

program.parse();
