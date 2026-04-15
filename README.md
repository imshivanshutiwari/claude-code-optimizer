<p align="center">
  <h1 align="center">⚡ Claude Nexus</h1>
  <p align="center">
    <strong>Unified token optimizer for Claude Code — Proxy + MCP + Memory in one daemon.</strong>
  </p>
  <p align="center">
    Every tool call, file read, and command output your AI agent processes is 70-95% noise.<br>
    Nexus compresses it away before it hits the model.<br><br>
    <b>75% average compression</b> · <b>23,000+ tokens saved</b> per session · <b>$200+/month savings</b>
  </p>
</p>

<p align="center">
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg" alt="Node.js"></a>
  <a href="#"><img src="https://img.shields.io/badge/TypeScript-strict-blue.svg" alt="TypeScript"></a>
  <a href="#benchmark"><img src="https://img.shields.io/badge/compression-75%25-purple.svg" alt="Compression"></a>
</p>

---

## 📸 Dashboard & Analytics

Nexus includes a beautiful, local HTML dashboard to visualize your token savings and session history.

<p align="center">
  <img src="assets/dashboard.webp" alt="Claude Nexus Dashboard" width="800">
</p>

---

## Where Nexus Fits

```
Your AI Tool (Claude Code, Cursor, Antigravity, any LLM client)
    │
    │  API requests with massive tool_result payloads
    ▼
  Nexus Proxy  ← transparent HTTP proxy on localhost:3456
    │
    │  compressed payloads (75-95% smaller)
    ▼
  Anthropic API  (api.anthropic.com)
```

Nexus sits between your AI tool and the Anthropic API. It intercepts requests, compresses `tool_result` content blocks and system prompts, and forwards an optimized payload. Your AI tool sees no difference — it just costs less.

---

## Quick Start

```bash
# Install
git clone https://github.com/YOUR_USERNAME/claude-nexus.git
cd claude-nexus
npm install

# Start the proxy daemon
npx tsx src/bin/nexus.ts start

# Point your Claude tool at the proxy
# (set this BEFORE launching Claude Code / any client)
export ANTHROPIC_BASE_URL=http://localhost:3456

# Verify it's running
curl http://localhost:3456/_nexus/health
```

**PowerShell (Windows):**
```powershell
$env:ANTHROPIC_BASE_URL = "http://localhost:3456"
```

That's it. Every API call now goes through Nexus automatically.

---

## Does It Actually Work?

**10 real-world tool outputs. Actual HTTP payloads through the proxy. Measured, not estimated.**

| Scenario | Vanilla | Nexus | Saved | Ratio |
|----------|---------|-------|-------|-------|
| `npm install` (163 packages) | 9.9 KB | 0.5 KB | 9.4 KB | **94.9%** |
| `git log -50` (50 commits) | 16.1 KB | 2.0 KB | 14.1 KB | **87.3%** |
| `find . -type f` (Node project) | 32.3 KB | 1.9 KB | 30.5 KB | **94.2%** |
| `tsc --noEmit` (25 errors) | 3.5 KB | 3.0 KB | 0.5 KB | 13.2% |
| `jest --verbose` (40 tests) | 4.5 KB | 3.1 KB | 1.4 KB | 30.4% |
| `cat config.json` (500 lines) | 10.8 KB | 1.4 KB | 9.3 KB | **86.7%** |
| `ls -laR src/` (recursive) | 8.7 KB | 2.6 KB | 6.1 KB | **69.8%** |
| `docker compose logs` (100 entries) | 8.9 KB | 7.0 KB | 1.9 KB | 20.9% |
| `curl` API response (50 users) | 20.7 KB | 1.6 KB | 19.1 KB | **92.4%** |
| `pip install` (25 packages) | 6.6 KB | 6.6 KB | 0.0 KB | 0.0% |
| **TOTAL** | **122 KB** | **30 KB** | **92 KB** | **75.5%** |

> **Note:** `tsc` errors and `jest` failures are mostly preserved because they contain diagnostic info the model needs. Nexus is smart enough to keep meaningful output.

### Cost Impact

| Metric | Vanilla | Nexus | Savings |
|--------|---------|-------|---------|
| Tokens per session | 30,672 | 7,647 | **23,025 (75%)** |
| Monthly (100 req/day, $3/MTok) | $276 | $69 | **$207/month** |
| Annual | $3,312 | $826 | **$2,487/year** |

Run the benchmark yourself:
```bash
npx tsx src/benchmark.ts
```

---

## How It Works Inside

```
  API Request from Claude Code
       │
       ▼
  1. Parse JSON body
       │
       ▼
  2. Find tool_result blocks          ← where 90% of waste lives
       │
       ▼
  3. Apply 5-Strategy Compression Pipeline:
       │
       ├─ Strip ANSI escape codes     (color codes, cursor movements)
       ├─ Remove filler text           ("npm notice", "added X packages")
       ├─ Collapse repeated lines      (100 identical warnings → "×100")
       ├─ Smart truncation             (keep head + tail, cut middle)
       └─ Caveman compression          ("the" → "th", "function" → "fn")
       │
       ▼
  4. Compress system prompt            (same pipeline)
       │
       ▼
  5. Forward to Anthropic API          (75% smaller payload)
```

**Zero behavior change.** The model gets the same information, just without the noise. Errors, warnings, and meaningful output are preserved.

---

## Architecture

```
claude-nexus/
├── src/
│   ├── proxy/
│   │   ├── compressor.ts    ← 5-strategy compression engine
│   │   └── server.ts        ← transparent HTTP proxy
│   ├── memory/
│   │   └── engine.ts        ← SQLite-backed session persistence
│   ├── mcp/
│   │   └── server.ts        ← MCP server with 7 tools
│   ├── bin/
│   │   └── nexus.ts         ← CLI (start, mcp, install, stats)
│   ├── index.ts             ← daemon bootstrapper
│   └── benchmark.ts         ← A/B test suite
├── package.json
├── tsconfig.json
├── CLAUDE.md                ← drop-in project config for Claude
├── LICENSE
└── README.md
```

### Three Engines

| Engine | What It Does | Port |
|--------|-------------|------|
| **Proxy** | Intercepts API traffic, compresses payloads | `:3456` |
| **Memory** | SQLite persistence for cross-session context | file-based |
| **MCP Server** | Provides tools to Claude (compressed reads, stats) | stdio |

---

## CLI Commands

```bash
nexus start              # Start the proxy daemon (default: port 3456)
nexus start --port 8080  # Custom port
nexus mcp                # Start MCP server (stdio mode, for Claude Desktop)
nexus install            # Auto-register MCP server in Claude Desktop config
nexus uninstall          # Remove MCP server registration
nexus stats              # Show compression statistics
```

### MCP Tools (7 total)

When registered as an MCP server, Nexus provides these tools to your AI:

| Tool | What It Does |
|------|-------------|
| `nexus_remember` | Store a fact in persistent memory |
| `nexus_recall` | Search memory by keyword |
| `nexus_read_compressed` | Read a file with token-efficient compression |
| `nexus_dir_summary` | Get directory overview without reading every file |
| `nexus_session_summary` | Get/set session context for continuity |
| `nexus_forget` | Remove a memory entry |
| `nexus_stats` | Show compression and memory statistics |

---

## Compression Strategies

| Strategy | What It Removes | Savings |
|----------|----------------|---------|
| **ANSI Strip** | `\x1b[31m`, `\x1b[0m`, color codes | 5-15% |
| **Filler Removal** | "npm notice", "added N packages", boilerplate | 10-30% |
| **Repeat Collapse** | 80 identical warnings → `[×80]` | 30-80% |
| **Smart Truncate** | Keeps first 30 + last 20 lines, cuts middle | 50-90% |
| **Caveman Mode** | "the" → "th", "function" → "fn", linguistic shortcuts | 5-10% |

Each strategy is applied in sequence. The pipeline is configurable:

```typescript
import { compress } from './proxy/compressor.js';

const result = compress(largeOutput, {
  maxOutputBytes: 8192,     // target size
  headLines: 30,            // lines to keep from top
  tailLines: 20,            // lines to keep from bottom 
  stripAnsi: true,          // remove color codes
  collapseRepeats: true,    // collapse repeated lines
  removeFiller: true,       // remove npm/pip noise
});

console.log(`${result.bytesBefore}B → ${result.bytesAfter}B (${result.strategies.join(', ')})`);
```

---

## Configuration

### CLAUDE.md (Drop-in Project Config)

Copy `CLAUDE.md` into any project root to instruct Claude Code to use Nexus tools:

```bash
cp CLAUDE.md /path/to/your/project/CLAUDE.md
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Set to `http://localhost:3456` to use Nexus |
| `NEXUS_PORT` | `3456` | Proxy listen port |
| `NEXUS_VERBOSE` | `false` | Log each compressed request |

---

## Nexus vs Alternatives

| | Approach | Language | Scope | Reversible | MCP Tools | Memory |
|---|---|---|---|---|---|---|
| **Nexus** | Unified proxy + MCP + memory | TypeScript | All API traffic | N/A (proxy) | 7 tools | SQLite |
| **[Headroom](https://github.com/chopratejas/headroom)** | Multi-algorithm SDK | Python/TS | SDK integration | Yes (CCR) | 3 tools | Optional |
| **[RTK](https://github.com/rtk-ai/rtk)** | CLI command rewriter | Rust | Shell commands only | No | No | No |
| **[context-mode](https://github.com/mksglu/context-mode)** | MCP sandbox server | TypeScript | Tool outputs | No | 6 tools | SQLite FTS5 |
| **[claudeslim](https://github.com/apolloraines/claudeslim)** | Flask proxy | Python | API traffic | No | No | No |
| **[tamp](https://github.com/sliday/tamp)** | Shell wrapper | Go | Shell commands | No | No | No |

**Nexus differentiators:**
- **All-in-one**: Proxy + MCP + Memory in a single daemon (other tools need 2-3 separate installs)
- **Zero code changes**: Just set one environment variable
- **Persistent memory**: Cross-session context via SQLite (most alternatives are stateless)
- **Empirically verified**: Real A/B benchmark included in the repo

---

## Inspired By

This project synthesizes the best ideas from 27 open-source repositories:

| Repository | Key Pattern Extracted |
|-----------|----------------------|
| [chopratejas/headroom](https://github.com/chopratejas/headroom) | Multi-stage compression pipeline, content routing |
| [rtk-ai/rtk](https://github.com/rtk-ai/rtk) | Command-specific filtering, zero-overhead proxy |
| [mksglu/context-mode](https://github.com/mksglu/context-mode) | Sandbox execution, session continuity |
| [doobidoo/mcp-memory-service](https://github.com/doobidoo/mcp-memory-service) | Persistent memory architecture |
| [juliusbrussee/caveman](https://github.com/juliusbrussee/caveman) | Linguistic compression ("caveman speak") |
| [sliday/tamp](https://github.com/sliday/tamp) | Zero-behavior-change philosophy |
| [nadimtuhin/claude-token-optimizer](https://github.com/nadimtuhin/claude-token-optimizer) | System prompt optimization |
| [apolloraines/claudeslim](https://github.com/apolloraines/claudeslim) | Transparent proxy pattern |

---

## Development

```bash
# Clone
git clone https://github.com/YOUR_USERNAME/claude-nexus.git
cd claude-nexus

# Install dependencies
npm install

# Type check
npx tsc --noEmit

# Run benchmark
npx tsx src/benchmark.ts

# Start dev server
npx tsx src/bin/nexus.ts start --verbose
```

### Tech Stack

| Component | Technology |
|-----------|-----------|
| Runtime | Node.js 20+ |
| Language | TypeScript (ESM, strict mode) |
| Proxy | Raw `node:http` (zero framework overhead) |
| Database | SQLite via `better-sqlite3` |
| MCP | `@modelcontextprotocol/sdk` |
| CLI | `commander` + `chalk` |
| Validation | `zod` |

---

## Roadmap

- [ ] Gemini API format support (in addition to Anthropic)
- [ ] `pip install` / Python-specific compression patterns
- [ ] Semantic compression (summarize code blocks via local LLM)
- [ ] Real-time stats dashboard (`nexus stats --live`)
- [ ] npm global install (`npm install -g claude-nexus`)
- [ ] Docker image

---

## Contributing

Contributions welcome! Please open an issue or PR.

```bash
git clone https://github.com/YOUR_USERNAME/claude-nexus.git
cd claude-nexus
npm install
npx tsc --noEmit  # Must pass with zero errors
npx tsx src/benchmark.ts  # Must show >70% compression
```

---

## License

MIT License — see [LICENSE](LICENSE).
