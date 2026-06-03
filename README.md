# Continuity Layer

A local-first project continuity and coherence layer for long-running, evolving work.

Continuity Layer tracks not just what changed, but why it changed: decisions, branches, checks, drift risks, project health, and compact continuity packets for people or agents who need to resume work without rereading an entire project history.

## What This Is

- A standalone local web app and API service.
- A SQLite-backed memory/coherence layer for complex projects.
- A visible Memory tab for active, pending, archived, and sourced project memory.
- A Decision Review tab where pending why-layer suggestions can be approved or dismissed one at a time.
- A project discovery tool that can scan folders, detect checks, and create reviewable project memory drafts.
- A dedicated Validation tab that consolidates test/build/validation commands into one readable project verification view.
- A continuity-aware workflow substrate for developer workflows like PR review, documentation review, and refactor tracking.
- A universal helper for software builds, research, writing/worldbuilding, startups, and other evolving systems.
- A future-friendly bridge for assistants such as Azari to request compact, sourced project context.

## What This Is Not

- Not Azari, and not merged with Azari.
- Not a generic chatbot.
- Not only a task manager.
- Not a tool that silently mutates project files.
- Not ten separate agents with duplicated memory.
- Not a command runner for discovered checks yet; it recommends checks but does not execute them.

## Early Access

Continuity Layer is being prepared as a **$19/month Windows desktop subscription** for AI builders. The public desktop build keeps project files, scans, reports, and SQLite memory local while validating subscription access through Lemon Squeezy.

Launch line:

```text
Stop re-explaining your project to AI.
```

Buyer-facing launch material:

- [Static launch page](site/index.html)
- [Launch notes](docs/LAUNCH.md)
- [Agent setup](docs/AGENT_SETUP.md)
- [Demo script](docs/DEMO_SCRIPT.md)
- [Outreach plan](docs/OUTREACH.md)
- [Release checklist](docs/RELEASE_CHECKLIST.md)
- [Product page copy](docs/PRODUCT_PAGE_COPY.md)

Payment and subscription license keys are handled through Lemon Squeezy. Public desktop builds require activation and periodic validation, with a seven-day offline grace period and read-only local memory after expiry. There is no hosted project storage, in-app billing, or automatic patch application.

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

Open the app at:

```text
http://127.0.0.1:5173
```

The API runs at:

```text
http://127.0.0.1:8787
```

The development SQLite database is stored at `data/project-continuity.sqlite` unless `PCA_DB_PATH` is set.

When using the CLI/API as an AI-agent bridge for the installed desktop app, start the API against the desktop SQLite store:

```bash
npm run continuity -- server restart --desktop-db
npm run continuity -- projects
npm run continuity -- packet --project "Selene" --budget small --mode coding-agent
```

This targets the Windows desktop database at `%APPDATA%\dev.aleksandermagi.continuitylayer\project-continuity.sqlite` instead of the repo-local development database.

## Verification

```bash
npm run verify
```

This runs:

- `npm test`
- `npm run build`

When the dev server is already running, use:

```bash
npm run smoke
```

The smoke check verifies the API and frontend URLs respond.

## Desktop App (Tauri)

Continuity Layer is being prepared as a lightweight Tauri desktop app so local project tracking can use native folder selection and avoid browser upload limits.

Desktop scripts:

```bash
npm run tauri:dev
npm run tauri:build
npm run package:win
```

Tauri requires the Rust toolchain, Microsoft C++ Build Tools, and WebView2 on Windows. The desktop app stores its SQLite database in the Tauri app data directory, while browser/dev mode continues to use the existing Express API and `data/project-continuity.sqlite`.

The desktop path keeps the same React UI. In Tauri mode, `Add Project Folder` opens a native directory picker and scans the real local path through Rust commands. In browser mode, the same button falls back to browser-safe folder selection.

## Demo Workflow

1. Start the app with `npm run dev`.
2. Use `Add Project Folder` for whole-project tracking, `Add Single File` for a README/doc/config file, or `Scan path` for a pasted local path.
3. Track a project candidate.
4. Open Decision Review to approve or dismiss why-layer decisions one at a time.
5. Review the remaining generated draft before accepting tasks, branches, concepts, or drift warnings.
6. Generate a Project Health report.
7. Open Reports and export Markdown, JSON, or continuity packets.

Project discovery shows why each candidate was found and warns when generated/cache folders were skipped or when confidence is low. Temporary screenshot folders such as `pics/` are local debugging evidence only and are ignored by git.

## Workflow Modules

Continuity Layer includes lightweight workflow modules that run on top of the same continuity spine: shared project state, provenance, drift tracking, drafts, and human approval.

The first modules are:

- `PR Reviewer`: reviews supplied patch/diff text for bugs, missing tests, security concerns, and maintainability risks.
- `Doc Writer`: checks whether code or API changes need README/docs/docstring updates and drafts documentation notes.
- `Refactor Tracker`: reviews tracked folder snapshots for TODO/FIXME markers, large files, duplicate-looking patterns, and maintainability risks.
- `Systems Auditor`: produces validation-first stability audits with confirmed/suspected/future-risk labels, patch priority order, prior-audit memory, and optional Azari-style authority checklist lanes.
- `Continuity QA`: audits Continuity Layer memory itself for floods, stale summaries, noisy drafts, fixture-derived checks, duplicate source memory, and repair options.

These are not separate agents. They do not maintain their own memory, call external services, run discovered commands, or mutate project files. Each run produces suggested guidance first: review comments, documentation drafts, refactor recommendations, or proposed patch text. After a human or AI reviewer approves the run, Continuity Layer records it as implementation guidance with provenance. Humans or AI agents can then use that approved guidance to implement fixes explicitly.

## Memory And Archive

The Memory tab shows what Continuity Layer is actively remembering: core project memory, source summaries, operational evidence, pending review, and archived records. Raw checks, signals, and snapshots stay available without crowding the default memory view.

The Decision Review tab is the main why-layer learning surface. Approving a decision saves rationale, constraints, tradeoffs, alternatives, failed paths, reversal conditions, confidence, and provenance into durable decision memory. Dismissing a suggestion preserves the rejection history without adding it to active decision memory or continuity packets.

Source memory is created from scanned Markdown summaries and similar JSON groups. It starts pending so users can review it before it becomes active context for packets, exports, and future audits.

Archive is soft and reversible. Archiving hides a record from active overview lists and continuity packets, but keeps the historical record available in Archived Memory and exports. It never deletes or modifies imported project files.

Health reports include a model version. Older reports are marked as legacy/stale in the app and can be refreshed from active memory, checks, snapshots, tasks, branches, and drift.

Continuity QA and Memory Repair help clean up old noisy scans. The repair preview shows exactly what would be archived, dismissed, or rebuilt before anything is applied. Repairs only affect Continuity Layer's SQLite memory; imported project files are never changed.

Validation memory is consolidated. Repeated detected checks do not become a pile of active memory cards; the Validation tab keeps the current verification picture, recommended command, and failure/stale status.

## For AI Agents

Continuity Layer is designed to help humans and AI agents stop re-explaining the same project over and over. The public subscription launches desktop-first with packet exports for handoff. CLI and MCP remain developer-preview surfaces until standalone licensed connectors are packaged.

Start the local API first:

```bash
npm run start
```

Then agents or humans can use the CLI:

```bash
npm run continuity -- projects
npm run continuity -- packet --project "Azari" --budget small
npm run continuity -- decisions --project "Azari" --topic "workflow modules"
npm run continuity -- health --project "Azari"
npm run continuity -- memory --project "Azari"
npm run continuity -- update --project "Azari" --note "Decision: keep agent writes review-safe." --source codex
```

The update command calls `/agent-updates`, so it creates a pending draft only. It does not accept memory or change project files.

For MCP-compatible assistants, run the stdio server:

```bash
npm run mcp
```

Available MCP tools:

- `list_projects`
- `get_context_packet`
- `get_recent_changes`
- `get_relevant_decisions`
- `get_detected_checks`
- `get_health_report`
- `get_project_memory`
- `record_project_update`

Example agent prompts:

- “Get a small packet for Azari.”
- “Record this update as a draft.”
- “Show relevant decisions about workflow modules.”

## Azari Continuity Trial

Azari is used only as a representative stress-test pattern. The fixture at `fixtures/azari-continuity-trial` is synthetic and contains no private Azari code or data.

Use it to confirm the system can detect:

- validation/suite/system sweep checks
- docs and why-layer notes
- unresolved branches
- drift/stability risks
- compact continuity packets for agent handoff

Scan the fixture from the UI or call the discovery endpoint with its path.

## API Overview

See [docs/API.md](docs/API.md) for endpoint details.

High-value endpoints:

- `POST /api/project-discovery/scan`
- `POST /api/project-discovery/track`
- `GET /api/projects/:id/memory`
- `GET /api/projects/:id/context-packet?budget=small|medium|large`
- `POST /api/projects/:id/agent-updates`
- `GET /api/workflows/modules`
- `POST /api/projects/:id/workflows/:moduleId/run`
- `GET /api/benchmarks/azari-continuity-trial`

## Optional AI Provider

Set `OPENAI_API_KEY` to enable the OpenAI-compatible adapter. Without it, the app uses deterministic extraction and report heuristics so the demo workflow still works locally.
