import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type {
  BranchRecord,
  ArchiveMeta,
  ConceptNode,
  DecisionRecord,
  DecisionReviewGroup,
  DecisionReviewState,
  DecisionReviewSuggestion,
  DriftWarning,
  ExtractionDraft,
  ExtractionDraftPayload,
  ExtractionRun,
  FolderSnapshot,
  MemoryRepairAction,
  MemoryRepairPreview,
  MemoryRepairResult,
  Project,
  ProjectCheck,
  ProjectEvent,
  ProjectHealthReport,
  ProjectMemory,
  ProjectOverview,
  ProjectSignal,
  ProjectStatus,
  ProjectValidationSummary,
  SourceMemoryRecord,
  MemoryItem,
  MemoryRecordType,
  TaskRecord,
  WorkflowRun
} from "../../shared/types";
import { driftExplanation, healthInterpretation, validationExplanation } from "../../shared/readability";

const json = {
  parse<T>(value: string | null | undefined, fallback: T): T {
    if (!value) return fallback;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  },
  stringify(value: unknown): string {
    return JSON.stringify(value ?? []);
  }
};

export const currentHealthModelVersion = "health-v3";

export function createDb(dbPath = process.env.PCA_DB_PATH ?? path.join(process.cwd(), "data", "project-continuity.sqlite")) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  migrate(db);
  return db;
}

export type AppDb = ReturnType<typeof createDb>;

function migrate(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      goals TEXT NOT NULL DEFAULT '[]',
      current_state_summary TEXT NOT NULL DEFAULT '',
      health_score INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS project_events (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      source TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      related_decision_ids TEXT NOT NULL DEFAULT '[]',
      related_task_ids TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS decision_records (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      decision TEXT NOT NULL,
      rationale TEXT NOT NULL,
      constraints TEXT NOT NULL DEFAULT '[]',
      tradeoffs TEXT NOT NULL DEFAULT '[]',
      alternatives_considered TEXT NOT NULL DEFAULT '[]',
      failed_paths TEXT NOT NULL DEFAULT '[]',
      served_goal TEXT NOT NULL DEFAULT '',
      reversal_conditions TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0.5,
      source TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      provenance_event_id TEXT,
      provenance_extraction_run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS concept_nodes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      concept_name TEXT NOT NULL,
      description TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1,
      related_concepts TEXT NOT NULL DEFAULT '[]',
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      provenance_event_id TEXT,
      provenance_extraction_run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS branch_records (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      branch_name TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL,
      reason_created TEXT NOT NULL,
      current_summary TEXT NOT NULL,
      linked_decisions TEXT NOT NULL DEFAULT '[]',
      timestamp TEXT NOT NULL,
      provenance_event_id TEXT,
      provenance_extraction_run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS task_records (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 2,
      rationale TEXT NOT NULL,
      linked_decision TEXT NOT NULL DEFAULT '',
      blocker_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      provenance_event_id TEXT,
      provenance_extraction_run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS drift_warnings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      drift_type TEXT NOT NULL,
      description TEXT NOT NULL,
      severity INTEGER NOT NULL DEFAULT 1,
      evidence TEXT NOT NULL DEFAULT '[]',
      suggested_review TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      provenance_event_id TEXT,
      provenance_extraction_run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS project_health_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      continuity_score INTEGER NOT NULL,
      drift_score INTEGER NOT NULL,
      unresolved_branch_count INTEGER NOT NULL,
      stale_assumption_count INTEGER NOT NULL,
      blocked_task_count INTEGER NOT NULL,
      contradiction_count INTEGER NOT NULL,
      summary TEXT NOT NULL,
      recommendations TEXT NOT NULL DEFAULT '[]',
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS source_memory_records (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      source_paths TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      provenance_snapshot_id TEXT,
      provenance_extraction_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS extraction_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES project_events(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS extraction_drafts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES project_events(id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      accepted_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS extraction_decision_reviews (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      draft_id TEXT NOT NULL REFERENCES extraction_drafts(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES project_events(id) ON DELETE CASCADE,
      decision_index INTEGER NOT NULL,
      status TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL,
      UNIQUE(project_id, draft_id, decision_index)
    );

    CREATE TABLE IF NOT EXISTS folder_snapshots (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      folder_path TEXT NOT NULL,
      source TEXT NOT NULL,
      file_count INTEGER NOT NULL,
      tracked_extensions TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL,
      files TEXT NOT NULL DEFAULT '[]',
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_checks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      command TEXT NOT NULL,
      check_type TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.5,
      last_seen TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_signals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      signal_type TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      severity INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_validation_summaries (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      primary_command TEXT NOT NULL DEFAULT '',
      detected_commands TEXT NOT NULL DEFAULT '[]',
      last_failure_summary TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      module_id TEXT NOT NULL,
      status TEXT NOT NULL,
      input_summary TEXT NOT NULL,
      output TEXT NOT NULL,
      review_required INTEGER NOT NULL DEFAULT 1,
      rejection_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      accepted_at TEXT,
      rejected_at TEXT
    );
  `);
  for (const table of archiveTables.map((item) => item.table)) {
    ensureColumn(db, table, "archived_at", "TEXT");
    ensureColumn(db, table, "archived_reason", "TEXT");
  }
  ensureColumn(db, "project_health_reports", "health_model_version", "TEXT");
  ensureColumn(db, "project_health_reports", "active_drift_count", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "project_health_reports", "docs_warning_count", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "project_health_reports", "validation_issue_count", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "project_health_reports", "health_blockers", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "extraction_drafts", "dismissed_at", "TEXT");
  ensureColumn(db, "extraction_drafts", "dismissed_reason", "TEXT");
}

const archiveTables: Array<{ type: MemoryRecordType; table: string }> = [
  { type: "event", table: "project_events" },
  { type: "decision", table: "decision_records" },
  { type: "concept", table: "concept_nodes" },
  { type: "branch", table: "branch_records" },
  { type: "task", table: "task_records" },
  { type: "drift", table: "drift_warnings" },
  { type: "snapshot", table: "folder_snapshots" },
  { type: "check", table: "project_checks" },
  { type: "signal", table: "project_signals" },
  { type: "workflow", table: "workflow_runs" },
  { type: "source", table: "source_memory_records" },
  { type: "validation", table: "project_validation_summaries" }
];

function ensureColumn(db: Database.Database, table: string, column: string, type: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
}

export const now = () => new Date().toISOString();
export const id = () => crypto.randomUUID();

export function toProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    category: String(row.category ?? "general"),
    status: String(row.status ?? "active") as ProjectStatus,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    goals: json.parse(String(row.goals ?? "[]"), []),
    current_state_summary: String(row.current_state_summary ?? ""),
    health_score: Number(row.health_score ?? 0),
    tags: json.parse(String(row.tags ?? "[]"), [])
  };
}

export function createProject(db: AppDb, input: { name: string; description?: string; category?: string; tags?: string[] }): Project {
  const timestamp = now();
  const project: Project = {
    id: id(),
    name: input.name,
    description: input.description ?? "",
    category: input.category ?? "general",
    status: "active",
    created_at: timestamp,
    updated_at: timestamp,
    goals: [],
    current_state_summary: input.description ?? "",
    health_score: 0,
    tags: input.tags ?? []
  };
  db.prepare(`
    INSERT INTO projects (id, name, description, category, status, created_at, updated_at, goals, current_state_summary, health_score, tags)
    VALUES (@id, @name, @description, @category, @status, @created_at, @updated_at, @goals, @current_state_summary, @health_score, @tags)
  `).run({ ...project, goals: json.stringify(project.goals), tags: json.stringify(project.tags) });
  return project;
}

export function listProjects(db: AppDb): Project[] {
  return db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all().map((row) => {
    const project = toProject(row as Record<string, unknown>);
    if (project.health_score && isLatestHealthLegacy(db, project.id)) return { ...project, health_score: 0 };
    return project;
  });
}

function isLatestHealthLegacy(db: AppDb, projectId: string) {
  const row = db.prepare("SELECT health_model_version FROM project_health_reports WHERE project_id = ? ORDER BY timestamp DESC LIMIT 1").get(projectId) as { health_model_version?: string } | undefined;
  return Boolean(row && row.health_model_version !== currentHealthModelVersion);
}

export function getProject(db: AppDb, projectId: string): Project | undefined {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  return row ? toProject(row as Record<string, unknown>) : undefined;
}

export function deleteProject(db: AppDb, projectId: string): boolean {
  const result = db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  return result.changes > 0;
}

export function insertEvent(db: AppDb, projectId: string, summary: string, source: string): ProjectEvent {
  const event: ProjectEvent = {
    id: id(),
    project_id: projectId,
    event_type: "update",
    summary,
    source,
    timestamp: now(),
    related_decision_ids: [],
    related_task_ids: []
  };
  db.prepare(`
    INSERT INTO project_events (id, project_id, event_type, summary, source, timestamp, related_decision_ids, related_task_ids)
    VALUES (@id, @project_id, @event_type, @summary, @source, @timestamp, @related_decision_ids, @related_task_ids)
  `).run({
    ...event,
    related_decision_ids: json.stringify(event.related_decision_ids),
    related_task_ids: json.stringify(event.related_task_ids)
  });
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(event.timestamp, projectId);
  return event;
}

export function insertExtractionDraft(
  db: AppDb,
  projectId: string,
  eventId: string,
  payload: ExtractionDraftPayload,
  provider: string
): ExtractionDraft {
  const created_at = now();
  const run: ExtractionRun = { id: id(), project_id: projectId, event_id: eventId, status: "draft", provider, created_at };
  const draft: ExtractionDraft = { id: id(), run_id: run.id, project_id: projectId, event_id: eventId, payload, created_at };
  db.prepare("INSERT INTO extraction_runs (id, project_id, event_id, status, provider, created_at) VALUES (@id, @project_id, @event_id, @status, @provider, @created_at)").run(run);
  db.prepare("INSERT INTO extraction_drafts (id, run_id, project_id, event_id, payload, created_at) VALUES (@id, @run_id, @project_id, @event_id, @payload, @created_at)").run({
    ...draft,
    payload: json.stringify(payload)
  });
  return draft;
}

function mapRows<T>(db: AppDb, sql: string, projectId: string, mapper: (row: Record<string, unknown>) => T): T[] {
  return db.prepare(sql).all(projectId).map((row) => mapper(row as Record<string, unknown>));
}

export function getOverview(db: AppDb, projectId: string): ProjectOverview | undefined {
  const project = getProject(db, projectId);
  if (!project) return undefined;
  const events = mapRows(db, "SELECT * FROM project_events WHERE project_id = ? AND archived_at IS NULL ORDER BY timestamp DESC", projectId, toEvent);
  const decisions = mapRows(db, "SELECT * FROM decision_records WHERE project_id = ? AND archived_at IS NULL ORDER BY timestamp DESC", projectId, toDecision);
  const concepts = mapRows(db, "SELECT * FROM concept_nodes WHERE project_id = ? AND archived_at IS NULL ORDER BY weight DESC, last_seen DESC", projectId, toConcept);
  const branches = mapRows(db, "SELECT * FROM branch_records WHERE project_id = ? AND archived_at IS NULL ORDER BY timestamp DESC", projectId, toBranch);
  const tasks = mapRows(db, "SELECT * FROM task_records WHERE project_id = ? AND archived_at IS NULL ORDER BY status, priority DESC, updated_at DESC", projectId, toTask);
  const driftWarnings = mapRows(db, "SELECT * FROM drift_warnings WHERE project_id = ? AND archived_at IS NULL ORDER BY severity DESC, timestamp DESC", projectId, toDrift);
  const healthRow = db.prepare("SELECT * FROM project_health_reports WHERE project_id = ? ORDER BY timestamp DESC LIMIT 1").get(projectId);
  const pendingDrafts = mapRows(db, "SELECT * FROM extraction_drafts WHERE project_id = ? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC", projectId, toDraft);
  const folderSnapshots = mapRows(db, "SELECT * FROM folder_snapshots WHERE project_id = ? AND archived_at IS NULL ORDER BY timestamp DESC LIMIT 10", projectId, toFolderSnapshot);
  const checks = mapRows(db, "SELECT * FROM project_checks WHERE project_id = ? AND archived_at IS NULL ORDER BY check_type, confidence DESC, command", projectId, toProjectCheck);
  const signals = mapRows(db, "SELECT * FROM project_signals WHERE project_id = ? AND archived_at IS NULL ORDER BY severity DESC, timestamp DESC", projectId, toProjectSignal);
  const workflowRuns = mapRows(db, "SELECT * FROM workflow_runs WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at DESC", projectId, toWorkflowRun);
  const sourceMemory = mapRows(db, "SELECT * FROM source_memory_records WHERE project_id = ? AND status = 'active' AND archived_at IS NULL ORDER BY updated_at DESC", projectId, toSourceMemory);
  const validationSummary = getProjectValidationSummary(db, projectId) ?? refreshProjectValidationSummary(db, projectId);
  return {
    project,
    events,
    decisions,
    concepts,
    branches,
    tasks,
    driftWarnings,
    latestHealthReport: healthRow ? toHealth(healthRow as Record<string, unknown>) : undefined,
    pendingDrafts,
    folderSnapshots,
    checks,
    signals,
    workflowRuns,
    sourceMemory,
    validationSummary,
    archived_memory_count: archivedMemoryCount(db, projectId)
  };
}

function archivedMemoryCount(db: AppDb, projectId: string) {
  return archiveTables.reduce((total, item) => {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${item.table} WHERE project_id = ? AND archived_at IS NOT NULL`).get(projectId) as { count: number };
    return total + Number(row.count ?? 0);
  }, 0);
}

export function updateProjectSummary(db: AppDb, projectId: string, summary: string) {
  const timestamp = now();
  db.prepare("UPDATE projects SET description = ?, current_state_summary = ?, updated_at = ? WHERE id = ?").run(summary, summary, timestamp, projectId);
}

export function insertFolderSnapshot(db: AppDb, snapshot: FolderSnapshot) {
  db.prepare(`
    INSERT INTO folder_snapshots (id, project_id, folder_path, source, file_count, tracked_extensions, summary, files, timestamp)
    VALUES (@id, @project_id, @folder_path, @source, @file_count, @tracked_extensions, @summary, @files, @timestamp)
  `).run({
    ...snapshot,
    tracked_extensions: json.stringify(snapshot.tracked_extensions),
    files: json.stringify(snapshot.files)
  });
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(snapshot.timestamp, snapshot.project_id);
}

export function insertSourceMemoryRecords(db: AppDb, records: SourceMemoryRecord[]): SourceMemoryRecord[] {
  if (!records.length) return records;
  const existing = new Set(
    db.prepare("SELECT source_kind, title, source_paths FROM source_memory_records WHERE project_id = ?")
      .all(records[0].project_id)
      .map((row) => sourceMemoryKey({
        source_kind: String((row as Record<string, unknown>).source_kind) as SourceMemoryRecord["source_kind"],
        title: String((row as Record<string, unknown>).title),
        source_paths: json.parse(String((row as Record<string, unknown>).source_paths ?? "[]"), [])
      }))
  );
  const stmt = db.prepare(`
    INSERT INTO source_memory_records (id, project_id, source_kind, title, summary, source_paths, status, provenance_snapshot_id, provenance_extraction_run_id, created_at, updated_at)
    VALUES (@id, @project_id, @source_kind, @title, @summary, @source_paths, @status, @provenance_snapshot_id, @provenance_extraction_run_id, @created_at, @updated_at)
  `);
  const inserted: SourceMemoryRecord[] = [];
  const tx = db.transaction(() => {
    for (const record of records) {
      const key = sourceMemoryKey(record);
      if (existing.has(key)) continue;
      existing.add(key);
      stmt.run({
        ...record,
        source_paths: json.stringify(record.source_paths),
        provenance_snapshot_id: record.provenance_snapshot_id ?? null,
        provenance_extraction_run_id: record.provenance_extraction_run_id ?? null
      });
      inserted.push(record);
    }
  });
  tx();
  return inserted;
}

function sourceMemoryKey(record: Pick<SourceMemoryRecord, "source_kind" | "title" | "source_paths">) {
  return `${record.source_kind}:${record.title.toLowerCase()}:${record.source_paths.map((item) => item.toLowerCase()).sort().join("|")}`;
}

export function replaceProjectChecks(db: AppDb, projectId: string, checks: Omit<ProjectCheck, "id" | "project_id" | "last_seen">[]): ProjectCheck[] {
  const timestamp = now();
  const rows = checks.map((check) => ({ ...check, id: id(), project_id: projectId, last_seen: timestamp }));
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM project_checks WHERE project_id = ? AND archived_at IS NULL").run(projectId);
    const stmt = db.prepare("INSERT INTO project_checks (id, project_id, command, check_type, source, confidence, last_seen) VALUES (@id, @project_id, @command, @check_type, @source, @confidence, @last_seen)");
    rows.forEach((row) => stmt.run(row));
  });
  tx();
  refreshProjectValidationSummary(db, projectId);
  return rows;
}

export function replaceProjectSignals(db: AppDb, projectId: string, signals: Omit<ProjectSignal, "id" | "project_id" | "timestamp">[]): ProjectSignal[] {
  const timestamp = now();
  const rows = signals.map((signal) => ({ ...signal, id: id(), project_id: projectId, timestamp }));
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM project_signals WHERE project_id = ? AND archived_at IS NULL").run(projectId);
    const stmt = db.prepare("INSERT INTO project_signals (id, project_id, signal_type, label, description, severity, source, timestamp) VALUES (@id, @project_id, @signal_type, @label, @description, @severity, @source, @timestamp)");
    rows.forEach((row) => stmt.run(row));
  });
  tx();
  return rows;
}

export function getProjectChecks(db: AppDb, projectId: string): ProjectCheck[] {
  return mapRows(db, "SELECT * FROM project_checks WHERE project_id = ? AND archived_at IS NULL ORDER BY check_type, confidence DESC, command", projectId, toProjectCheck);
}

export function getProjectMemory(db: AppDb, projectId: string): ProjectMemory | undefined {
  if (!getProject(db, projectId)) return undefined;
  const active: MemoryItem[] = [];
  const archived: MemoryItem[] = [];
  const dismissed = mapRows(db, "SELECT * FROM extraction_drafts WHERE project_id = ? AND accepted_at IS NULL AND dismissed_at IS NOT NULL ORDER BY created_at DESC", projectId, toDraft)
    .map((draft): MemoryItem => ({
      id: draft.id,
      type: "draft",
      title: "Dismissed extraction draft",
      body: draft.payload.projectSummary || `Draft contains ${draft.payload.decisions.length} decision(s), ${draft.payload.branches.length} branch(es), ${draft.payload.tasks.length} task(s).`,
      source: `event:${draft.event_id}`,
      timestamp: draft.dismissed_at ?? draft.created_at,
      status: "dismissed",
      archived_at: draft.dismissed_at,
      archived_reason: draft.dismissed_reason,
      provenance: draft.run_id
    }));
  const pending = mapRows(db, "SELECT * FROM extraction_drafts WHERE project_id = ? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC", projectId, toDraft)
    .map((draft): MemoryItem => ({
      id: draft.id,
      type: "draft",
      title: "Pending extraction draft",
      body: draft.payload.projectSummary || `Draft contains ${draft.payload.decisions.length} decision(s), ${draft.payload.branches.length} branch(es), ${draft.payload.tasks.length} task(s).`,
      source: `event:${draft.event_id}`,
      timestamp: draft.created_at,
      status: "pending",
      provenance: draft.run_id
    }));

  const push = (item: MemoryItem) => (item.status === "archived" || item.status === "dismissed" ? archived : active).push(item);
  allEvents(db, projectId).forEach((item) => push(eventMemory(item)));
  allDecisions(db, projectId).forEach((item) => push(decisionMemory(item)));
  allConcepts(db, projectId).forEach((item) => push(conceptMemory(item)));
  allBranches(db, projectId).forEach((item) => push(branchMemory(item)));
  allTasks(db, projectId).forEach((item) => push(taskMemory(item)));
  allDrift(db, projectId).forEach((item) => push(driftMemory(item)));
  allSnapshots(db, projectId).forEach((item) => push(snapshotMemory(item)));
  allChecks(db, projectId).forEach((item) => push(checkMemory(item)));
  allSignals(db, projectId).forEach((item) => push(signalMemory(item)));
  allWorkflowRuns(db, projectId).forEach((item) => push(workflowMemory(item)));
  allValidationSummaries(db, projectId).forEach((item) => {
    const memory = validationMemory(item);
    if (item.status === "failing" || item.status === "stale" || item.status === "needs-setup" || item.archived_at) push(memory);
  });
  allSourceMemory(db, projectId).forEach((item) => {
    const memoryItem = sourceMemoryItem(item);
    if (!item.archived_at && item.status === "pending") pending.push({ ...memoryItem, status: "pending" });
    else push(memoryItem);
  });

  archived.push(...dismissed);
  const sources = new Set([...active, ...archived].map((item) => item.source).filter(Boolean));
  const core = active.filter((item) => ["event", "decision", "concept", "branch", "task", "drift", "workflow", "validation"].includes(item.type));
  const sourceGroup = active.filter((item) => item.type === "source");
  const operational = [
    ...active.filter((item) => ["snapshot", "check", "signal"].includes(item.type)),
    ...allChecks(db, projectId).filter((item) => !item.archived_at).map(checkMemory),
    ...allSignals(db, projectId).filter((item) => !item.archived_at).map(signalMemory),
    ...allSnapshots(db, projectId).filter((item) => !item.archived_at).map(snapshotMemory)
  ].sort(sortMemory);
  return {
    project_id: projectId,
    generated_at: now(),
    active: core.sort(sortMemory),
    pending,
    archived: archived.sort(sortMemory),
    counts: { active: core.length + sourceGroup.length, pending: pending.length, archived: archived.length, sources: sources.size },
    groups: { core: core.sort(sortMemory), source: sourceGroup.sort(sortMemory), operational, pending, archived: archived.sort(sortMemory) }
  };
}

export function getProjectValidationSummary(db: AppDb, projectId: string): ProjectValidationSummary | undefined {
  const row = db.prepare("SELECT * FROM project_validation_summaries WHERE project_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 1").get(projectId);
  return row ? toValidationSummary(row as Record<string, unknown>) : undefined;
}

export function refreshProjectValidationSummary(db: AppDb, projectId: string, input?: { status?: ProjectValidationSummary["status"]; failure?: string; source?: string }): ProjectValidationSummary | undefined {
  if (!getProject(db, projectId)) return undefined;
  const checks = getProjectChecks(db, projectId);
  const primary = checks.find((check) => check.check_type === "validation") ?? checks.find((check) => check.check_type === "test") ?? checks.find((check) => check.check_type === "build") ?? checks[0];
  const status: ProjectValidationSummary["status"] = input?.status ?? (checks.some((check) => ["test", "validation"].includes(check.check_type)) ? "unknown" : "needs-setup");
  const timestamp = now();
  db.prepare("UPDATE project_validation_summaries SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND archived_at IS NULL").run(timestamp, "Replaced by refreshed validation summary.", projectId);
  const summary: ProjectValidationSummary = {
    id: id(),
    project_id: projectId,
    status,
    primary_command: primary?.command ?? "",
    detected_commands: checks.map(({ command, check_type, source, confidence }) => ({ command, check_type, source, confidence })),
    last_failure_summary: input?.failure ?? "",
    source: input?.source ?? "detected-checks",
    updated_at: timestamp
  };
  db.prepare(`
    INSERT INTO project_validation_summaries (id, project_id, status, primary_command, detected_commands, last_failure_summary, source, updated_at)
    VALUES (@id, @project_id, @status, @primary_command, @detected_commands, @last_failure_summary, @source, @updated_at)
  `).run({ ...summary, detected_commands: json.stringify(summary.detected_commands) });
  return summary;
}

export function archiveMemoryRecord(db: AppDb, projectId: string, type: MemoryRecordType, recordId: string, reason = ""): ProjectMemory | undefined {
  const table = archiveTables.find((item) => item.type === type)?.table;
  if (!table || !getProject(db, projectId)) return undefined;
  const result = db.prepare(`UPDATE ${table} SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ?`).run(now(), reason, projectId, recordId);
  if (!result.changes) return undefined;
  return getProjectMemory(db, projectId);
}

export function restoreMemoryRecord(db: AppDb, projectId: string, type: MemoryRecordType, recordId: string): ProjectMemory | undefined {
  const table = archiveTables.find((item) => item.type === type)?.table;
  if (!table || !getProject(db, projectId)) return undefined;
  const result = db.prepare(`UPDATE ${table} SET archived_at = NULL, archived_reason = NULL WHERE project_id = ? AND id = ?`).run(projectId, recordId);
  if (!result.changes) return undefined;
  return getProjectMemory(db, projectId);
}

export function acceptSourceMemoryRecord(db: AppDb, projectId: string, recordId: string): ProjectMemory | undefined {
  if (!getProject(db, projectId)) return undefined;
  const timestamp = now();
  const result = db.prepare("UPDATE source_memory_records SET status = 'active', updated_at = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, projectId, recordId);
  if (!result.changes) return undefined;
  return getProjectMemory(db, projectId);
}

export function dismissExtractionDraft(db: AppDb, projectId: string, draftId: string, reason = "Dismissed from Memory tab."): ProjectMemory | undefined {
  if (!getProject(db, projectId)) return undefined;
  const timestamp = now();
  const result = db.prepare("UPDATE extraction_drafts SET dismissed_at = ?, dismissed_reason = ? WHERE project_id = ? AND id = ? AND accepted_at IS NULL AND dismissed_at IS NULL").run(timestamp, reason, projectId, draftId);
  if (!result.changes) return undefined;
  db.prepare("UPDATE extraction_runs SET status = 'dismissed' WHERE id = (SELECT run_id FROM extraction_drafts WHERE id = ?)").run(draftId);
  return getProjectMemory(db, projectId);
}

export function createMemoryRepairPreview(db: AppDb, projectId: string): MemoryRepairPreview | undefined {
  const overview = getOverview(db, projectId);
  if (!overview) return undefined;
  const actions: MemoryRepairAction[] = [];
  const rootIsFixture = /(^|[\\/])fixtures?([\\/]|$)/i.test(overview.folderSnapshots[0]?.folder_path ?? "");

  for (const event of overview.events) {
    if (/Folder snapshot from /.test(event.summary) && event.summary.length > 2400) {
      actions.push({
        id: `archive-event:${event.id}`,
        action_type: "archive-event",
        title: "Archive oversized scan event",
        description: "This scan event contains full file excerpts and can flood active timeline memory. The folder snapshot remains preserved.",
        record_type: "event",
        record_id: event.id,
        severity: "warning"
      });
    }
  }

  for (const draft of overview.pendingDrafts) {
    const size = JSON.stringify(draft.payload).length;
    if (size > 3500 || /Folder snapshot from /.test(draft.payload.projectSummary ?? "")) {
      actions.push({
        id: `dismiss-draft:${draft.id}`,
        action_type: "dismiss-draft",
        title: "Dismiss noisy extraction draft",
        description: "This pending draft appears to be derived from a large scan payload. Dismissing keeps history but removes it from review pressure.",
        record_type: "draft",
        record_id: draft.id,
        severity: "warning"
      });
    }
  }

  for (const check of overview.checks) {
    if (!rootIsFixture && (/^fixtures?\//i.test(check.source) || isGenericOrNestedValidationCheck(check.command, check.source))) {
      actions.push({
        id: `archive-check:${check.id}`,
        action_type: "archive-check",
        title: "Archive fixture-derived detected check",
        description: `${check.command} was detected from ${check.source}; root project checks should win over nested fixture or generic documentation checks.`,
        record_type: "check",
        record_id: check.id,
        severity: "warning"
      });
    }
  }

  for (const signal of overview.signals) {
    if (isLowValueSignal(signal.source, signal.signal_type)) {
      actions.push({
        id: `archive-signal:${signal.id}`,
        action_type: "archive-signal",
        title: "Archive low-value project signal",
        description: `${signal.label} came from ${signal.source}; root code/config evidence should drive health and packets.`,
        record_type: "signal",
        record_id: signal.id,
        severity: "info"
      });
    }
  }

  for (const branch of overview.branches) {
    if (isReadmeProductNoise(`${branch.branch_name}\n${branch.description}\n${branch.current_summary}`) || isPytestCacheNoise(`${branch.branch_name}\n${branch.description}\n${branch.current_summary}`)) {
      actions.push({
        id: `archive-branch:${branch.id}`,
        action_type: "archive-branch",
        title: "Archive README/cache-derived fake branch",
        description: "This branch looks like product framing or generated cache text, not a real unresolved path.",
        record_type: "branch",
        record_id: branch.id,
        severity: "warning"
      });
    }
  }

  for (const task of overview.tasks) {
    if (isReadmeProductNoise(`${task.task}\n${task.rationale}`) || isPytestCacheNoise(`${task.task}\n${task.rationale}`)) {
      actions.push({
        id: `archive-task:${task.id}`,
        action_type: "archive-task",
        title: "Archive README-derived fake task",
        description: "This task looks like descriptive product copy rather than an execution item.",
        record_type: "task",
        record_id: task.id,
        severity: "warning"
      });
    }
  }

  for (const warning of overview.driftWarnings) {
    const text = `${warning.drift_type}\n${warning.description}\n${warning.evidence.join("\n")}`;
    if (warning.drift_type === "direction-change" && isReadmeProductNoise(text)) {
      actions.push({
        id: `archive-drift:${warning.id}`,
        action_type: "archive-drift",
        title: "Archive first-import README drift warning",
        description: "This direction-change warning appears to come from first-import product copy rather than a real pivot.",
        record_type: "drift",
        record_id: warning.id,
        severity: "warning"
      });
    }
  }

  const pendingSources = db.prepare("SELECT * FROM source_memory_records WHERE project_id = ? AND status = 'pending' AND archived_at IS NULL ORDER BY updated_at DESC").all(projectId).map((row) => toSourceMemory(row as Record<string, unknown>));
  const seenSources = new Set<string>();
  for (const source of pendingSources) {
    const key = sourceMemoryKey(source);
    const nestedFixtureOnly = source.source_paths.length > 0 && source.source_paths.every((sourcePath) => /^fixtures?\//i.test(sourcePath));
    const generatedOnly = source.source_paths.length > 0 && source.source_paths.every((sourcePath) => isGeneratedMemoryPath(sourcePath));
    if (!rootIsFixture && nestedFixtureOnly) {
      actions.push({
        id: `archive-source:${source.id}`,
        action_type: "archive-source",
        title: "Archive nested fixture source summary",
        description: `${source.title} came from a nested fixture and should not dominate this project memory.`,
        record_type: "source",
        record_id: source.id,
        severity: "info"
      });
    } else if (generatedOnly || isPytestCacheNoise(`${source.title}\n${source.summary}`)) {
      actions.push({
        id: `archive-source:${source.id}`,
        action_type: "archive-source",
        title: "Archive generated/cache source summary",
        description: `${source.title} came from generated cache/output evidence and should not drive project memory.`,
        record_type: "source",
        record_id: source.id,
        severity: "warning"
      });
    } else if (seenSources.has(key)) {
      actions.push({
        id: `archive-source:${source.id}`,
        action_type: "archive-source",
        title: "Archive duplicate source summary",
        description: `${source.title} duplicates another pending source summary for the same paths.`,
        record_type: "source",
        record_id: source.id,
        severity: "info"
      });
    } else {
      seenSources.add(key);
    }
  }

  const rootSummary = bestRootSourceSummary([...overview.sourceMemory, ...pendingSources]);
  const projectText = `${overview.project.description}\n${overview.project.current_state_summary}`;
  if (rootSummary && ((/^#?\s*Azari Continuity Trial/i.test(projectText) && !/azari/i.test(overview.project.name)) || isReadmeProductNoise(projectText) || isPytestCacheNoise(projectText) || !isCodeGroundedSummary(projectText))) {
    actions.push({
      id: "rebuild-summary:root-source",
      action_type: "rebuild-summary",
      title: "Rebuild stale fixture-derived project summary",
      description: "The current project summary appears to come from a fixture. Rebuild it from the best root README/source summary.",
      severity: "strong",
      preview_value: rootSummary.summary
    });
  }
  if (overview.checks.length && !overview.validationSummary) {
    actions.push({
      id: "refresh-validation:summary",
      action_type: "refresh-validation",
      title: "Build consolidated validation summary",
      description: "Detected checks are available but no project-level validation summary exists yet.",
      record_type: "validation",
      severity: "info"
    });
  }

  return {
    project_id: projectId,
    generated_at: now(),
    actions,
    summary: actions.length ? `${actions.length} memory repair action(s) are available for review.` : "No obvious memory flood or stale-source repair actions were found."
  };
}

export function applyMemoryRepair(db: AppDb, projectId: string): MemoryRepairResult | undefined {
  const preview = createMemoryRepairPreview(db, projectId);
  if (!preview) return undefined;
  const timestamp = now();
  const tx = db.transaction(() => {
    for (const action of preview.actions) {
      if (action.action_type === "archive-event" && action.record_id) {
        db.prepare("UPDATE project_events SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "dismiss-draft" && action.record_id) {
        db.prepare("UPDATE extraction_drafts SET dismissed_at = ?, dismissed_reason = ? WHERE project_id = ? AND id = ? AND accepted_at IS NULL AND dismissed_at IS NULL").run(timestamp, "Dismissed by Continuity QA repair.", projectId, action.record_id);
        db.prepare("UPDATE extraction_runs SET status = 'dismissed' WHERE id = (SELECT run_id FROM extraction_drafts WHERE id = ?)").run(action.record_id);
      } else if (action.action_type === "archive-source" && action.record_id) {
        db.prepare("UPDATE source_memory_records SET archived_at = ?, archived_reason = ?, updated_at = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", timestamp, projectId, action.record_id);
      } else if (action.action_type === "archive-check" && action.record_id) {
        db.prepare("UPDATE project_checks SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "archive-signal" && action.record_id) {
        db.prepare("UPDATE project_signals SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "archive-branch" && action.record_id) {
        db.prepare("UPDATE branch_records SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "archive-task" && action.record_id) {
        db.prepare("UPDATE task_records SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "archive-drift" && action.record_id) {
        db.prepare("UPDATE drift_warnings SET archived_at = ?, archived_reason = ? WHERE project_id = ? AND id = ? AND archived_at IS NULL").run(timestamp, "Archived by Continuity QA repair.", projectId, action.record_id);
      } else if (action.action_type === "rebuild-summary" && action.preview_value) {
        db.prepare("UPDATE projects SET description = ?, current_state_summary = ?, updated_at = ? WHERE id = ?").run(action.preview_value, action.preview_value, timestamp, projectId);
      } else if (action.action_type === "refresh-validation") {
        refreshProjectValidationSummary(db, projectId);
      }
    }
  });
  tx();
  return { project_id: projectId, applied_at: timestamp, applied_actions: preview.actions, memory: getProjectMemory(db, projectId)! };
}

function isReadmeProductNoise(text: string) {
  return /tracks? not just what changed|why it changed|why your project evolved|shared project memory|local-first project continuity|continuity layer is|long-running,? evolving work|stop re-explaining your project/i.test(text);
}

function isPytestCacheNoise(text: string) {
  return /pytest cache directory|--lf|--ff|cache fixture|do not commit this to version control/i.test(text);
}

function isGenericOrNestedValidationCheck(command: string, source: string) {
  return isGeneratedMemoryPath(source)
    || /^(system_sweep|validate|health check|system_sweep or validation command referenced in docs)$/i.test(command);
}

function bestRootSourceSummary(records: SourceMemoryRecord[]) {
  return records
    .filter((record) => record.source_kind === "markdown" && record.source_paths.some((sourcePath) => /(^|\/)readme\.md$/i.test(sourcePath) && !isGeneratedMemoryPath(sourcePath)))
    .sort((a, b) => Math.min(...a.source_paths.map((sourcePath) => sourcePath.split("/").length)) - Math.min(...b.source_paths.map((sourcePath) => sourcePath.split("/").length)))
    [0];
}

function isGeneratedMemoryPath(source: string) {
  return /(^|\/)(fixtures?|demo|demos|logs?|backup|backups|exports?|outputs?|\.pytest_cache|__pycache__|coverage|dist|build|data)(\/|$)/i.test(source.replace(/\\/g, "/"));
}

function isLowValueSignal(source: string, type: ProjectSignal["signal_type"]) {
  if (type === "docs-warning") return false;
  return /^(fixtures?|site|tests|docs)\//i.test(source) || /^tests\//i.test(source);
}

function isCodeGroundedSummary(text: string) {
  return /\b(client|server|shared|scripts|src-tauri|tauri|api|cli|mcp|react|express|sqlite|validation|package\.json|typescript)\b/i.test(text);
}

export function insertWorkflowRun(db: AppDb, run: WorkflowRun): WorkflowRun {
  db.prepare(`
    INSERT INTO workflow_runs (id, project_id, module_id, status, input_summary, output, review_required, rejection_reason, created_at, updated_at, accepted_at, rejected_at)
    VALUES (@id, @project_id, @module_id, @status, @input_summary, @output, @review_required, @rejection_reason, @created_at, @updated_at, @accepted_at, @rejected_at)
  `).run({
    ...run,
    output: json.stringify(run.output),
    review_required: run.review_required ? 1 : 0,
    rejection_reason: run.rejection_reason ?? null,
    accepted_at: run.accepted_at ?? null,
    rejected_at: run.rejected_at ?? null
  });
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(run.updated_at, run.project_id);
  return run;
}

export function listWorkflowRuns(db: AppDb, projectId: string): WorkflowRun[] {
  return mapRows(db, "SELECT * FROM workflow_runs WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at DESC", projectId, toWorkflowRun);
}

export function getWorkflowRun(db: AppDb, projectId: string, runId: string): WorkflowRun | undefined {
  const row = db.prepare("SELECT * FROM workflow_runs WHERE project_id = ? AND id = ?").get(projectId, runId);
  return row ? toWorkflowRun(row as Record<string, unknown>) : undefined;
}

export function acceptWorkflowRun(db: AppDb, projectId: string, runId: string): ProjectOverview | undefined {
  const run = getWorkflowRun(db, projectId, runId);
  if (!run || run.status !== "draft") return undefined;
  const timestamp = now();
  const tx = db.transaction(() => {
    db.prepare("UPDATE workflow_runs SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ?").run(timestamp, timestamp, run.id);
    const event = insertEvent(db, projectId, run.output.continuity_updates.event_summary, `workflow:${run.module_id}`);
    const branchStmt = db.prepare(`
      INSERT INTO branch_records (id, project_id, branch_name, description, status, reason_created, current_summary, linked_decisions, timestamp, provenance_event_id, provenance_extraction_run_id)
      VALUES (@id, @project_id, @branch_name, @description, @status, @reason_created, @current_summary, @linked_decisions, @timestamp, @provenance_event_id, @provenance_extraction_run_id)
    `);
    for (const branchName of run.output.continuity_updates.branch_suggestions) {
      branchStmt.run({
        id: id(),
        project_id: projectId,
        branch_name: branchName,
        description: `Suggested by ${run.module_id}.`,
        status: "unresolved",
        reason_created: "Accepted reviewed workflow recommendation.",
        current_summary: branchName,
        linked_decisions: json.stringify([]),
        timestamp,
        provenance_event_id: event.id,
        provenance_extraction_run_id: null
      });
    }
    const driftStmt = db.prepare(`
      INSERT INTO drift_warnings (id, project_id, drift_type, description, severity, evidence, suggested_review, timestamp, provenance_event_id, provenance_extraction_run_id)
      VALUES (@id, @project_id, @drift_type, @description, @severity, @evidence, @suggested_review, @timestamp, @provenance_event_id, @provenance_extraction_run_id)
    `);
    for (const warning of run.output.continuity_updates.drift_warnings) {
      driftStmt.run({
        id: id(),
        project_id: projectId,
        drift_type: warning.drift_type,
        description: warning.description,
        severity: warning.severity,
        evidence: json.stringify(warning.evidence),
        suggested_review: warning.suggested_review,
        timestamp,
        provenance_event_id: event.id,
        provenance_extraction_run_id: null
      });
    }
  });
  tx();
  return getOverview(db, projectId);
}

export function rejectWorkflowRun(db: AppDb, projectId: string, runId: string, reason = ""): WorkflowRun | undefined {
  const run = getWorkflowRun(db, projectId, runId);
  if (!run || run.status !== "draft") return undefined;
  const timestamp = now();
  db.prepare("UPDATE workflow_runs SET status = 'rejected', rejection_reason = ?, rejected_at = ?, updated_at = ? WHERE id = ?").run(reason, timestamp, timestamp, run.id);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(timestamp, projectId);
  return getWorkflowRun(db, projectId, runId);
}

export function getDecisionReview(db: AppDb, projectId: string): DecisionReviewState | undefined {
  if (!getProject(db, projectId)) return undefined;
  const drafts = mapRows(db, "SELECT * FROM extraction_drafts WHERE project_id = ? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC", projectId, toDraft);
  const reviewRows = db.prepare("SELECT * FROM extraction_decision_reviews WHERE project_id = ?").all(projectId) as Array<Record<string, unknown>>;
  const reviews = new Map(reviewRows.map((row) => [`${row.draft_id}:${row.decision_index}`, row]));
  const suggestions: DecisionReviewSuggestion[] = [];
  let dismissed = 0;
  for (const draft of drafts) {
    draft.payload.decisions.forEach((decision, decisionIndex) => {
      const row = reviews.get(`${draft.id}:${decisionIndex}`);
      const status = row?.status ? String(row.status) as DecisionReviewSuggestion["review_status"] : "pending";
      if (status === "dismissed") dismissed += 1;
      if (status !== "pending") return;
      const issue = decisionIssue(decision.decision, decision.served_goal, decision.source);
      suggestions.push({
        draft_id: draft.id,
        run_id: draft.run_id,
        event_id: draft.event_id,
        decision_index: decisionIndex,
        issue_key: issue.key,
        issue_title: issue.title,
        decision,
        source: decision.source || `event:${draft.event_id}`,
        created_at: draft.created_at,
        review_status: status,
        reviewed_at: row?.reviewed_at ? String(row.reviewed_at) : undefined,
        review_reason: row?.reason ? String(row.reason) : undefined
      });
    });
  }
  const groupsByKey = new Map<string, DecisionReviewGroup>();
  for (const suggestion of suggestions) {
    const group = groupsByKey.get(suggestion.issue_key) ?? { issue_key: suggestion.issue_key, issue_title: suggestion.issue_title, suggestions: [] };
    group.suggestions.push(suggestion);
    groupsByKey.set(suggestion.issue_key, group);
  }
  const accepted = db.prepare("SELECT COUNT(*) AS count FROM decision_records WHERE project_id = ? AND archived_at IS NULL").get(projectId) as { count: number };
  return {
    project_id: projectId,
    generated_at: now(),
    accepted_decision_count: Number(accepted.count ?? 0),
    pending_decision_count: suggestions.length,
    dismissed_decision_count: dismissed,
    groups: Array.from(groupsByKey.values()).sort((a, b) => b.suggestions.length - a.suggestions.length || a.issue_title.localeCompare(b.issue_title))
  };
}

export function approveDecisionSuggestion(db: AppDb, projectId: string, draftId: string, decisionIndex: number): DecisionReviewState | undefined {
  const draft = getPendingDraftById(db, projectId, draftId);
  const decision = draft?.payload.decisions[decisionIndex];
  if (!draft || !decision || hasDecisionReview(db, projectId, draftId, decisionIndex)) return undefined;
  const timestamp = now();
  const tx = db.transaction(() => {
    insertDecision(db, projectId, draft, decision);
    db.prepare(`
      INSERT INTO extraction_decision_reviews (id, project_id, draft_id, run_id, event_id, decision_index, status, reason, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, 'approved', '', ?)
    `).run(id(), projectId, draft.id, draft.run_id, draft.event_id, decisionIndex, timestamp);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(timestamp, projectId);
  });
  tx();
  return getDecisionReview(db, projectId);
}

export function dismissDecisionSuggestion(db: AppDb, projectId: string, draftId: string, decisionIndex: number, reason = "Dismissed from Decision Review."): DecisionReviewState | undefined {
  const draft = getPendingDraftById(db, projectId, draftId);
  if (!draft?.payload.decisions[decisionIndex] || hasDecisionReview(db, projectId, draftId, decisionIndex)) return undefined;
  const timestamp = now();
  db.prepare(`
    INSERT INTO extraction_decision_reviews (id, project_id, draft_id, run_id, event_id, decision_index, status, reason, reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, 'dismissed', ?, ?)
  `).run(id(), projectId, draft.id, draft.run_id, draft.event_id, decisionIndex, reason, timestamp);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(timestamp, projectId);
  return getDecisionReview(db, projectId);
}

function getPendingDraftById(db: AppDb, projectId: string, draftId: string) {
  const row = db.prepare("SELECT * FROM extraction_drafts WHERE project_id = ? AND id = ? AND accepted_at IS NULL AND dismissed_at IS NULL").get(projectId, draftId);
  return row ? toDraft(row as Record<string, unknown>) : undefined;
}

function hasDecisionReview(db: AppDb, projectId: string, draftId: string, decisionIndex: number) {
  return Boolean(db.prepare("SELECT id FROM extraction_decision_reviews WHERE project_id = ? AND draft_id = ? AND decision_index = ?").get(projectId, draftId, decisionIndex));
}

function decisionIssue(decision: string, servedGoal = "", source = "") {
  const text = `${servedGoal} ${decision} ${source}`.toLowerCase();
  const words = text.match(/\b[a-z0-9][a-z0-9-]{3,}\b/g)?.filter((word) => !["decision", "because", "should", "project", "review", "using", "with", "from", "this", "that", "keep"].includes(word)) ?? [];
  const top = words.slice(0, 3);
  const title = servedGoal || top.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ") || "General project rationale";
  return { key: (top.join("-") || "general").slice(0, 80), title };
}

export function acceptExtraction(db: AppDb, projectId: string, runId: string, sections?: string[]) {
  const draftRow = db.prepare("SELECT * FROM extraction_drafts WHERE project_id = ? AND run_id = ? AND accepted_at IS NULL AND dismissed_at IS NULL").get(projectId, runId);
  if (!draftRow) return undefined;
  const draft = toDraft(draftRow as Record<string, unknown>);
  const selected = new Set(sections ?? ["summary", "goals", "decisions", "concepts", "branches", "tasks", "driftWarnings"]);
  const timestamp = now();

  const tx = db.transaction(() => {
    if (selected.has("summary") || selected.has("goals")) {
      const project = getProject(db, projectId);
      const goals = selected.has("goals") && draft.payload.goals?.length ? Array.from(new Set([...(project?.goals ?? []), ...draft.payload.goals])) : project?.goals ?? [];
      const summary = selected.has("summary") && draft.payload.projectSummary ? draft.payload.projectSummary : project?.current_state_summary ?? "";
      db.prepare("UPDATE projects SET current_state_summary = ?, goals = ?, updated_at = ? WHERE id = ?").run(summary, json.stringify(goals), timestamp, projectId);
    }
    if (selected.has("decisions")) draft.payload.decisions.forEach((item, index) => {
      if (!hasDecisionReview(db, projectId, draft.id, index)) insertDecision(db, projectId, draft, item);
    });
    if (selected.has("concepts")) draft.payload.concepts.forEach((item) => insertConcept(db, projectId, draft, item));
    if (selected.has("branches")) draft.payload.branches.forEach((item) => insertBranch(db, projectId, draft, item));
    if (selected.has("tasks")) draft.payload.tasks.forEach((item) => insertTask(db, projectId, draft, item));
    if (selected.has("driftWarnings")) draft.payload.driftWarnings.forEach((item) => insertDrift(db, projectId, draft, item));
    db.prepare("UPDATE extraction_drafts SET accepted_at = ? WHERE id = ?").run(timestamp, draft.id);
    db.prepare("UPDATE extraction_runs SET status = 'accepted' WHERE id = ?").run(runId);
  });
  tx();
  return getOverview(db, projectId);
}

export function insertHealthReport(db: AppDb, report: ProjectHealthReport) {
  db.prepare(`
    INSERT INTO project_health_reports (id, project_id, continuity_score, drift_score, active_drift_count, unresolved_branch_count, stale_assumption_count, blocked_task_count, contradiction_count, docs_warning_count, validation_issue_count, health_blockers, summary, recommendations, timestamp, health_model_version)
    VALUES (@id, @project_id, @continuity_score, @drift_score, @active_drift_count, @unresolved_branch_count, @stale_assumption_count, @blocked_task_count, @contradiction_count, @docs_warning_count, @validation_issue_count, @health_blockers, @summary, @recommendations, @timestamp, @health_model_version)
  `).run({ ...report, recommendations: json.stringify(report.recommendations), health_blockers: json.stringify(report.health_blockers ?? []), health_model_version: report.health_model_version ?? currentHealthModelVersion });
  db.prepare("UPDATE projects SET health_score = ?, updated_at = ? WHERE id = ?").run(report.continuity_score, report.timestamp, report.project_id);
}

function provenance(draft: ExtractionDraft) {
  return { provenance_event_id: draft.event_id, provenance_extraction_run_id: draft.run_id };
}

function insertDecision(db: AppDb, projectId: string, draft: ExtractionDraft, item: ExtractionDraftPayload["decisions"][number]) {
  const record = { ...item, id: id(), project_id: projectId, timestamp: now(), ...provenance(draft) };
  db.prepare(`
    INSERT INTO decision_records (id, project_id, decision, rationale, constraints, tradeoffs, alternatives_considered, failed_paths, served_goal, reversal_conditions, confidence, source, timestamp, provenance_event_id, provenance_extraction_run_id)
    VALUES (@id, @project_id, @decision, @rationale, @constraints, @tradeoffs, @alternatives_considered, @failed_paths, @served_goal, @reversal_conditions, @confidence, @source, @timestamp, @provenance_event_id, @provenance_extraction_run_id)
  `).run({
    ...record,
    constraints: json.stringify(record.constraints),
    tradeoffs: json.stringify(record.tradeoffs),
    alternatives_considered: json.stringify(record.alternatives_considered),
    failed_paths: json.stringify(record.failed_paths),
    reversal_conditions: json.stringify(record.reversal_conditions)
  });
}

function insertConcept(db: AppDb, projectId: string, draft: ExtractionDraft, item: ExtractionDraftPayload["concepts"][number]) {
  const record = { ...item, id: id(), project_id: projectId, first_seen: now(), last_seen: now(), ...provenance(draft) };
  db.prepare(`
    INSERT INTO concept_nodes (id, project_id, concept_name, description, weight, related_concepts, first_seen, last_seen, provenance_event_id, provenance_extraction_run_id)
    VALUES (@id, @project_id, @concept_name, @description, @weight, @related_concepts, @first_seen, @last_seen, @provenance_event_id, @provenance_extraction_run_id)
  `).run({
    ...record,
    related_concepts: json.stringify(record.related_concepts)
  });
}

function insertBranch(db: AppDb, projectId: string, draft: ExtractionDraft, item: ExtractionDraftPayload["branches"][number]) {
  const record = { ...item, id: id(), project_id: projectId, timestamp: now(), ...provenance(draft) };
  db.prepare(`
    INSERT INTO branch_records (id, project_id, branch_name, description, status, reason_created, current_summary, linked_decisions, timestamp, provenance_event_id, provenance_extraction_run_id)
    VALUES (@id, @project_id, @branch_name, @description, @status, @reason_created, @current_summary, @linked_decisions, @timestamp, @provenance_event_id, @provenance_extraction_run_id)
  `).run({
    ...record,
    linked_decisions: json.stringify(record.linked_decisions)
  });
}

function insertTask(db: AppDb, projectId: string, draft: ExtractionDraft, item: ExtractionDraftPayload["tasks"][number]) {
  const record = { ...item, id: id(), project_id: projectId, created_at: now(), updated_at: now(), ...provenance(draft) };
  db.prepare(`
    INSERT INTO task_records (id, project_id, task, status, priority, rationale, linked_decision, blocker_reason, created_at, updated_at, provenance_event_id, provenance_extraction_run_id)
    VALUES (@id, @project_id, @task, @status, @priority, @rationale, @linked_decision, @blocker_reason, @created_at, @updated_at, @provenance_event_id, @provenance_extraction_run_id)
  `).run(record);
}

function insertDrift(db: AppDb, projectId: string, draft: ExtractionDraft, item: ExtractionDraftPayload["driftWarnings"][number]) {
  const record = { ...item, id: id(), project_id: projectId, timestamp: now(), ...provenance(draft) };
  db.prepare(`
    INSERT INTO drift_warnings (id, project_id, drift_type, description, severity, evidence, suggested_review, timestamp, provenance_event_id, provenance_extraction_run_id)
    VALUES (@id, @project_id, @drift_type, @description, @severity, @evidence, @suggested_review, @timestamp, @provenance_event_id, @provenance_extraction_run_id)
  `).run({
    ...record,
    evidence: json.stringify(record.evidence)
  });
}

function toEvent(row: Record<string, unknown>): ProjectEvent {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    event_type: String(row.event_type),
    summary: String(row.summary),
    source: String(row.source),
    timestamp: String(row.timestamp),
    related_decision_ids: json.parse(String(row.related_decision_ids ?? "[]"), []),
    related_task_ids: json.parse(String(row.related_task_ids ?? "[]"), []),
    ...archiveMeta(row)
  };
}

function toDecision(row: Record<string, unknown>): DecisionRecord {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    decision: String(row.decision),
    rationale: String(row.rationale),
    constraints: json.parse(String(row.constraints ?? "[]"), []),
    tradeoffs: json.parse(String(row.tradeoffs ?? "[]"), []),
    alternatives_considered: json.parse(String(row.alternatives_considered ?? "[]"), []),
    failed_paths: json.parse(String(row.failed_paths ?? "[]"), []),
    served_goal: String(row.served_goal ?? ""),
    reversal_conditions: json.parse(String(row.reversal_conditions ?? "[]"), []),
    confidence: Number(row.confidence ?? 0.5),
    source: String(row.source),
    timestamp: String(row.timestamp),
    provenance_event_id: row.provenance_event_id ? String(row.provenance_event_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    ...archiveMeta(row)
  };
}

function toConcept(row: Record<string, unknown>): ConceptNode {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    concept_name: String(row.concept_name),
    description: String(row.description),
    weight: Number(row.weight),
    related_concepts: json.parse(String(row.related_concepts ?? "[]"), []),
    first_seen: String(row.first_seen),
    last_seen: String(row.last_seen),
    provenance_event_id: row.provenance_event_id ? String(row.provenance_event_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    ...archiveMeta(row)
  };
}

function toBranch(row: Record<string, unknown>): BranchRecord {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    branch_name: String(row.branch_name),
    description: String(row.description),
    status: String(row.status) as BranchRecord["status"],
    reason_created: String(row.reason_created),
    current_summary: String(row.current_summary),
    linked_decisions: json.parse(String(row.linked_decisions ?? "[]"), []),
    timestamp: String(row.timestamp),
    provenance_event_id: row.provenance_event_id ? String(row.provenance_event_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    ...archiveMeta(row)
  };
}

function toTask(row: Record<string, unknown>): TaskRecord {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    task: String(row.task),
    status: String(row.status) as TaskRecord["status"],
    priority: Number(row.priority),
    rationale: String(row.rationale),
    linked_decision: String(row.linked_decision ?? ""),
    blocker_reason: String(row.blocker_reason ?? ""),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    provenance_event_id: row.provenance_event_id ? String(row.provenance_event_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    ...archiveMeta(row)
  };
}

function toDrift(row: Record<string, unknown>): DriftWarning {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    drift_type: String(row.drift_type),
    description: String(row.description),
    severity: Number(row.severity),
    evidence: json.parse(String(row.evidence ?? "[]"), []),
    suggested_review: String(row.suggested_review),
    timestamp: String(row.timestamp),
    provenance_event_id: row.provenance_event_id ? String(row.provenance_event_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    ...archiveMeta(row)
  };
}

function toHealth(row: Record<string, unknown>): ProjectHealthReport {
  const report: ProjectHealthReport = {
    id: String(row.id),
    project_id: String(row.project_id),
    continuity_score: Number(row.continuity_score),
    drift_score: Number(row.drift_score),
    active_drift_count: Number(row.active_drift_count ?? 0),
    unresolved_branch_count: Number(row.unresolved_branch_count),
    stale_assumption_count: Number(row.stale_assumption_count),
    blocked_task_count: Number(row.blocked_task_count),
    contradiction_count: Number(row.contradiction_count),
    docs_warning_count: Number(row.docs_warning_count ?? 0),
    validation_issue_count: Number(row.validation_issue_count ?? 0),
    health_blockers: json.parse(String(row.health_blockers ?? "[]"), []),
    summary: String(row.summary),
    recommendations: json.parse(String(row.recommendations ?? "[]"), []),
    timestamp: String(row.timestamp),
    health_model_version: row.health_model_version ? String(row.health_model_version) : undefined
  };
  return {
    ...report,
    health_interpretation: healthInterpretation(report),
    drift_interpretation: driftExplanation(report.drift_score),
    result_meaning: "Health summarizes accepted Continuity Layer memory. It helps you choose what to review next; it does not prove tests pass."
  };
}

function toSourceMemory(row: Record<string, unknown>): SourceMemoryRecord {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    source_kind: String(row.source_kind) as SourceMemoryRecord["source_kind"],
    title: String(row.title),
    summary: String(row.summary),
    source_paths: json.parse(String(row.source_paths ?? "[]"), []),
    status: String(row.status) as SourceMemoryRecord["status"],
    provenance_snapshot_id: row.provenance_snapshot_id ? String(row.provenance_snapshot_id) : undefined,
    provenance_extraction_run_id: row.provenance_extraction_run_id ? String(row.provenance_extraction_run_id) : undefined,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    ...archiveMeta(row)
  };
}

function toDraft(row: Record<string, unknown>): ExtractionDraft {
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    project_id: String(row.project_id),
    event_id: String(row.event_id),
    payload: json.parse(String(row.payload), { decisions: [], concepts: [], branches: [], tasks: [], driftWarnings: [] }),
    accepted_at: row.accepted_at ? String(row.accepted_at) : undefined,
    dismissed_at: row.dismissed_at ? String(row.dismissed_at) : undefined,
    dismissed_reason: row.dismissed_reason ? String(row.dismissed_reason) : undefined,
    created_at: String(row.created_at)
  };
}

function toFolderSnapshot(row: Record<string, unknown>): FolderSnapshot {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    folder_path: String(row.folder_path),
    source: String(row.source) as FolderSnapshot["source"],
    file_count: Number(row.file_count),
    tracked_extensions: json.parse(String(row.tracked_extensions ?? "[]"), []),
    summary: String(row.summary),
    files: json.parse(String(row.files ?? "[]"), []),
    timestamp: String(row.timestamp),
    ...archiveMeta(row)
  };
}

function toProjectCheck(row: Record<string, unknown>): ProjectCheck {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    command: String(row.command),
    check_type: String(row.check_type) as ProjectCheck["check_type"],
    source: String(row.source),
    confidence: Number(row.confidence),
    last_seen: String(row.last_seen),
    ...archiveMeta(row)
  };
}

function toProjectSignal(row: Record<string, unknown>): ProjectSignal {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    signal_type: String(row.signal_type) as ProjectSignal["signal_type"],
    label: String(row.label),
    description: String(row.description),
    severity: Number(row.severity),
    source: String(row.source),
    timestamp: String(row.timestamp),
    ...archiveMeta(row)
  };
}

function toValidationSummary(row: Record<string, unknown>): ProjectValidationSummary {
  const summary: ProjectValidationSummary = {
    id: String(row.id),
    project_id: String(row.project_id),
    status: String(row.status) as ProjectValidationSummary["status"],
    primary_command: String(row.primary_command ?? ""),
    detected_commands: json.parse(String(row.detected_commands ?? "[]"), []),
    last_failure_summary: String(row.last_failure_summary ?? ""),
    source: String(row.source ?? "detected-checks"),
    updated_at: String(row.updated_at),
    ...archiveMeta(row)
  };
  return { ...summary, validation_interpretation: validationExplanation(summary) };
}

function toWorkflowRun(row: Record<string, unknown>): WorkflowRun {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    module_id: String(row.module_id),
    status: String(row.status) as WorkflowRun["status"],
    input_summary: String(row.input_summary),
    output: json.parse(String(row.output), {
      summary: "",
      findings: [],
      draft_comments: [],
      proposed_patches: [],
      continuity_updates: { event_summary: "", branch_suggestions: [], drift_warnings: [] }
    }),
    review_required: Boolean(Number(row.review_required ?? 1)),
    rejection_reason: row.rejection_reason ? String(row.rejection_reason) : undefined,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    accepted_at: row.accepted_at ? String(row.accepted_at) : undefined,
    rejected_at: row.rejected_at ? String(row.rejected_at) : undefined,
    ...archiveMeta(row)
  };
}

function archiveMeta(row: Record<string, unknown>): ArchiveMeta {
  return {
    archived_at: row.archived_at ? String(row.archived_at) : undefined,
    archived_reason: row.archived_reason ? String(row.archived_reason) : undefined
  };
}

function allEvents(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM project_events WHERE project_id = ? ORDER BY timestamp DESC", projectId, toEvent); }
function allDecisions(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM decision_records WHERE project_id = ? ORDER BY timestamp DESC", projectId, toDecision); }
function allConcepts(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM concept_nodes WHERE project_id = ? ORDER BY weight DESC, last_seen DESC", projectId, toConcept); }
function allBranches(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM branch_records WHERE project_id = ? ORDER BY timestamp DESC", projectId, toBranch); }
function allTasks(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM task_records WHERE project_id = ? ORDER BY status, priority DESC, updated_at DESC", projectId, toTask); }
function allDrift(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM drift_warnings WHERE project_id = ? ORDER BY severity DESC, timestamp DESC", projectId, toDrift); }
function allSnapshots(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM folder_snapshots WHERE project_id = ? ORDER BY timestamp DESC", projectId, toFolderSnapshot); }
function allChecks(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM project_checks WHERE project_id = ? ORDER BY check_type, confidence DESC, command", projectId, toProjectCheck); }
function allSignals(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM project_signals WHERE project_id = ? ORDER BY severity DESC, timestamp DESC", projectId, toProjectSignal); }
function allWorkflowRuns(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC", projectId, toWorkflowRun); }
function allSourceMemory(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM source_memory_records WHERE project_id = ? ORDER BY updated_at DESC", projectId, toSourceMemory); }
function allValidationSummaries(db: AppDb, projectId: string) { return mapRows(db, "SELECT * FROM project_validation_summaries WHERE project_id = ? ORDER BY updated_at DESC", projectId, toValidationSummary); }

function statusOf(item: ArchiveMeta): MemoryItem["status"] {
  return item.archived_at ? "archived" : "active";
}

function baseMemory(item: ArchiveMeta, id: string, type: MemoryRecordType, title: string, body: string, source: string, timestamp: string, provenance?: string): MemoryItem {
  return { id, type, title, body, source, timestamp, status: statusOf(item), archived_at: item.archived_at, archived_reason: item.archived_reason, provenance };
}

function eventMemory(item: ProjectEvent) { return baseMemory(item, item.id, "event", item.summary, item.event_type, item.source, item.timestamp); }
function decisionMemory(item: DecisionRecord) { return baseMemory(item, item.id, "decision", item.decision, item.rationale, item.source, item.timestamp, item.provenance_event_id ?? item.provenance_extraction_run_id); }
function conceptMemory(item: ConceptNode) { return baseMemory(item, item.id, "concept", item.concept_name, item.description, `weight:${item.weight}`, item.last_seen, item.provenance_event_id ?? item.provenance_extraction_run_id); }
function branchMemory(item: BranchRecord) { return baseMemory(item, item.id, "branch", item.branch_name, item.current_summary || item.description, item.status, item.timestamp, item.provenance_event_id ?? item.provenance_extraction_run_id); }
function taskMemory(item: TaskRecord) { return baseMemory(item, item.id, "task", item.task, item.rationale || item.blocker_reason, item.status, item.updated_at, item.provenance_event_id ?? item.provenance_extraction_run_id); }
function driftMemory(item: DriftWarning) { return baseMemory(item, item.id, "drift", item.drift_type, item.description, `severity:${item.severity}`, item.timestamp, item.provenance_event_id ?? item.provenance_extraction_run_id); }
function snapshotMemory(item: FolderSnapshot) { return baseMemory(item, item.id, "snapshot", item.folder_path, item.summary, `${item.source} · ${item.file_count} files`, item.timestamp); }
function checkMemory(item: ProjectCheck) { return baseMemory(item, item.id, "check", item.command, `${item.check_type} check`, item.source, item.last_seen); }
function signalMemory(item: ProjectSignal) { return baseMemory(item, item.id, "signal", item.label, item.description, item.signal_type, item.timestamp); }
function workflowMemory(item: WorkflowRun) { return baseMemory(item, item.id, "workflow", item.module_id, item.output.summary, item.status, item.updated_at); }
function sourceMemoryItem(item: SourceMemoryRecord) { return baseMemory(item, item.id, "source", item.title, item.summary, `${item.source_kind} · ${item.source_paths.slice(0, 3).join(", ")}`, item.updated_at, item.provenance_snapshot_id ?? item.provenance_extraction_run_id); }
function validationMemory(item: ProjectValidationSummary) { return baseMemory(item, item.id, "validation", `Validation ${item.status}`, item.validation_interpretation ?? validationExplanation(item), item.source, item.updated_at); }

function sortMemory(a: MemoryItem, b: MemoryItem) {
  return b.timestamp.localeCompare(a.timestamp);
}
