# Agent Setup

> Developer preview: CLI and MCP connectors are not packaged in the public desktop subscription yet. These source-repo commands remain useful for internal release proof and invited technical testing.

Continuity Layer exposes local project memory to humans and AI agents through the local API, CLI, and MCP server.

Start the API first:

```bash
npm run start
```

The API defaults to:

```text
http://127.0.0.1:8787
```

Override it when needed:

```bash
set CONTINUITY_API_URL=http://127.0.0.1:8787
```

## CLI

Start a coding-agent session from a project folder:

```bash
npm run continuity -- agent-start --path "C:\Users\you\Projects\Astra" --budget small
```

This scans the folder, resolves or tracks the matching Continuity project, refreshes available health/validation memory through the API, and prints a coding-agent packet. If the API is down, use:

```bash
npm run continuity -- packet --path "C:\Users\you\Projects\Astra" --offline --mode coding-agent --budget small
```

List projects:

```bash
npm run continuity -- projects
```

Get a continuity packet:

```bash
npm run continuity -- packet --project "Project name" --budget small
npm run continuity -- packet --project "Project name" --budget small --mode coding-agent
```

Get recent changes:

```bash
npm run continuity -- recent --project "Project name"
```

Find decisions by topic:

```bash
npm run continuity -- decisions --project "Project name" --topic "workflow modules"
```

Get detected checks:

```bash
npm run continuity -- checks --project "Project name"
```

Get latest health report:

```bash
npm run continuity -- health --project "Project name"
```

Inspect grouped project memory:

```bash
npm run continuity -- memory --project "Project name"
```

Record an agent update as a draft:

```bash
npm run continuity -- update --project "Project name" --note "Decision: keep writes review-safe." --source codex
npm run continuity -- update --path "C:\Users\you\Projects\Astra" --note "Implemented PR-native workflow. Tests: pytest passed." --source codex
```

Check API startup and review state:

```bash
npm run continuity -- doctor
npm run continuity -- server status
npm run continuity -- review-status --path "C:\Users\you\Projects\Astra"
```

Write an explicit handoff Markdown file:

```bash
npm run continuity -- handoff --path "C:\Users\you\Projects\Astra" --out "C:\Users\you\Desktop\astra-handoff.md" --offline
```

`handoff` writes only when `--out` is provided. `update --path` creates a review-required draft through the API and does not accept durable memory automatically.

## Scan Hygiene

Scans always downrank or skip heavy/generated folders such as `outputs/`, `build/`, `dist/`, `__pycache__/`, `.pytest_cache/`, `.cache/`, `node_modules/`, `.venv/`, `venv/`, `.next/`, `target/`, and `coverage/`.

Projects can add `.continuityignore` for local scan cleanup:

```text
# Generated artifacts
outputs/
build/
*.pyc
```

The ignore syntax supports blank lines, `#` comments, folder patterns ending in `/`, exact relative paths, and simple `*` globs.

## MCP

Run the stdio MCP server:

```bash
npm run mcp
```

MCP tools:

- `list_projects`
- `get_context_packet`
- `get_recent_changes`
- `get_relevant_decisions`
- `get_detected_checks`
- `get_health_report`
- `get_project_memory`
- `record_project_update`

`get_project_memory` and `get_health_report` are read-only. `record_project_update` creates a pending draft through `/agent-updates`. It never accepts durable memory automatically and never mutates source files.

## Launch Proof

With the app running through `npm run dev`, run:

```bash
npm run proof:launch
```

This scans only `fixtures/azari-continuity-trial`, generates health, fetches packets through CLI and MCP, records draft-only updates through CLI and MCP, and confirms the imported fixture README was not modified.

## Example Agent Prompts

```text
Get a small continuity packet for Azari.
```

```text
Show relevant decisions about workflow modules.
```

```text
Record this update as a draft, don’t accept memory automatically: the desktop app should stay local-first.
```

## Safety Model

- Local-first SQLite-backed project memory.
- Project files are scanned, not silently modified.
- Detected commands are recommended, not auto-run.
- AI or agent writes create reviewable drafts.
- Approved workflow guidance can be used by a human or AI agent to implement changes explicitly.
