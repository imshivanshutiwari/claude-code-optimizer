/**
 * Nexus Daemon — The unified entry point.
 *
 * Boots both the Proxy and the MCP server from a single process.
 * This is the "ONE command" philosophy: `nexus start` does everything.
 */

import { createProxyServer, type ProxyConfig } from "./proxy/server.js";
import { MemoryEngine } from "./memory/engine.js";

export interface NexusConfig {
  proxy: Partial<ProxyConfig>;
  verbose: boolean;
}

const DEFAULT_NEXUS_CONFIG: NexusConfig = {
  proxy: {
    port: 3456,
    targetUrl: "https://api.anthropic.com",
  },
  verbose: false,
};

export async function startNexus(config?: Partial<NexusConfig>): Promise<{
  stop: () => Promise<void>;
}> {
  const cfg = {
    ...DEFAULT_NEXUS_CONFIG,
    ...config,
    proxy: { ...DEFAULT_NEXUS_CONFIG.proxy, ...config?.proxy },
  };

  // ── Boot Proxy ─────────────────────────────────────────────
  const proxy = createProxyServer({
    ...cfg.proxy,
    verbose: cfg.verbose,
  });

  await proxy.start();

  // ── Boot Memory Engine (for proxy-side injection) ──────────
  const memory = new MemoryEngine();

  return {
    stop: async () => {
      await proxy.stop();
      memory.close();
    },
  };
}

// If run directly via `npx tsx src/index.ts`
import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log("🚀 Starting Nexus in standalone mode...");
  startNexus({ verbose: true }).catch(console.error);
}
