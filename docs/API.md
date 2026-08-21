# API Reference

Base URL during local development:

```text
http://127.0.0.1:8787
```

All write endpoints are local-first. AI-derived memory remains reviewable unless explicitly accepted through the extraction acceptance endpoint.

## Projects

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects` | List projects. |
| `POST` | `/api/projects` | Create a manual project. |
| `GET` | `/api/projects/:id` | Get project metadata. |
| `GET` | `/api/projects/:id/overview` | Get project state, events, drafts, snapshots, checks, and signals. |

Create project body:

```json
{
  "name": "Project name",
  "description": "Optional description",
  "category": "software",
  "tags": ["demo"]
}
```

## Intake And Drafts

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/projects/:id/updates` | Add a manual update and create an advisory extraction draft. |
| `POST` | `/api/projects/:id/agent-updates` | Agent/client update; creates a draft and requires review. |
| `POST` | `/api/projects/:id/extractions/:runId/accept` | Accept selected draft sections into durable memory. |
| `POST` | `/api/projects/:id/drafts/:draftId/dismiss` | Dismiss a noisy pending extraction draft without accepting it. |

Agent update body:

```json
{
  "note": "Decision: keep writes review-safe because durable memory needs approval.",
  "source": "azari-plugin-prototype"
}
```

## Decision Review

Decision Review is the why-layer approval surface. It lets users approve or dismiss individual decision suggestions without accepting the entire extraction draft.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects/:id/decision-review` | Get pending decision suggestions grouped by issue/topic. |
| `POST` | `/api/projects/:id/decision-review/:draftId/:decisionIndex/approve` | Approve one suggested decision into durable decision memory. |
| `POST` | `/api/projects/:id/decision-review/:draftId/:decisionIndex/dismiss` | Dismiss one suggested decision with an optional reason. |

Dismiss body:

```json
{
  "reason": "This was not an actual project rationale."
}
```

Approving a decision creates exactly one `decision_records` row with rationale, constraints, tradeoffs, alternatives, failed paths, reversal conditions, confidence, and provenance. Dismissing a decision preserves the rejection history, but the suggestion is excluded from active decision memory and continuity packets. This tab does not accept tasks, branches, concepts, drift warnings, or summary updates.

## File And Folder Import

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/projects/from-file` | Create a project from a selected file. |
| `POST` | `/api/projects/:id/folder-snapshots` | Add a folder snapshot to an existing project. |
| `POST` | `/api/project-discovery/scan` | Scan a parent folder or browser-selected folder for project candidates. |
| `POST` | `/api/project-discovery/track` | Create a tracked project from a candidate. |

Discovery scan by local path:

```json
{
  "rootPath": "C:\\Users\\you\\Projects"
}
```

Discovery scan by browser selection:

```json
{
  "folderName": "Selected folder",
  "files": [
    {
      "path": "Example/README.md",
      "size": 1200,
      "text": "# Example"
    }
  ]
}
```

Discovery scan responses include candidates plus advisory metadata:

```json
{
  "candidates": [
    {
      "name": "Example App",
      "detection_reasons": ["README found", "package.json scripts", "validation command"],
      "confidence": 0.75
    }
  ],
  "warnings": [
    {
      "code": "generated-folders-skipped",
      "severity": "info",
      "message": "Skipped generated/cache folders during discovery."
    }
  ],
  "ignored_folder_count": 1,
  "unreadable_file_count": 0,
  "scanned_at": "2026-05-14T00:00:00.000Z"
}
```

Warnings are advisory. Users can still track candidates after reviewing evidence.

## Health, Checks, And Reports

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects/:id/health` | Get latest health report. |
| `POST` | `/api/projects/:id/reports/health` | Generate a new health report. |
| `GET` | `/api/projects/:id/checks` | Get detected checks. |
| `GET` | `/api/projects/:id/validation` | Get the consolidated validation summary. |
| `POST` | `/api/projects/:id/validation/refresh` | Rebuild validation memory from detected checks or a supplied status/failure. |
| `GET` | `/api/projects/:id/export?format=markdown` | Export a Markdown report. |
| `GET` | `/api/projects/:id/export?format=json` | Export full JSON overview. |
| `GET` | `/api/projects/:id/review-status` | Compact pending/stale/noisy-memory status for agent and human review. |

Detected checks are recommendations only. The app does not run discovered commands automatically. Validation summary consolidates repeated checks into one project verification record for the Validation tab, packets, and exports.

## Continuity Packets

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects/:id/context-packet?budget=small` | Compact packet for quick handoff. |
| `GET` | `/api/projects/:id/context-packet?budget=medium` | Balanced packet. |
| `GET` | `/api/projects/:id/context-packet?budget=large` | More detailed packet. |
| `GET` | `/api/projects/:id/context-packet?budget=small&mode=coding-agent` | Implementation-focused packet for coding agents. |
| `GET` | `/api/projects/:id/decisions/relevant?topic=...` | Topic-scored decision lookup. |
| `GET` | `/api/projects/:id/recent-changes` | Recent timeline changes. |

Continuity packets include project state, recent changes, active decisions, unresolved branches, active tasks, detected checks, drift/stability risks, next review recommendation, and provenance counts.

`mode=coding-agent` keeps the default packet shape compatible and adds a `coding_agent_focus` section with project purpose, architecture, relevant files/directories, exact validation command, constraints, next likely files to inspect, and assumptions not to make.

## Memory And Soft Archive

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects/:id/memory` | Get grouped active, pending, and archived memory. |
| `POST` | `/api/projects/:id/memory/:type/:recordId/archive` | Soft archive one memory record with an optional reason. |
| `POST` | `/api/projects/:id/memory/:type/:recordId/restore` | Restore one archived memory record to active memory. |
| `POST` | `/api/projects/:id/memory/source/:recordId/accept` | Accept a pending source summary into active memory. |
| `GET` | `/api/projects/:id/memory/repair-preview` | Preview safe SQLite-only memory cleanup actions. |
| `POST` | `/api/projects/:id/memory/repair-apply` | Apply the reviewed memory repair actions. |

Supported memory types are `event`, `decision`, `concept`, `branch`, `task`, `drift`, `snapshot`, `check`, `signal`, `workflow`, `source`, and `validation`.

Source memory is created from scanned Markdown summaries and similar JSON groups. It starts as pending memory so users can review summaries before they shape active packets or exports.

Memory responses may include grouped sections: `core`, `source`, `operational`, `pending`, and `archived`. The default UI emphasizes core memory and source summaries while keeping checks, signals, and snapshots available as operational evidence.

Extraction drafts can be dismissed when a scan creates noisy or outdated suggestions. Dismissed drafts are preserved in archived memory, but they no longer appear in pending review, packets, health scoring, or workflow grounding.

Memory repair preview/apply is review-safe. It may soft-archive oversized scan events, dismiss noisy scan drafts, archive duplicate or fixture-derived source/check records, and rebuild stale fixture-derived summaries from root-priority source memory. It only changes Continuity Layer SQLite memory.

Archive body:

```json
{
  "reason": "No longer part of active direction."
}
```

Archived records are hidden from default overview lists and continuity packets, but remain visible in the Memory tab and Markdown exports. Archive/restore only changes Continuity Layer SQLite memory; it never deletes or edits imported source files.

## CLI And MCP Agent Access

> Compatibility developer surface: these software-continuity connectors are retained for existing users, but they are not part of the electrical Redline workflow.

The CLI and MCP server use the local HTTP API. Start the API first with `npm run start` or `npm run dev`.

CLI commands:

```bash
npm run continuity -- agent-start --path "C:\Users\you\Projects\Astra" --budget small
npm run continuity -- packet --path "C:\Users\you\Projects\Astra" --offline --mode coding-agent --budget small
npm run continuity -- projects
npm run continuity -- packet --project "Project name" --budget small
npm run continuity -- packet --project "Project name" --budget small --mode coding-agent
npm run continuity -- recent --project "Project name"
npm run continuity -- decisions --project "Project name" --topic "workflow modules"
npm run continuity -- checks --project "Project name"
npm run continuity -- health --project "Project name"
npm run continuity -- memory --project "Project name"
npm run continuity -- update --project "Project name" --note "Update text" --source codex
npm run continuity -- update --path "C:\Users\you\Projects\Astra" --note "Update text" --source codex
npm run continuity -- review-status --path "C:\Users\you\Projects\Astra"
npm run continuity -- session-summary --path "C:\Users\you\Projects\Astra"
npm run continuity -- handoff --path "C:\Users\you\Projects\Astra" --out "C:\Users\you\Desktop\handoff.md" --offline
npm run continuity -- doctor
npm run continuity -- server status
npm run continuity -- server restart --desktop-db
```

The API URL defaults to `http://127.0.0.1:8787`. Override it with `CONTINUITY_API_URL`. `doctor` reports reachability, the expected port, port owner, Continuity server processes, and log paths. `server start` writes logs under the system temp directory and `server stop` only stops a CLI-managed server process.

Use `server restart --desktop-db` when an AI agent or developer CLI should read the same SQLite memory used by the installed Tauri desktop app. On Windows this points the API at:

```text
%APPDATA%\dev.aleksandermagi.continuitylayer\project-continuity.sqlite
```

You can also pass an explicit database path:

```bash
npm run continuity -- server restart --db "C:\Users\you\AppData\Roaming\dev.aleksandermagi.continuitylayer\project-continuity.sqlite"
```

Without `--desktop-db`, source checkout development continues to use the repo-local `data/project-continuity.sqlite` unless `PCA_DB_PATH` is already set.

Offline packet generation scans local files directly, marks output as `offline_scan_derived: true`, and does not mutate project files. Handoff files are written only when `--out` is explicit.

MCP stdio server:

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

`get_context_packet` accepts optional `mode: "coding-agent"`. `get_project_memory` and `get_health_report` are read-only. `record_project_update` calls `/agent-updates`, creates a pending draft, and never accepts durable memory automatically. No CLI or MCP command mutates imported project files.

## Workflow Modules

Workflow modules are shared continuity-aware workflows, not separate agents. They use project state and local/user-provided context, create suggested outputs, and require review before durable continuity records are added. After acceptance, the output becomes reviewed implementation guidance that a human or AI agent can use to apply fixes explicitly.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/workflows/modules` | List built-in workflow module definitions. |
| `POST` | `/api/projects/:id/workflows/:moduleId/run` | Run a workflow module and create suggested guidance for review. |
| `GET` | `/api/projects/:id/workflows/runs` | List workflow runs for a project. |
| `POST` | `/api/projects/:id/workflows/runs/:runId/accept` | Accept a draft workflow output into continuity records. |
| `POST` | `/api/projects/:id/workflows/runs/:runId/reject` | Reject a draft workflow output and preserve the reason. |

Built-in module ids:

- `pr-reviewer`
- `doc-writer`
- `refactor-tracker`
- `systems-auditor`
- `continuity-qa`

`continuity-qa` inspects Continuity Layer memory itself for floods, stale summaries, duplicate source memory, fixture-derived checks, stale health, and crowded review queues. It produces advisory findings and pairs with the memory repair preview/apply endpoints.

Run PR Reviewer:

```json
{
  "patch": "+ const value = eval(userInput);"
}
```

Run Doc Writer:

```json
{
  "changeNotes": "Added GET /api/workflows/modules and workflow run endpoints."
}
```

Run Refactor Tracker:

```json
{}
```

Refactor Tracker uses the project's accepted folder snapshots. If no snapshot exists, the endpoint returns a clear missing-context error.

Run Systems Auditor:

```json
{
  "validationReport": "FAIL: routing regression blocked current stability.",
  "context": "Tendril approval is documented. Legacy aliases remain for compatibility.",
  "lane": "safety-authority",
  "preset": "azari-authority"
}
```

Systems Auditor is a validation partner, not a primary patch author. It inspects validation reports first, then project checks, health reports, snapshots, patch text, and context. Findings include evidence grade (`confirmed`, `suspected`, or `future-risk`), stability impact, authority boundary, smallest safe fix, exact evidence references, suggested verification, coverage, prior-audit memory status, and lane. It should separate current blockers from future hardening and explicitly say when the project, including Azari-style systems, is healthy overall.

Workflow acceptance creates normal continuity records such as events, unresolved branch suggestions, drift warnings, and reviewed implementation guidance. It does not mutate imported project files; applying a patch or fix remains a separate explicit action by a human or AI agent.

## Benchmarks

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/benchmarks/azari-continuity-trial` | Get the synthetic Azari-style benchmark profile. |

Azari is a benchmark/customer pattern, not a dependency or product identity.
