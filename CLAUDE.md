# CLAUDE.md — Token-Optimized Project Config
# Drop this file into any project root for Claude Code to pick up.
# Inspired by: the best patterns from 27 repos, distilled into one file.

## Project Memory

Use the Nexus MCP server for persistent memory. At session start:
1. Call `nexus_session_start` with the project root path
2. Call `nexus_memory_recall` to get previous session context
3. During work, store key decisions with `nexus_memory_store`
4. End with `nexus_session_end`

## File Reading Rules

- For files > 200 lines: use `nexus_read_file_compressed` instead of reading directly
- For directory exploration: use `nexus_dir_summary` instead of listing + reading
- Search FIRST (`grep`, `ripgrep`), then read only the relevant lines

## Output Rules

- Keep tool outputs under 30 lines when possible
- Use `--no-color` flags on CLI tools
- Pipe long outputs through `head -50` or `tail -20`
- Never dump entire `node_modules` listings

## Token Efficiency

- Don't re-read files you've already analyzed — refer to your notes
- Compress multi-step plans into checklists, not paragraphs
- Skip pleasantries: no "Let me", "I'd be happy to", "Sure!"
- Use bullet points over prose
