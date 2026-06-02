mod licensing;

use chrono::Utc;
use licensing::LicenseManager;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashSet}, fs, path::{Path, PathBuf}, sync::Mutex};
use tauri::Manager;
use uuid::Uuid;
use walkdir::WalkDir;

struct AppState {
    db: Mutex<Connection>,
    licensing: Mutex<LicenseManager>,
}

fn require_premium(state: &tauri::State<'_, AppState>) -> Result<(), String> {
    state.licensing.lock().map_err(app_error)?.require_premium()
}

#[tauri::command]
fn get_license_state(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    Ok(state.licensing.lock().map_err(app_error)?.refresh_if_due())
}

#[tauri::command]
fn activate_license(state: tauri::State<'_, AppState>, license_key: String) -> Result<Value, String> {
    state.licensing.lock().map_err(app_error)?.activate(&license_key)
}

#[tauri::command]
fn refresh_license(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    state.licensing.lock().map_err(app_error)?.refresh()
}

#[tauri::command]
fn deactivate_license(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    state.licensing.lock().map_err(app_error)?.deactivate()
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

fn id() -> String {
    Uuid::new_v4().to_string()
}

fn json_text(value: Value) -> String {
    serde_json::to_string(&value).unwrap_or_else(|_| "[]".to_string())
}

fn parse_json(text: String, fallback: Value) -> Value {
    serde_json::from_str(&text).unwrap_or(fallback)
}

fn app_error<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

fn migrate(db: &Connection) -> rusqlite::Result<()> {
    db.pragma_update(None, "foreign_keys", "ON")?;
    db.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'software',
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
          confidence REAL NOT NULL DEFAULT 0.6,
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
          weight REAL NOT NULL DEFAULT 0.5,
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
          priority INTEGER NOT NULL DEFAULT 3,
          rationale TEXT NOT NULL DEFAULT '',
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
          severity INTEGER NOT NULL DEFAULT 2,
          evidence TEXT NOT NULL DEFAULT '[]',
          suggested_review TEXT NOT NULL DEFAULT '',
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
          confidence REAL NOT NULL DEFAULT 0.7,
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
        "#,
    )?;
    for table in ARCHIVE_TABLES {
        ensure_archive_columns(db, table)?;
    }
    ensure_column(db, "project_health_reports", "health_model_version", "TEXT")?;
    ensure_column(db, "project_health_reports", "active_drift_count", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(db, "project_health_reports", "docs_warning_count", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(db, "project_health_reports", "validation_issue_count", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(db, "project_health_reports", "health_blockers", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(db, "extraction_drafts", "dismissed_at", "TEXT")?;
    ensure_column(db, "extraction_drafts", "dismissed_reason", "TEXT")?;
    Ok(())
}

const CURRENT_HEALTH_MODEL_VERSION: &str = "health-v3";

const ARCHIVE_TABLES: [&str; 12] = [
    "project_events",
    "decision_records",
    "concept_nodes",
    "branch_records",
    "task_records",
    "drift_warnings",
    "folder_snapshots",
    "project_checks",
    "project_signals",
    "workflow_runs",
    "source_memory_records",
    "project_validation_summaries",
];

fn is_archive_table(table: &str) -> bool {
    ARCHIVE_TABLES.contains(&table)
}

fn memory_table(record_type: &str) -> Option<&'static str> {
    match record_type {
        "event" => Some("project_events"),
        "decision" => Some("decision_records"),
        "concept" => Some("concept_nodes"),
        "branch" => Some("branch_records"),
        "task" => Some("task_records"),
        "drift" => Some("drift_warnings"),
        "snapshot" => Some("folder_snapshots"),
        "check" => Some("project_checks"),
        "signal" => Some("project_signals"),
        "workflow" => Some("workflow_runs"),
        "source" => Some("source_memory_records"),
        "validation" => Some("project_validation_summaries"),
        _ => None,
    }
}

fn ensure_archive_columns(db: &Connection, table: &str) -> rusqlite::Result<()> {
    ensure_column(db, table, "archived_at", "TEXT")?;
    ensure_column(db, table, "archived_reason", "TEXT")?;
    Ok(())
}

fn ensure_column(db: &Connection, table: &str, column: &str, column_type: &str) -> rusqlite::Result<()> {
    let mut stmt = db.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns = stmt.query_map([], |row| row.get::<_, String>(1))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if !columns.iter().any(|name| name == column) {
        db.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} {column_type}"), [])?;
    }
    Ok(())
}

fn project_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "name": row.get::<_, String>(1)?,
        "description": row.get::<_, String>(2)?,
        "category": row.get::<_, String>(3)?,
        "status": row.get::<_, String>(4)?,
        "created_at": row.get::<_, String>(5)?,
        "updated_at": row.get::<_, String>(6)?,
        "goals": parse_json(row.get::<_, String>(7)?, json!([])),
        "current_state_summary": row.get::<_, String>(8)?,
        "health_score": row.get::<_, i64>(9)?,
        "tags": parse_json(row.get::<_, String>(10)?, json!([]))
    }))
}

fn get_project_value(db: &Connection, project_id: &str) -> rusqlite::Result<Option<Value>> {
    db.query_row(
        "SELECT id,name,description,category,status,created_at,updated_at,goals,current_state_summary,health_score,tags FROM projects WHERE id=?",
        [project_id],
        project_row,
    ).optional()
}

fn query_values(db: &Connection, sql: &str, project_id: &str, mapper: fn(&rusqlite::Row<'_>) -> rusqlite::Result<Value>) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = db.prepare(sql)?;
    let rows = stmt.query_map([project_id], mapper)?;
    rows.collect()
}

fn event_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "project_id": row.get::<_, String>(1)?,
        "event_type": row.get::<_, String>(2)?,
        "summary": row.get::<_, String>(3)?,
        "source": row.get::<_, String>(4)?,
        "timestamp": row.get::<_, String>(5)?,
        "related_decision_ids": parse_json(row.get::<_, String>(6)?, json!([])),
        "related_task_ids": parse_json(row.get::<_, String>(7)?, json!([]))
    }))
}

fn draft_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "run_id": row.get::<_, String>(1)?,
        "project_id": row.get::<_, String>(2)?,
        "event_id": row.get::<_, String>(3)?,
        "payload": parse_json(row.get::<_, String>(4)?, json!({})),
        "accepted_at": row.get::<_, Option<String>>(5)?,
        "created_at": row.get::<_, String>(6)?,
        "dismissed_at": row.get::<_, Option<String>>(7).ok().flatten(),
        "dismissed_reason": row.get::<_, Option<String>>(8).ok().flatten()
    }))
}

fn workflow_modules() -> Value {
    json!([
      {"id":"pr-reviewer","name":"PR Reviewer","purpose":"Review a diff or patch for bugs, tests, security, regressions, and maintainability issues.","trigger_type":"patch","required_context":["diff or patch text"],"output_type":"review-report","risk_level":"medium","review_required":true},
      {"id":"doc-writer","name":"Doc Writer","purpose":"Detect documentation drift and draft README/docs/docstring updates.","trigger_type":"change-notes","required_context":["change summary or patch text"],"output_type":"documentation-draft","risk_level":"low","review_required":true},
      {"id":"refactor-tracker","name":"Refactor Tracker","purpose":"Find TODO/FIXME, large files, duplicate-looking patterns, and maintainability risks.","trigger_type":"project-snapshot","required_context":["tracked folder snapshot"],"output_type":"refactor-report","risk_level":"medium","review_required":true},
      {"id":"systems-auditor","name":"Systems Auditor","purpose":"Run a validation-grounded continuity/stability audit with evidence grades, lane specialization, and prior-audit memory.","trigger_type":"manual","required_context":["validation report, project checks, health report, folder snapshot, patch, or context"],"output_type":"review-report","risk_level":"high","review_required":true},
      {"id":"continuity-qa","name":"Continuity QA","purpose":"Inspect Continuity Layer memory itself for floods, stale summaries, noisy drafts, duplicate source memory, stale health, and save/review issues.","trigger_type":"manual","required_context":["project memory, snapshots, health, checks, and workflow history"],"output_type":"review-report","risk_level":"medium","review_required":true}
    ])
}

fn extraction_payload(note: &str, source: &str) -> Value {
    let lowered = note.to_lowercase();
    let summary = note.lines().find(|line| line.trim().len() > 24).unwrap_or(note).trim();
    let mut tasks = Vec::new();
    let mut decisions = Vec::new();
    let mut branches = Vec::new();
    let mut drift = Vec::new();
    for line in note.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let l = line.to_lowercase();
        if is_readme_product_noise(line) {
            continue;
        }
        if Regex::new(r"(?i)^(todo|task|next|blocked|fix|implement|build)\s*:").unwrap().is_match(line)
            || Regex::new(r"(?i)\b(need to|needs to|must|should)\s+(fix|implement|build|wire|add|review|test)\b").unwrap().is_match(line)
            || Regex::new(r"(?i)\b(blocked|waiting|stuck)\b").unwrap().is_match(line) {
            tasks.push(json!({"task": line, "status": if l.contains("block") {"blocked"} else {"active"}, "priority": 3, "rationale": "Extracted from project update.", "linked_decision": "", "blocker_reason": if l.contains("block") {line} else {""}, "source": source}));
        }
        if l.contains("decided") || l.contains("decision") || l.contains("because") || l.contains("rationale") {
            decisions.push(json!({"decision": line, "rationale": "Heuristic extraction from update context.", "constraints": [], "tradeoffs": [], "alternatives_considered": [], "failed_paths": [], "served_goal": "", "reversal_conditions": [], "confidence": 0.58, "source": source}));
        }
        if Regex::new(r"(?i)^(branch|option|unresolved|open path|future path)\s*:").unwrap().is_match(line)
            || Regex::new(r"(?i)\b(unresolved|open path|future path|maybe|option)\b").unwrap().is_match(line)
            || Regex::new(r"(?i)\b(explore|consider)\b.{0,80}\b(later|future|path|option)\b").unwrap().is_match(line) {
            branches.push(json!({"branch_name": line.chars().take(64).collect::<String>(), "description": line, "status": "unresolved", "reason_created": "Extracted as an unresolved path.", "current_summary": line, "linked_decisions": [], "source": source}));
        }
    }
    if lowered.contains("no longer") || lowered.contains("changed direction") || lowered.contains("pivot") || lowered.contains("instead") || lowered.contains("used to") || lowered.contains("conflict") {
        drift.push(json!({"drift_type": "direction-change", "description": "Update language suggests the project direction or assumptions changed.", "severity": 2, "evidence": [summary], "suggested_review": "Review why the change happened and whether old decisions still hold.", "source": source}));
    }
    json!({
        "projectSummary": summary,
        "goals": [],
        "decisions": decisions,
        "concepts": [],
        "branches": branches,
        "tasks": tasks,
        "driftWarnings": drift
    })
}

#[tauri::command]
fn list_projects(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    let mut stmt = db.prepare("SELECT id,name,description,category,status,created_at,updated_at,goals,current_state_summary,health_score,tags FROM projects ORDER BY updated_at DESC").map_err(app_error)?;
    let rows = stmt.query_map([], project_row).map_err(app_error)?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(app_error)?;
    for item in &mut items {
        if item["health_score"].as_i64().unwrap_or(0) > 0 && latest_health_is_legacy(&db, item["id"].as_str().unwrap_or("")) {
            item["health_score"] = json!(0);
        }
    }
    Ok(json!(items))
}

fn is_readme_product_noise(text: &str) -> bool {
    Regex::new(r"(?i)(tracks? not just what changed|why it changed|why your project evolved|shared project memory|local-first project continuity|continuity layer is|long-running,?\s+evolving work|stop re-explaining your project)")
        .unwrap()
        .is_match(text)
}

fn is_pytest_cache_noise(text: &str) -> bool {
    Regex::new(r"(?i)pytest cache directory|--lf|--ff|cache fixture|do not commit this to version control")
        .unwrap()
        .is_match(text)
}

#[tauri::command]
fn create_project(state: tauri::State<'_, AppState>, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let project_id = id();
    let ts = now();
    let name = input["name"].as_str().unwrap_or("").trim();
    if name.is_empty() {
        return Err("Project name is required.".to_string());
    }
    db.execute(
        "INSERT INTO projects (id,name,description,category,status,created_at,updated_at,goals,current_state_summary,health_score,tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        params![
            project_id,
            name,
            input["description"].as_str().unwrap_or(""),
            input["category"].as_str().unwrap_or("software"),
            "active",
            ts,
            ts,
            "[]",
            "",
            0,
            json_text(input.get("tags").cloned().unwrap_or(json!([])))
        ],
    ).map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project was not created.".to_string())
}

#[tauri::command]
fn delete_project(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let changed = db.execute("DELETE FROM projects WHERE id=?", [project_id]).map_err(app_error)?;
    if changed == 0 {
        return Err("Project not found.".to_string());
    }
    Ok(json!({"ok": true}))
}

#[tauri::command]
fn get_overview(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    overview_value(&db, &project_id).map_err(app_error)
}

fn overview_value(db: &Connection, project_id: &str) -> rusqlite::Result<Value> {
    let project = get_project_value(db, project_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let events = query_values(db, "SELECT id,project_id,event_type,summary,source,timestamp,related_decision_ids,related_task_ids FROM project_events WHERE project_id=? AND archived_at IS NULL ORDER BY timestamp DESC", project_id, event_row)?;
    let drafts = query_values(db, "SELECT id,run_id,project_id,event_id,payload,accepted_at,created_at,dismissed_at,dismissed_reason FROM extraction_drafts WHERE project_id=? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC", project_id, draft_row)?;
    Ok(json!({
        "project": project,
        "events": events,
        "decisions": query_json_table(db, "decision_records", project_id)?,
        "concepts": query_json_table(db, "concept_nodes", project_id)?,
        "branches": query_json_table(db, "branch_records", project_id)?,
        "tasks": query_json_table(db, "task_records", project_id)?,
        "driftWarnings": query_json_table(db, "drift_warnings", project_id)?,
        "latestHealthReport": latest_health(db, project_id)?,
        "pendingDrafts": drafts,
        "folderSnapshots": query_json_table(db, "folder_snapshots", project_id)?,
        "checks": query_json_table(db, "project_checks", project_id)?,
        "signals": query_json_table(db, "project_signals", project_id)?,
        "workflowRuns": query_workflow_runs(db, project_id)?,
        "sourceMemory": query_json_table(db, "source_memory_records", project_id)?.into_iter().filter(|item| item["status"].as_str().unwrap_or("") == "active").collect::<Vec<_>>(),
        "validationSummary": validation_summary_value(db, project_id)?,
        "archived_memory_count": archived_memory_count(db, project_id)?
    }))
}

fn query_json_table(db: &Connection, table: &str, project_id: &str) -> rusqlite::Result<Vec<Value>> {
    query_json_table_internal(db, table, project_id, false)
}

fn query_json_table_all(db: &Connection, table: &str, project_id: &str) -> rusqlite::Result<Vec<Value>> {
    query_json_table_internal(db, table, project_id, true)
}

fn validation_summary_value(db: &Connection, project_id: &str) -> rusqlite::Result<Value> {
    let existing = query_json_table(db, "project_validation_summaries", project_id)?.into_iter().next();
    if let Some(summary) = existing {
        return Ok(enrich_validation(summary));
    }
    refresh_validation_summary_db(db, project_id, None, None, None)
}

fn refresh_validation_summary_db(db: &Connection, project_id: &str, status: Option<&str>, failure: Option<&str>, source: Option<&str>) -> rusqlite::Result<Value> {
    let checks = query_json_table(db, "project_checks", project_id)?;
    let primary = checks.iter()
        .find(|check| check["check_type"].as_str().unwrap_or("") == "validation")
        .or_else(|| checks.iter().find(|check| check["check_type"].as_str().unwrap_or("") == "test"))
        .or_else(|| checks.iter().find(|check| check["check_type"].as_str().unwrap_or("") == "build"))
        .or_else(|| checks.first());
    let status = status.unwrap_or_else(|| if checks.iter().any(|check| ["test", "validation"].contains(&check["check_type"].as_str().unwrap_or(""))) { "unknown" } else { "needs-setup" });
    let ts = now();
    db.execute("UPDATE project_validation_summaries SET archived_at=?, archived_reason=? WHERE project_id=? AND archived_at IS NULL", params![ts, "Replaced by refreshed validation summary.", project_id])?;
    let detected = checks.iter().map(|check| json!({"command": check["command"], "check_type": check["check_type"], "source": check["source"], "confidence": check["confidence"]})).collect::<Vec<_>>();
    let summary_id = id();
    db.execute(
        "INSERT INTO project_validation_summaries (id,project_id,status,primary_command,detected_commands,last_failure_summary,source,updated_at) VALUES (?,?,?,?,?,?,?,?)",
        params![summary_id, project_id, status, primary.and_then(|item| item["command"].as_str()).unwrap_or(""), json_text(json!(detected)), failure.unwrap_or(""), source.unwrap_or("detected-checks"), ts],
    )?;
    Ok(enrich_validation(query_json_table(db, "project_validation_summaries", project_id)?.into_iter().next().unwrap_or(json!({}))))
}

fn query_json_table_internal(db: &Connection, table: &str, project_id: &str, include_archived: bool) -> rusqlite::Result<Vec<Value>> {
    let active_filter = if is_archive_table(table) && !include_archived { " AND archived_at IS NULL" } else { "" };
    let sql = format!("SELECT * FROM {table} WHERE project_id=?{active_filter} ORDER BY rowid DESC");
    let mut stmt = db.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|name| name.to_string()).collect();
    let rows = stmt.query_map([project_id], |row| {
        let mut object = serde_json::Map::new();
        for (index, name) in names.iter().enumerate() {
            let text: rusqlite::Result<String> = row.get(index);
            if let Ok(value) = text {
                if matches!(name.as_str(), "goals" | "tags" | "constraints" | "tradeoffs" | "alternatives_considered" | "failed_paths" | "reversal_conditions" | "related_concepts" | "linked_decisions" | "evidence" | "recommendations" | "health_blockers" | "tracked_extensions" | "files" | "source_paths" | "detected_commands") {
                    object.insert(name.clone(), parse_json(value, json!([])));
                } else {
                    object.insert(name.clone(), json!(value));
                }
            } else if let Ok(value) = row.get::<_, i64>(index) {
                object.insert(name.clone(), json!(value));
            } else if let Ok(value) = row.get::<_, f64>(index) {
                object.insert(name.clone(), json!(value));
            } else {
                object.insert(name.clone(), Value::Null);
            }
        }
        Ok(Value::Object(object))
    })?;
    rows.collect()
}

fn latest_health(db: &Connection, project_id: &str) -> rusqlite::Result<Option<Value>> {
    let reports = query_json_table(db, "project_health_reports", project_id)?;
    Ok(reports.into_iter().next().map(enrich_health))
}

fn enrich_health(mut report: Value) -> Value {
    let continuity = report["continuity_score"].as_i64().unwrap_or(0);
    let drift = report["drift_score"].as_i64().unwrap_or(0);
    report["health_interpretation"] = json!(continuity_explanation(continuity));
    report["drift_interpretation"] = json!(drift_explanation(drift));
    if report.get("active_drift_count").is_none() {
        report["active_drift_count"] = json!(0);
    }
    if report.get("docs_warning_count").is_none() {
        report["docs_warning_count"] = json!(0);
    }
    if report.get("validation_issue_count").is_none() {
        report["validation_issue_count"] = json!(0);
    }
    report["health_blockers"] = normalize_json_array(report.get("health_blockers").cloned());
    report["result_meaning"] = json!("Health summarizes accepted Continuity Layer memory. Drift spots are counts; drift score is a separate risk score. It does not prove tests pass.");
    report
}

fn normalize_json_array(value: Option<Value>) -> Value {
    match value {
        Some(Value::Array(items)) => Value::Array(items),
        Some(Value::String(text)) => match serde_json::from_str::<Value>(&text) {
            Ok(Value::Array(items)) => Value::Array(items),
            _ => json!([]),
        },
        _ => json!([]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn normalizes_stringified_health_blockers() {
        assert_eq!(
            normalize_json_array(Some(json!("[\"validation is not marked passing\"]"))),
            json!(["validation is not marked passing"])
        );
        assert_eq!(normalize_json_array(Some(json!("[]"))), json!([]));
        assert_eq!(normalize_json_array(Some(json!("{\"bad\":true}"))), json!([]));
    }

    #[test]
    fn enrich_health_returns_array_health_blockers_for_legacy_rows() {
        let report = enrich_health(json!({
            "continuity_score": 76,
            "drift_score": 15,
            "health_blockers": "[\"validation is not marked passing\"]"
        }));
        assert_eq!(report["health_blockers"], json!(["validation is not marked passing"]));
    }

    #[test]
    fn desktop_scan_ignores_generated_folders_and_prefers_root_readme() {
        let root = temp_scan_dir("tauri-scan-root");
        fs::create_dir_all(root.join(".pytest_cache")).unwrap();
        fs::create_dir_all(root.join("outputs")).unwrap();
        fs::create_dir_all(root.join("__pycache__")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("README.md"), "# Real Root\nRun pytest.\n").unwrap();
        fs::write(root.join("pyproject.toml"), "[project]\nname = \"real-root\"\n").unwrap();
        fs::write(root.join(".continuityignore"), "ignored_docs/\n*.pyc\n").unwrap();
        fs::write(root.join(".pytest_cache").join("README.md"), "# pytest cache directory #\nwhich provides the --lf option.\n").unwrap();
        fs::write(root.join("outputs").join("draft.json"), "{\"caption\":\"noise\"}").unwrap();
        fs::write(root.join("__pycache__").join("mod.pyc"), "noise").unwrap();
        fs::create_dir_all(root.join("ignored_docs")).unwrap();
        fs::write(root.join("ignored_docs").join("README.md"), "# Ignored\n").unwrap();

        let result = scan_path(&root).unwrap();
        let candidate = result["candidates"].as_array().unwrap().first().unwrap();
        let files = candidate["files"].as_array().unwrap();
        assert!(result["ignored_folder_count"].as_i64().unwrap() >= 3);
        assert_eq!(candidate["readme_preview"].as_str().unwrap(), "# Real Root\nRun pytest.\n");
        assert!(candidate["detected_checks"].as_array().unwrap().iter().any(|check| check["command"] == "pytest"));
        assert!(!files.iter().any(|file| file["path"].as_str().unwrap().contains(".pytest_cache")));
        assert!(!files.iter().any(|file| file["path"].as_str().unwrap().contains("outputs")));
        assert!(!files.iter().any(|file| file["path"].as_str().unwrap().contains("ignored_docs")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn source_memory_drafts_exclude_generated_cache_and_outputs() {
        let drafts = source_memory_drafts(&json!([
            {"path":"README.md","excerpt":"# Real Root\nActual project summary."},
            {"path":".pytest_cache/README.md","excerpt":"# pytest cache directory #"},
            {"path":"outputs/draft.json","excerpt":"{\"caption\":\"noise\",\"hook\":\"x\"}"},
            {"path":"outputs/draft2.json","excerpt":"{\"caption\":\"noise\",\"hook\":\"y\"}"}
        ]));
        assert!(drafts.iter().any(|item| item["source_paths"] == json!(["README.md"])));
        assert!(!drafts.iter().any(|item| item["source_paths"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().contains(".pytest_cache"))));
        assert!(!drafts.iter().any(|item| item["title"].as_str().unwrap().contains("Similar JSON group")));
    }

    fn temp_scan_dir(prefix: &str) -> PathBuf {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("{prefix}-{unique}"));
        fs::create_dir_all(&root).unwrap();
        root
    }
}

fn enrich_validation(mut summary: Value) -> Value {
    summary["validation_interpretation"] = json!(validation_explanation(&summary));
    summary
}

fn continuity_explanation(score: i64) -> String {
    if score >= 90 {
        "Strong: the project has clear memory, recent context, and few obvious blockers.".to_string()
    } else if score >= 75 {
        "Healthy: the project is understandable, with a few items worth reviewing.".to_string()
    } else if score >= 60 {
        "Needs review: the project can be followed, but unresolved work or missing checks may slow people down.".to_string()
    } else if score >= 40 {
        "Fragile: important context may be missing, stale, blocked, or spread across too many places.".to_string()
    } else {
        "At risk: do not rely on this project memory until the missing context, blockers, or drift are reviewed.".to_string()
    }
}

fn drift_explanation(score: i64) -> String {
    if score <= 20 {
        "Low drift: the project direction looks mostly stable.".to_string()
    } else if score <= 45 {
        "Some drift: there are open paths or small risks to review before major work.".to_string()
    } else if score <= 70 {
        "High drift: the project may be changing faster than its reasoning is being recorded.".to_string()
    } else {
        "Serious drift: pause and review the project direction before trusting this context.".to_string()
    }
}

fn validation_explanation(summary: &Value) -> String {
    let command = summary["primary_command"].as_str().unwrap_or("");
    let suffix = if command.is_empty() { String::new() } else { format!(" Recommended next command: {command}.") };
    match summary["status"].as_str().unwrap_or("unknown") {
        "passing" => format!("Passing: the last known validation state was good.{suffix}"),
        "failing" => format!("Failing: something needs attention before this project should be treated as stable.{}{}", if summary["last_failure_summary"].as_str().unwrap_or("").is_empty() { "" } else { " Last issue: " }, summary["last_failure_summary"].as_str().unwrap_or("")) + &suffix,
        "stale" => format!("Stale: validation exists, but it may no longer reflect the current project state.{suffix}"),
        "needs-setup" => "Needs setup: Continuity Layer has not found a clear test, build, or validation command yet.".to_string(),
        _ => format!("Unknown: checks were detected, but no one has recorded whether they pass or fail yet.{suffix}")
    }
}

fn latest_health_is_legacy(db: &Connection, project_id: &str) -> bool {
    db.query_row(
        "SELECT health_model_version FROM project_health_reports WHERE project_id=? ORDER BY timestamp DESC LIMIT 1",
        [project_id],
        |row| row.get::<_, Option<String>>(0),
    )
    .map(|version| version.as_deref() != Some(CURRENT_HEALTH_MODEL_VERSION))
    .unwrap_or(false)
}

fn query_workflow_runs(db: &Connection, project_id: &str) -> rusqlite::Result<Vec<Value>> {
    let mut runs = query_json_table(db, "workflow_runs", project_id)?;
    for run in &mut runs {
        if let Some(output) = run.get("output").and_then(Value::as_str) {
            run["output"] = serde_json::from_str(output).unwrap_or(json!({}));
        }
        run["review_required"] = json!(run.get("review_required").and_then(Value::as_str).map(|value| value == "1").unwrap_or(true));
    }
    Ok(runs)
}

#[tauri::command]
fn add_project_update(state: tauri::State<'_, AppState>, project_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let note = input["note"].as_str().unwrap_or("").trim();
    if note.is_empty() {
        return Err("Update note is required.".to_string());
    }
    let source = input["source"].as_str().unwrap_or("manual");
    create_event_and_draft(&db, &project_id, "update", note, source)?;
    overview_value(&db, &project_id).map_err(app_error)
}

fn create_event_and_draft(db: &Connection, project_id: &str, event_type: &str, note: &str, source: &str) -> Result<Value, String> {
    let event_id = id();
    let run_id = id();
    let draft_id = id();
    let ts = now();
    let summary = note.chars().take(220).collect::<String>();
    db.execute("INSERT INTO project_events (id,project_id,event_type,summary,source,timestamp,related_decision_ids,related_task_ids) VALUES (?,?,?,?,?,?,?,?)",
        params![event_id, project_id, event_type, summary, source, ts, "[]", "[]"]).map_err(app_error)?;
    db.execute("INSERT INTO extraction_runs (id,project_id,event_id,status,provider,created_at) VALUES (?,?,?,?,?,?)",
        params![run_id, project_id, event_id, "draft", "tauri-heuristic", ts]).map_err(app_error)?;
    let payload = extraction_payload(note, source);
    db.execute("INSERT INTO extraction_drafts (id,run_id,project_id,event_id,payload,created_at) VALUES (?,?,?,?,?,?)",
        params![draft_id, run_id, project_id, event_id, json_text(payload.clone()), ts]).map_err(app_error)?;
    Ok(payload)
}

#[tauri::command]
fn accept_extraction(state: tauri::State<'_, AppState>, project_id: String, run_id: String, _input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let draft: Value = db.query_row("SELECT id,event_id,payload FROM extraction_drafts WHERE project_id=? AND run_id=? AND accepted_at IS NULL AND dismissed_at IS NULL", params![project_id, run_id], |row| {
        Ok(json!({"id": row.get::<_, String>(0)?, "event_id": row.get::<_, String>(1)?, "payload": parse_json(row.get::<_, String>(2)?, json!({}))}))
    }).map_err(app_error)?;
    let ts = now();
    let event_id = draft["event_id"].as_str().unwrap_or("");
    let payload = &draft["payload"];
    if let Some(summary) = payload["projectSummary"].as_str() {
        db.execute("UPDATE projects SET current_state_summary=?, updated_at=? WHERE id=?", params![summary, ts, project_id]).map_err(app_error)?;
    }
    insert_payload_records(&db, &project_id, draft["id"].as_str().unwrap_or(""), event_id, &run_id, payload)?;
    db.execute("UPDATE extraction_drafts SET accepted_at=? WHERE project_id=? AND run_id=?", params![ts, project_id, run_id]).map_err(app_error)?;
    db.execute("UPDATE extraction_runs SET status='accepted' WHERE project_id=? AND id=?", params![project_id, run_id]).map_err(app_error)?;
    overview_value(&db, &project_id).map_err(app_error)
}

fn insert_payload_records(db: &Connection, project_id: &str, draft_id: &str, event_id: &str, run_id: &str, payload: &Value) -> Result<(), String> {
    let ts = now();
    let empty = Vec::new();
    for (index, item) in payload["decisions"].as_array().unwrap_or(&empty).iter().enumerate() {
        if !draft_id.is_empty() && has_decision_review(db, project_id, draft_id, index as i64)? {
            continue;
        }
        insert_decision_record(db, project_id, event_id, run_id, item, &ts)?;
    }
    for item in payload["branches"].as_array().unwrap_or(&empty) {
        db.execute("INSERT INTO branch_records (id,project_id,branch_name,description,status,reason_created,current_summary,linked_decisions,timestamp,provenance_event_id,provenance_extraction_run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            params![id(), project_id, item["branch_name"].as_str().unwrap_or("Unresolved branch"), item["description"].as_str().unwrap_or(""), item["status"].as_str().unwrap_or("unresolved"), item["reason_created"].as_str().unwrap_or("Draft accepted."), item["current_summary"].as_str().unwrap_or(""), json_text(item["linked_decisions"].clone()), ts, event_id, run_id]).map_err(app_error)?;
    }
    for item in payload["tasks"].as_array().unwrap_or(&empty) {
        db.execute("INSERT INTO task_records (id,project_id,task,status,priority,rationale,linked_decision,blocker_reason,created_at,updated_at,provenance_event_id,provenance_extraction_run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            params![id(), project_id, item["task"].as_str().unwrap_or("Task"), item["status"].as_str().unwrap_or("active"), item["priority"].as_i64().unwrap_or(3), item["rationale"].as_str().unwrap_or(""), item["linked_decision"].as_str().unwrap_or(""), item["blocker_reason"].as_str().unwrap_or(""), ts, ts, event_id, run_id]).map_err(app_error)?;
    }
    for item in payload["driftWarnings"].as_array().unwrap_or(&empty) {
        db.execute("INSERT INTO drift_warnings (id,project_id,drift_type,description,severity,evidence,suggested_review,timestamp,provenance_event_id,provenance_extraction_run_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
            params![id(), project_id, item["drift_type"].as_str().unwrap_or("drift"), item["description"].as_str().unwrap_or(""), item["severity"].as_i64().unwrap_or(2), json_text(item["evidence"].clone()), item["suggested_review"].as_str().unwrap_or("Review this item."), ts, event_id, run_id]).map_err(app_error)?;
    }
    Ok(())
}

#[tauri::command]
fn get_decision_review(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    decision_review_value(&db, &project_id)
}

#[tauri::command]
fn approve_decision_suggestion(state: tauri::State<'_, AppState>, project_id: String, draft_id: String, decision_index: i64) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let draft = pending_draft_by_id(&db, &project_id, &draft_id)?.ok_or_else(|| "Decision suggestion not found.".to_string())?;
    if has_decision_review(&db, &project_id, &draft_id, decision_index)? {
        return Err("Decision suggestion already reviewed.".to_string());
    }
    let decision = draft["payload"]["decisions"].as_array()
        .and_then(|items| items.get(decision_index as usize))
        .ok_or_else(|| "Decision suggestion not found.".to_string())?;
    let ts = now();
    insert_decision_record(&db, &project_id, draft["event_id"].as_str().unwrap_or(""), draft["run_id"].as_str().unwrap_or(""), decision, &ts)?;
    db.execute(
        "INSERT INTO extraction_decision_reviews (id,project_id,draft_id,run_id,event_id,decision_index,status,reason,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?)",
        params![id(), project_id, draft_id, draft["run_id"].as_str().unwrap_or(""), draft["event_id"].as_str().unwrap_or(""), decision_index, "approved", "", ts]
    ).map_err(app_error)?;
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", params![now(), project_id]).map_err(app_error)?;
    decision_review_value(&db, &project_id)
}

#[tauri::command]
fn dismiss_decision_suggestion(state: tauri::State<'_, AppState>, project_id: String, draft_id: String, decision_index: i64, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let draft = pending_draft_by_id(&db, &project_id, &draft_id)?.ok_or_else(|| "Decision suggestion not found.".to_string())?;
    if has_decision_review(&db, &project_id, &draft_id, decision_index)? {
        return Err("Decision suggestion already reviewed.".to_string());
    }
    if draft["payload"]["decisions"].as_array().and_then(|items| items.get(decision_index as usize)).is_none() {
        return Err("Decision suggestion not found.".to_string());
    }
    let ts = now();
    let reason = input["reason"].as_str().unwrap_or("Dismissed from Decision Review.");
    db.execute(
        "INSERT INTO extraction_decision_reviews (id,project_id,draft_id,run_id,event_id,decision_index,status,reason,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?)",
        params![id(), project_id, draft_id, draft["run_id"].as_str().unwrap_or(""), draft["event_id"].as_str().unwrap_or(""), decision_index, "dismissed", reason, ts]
    ).map_err(app_error)?;
    db.execute("UPDATE projects SET updated_at=? WHERE id=?", params![now(), project_id]).map_err(app_error)?;
    decision_review_value(&db, &project_id)
}

fn pending_draft_by_id(db: &Connection, project_id: &str, draft_id: &str) -> Result<Option<Value>, String> {
    db.query_row(
        "SELECT id,run_id,event_id,payload,created_at FROM extraction_drafts WHERE project_id=? AND id=? AND accepted_at IS NULL AND dismissed_at IS NULL",
        params![project_id, draft_id],
        |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "run_id": row.get::<_, String>(1)?,
                "event_id": row.get::<_, String>(2)?,
                "payload": parse_json(row.get::<_, String>(3)?, json!({})),
                "created_at": row.get::<_, String>(4)?
            }))
        }
    ).optional().map_err(app_error)
}

fn decision_review_value(db: &Connection, project_id: &str) -> Result<Value, String> {
    let project_exists: Option<String> = db.query_row("SELECT id FROM projects WHERE id=?", params![project_id], |row| row.get(0)).optional().map_err(app_error)?;
    if project_exists.is_none() {
        return Err("Project not found.".to_string());
    }
    let mut reviews = BTreeMap::new();
    let mut review_stmt = db.prepare("SELECT draft_id,decision_index,status,reason,reviewed_at FROM extraction_decision_reviews WHERE project_id=?").map_err(app_error)?;
    let review_rows = review_stmt.query_map(params![project_id], |row| {
        Ok(json!({
            "draft_id": row.get::<_, String>(0)?,
            "decision_index": row.get::<_, i64>(1)?,
            "status": row.get::<_, String>(2)?,
            "reason": row.get::<_, String>(3)?,
            "reviewed_at": row.get::<_, String>(4)?
        }))
    }).map_err(app_error)?;
    for row in review_rows {
        let value = row.map_err(app_error)?;
        reviews.insert(format!("{}:{}", value["draft_id"].as_str().unwrap_or(""), value["decision_index"].as_i64().unwrap_or(-1)), value);
    }

    let mut groups: BTreeMap<String, Value> = BTreeMap::new();
    let mut pending_count = 0;
    let mut dismissed_count = 0;
    let mut draft_stmt = db.prepare("SELECT id,run_id,event_id,payload,created_at FROM extraction_drafts WHERE project_id=? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC").map_err(app_error)?;
    let draft_rows = draft_stmt.query_map(params![project_id], |row| {
        Ok(json!({
            "id": row.get::<_, String>(0)?,
            "run_id": row.get::<_, String>(1)?,
            "event_id": row.get::<_, String>(2)?,
            "payload": parse_json(row.get::<_, String>(3)?, json!({})),
            "created_at": row.get::<_, String>(4)?
        }))
    }).map_err(app_error)?;
    for draft_row in draft_rows {
        let draft = draft_row.map_err(app_error)?;
        let empty = Vec::new();
        for (index, decision) in draft["payload"]["decisions"].as_array().unwrap_or(&empty).iter().enumerate() {
            let review_key = format!("{}:{}", draft["id"].as_str().unwrap_or(""), index);
            let review = reviews.get(&review_key);
            let status = review.and_then(|item| item["status"].as_str()).unwrap_or("pending");
            if status == "dismissed" {
                dismissed_count += 1;
            }
            if status != "pending" {
                continue;
            }
            pending_count += 1;
            let (issue_key, issue_title) = decision_issue(
                decision["decision"].as_str().unwrap_or(""),
                decision["served_goal"].as_str().unwrap_or(""),
                decision["source"].as_str().unwrap_or("")
            );
            let suggestion = json!({
                "draft_id": draft["id"].as_str().unwrap_or(""),
                "run_id": draft["run_id"].as_str().unwrap_or(""),
                "event_id": draft["event_id"].as_str().unwrap_or(""),
                "decision_index": index,
                "issue_key": issue_key,
                "issue_title": issue_title,
                "decision": decision,
                "source": decision["source"].as_str().unwrap_or("draft"),
                "created_at": draft["created_at"].as_str().unwrap_or(""),
                "review_status": "pending"
            });
            let group = groups.entry(issue_key.clone()).or_insert_with(|| json!({"issue_key": issue_key, "issue_title": issue_title, "suggestions": []}));
            group["suggestions"].as_array_mut().unwrap().push(suggestion);
        }
    }
    let accepted_count: i64 = db.query_row("SELECT COUNT(*) FROM decision_records WHERE project_id=? AND archived_at IS NULL", params![project_id], |row| row.get(0)).map_err(app_error)?;
    let mut group_values: Vec<Value> = groups.into_values().collect();
    group_values.sort_by(|a, b| b["suggestions"].as_array().map(|items| items.len()).unwrap_or(0).cmp(&a["suggestions"].as_array().map(|items| items.len()).unwrap_or(0)));
    Ok(json!({
        "project_id": project_id,
        "generated_at": now(),
        "accepted_decision_count": accepted_count,
        "pending_decision_count": pending_count,
        "dismissed_decision_count": dismissed_count,
        "groups": group_values
    }))
}

fn decision_issue(decision: &str, served_goal: &str, source: &str) -> (String, String) {
    let text = format!("{served_goal} {decision} {source}").to_lowercase();
    let stop = ["decision", "because", "should", "project", "review", "using", "with", "from", "this", "that", "keep"];
    let mut words = Vec::new();
    for word in Regex::new(r"\b[a-z0-9][a-z0-9-]{3,}\b").unwrap().find_iter(&text) {
        let value = word.as_str();
        if !stop.contains(&value) {
            words.push(value.to_string());
        }
        if words.len() >= 3 {
            break;
        }
    }
    let key = if words.is_empty() { "general".to_string() } else { words.join("-") };
    let title = if !served_goal.trim().is_empty() {
        served_goal.to_string()
    } else if words.is_empty() {
        "General project rationale".to_string()
    } else {
        words.iter().map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new()
            }
        }).collect::<Vec<_>>().join(" ")
    };
    (key.chars().take(80).collect(), title)
}

#[tauri::command]
fn list_workflow_modules() -> Result<Value, String> {
    Ok(workflow_modules())
}

#[tauri::command]
fn scan_local_projects(state: tauri::State<'_, AppState>, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let root = input["rootPath"].as_str().ok_or_else(|| "A local rootPath is required in desktop mode.".to_string())?;
    scan_path(Path::new(root))
}

fn scan_path(root: &Path) -> Result<Value, String> {
    if !root.exists() {
        return Err("Selected folder does not exist.".to_string());
    }
    let ignore_patterns = read_continuity_ignore(root);
    let mut files = Vec::new();
    let mut ignored_count = 0;
    let mut unreadable_count = 0;
    for entry in WalkDir::new(root).max_depth(5).into_iter().filter_entry(|entry| {
        if entry.path() == root { return true; }
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
        let skip = is_ignored_path(&rel, entry.file_type().is_dir(), &ignore_patterns);
        if skip { ignored_count += 1; }
        !skip
    }).take(500) {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                unreadable_count += 1;
                continue;
            }
        };
        if !entry.file_type().is_file() { continue; }
        let path = entry.path();
        let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if size > 512_000 { continue; }
        let text = fs::read_to_string(path).unwrap_or_else(|_| {
            unreadable_count += 1;
            String::new()
        });
        if text.is_empty() && size > 0 { continue; }
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        files.push(json!({"path": rel, "size": size, "kind": "text", "excerpt": text.chars().take(4000).collect::<String>()}));
    }
    files.sort_by_key(|file| project_file_priority(file["path"].as_str().unwrap_or("")));
    let candidate = candidate_from_files(root, files)?;
    let mut warnings = Vec::new();
    if ignored_count > 0 {
        warnings.push(json!({"code":"generated-folders-skipped","message": format!("Skipped {ignored_count} generated/cache folder(s)."),"severity":"info","warning_explanation":"Continuity Layer skipped generated/cache folders so scan results stay focused on source and docs."}));
    }
    if unreadable_count > 0 {
        warnings.push(json!({"code":"unreadable-files-skipped","message": format!("Skipped {unreadable_count} unreadable file(s)."),"severity":"info","warning_explanation":"Some files could not be read. They were skipped safely; the scan can still be useful."}));
    }
    let candidates = if candidate["confidence"].as_f64().unwrap_or(0.0) > 0.15 { vec![candidate] } else { warnings.push(json!({"code":"no-candidates","message":"No strong project root found.","severity":"warning","warning_explanation":"No strong project root was found. Try selecting a folder with a README, package/config file, or source entrypoint."})); Vec::new() };
    Ok(json!({"candidates": candidates, "warnings": warnings, "ignored_folder_count": ignored_count, "unreadable_file_count": unreadable_count, "scanned_at": now()}))
}

fn candidate_from_files(root: &Path, files: Vec<Value>) -> Result<Value, String> {
    let name = root.file_name().map(|value| value.to_string_lossy().to_string()).unwrap_or_else(|| "Tracked Project".to_string());
    let mut evidence = Vec::new();
    let mut reasons = Vec::new();
    let mut stack = HashSet::new();
    let mut checks = Vec::new();
    let mut signals = Vec::new();
    let mut readme = String::new();
    let mut readme_priority = i32::MAX;
    for file in &files {
        let path = file["path"].as_str().unwrap_or("");
        let lower = path.to_lowercase();
        let excerpt = file["excerpt"].as_str().unwrap_or("");
        if lower.contains("readme") && !is_fixture_or_generated_path(path) {
            evidence.push(path.to_string());
            reasons.push("README found");
            let priority = project_file_priority(path);
            if readme.is_empty() || priority < readme_priority {
                readme = excerpt.chars().take(700).collect();
                readme_priority = priority;
            }
        }
        if lower.ends_with("package.json") {
            evidence.push(path.to_string());
            reasons.push("package.json scripts");
            stack.insert("Node/TypeScript".to_string());
            for check in detect_package_checks(excerpt, path) {
                checks.push(check);
            }
        }
        if lower.ends_with("pyproject.toml") || lower.ends_with("requirements.txt") {
            stack.insert("Python".to_string());
            reasons.push("Python project files");
            checks.push(json!({"command":"pytest","check_type":"test","source":path,"confidence":0.65}));
        }
        if lower.contains("src/") || lower.starts_with("src") {
            reasons.push("source entrypoint");
        }
        if lower.contains("why") || lower.contains("architecture") || excerpt.to_lowercase().contains("why-layer") {
            reasons.push("why-layer docs");
            signals.push(json!({"signal_type":"why-layer","label":"Why-layer docs","description":"Project contains reasoning or architecture notes that may preserve decision context.","severity":1,"source":path}));
        }
        if is_docs_evidence_path(path) && is_product_copy_drift_language(excerpt) {
            signals.push(json!({"signal_type":"docs-warning","label":"Product copy uses drift language","description":"Docs or launch copy mention drift/change language. This is tracked separately from true code/project drift.","severity":1,"source":path}));
        } else if is_docs_evidence_path(path) && Regex::new("(?i)deprecated|outdated|old command|no longer accurate|TODO update docs|docs drift").unwrap().is_match(excerpt) {
            signals.push(json!({"signal_type":"docs-warning","label":"Docs may need review","description":"Documentation contains outdated/TODO language. Review separately from active project drift.","severity":2,"source":path}));
        }
        let text = excerpt.to_lowercase();
        if !is_fixture_or_generated_path(path) && !lower.ends_with(".json") && !lower.ends_with(".gitignore") && (text.contains("system_sweep") || text.contains("validation") || text.contains("health check")) {
            reasons.push("validation command");
            checks.push(json!({"command":"system_sweep or validation command referenced in docs","check_type":"validation","source":path,"confidence":0.72}));
        }
    }
    checks = filter_low_value_checks(dedupe_checks(checks));
    reasons.sort();
    reasons.dedup();
    let confidence = (0.25 + reasons.len() as f64 * 0.11 + checks.len() as f64 * 0.06).min(0.95);
    Ok(json!({
        "id": id(),
        "name": name,
        "path": root.to_string_lossy(),
        "evidence_files": evidence,
        "detection_reasons": reasons,
        "readme_preview": readme,
        "detected_stack": stack.into_iter().collect::<Vec<_>>(),
        "detected_checks": checks,
        "signals": signals,
        "confidence": confidence,
        "files": files,
        "source": "local-path"
    }))
}

fn detect_package_checks(text: &str, source: &str) -> Vec<Value> {
    let mut checks = Vec::new();
    let re = Regex::new(r#""([^"]*(test|build|lint|typecheck|check|validate|health|sweep)[^"]*)"\s*:\s*"([^"]+)""#).unwrap();
    for cap in re.captures_iter(text) {
        let name = cap.get(1).map(|m| m.as_str()).unwrap_or("check");
        let command = format!("npm run {name}");
        let kind = if name.contains("test") {"test"} else if name.contains("build") {"build"} else if name.contains("lint") {"lint"} else if name.contains("type") {"typecheck"} else {"validation"};
        checks.push(json!({"command": command, "check_type": kind, "source": source, "confidence": 0.86}));
    }
    checks
}

fn read_continuity_ignore(root: &Path) -> Vec<String> {
    let path = root.join(".continuityignore");
    let text = fs::read_to_string(path).unwrap_or_default();
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_string)
        .collect()
}

fn is_ignored_path(path: &str, is_dir: bool, patterns: &[String]) -> bool {
    let normalized = path.replace('\\', "/").trim_start_matches("./").to_lowercase();
    if normalized.is_empty() { return false; }
    let built_in = ["node_modules", ".git", "dist", "build", "outputs", "__pycache__", ".pytest_cache", ".cache", "coverage", ".venv", "venv", ".next", "target", "data"];
    if normalized.split('/').any(|part| built_in.iter().any(|item| item == &part)) {
        return true;
    }
    patterns.iter().any(|pattern| matches_ignore_pattern(&normalized, pattern, is_dir))
}

fn matches_ignore_pattern(path: &str, pattern: &str, is_dir: bool) -> bool {
    let normalized = pattern.replace('\\', "/").trim_start_matches('/').to_lowercase();
    if normalized.ends_with('/') {
        let folder = normalized.trim_end_matches('/');
        return if is_dir {
            path == folder || path.ends_with(&format!("/{folder}")) || path.starts_with(&format!("{folder}/"))
        } else {
            path.starts_with(&format!("{folder}/")) || path.contains(&format!("/{folder}/"))
        };
    }
    if normalized.contains('*') {
        let regex = format!("(^|/){}$", regex::escape(&normalized).replace("\\*", ".*"));
        return Regex::new(&regex).map(|re| re.is_match(path)).unwrap_or(false);
    }
    path == normalized || path.ends_with(&format!("/{normalized}"))
}

fn is_docs_evidence_path(file_path: &str) -> bool {
    let lower = file_path.replace('\\', "/").to_lowercase();
    Regex::new(r"(^|/)(readme\.md|readme\.txt)$").unwrap().is_match(&lower)
        || lower.starts_with("docs/")
        || lower.starts_with("site/")
}

fn is_product_copy_drift_language(text: &str) -> bool {
    Regex::new(r"(?i)(drift risks?|why it changed|long-running,?\s+evolving work|stop re-explaining|compact continuity packets|shared project memory)").unwrap().is_match(text)
        && Regex::new(r"(?i)(continuity layer|project memory|ai builders|early access)").unwrap().is_match(text)
}

fn project_file_priority(file_path: &str) -> i32 {
    let lower = file_path.replace('\\', "/").to_lowercase();
    if is_fixture_or_generated_path(&lower) {
        return 20;
    }
    if Regex::new(r"^(readme\.md|readme\.txt|package\.json|pyproject\.toml|cargo\.toml|requirements\.txt|tsconfig\.json|vite\.config\.ts|vitest\.config\.ts)$").unwrap().is_match(&lower) {
        return 0;
    }
    if lower == "src-tauri/cargo.toml" || lower == "src-tauri/tauri.conf.json" {
        return 1;
    }
    if lower.starts_with("docs/") {
        return 2;
    }
    if Regex::new(r"^(client|server|shared|scripts|src-tauri/src)/").unwrap().is_match(&lower) {
        return 3;
    }
    if lower.starts_with("tests/") {
        return 4;
    }
    if lower.starts_with("fixtures/") {
        return 8;
    }
    if Regex::new(r"(conversation|backup|export|logs?/)").unwrap().is_match(&lower) {
        return 9;
    }
    6
}

fn insert_source_memory_for_snapshot(db: &Connection, project_id: &str, snapshot_id: &str, files: &Value) -> Result<(), String> {
    let ts = now();
    for item in source_memory_drafts(files).into_iter().take(24) {
        db.execute("INSERT INTO source_memory_records (id,project_id,source_kind,title,summary,source_paths,status,provenance_snapshot_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            params![id(), project_id, item["source_kind"].as_str().unwrap_or("text"), item["title"].as_str().unwrap_or("Source summary"), item["summary"].as_str().unwrap_or(""), json_text(item["source_paths"].clone()), "pending", snapshot_id, ts, ts]).map_err(app_error)?;
    }
    Ok(())
}

fn insert_decision_record(db: &Connection, project_id: &str, event_id: &str, run_id: &str, item: &Value, ts: &str) -> Result<(), String> {
    db.execute("INSERT INTO decision_records (id,project_id,decision,rationale,constraints,tradeoffs,alternatives_considered,failed_paths,served_goal,reversal_conditions,confidence,source,timestamp,provenance_event_id,provenance_extraction_run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![id(), project_id, item["decision"].as_str().unwrap_or("Decision"), item["rationale"].as_str().unwrap_or(""), json_text(item["constraints"].clone()), json_text(item["tradeoffs"].clone()), json_text(item["alternatives_considered"].clone()), json_text(item["failed_paths"].clone()), item["served_goal"].as_str().unwrap_or(""), json_text(item["reversal_conditions"].clone()), item["confidence"].as_f64().unwrap_or(0.55), item["source"].as_str().unwrap_or("draft"), ts, event_id, run_id]).map_err(app_error)?;
    Ok(())
}

fn has_decision_review(db: &Connection, project_id: &str, draft_id: &str, decision_index: i64) -> Result<bool, String> {
    let exists: Option<String> = db.query_row(
        "SELECT id FROM extraction_decision_reviews WHERE project_id=? AND draft_id=? AND decision_index=?",
        params![project_id, draft_id, decision_index],
        |row| row.get(0)
    ).optional().map_err(app_error)?;
    Ok(exists.is_some())
}

fn source_memory_drafts(files: &Value) -> Vec<Value> {
    let empty = Vec::new();
    let array = files.as_array().unwrap_or(&empty);
    let mut drafts = Vec::new();
    for file in array.iter().filter(|file| {
        let path = file["path"].as_str().unwrap_or("");
        path.to_lowercase().ends_with(".md") && !is_fixture_or_generated_path(path)
    }).take(12) {
        let path = file["path"].as_str().unwrap_or("");
        let excerpt = file["excerpt"].as_str().unwrap_or("");
        if excerpt.trim().is_empty() { continue; }
        let title = excerpt.lines().find(|line| line.trim_start().starts_with("# ")).map(|line| line.trim_start_matches('#').trim().to_string()).unwrap_or_else(|| Path::new(path).file_name().map(|value| value.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string()));
        let headings = excerpt.lines().filter(|line| line.trim_start().starts_with('#')).take(6).map(|line| line.trim_start_matches('#').trim()).collect::<Vec<_>>().join(" / ");
        let prose = excerpt.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#')).take(6).collect::<Vec<_>>().join(" ");
        let summary = format!("Summary of {path}. {} {}", if headings.is_empty() { String::new() } else { format!("Headings: {headings}.") }, prose.chars().take(520).collect::<String>());
        drafts.push(json!({"source_kind":"markdown","title":title,"summary":summary,"source_paths":[path]}));
    }
    let json_files = array.iter()
        .filter(|file| file["path"].as_str().unwrap_or("").to_lowercase().ends_with(".json"))
        .filter(|file| !is_fixture_or_generated_path(file["path"].as_str().unwrap_or("")))
        .filter_map(|file| {
            let path = file["path"].as_str().unwrap_or("").to_string();
            let keys = json_keys(file["excerpt"].as_str().unwrap_or(""));
            if keys.is_empty() { None } else { Some((path, keys)) }
        })
        .collect::<Vec<_>>();
    let mut used = HashSet::new();
    for (index, (path, keys)) in json_files.iter().enumerate() {
        if used.contains(&index) { continue; }
        let mut group = vec![path.clone()];
        used.insert(index);
        for (other_index, (other_path, other_keys)) in json_files.iter().enumerate().skip(index + 1) {
            if !used.contains(&other_index) && key_similarity(keys, other_keys) >= 0.72 {
                group.push(other_path.clone());
                used.insert(other_index);
            }
        }
        if group.len() > 1 {
            drafts.push(json!({
                "source_kind":"json-group",
                "title": format!("Similar JSON group ({} files)", group.len()),
                "summary": format!("{} JSON files appear to share a similar structure. Shared keys include {}. Representative files: {}.", group.len(), keys.iter().take(10).cloned().collect::<Vec<_>>().join(", "), group.iter().take(5).cloned().collect::<Vec<_>>().join(", ")),
                "source_paths": group
            }));
        }
    }
    drafts
}

fn json_keys(text: &str) -> Vec<String> {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let mut keys = Vec::new();
    collect_json_keys(&value, "", 0, &mut keys);
    keys.sort();
    keys.dedup();
    keys
}

fn collect_json_keys(value: &Value, prefix: &str, depth: usize, keys: &mut Vec<String>) {
    if depth > 2 { return; }
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                let full = if prefix.is_empty() { key.clone() } else { format!("{prefix}.{key}") };
                keys.push(full.to_lowercase());
                collect_json_keys(child, &full, depth + 1, keys);
            }
        }
        Value::Array(items) => {
            for item in items.iter().take(3) {
                collect_json_keys(item, prefix, depth + 1, keys);
            }
        }
        _ => {}
    }
}

fn key_similarity(a: &[String], b: &[String]) -> f64 {
    let left = a.iter().collect::<HashSet<_>>();
    let right = b.iter().collect::<HashSet<_>>();
    let intersection = left.intersection(&right).count() as f64;
    let union = left.union(&right).count().max(1) as f64;
    intersection / union
}

#[tauri::command]
fn track_candidate(state: tauri::State<'_, AppState>, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let candidate = input.get("candidate").unwrap_or(&input);
    let db = state.db.lock().map_err(app_error)?;
    let project = create_project_from_candidate(&db, candidate)?;
    let project_id = project["id"].as_str().unwrap_or("");
    let snapshot_id = id();
    let ts = now();
    db.execute("INSERT INTO folder_snapshots (id,project_id,folder_path,source,file_count,tracked_extensions,summary,files,timestamp) VALUES (?,?,?,?,?,?,?,?,?)",
        params![snapshot_id, project_id, candidate["path"].as_str().unwrap_or(""), candidate["source"].as_str().unwrap_or("local-path"), candidate["files"].as_array().map(|a| a.len()).unwrap_or(0) as i64, "[]", candidate["readme_preview"].as_str().unwrap_or(""), json_text(candidate["files"].clone()), ts]).map_err(app_error)?;
    insert_source_memory_for_snapshot(&db, project_id, &snapshot_id, &candidate["files"])?;
    for check in candidate["detected_checks"].as_array().unwrap_or(&Vec::new()) {
        db.execute("INSERT INTO project_checks (id,project_id,command,check_type,source,confidence,last_seen) VALUES (?,?,?,?,?,?,?)",
            params![id(), project_id, check["command"].as_str().unwrap_or("check"), check["check_type"].as_str().unwrap_or("unknown"), check["source"].as_str().unwrap_or("scan"), check["confidence"].as_f64().unwrap_or(0.7), ts]).map_err(app_error)?;
    }
    for signal in candidate["signals"].as_array().unwrap_or(&Vec::new()) {
        db.execute("INSERT INTO project_signals (id,project_id,signal_type,label,description,severity,source,timestamp) VALUES (?,?,?,?,?,?,?,?)",
            params![id(), project_id, signal["signal_type"].as_str().unwrap_or("stack"), signal["label"].as_str().unwrap_or("Project signal"), signal["description"].as_str().unwrap_or(""), signal["severity"].as_i64().unwrap_or(1), signal["source"].as_str().unwrap_or("scan"), ts]).map_err(app_error)?;
    }
    let payload = create_event_and_draft(&db, project_id, "project-import", candidate["readme_preview"].as_str().unwrap_or("Imported project folder."), "local-folder")?;
    Ok(json!({"project": project, "snapshot": query_json_table(&db, "folder_snapshots", project_id).map_err(app_error)?.first().cloned().unwrap_or(json!({})), "draft": {"payload": payload}, "checks": query_json_table(&db, "project_checks", project_id).map_err(app_error)?, "signals": query_json_table(&db, "project_signals", project_id).map_err(app_error)?}))
}

fn create_project_from_candidate(db: &Connection, candidate: &Value) -> Result<Value, String> {
    let project_id = id();
    let ts = now();
    let name = candidate["name"].as_str().unwrap_or("Tracked Project");
    let summary = candidate["readme_preview"].as_str().unwrap_or("");
    db.execute("INSERT INTO projects (id,name,description,category,status,created_at,updated_at,goals,current_state_summary,health_score,tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        params![project_id, name, summary, "software", "active", ts, ts, "[]", summary, 0, json_text(json!(["imported"]))]).map_err(app_error)?;
    get_project_value(db, &project_id).map_err(app_error)?.ok_or_else(|| "Project import failed.".to_string())
}

#[tauri::command]
fn add_folder_snapshot(state: tauri::State<'_, AppState>, project_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    if let Some(path) = input["folderPath"].as_str() {
        let result = scan_path(Path::new(path))?;
        let candidate = result["candidates"].as_array().and_then(|items| items.first()).cloned().ok_or_else(|| "No project candidate found in folder.".to_string())?;
        let snapshot_id = id();
        db.execute("INSERT INTO folder_snapshots (id,project_id,folder_path,source,file_count,tracked_extensions,summary,files,timestamp) VALUES (?,?,?,?,?,?,?,?,?)",
            params![snapshot_id, project_id, path, "local-path", candidate["files"].as_array().map(|a| a.len()).unwrap_or(0) as i64, "[]", candidate["readme_preview"].as_str().unwrap_or(""), json_text(candidate["files"].clone()), now()]).map_err(app_error)?;
        insert_source_memory_for_snapshot(&db, &project_id, &snapshot_id, &candidate["files"])?;
        create_event_and_draft(&db, &project_id, "folder-snapshot", candidate["readme_preview"].as_str().unwrap_or("Folder snapshot imported."), "local-folder")?;
    }
    overview_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn generate_health_report(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let overview = overview_value(&db, &project_id).map_err(app_error)?;
    let branches = count_where(&db, "branch_records", &project_id, "status NOT IN ('merged','abandoned')")?;
    let blocked = count_where(&db, "task_records", &project_id, "status='blocked'")?;
    let drift = count_all(&db, "drift_warnings", &project_id)?;
    let contradictions = overview["driftWarnings"].as_array().unwrap_or(&Vec::new()).iter().filter(|warning| {
        let text = format!("{} {}", warning["drift_type"].as_str().unwrap_or(""), warning["description"].as_str().unwrap_or(""));
        Regex::new("(?i)(conflict|contradict|diverge)").unwrap().is_match(&text)
    }).count() as i64;
    let checks = count_all(&db, "project_checks", &project_id)?;
    let decisions = overview["decisions"].as_array().map(|items| items.len()).unwrap_or(0) as i64;
    let events = overview["events"].as_array().map(|items| items.len()).unwrap_or(0) as i64;
    let snapshots = overview["folderSnapshots"].as_array().map(|items| items.len()).unwrap_or(0) as i64;
    let signals = overview["signals"].as_array().map(|items| items.len()).unwrap_or(0) as i64;
    let has_validation_check = overview["checks"].as_array().unwrap_or(&Vec::new()).iter().any(|check| {
        matches!(check["check_type"].as_str().unwrap_or(""), "test" | "validation" | "build" | "typecheck")
    });
    let stability_risks = overview["signals"].as_array().unwrap_or(&Vec::new()).iter().filter(|signal| signal["signal_type"].as_str().unwrap_or("") == "stability-risk").count() as i64;
    let docs_warnings = overview["signals"].as_array().unwrap_or(&Vec::new()).iter().filter(|signal| signal["signal_type"].as_str().unwrap_or("") == "docs-warning").count() as i64;
    let missing_checks = if has_validation_check { 0 } else { 1 };
    let validation_status_issue = match overview["validationSummary"]["status"].as_str().unwrap_or("unknown") {
        "failing" | "stale" | "needs-setup" => 1,
        _ => 0,
    };
    let validation_issues = if missing_checks > 0 || validation_status_issue > 0 { 1 } else { 0 };
    let validation_passing = overview["validationSummary"]["status"].as_str().unwrap_or("") == "passing";
    let noisy_checks = overview["checks"].as_array().unwrap_or(&Vec::new()).iter().filter(|check| {
        is_noisy_check(check["command"].as_str().unwrap_or(""), check["source"].as_str().unwrap_or(""))
    }).count() as i64;
    let has_root_checks = overview["checks"].as_array().unwrap_or(&Vec::new()).iter().any(|check| {
        is_root_check(check["source"].as_str().unwrap_or(""), check["command"].as_str().unwrap_or(""))
    });
    let code_grounded = overview["sourceMemory"].as_array().map(|items| !items.is_empty()).unwrap_or(false)
        || is_code_grounded_summary(&format!("{}\n{}", overview["project"]["current_state_summary"].as_str().unwrap_or(""), overview["project"]["description"].as_str().unwrap_or("")));
    let mut health_blockers: Vec<String> = Vec::new();
    if drift > 0 { health_blockers.push(format!("{drift} active drift warning(s)")); }
    if contradictions > 0 { health_blockers.push(format!("{contradictions} contradiction warning(s)")); }
    if branches > 0 { health_blockers.push(format!("{branches} unresolved branch(es)")); }
    if blocked > 0 { health_blockers.push(format!("{blocked} blocked task(s)")); }
    if !validation_passing { health_blockers.push("validation is not marked passing".to_string()); }
    if !has_root_checks { health_blockers.push("no root validation/build/test check is active".to_string()); }
    if noisy_checks > 0 { health_blockers.push(format!("{noisy_checks} noisy fixture/docs check(s) are active")); }
    if !code_grounded { health_blockers.push("summary/source memory is not code-grounded".to_string()); }
    let continuity = (68_i64
        + (decisions * 3).min(12)
        + (events * 2).min(10)
        + (snapshots * 4).min(8)
        + if has_validation_check { 8 } else { 0 }
        + (signals - stability_risks).clamp(0, 4)
        - branches * 4
        - blocked * 7
        - drift * 5
        - validation_issues * 8
        - noisy_checks.min(8)
        - stability_risks * 4).clamp(20, 98);
    let continuity = if health_blockers.is_empty() && validation_issues == 0 { 100 } else { continuity.min(94) };
    let drift_score = (10_i64 + branches * 8 + blocked * 10 + drift * 14 + validation_issues * 10 + stability_risks * 7 - if has_validation_check { 5 } else { 0 }).clamp(0, 100);
    let recommendations = if checks == 0 { json!(["Add or document validation commands before relying on this project state."]) } else { json!(["Run the detected validation checks before major changes.", "Review unresolved branches and stale assumptions."]) };
    db.execute("INSERT INTO project_health_reports (id,project_id,continuity_score,drift_score,active_drift_count,unresolved_branch_count,stale_assumption_count,blocked_task_count,contradiction_count,docs_warning_count,validation_issue_count,health_blockers,summary,recommendations,timestamp,health_model_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![id(), project_id, continuity, drift_score, drift, branches, missing_checks, blocked, contradictions, docs_warnings, validation_issues, json_text(json!(health_blockers)), format!("Continuity is {continuity}/100 with {drift} active drift warning(s), {docs_warnings} docs/copy warning(s), {branches} unresolved branch(es), {blocked} blocked task(s), {validation_issues} validation issue(s), and {checks} detected check(s). Drift score {drift_score}/100 is a risk score, not a spot count."), json_text(recommendations), now(), CURRENT_HEALTH_MODEL_VERSION]).map_err(app_error)?;
    db.execute("UPDATE projects SET health_score=?, updated_at=? WHERE id=?", params![continuity, now(), project_id]).map_err(app_error)?;
    overview_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn get_health_report(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    Ok(latest_health(&db, &project_id).map_err(app_error)?.unwrap_or(Value::Null))
}

#[tauri::command]
fn get_validation_summary(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    validation_summary_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn refresh_validation_summary(state: tauri::State<'_, AppState>, project_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    refresh_validation_summary_db(
        &db,
        &project_id,
        input["status"].as_str(),
        input["failure"].as_str(),
        input["source"].as_str(),
    ).map_err(app_error)
}

fn count_all(db: &Connection, table: &str, project_id: &str) -> Result<i64, String> {
    let active_filter = if is_archive_table(table) { " AND archived_at IS NULL" } else { "" };
    db.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE project_id=?{active_filter}"), [project_id], |row| row.get(0)).map_err(app_error)
}

fn dedupe_checks(checks: Vec<Value>) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for mut check in checks {
        let command = check["command"].as_str().unwrap_or("").to_string();
        let kind = check["check_type"].as_str().unwrap_or("").to_string();
        let key = format!("{command}|{kind}");
        if seen.insert(key) {
            if command == "system_sweep or validation command referenced in docs" {
                check["source"] = json!("project docs");
            }
            output.push(check);
        }
    }
    output
}

fn filter_low_value_checks(checks: Vec<Value>) -> Vec<Value> {
    let has_root_concrete = checks.iter().any(|check| {
        let source = check["source"].as_str().unwrap_or("");
        let command = check["command"].as_str().unwrap_or("");
        !source.replace('\\', "/").contains('/') && !is_generic_validation_reference(command)
    });
    let has_concrete_validation = checks.iter().any(|check| {
        check["check_type"].as_str().unwrap_or("") == "validation" && !is_generic_validation_reference(check["command"].as_str().unwrap_or(""))
    });
    checks.into_iter().filter(|check| {
        let source = check["source"].as_str().unwrap_or("");
        let command = check["command"].as_str().unwrap_or("");
        if has_root_concrete && is_fixture_or_generated_path(source) {
            return false;
        }
        if is_generic_validation_reference(command) && (has_root_concrete || has_concrete_validation || is_fixture_or_generated_path(source)) {
            return false;
        }
        true
    }).collect()
}

fn is_generic_validation_reference(command: &str) -> bool {
    Regex::new(r"(?i)^(system_sweep|validate|health check|system_sweep or validation command referenced in docs)$").unwrap().is_match(command)
}

fn is_noisy_check(command: &str, source: &str) -> bool {
    is_fixture_or_generated_path(source) || is_generic_validation_reference(command)
}

fn is_root_check(source: &str, command: &str) -> bool {
    !source.replace('\\', "/").contains('/') && !is_noisy_check(command, source)
}

fn is_code_grounded_summary(text: &str) -> bool {
    Regex::new(r"(?i)\b(client|server|shared|scripts|src-tauri|tauri|api|cli|mcp|react|express|sqlite|validation|package\.json|typescript)\b")
        .unwrap()
        .is_match(text)
}

fn is_fixture_or_generated_path(source: &str) -> bool {
    Regex::new(r"(?i)(^|/)(fixtures?|demo|demos|logs?|backup|backups|exports?|outputs?|\.pytest_cache|__pycache__|coverage|dist|build|data)(/|$)")
        .unwrap()
        .is_match(&source.replace('\\', "/"))
}

fn best_root_source_summary_value(sources: &[Value]) -> Option<String> {
    let readme_re = Regex::new(r"(?i)(^|/)readme\.md$").unwrap();
    sources.iter()
        .filter(|source| source["source_kind"].as_str().unwrap_or("") == "markdown" && source["archived_at"].is_null())
        .filter_map(|source| {
            let paths = source["source_paths"].as_array()?.iter().filter_map(Value::as_str).collect::<Vec<_>>();
            if !paths.iter().any(|path| readme_re.is_match(path) && !is_fixture_or_generated_path(path)) {
                return None;
            }
            let depth = paths.iter().map(|path| path.split('/').count()).min().unwrap_or(99);
            Some((depth, source["summary"].as_str().unwrap_or("").to_string()))
        })
        .filter(|(_, summary)| !summary.is_empty())
        .min_by_key(|(depth, _)| *depth)
        .map(|(_, summary)| summary)
}

fn count_where(db: &Connection, table: &str, project_id: &str, condition: &str) -> Result<i64, String> {
    let active_filter = if is_archive_table(table) { " AND archived_at IS NULL" } else { "" };
    db.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE project_id=?{active_filter} AND {condition}"), [project_id], |row| row.get(0)).map_err(app_error)
}

fn archived_memory_count(db: &Connection, project_id: &str) -> rusqlite::Result<i64> {
    let mut total = 0;
    for table in ARCHIVE_TABLES {
        total += db.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE project_id=? AND archived_at IS NOT NULL"), [project_id], |row| row.get::<_, i64>(0))?;
    }
    Ok(total)
}

#[tauri::command]
fn export_project(state: tauri::State<'_, AppState>, project_id: String, format: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    let overview = overview_value(&db, &project_id).map_err(app_error)?;
    if format == "markdown" {
        let project = &overview["project"];
        let memory = project_memory_value(&db, &project_id).map_err(app_error)?;
        let empty_archived = Vec::new();
        let archived = memory["archived"].as_array().unwrap_or(&empty_archived)
            .iter()
            .map(|item| format!("- [{}] {} - {}", item["type"].as_str().unwrap_or("memory"), item["title"].as_str().unwrap_or("Untitled"), item["archived_reason"].as_str().unwrap_or("Archived")))
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(json!({
            "format": "markdown",
            "content": format!(
                "# {}\n\n{}\n\n## How To Read This Report\n- Continuity score means how easy this project should be to understand and resume from accepted memory.\n- Drift spots are a count of active drift records. Drift score is only a risk score, not a count.\n- Docs/copy warnings are tracked separately from true drift.\n- Validation commands are recommended only. Continuity Layer does not run them automatically.\n\n## Current State\n{}\n\n## Archived Memory\n{}\n",
                project["name"].as_str().unwrap_or("Project"),
                project["description"].as_str().unwrap_or(""),
                project["current_state_summary"].as_str().unwrap_or(""),
                if archived.is_empty() { "No archived memory.".to_string() } else { archived }
            )
        }));
    }
    let mut overview_with_memory = overview;
    overview_with_memory["memory"] = project_memory_value(&db, &project_id).map_err(app_error)?;
    overview_with_memory["how_to_read_report"] = json!({
        "continuity": "Continuity score means how easy the project should be to understand and resume from accepted memory.",
        "drift": "Drift spots count active drift records. Drift score is a separate risk score, not a count. Docs/copy warnings are separate.",
        "validation": overview_with_memory["validationSummary"]["validation_interpretation"].as_str().unwrap_or("No validation summary yet."),
        "health": overview_with_memory["latestHealthReport"]["health_interpretation"].as_str().unwrap_or("No health report has been generated yet.")
    });
    Ok(overview_with_memory)
}

#[tauri::command]
fn get_context_packet(state: tauri::State<'_, AppState>, project_id: String, budget: String, mode: Option<String>) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    let overview = overview_value(&db, &project_id).map_err(app_error)?;
    let limit = match budget.as_str() { "large" => 12, "medium" => 7, _ => 4 };
    let health = overview["latestHealthReport"].clone();
    let validation = overview["validationSummary"].clone();
    let mode_value = mode.unwrap_or_else(|| "default".to_string());
    let checks = overview["checks"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>();
    let files = overview["folderSnapshots"].as_array().unwrap_or(&Vec::new()).iter()
        .flat_map(|snapshot| snapshot["files"].as_array().cloned().unwrap_or_default())
        .filter_map(|file| file["path"].as_str().map(|item| item.to_string()))
        .take(12)
        .collect::<Vec<_>>();
    let validation_command = validation["primary_command"].as_str()
        .map(|item| item.to_string())
        .or_else(|| overview["checks"].as_array().unwrap_or(&Vec::new()).iter().find_map(|check| check["command"].as_str().map(|item| item.to_string())))
        .unwrap_or_else(|| "No validation command detected.".to_string());
    let mut packet = json!({
        "project_id": project_id,
        "project_name": overview["project"]["name"],
        "budget": budget,
        "mode": mode_value,
        "generated_at": now(),
        "summary": overview["project"]["current_state_summary"],
        "current_state": overview["project"]["current_state_summary"],
        "recent_changes": overview["events"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>(),
        "active_decisions": overview["decisions"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>(),
        "unresolved_branches": overview["branches"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>(),
        "active_tasks": overview["tasks"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>(),
        "detected_checks": checks,
        "drift_and_stability_risks": overview["driftWarnings"].as_array().unwrap_or(&Vec::new()).iter().take(limit).cloned().collect::<Vec<_>>(),
        "health_interpretation": health["health_interpretation"].as_str().unwrap_or("No health report has been generated yet. Generate one after adding project context."),
        "drift_interpretation": if health.is_null() { json!("No drift score yet. Generate a health report after adding project context.") } else { json!(format!("{} active drift spot(s). Drift risk score {}/100: {}", health["active_drift_count"].as_i64().unwrap_or(overview["driftWarnings"].as_array().map(|items| items.len()).unwrap_or(0) as i64), health["drift_score"].as_i64().unwrap_or(0), health["drift_interpretation"].as_str().unwrap_or("No drift interpretation."))) },
        "validation_interpretation": validation["validation_interpretation"].as_str().unwrap_or("No validation summary yet. Add or scan project checks so Continuity Layer can recommend what to verify."),
        "recommended_next_review": "Review latest drift warnings, then run detected checks before major work.",
        "provenance": {"event_count": overview["events"].as_array().map(|a| a.len()).unwrap_or(0), "decision_count": overview["decisions"].as_array().map(|a| a.len()).unwrap_or(0), "folder_snapshot_count": overview["folderSnapshots"].as_array().map(|a| a.len()).unwrap_or(0), "source_memory_count": overview["sourceMemory"].as_array().map(|a| a.len()).unwrap_or(0), "archived_memory_count": overview["archived_memory_count"]},
        "approximate_tokens": limit * 180
    });
    if packet["mode"].as_str().unwrap_or("") == "coding-agent" {
        let next_files = files.iter().take(6).cloned().map(Value::String).collect::<Vec<_>>();
        packet["coding_agent_focus"] = json!({
            "project_purpose": overview["project"]["current_state_summary"].as_str().unwrap_or(overview["project"]["description"].as_str().unwrap_or("")),
            "current_architecture": overview["signals"].as_array().unwrap_or(&Vec::new()).iter().take(6).map(|signal| signal["description"].as_str().unwrap_or("")).collect::<Vec<_>>().join(" "),
            "relevant_files": files,
            "validation_command": validation_command,
            "constraints_and_safety": ["Agent updates must remain draft-only until reviewed.", "Do not mutate source files unless explicitly asked."],
            "next_files_to_inspect": next_files,
            "do_not_touch_or_assume": ["Do not treat generated folders as source truth.", "Do not accept pending memory automatically."]
        });
    }
    Ok(packet)
}

#[tauri::command]
fn get_project_memory(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    project_memory_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn archive_memory(state: tauri::State<'_, AppState>, project_id: String, record_type: String, record_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let table = memory_table(&record_type).ok_or_else(|| "Unsupported memory type.".to_string())?;
    let reason = input["reason"].as_str().unwrap_or("");
    let changed = db.execute(
        &format!("UPDATE {table} SET archived_at=?, archived_reason=? WHERE project_id=? AND id=?"),
        params![now(), reason, project_id, record_id],
    ).map_err(app_error)?;
    if changed == 0 {
        return Err("Memory record not found.".to_string());
    }
    project_memory_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn restore_memory(state: tauri::State<'_, AppState>, project_id: String, record_type: String, record_id: String) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let table = memory_table(&record_type).ok_or_else(|| "Unsupported memory type.".to_string())?;
    let changed = db.execute(
        &format!("UPDATE {table} SET archived_at=NULL, archived_reason=NULL WHERE project_id=? AND id=?"),
        params![project_id, record_id],
    ).map_err(app_error)?;
    if changed == 0 {
        return Err("Memory record not found.".to_string());
    }
    project_memory_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn accept_source_memory(state: tauri::State<'_, AppState>, project_id: String, record_id: String) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let ts = now();
    let changed = db.execute(
        "UPDATE source_memory_records SET status='active', updated_at=? WHERE project_id=? AND id=? AND archived_at IS NULL",
        params![ts, project_id, record_id],
    ).map_err(app_error)?;
    if changed == 0 {
        return Err("Source memory record not found.".to_string());
    }
    project_memory_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn dismiss_extraction_draft(state: tauri::State<'_, AppState>, project_id: String, draft_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let ts = now();
    let reason = input["reason"].as_str().unwrap_or("Dismissed from Memory tab.");
    let changed = db.execute(
        "UPDATE extraction_drafts SET dismissed_at=?, dismissed_reason=? WHERE project_id=? AND id=? AND accepted_at IS NULL AND dismissed_at IS NULL",
        params![ts, reason, project_id, draft_id],
    ).map_err(app_error)?;
    if changed == 0 {
        return Err("Pending extraction draft not found.".to_string());
    }
    db.execute("UPDATE extraction_runs SET status='dismissed' WHERE id=(SELECT run_id FROM extraction_drafts WHERE id=?)", params![draft_id]).map_err(app_error)?;
    project_memory_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn memory_repair_preview(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    memory_repair_preview_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn memory_repair_apply(state: tauri::State<'_, AppState>, project_id: String) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    get_project_value(&db, &project_id).map_err(app_error)?.ok_or_else(|| "Project not found.".to_string())?;
    let preview = memory_repair_preview_value(&db, &project_id).map_err(app_error)?;
    let ts = now();
    for action in preview["actions"].as_array().unwrap_or(&Vec::new()) {
        let record_id = action["record_id"].as_str().unwrap_or("");
        match action["action_type"].as_str().unwrap_or("") {
            "archive-event" => { db.execute("UPDATE project_events SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "dismiss-draft" => {
                db.execute("UPDATE extraction_drafts SET dismissed_at=?, dismissed_reason=? WHERE project_id=? AND id=? AND accepted_at IS NULL AND dismissed_at IS NULL", params![ts, "Dismissed by Continuity QA repair.", project_id, record_id]).map_err(app_error)?;
                db.execute("UPDATE extraction_runs SET status='dismissed' WHERE id=(SELECT run_id FROM extraction_drafts WHERE id=?)", params![record_id]).map_err(app_error)?;
            }
            "archive-source" => { db.execute("UPDATE source_memory_records SET archived_at=?, archived_reason=?, updated_at=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", ts, project_id, record_id]).map_err(app_error)?; }
            "archive-check" => { db.execute("UPDATE project_checks SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "archive-signal" => { db.execute("UPDATE project_signals SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "archive-branch" => { db.execute("UPDATE branch_records SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "archive-task" => { db.execute("UPDATE task_records SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "archive-drift" => { db.execute("UPDATE drift_warnings SET archived_at=?, archived_reason=? WHERE project_id=? AND id=? AND archived_at IS NULL", params![ts, "Archived by Continuity QA repair.", project_id, record_id]).map_err(app_error)?; }
            "rebuild-summary" => {
                if let Some(summary) = action["preview_value"].as_str() {
                    db.execute("UPDATE projects SET description=?, current_state_summary=?, updated_at=? WHERE id=?", params![summary, summary, ts, project_id]).map_err(app_error)?;
                }
            }
            "refresh-validation" => { refresh_validation_summary_db(&db, &project_id, None, None, None).map_err(app_error)?; }
            _ => {}
        };
    }
    Ok(json!({"project_id": project_id, "applied_at": ts, "applied_actions": preview["actions"], "memory": project_memory_value(&db, &project_id).map_err(app_error)?}))
}

fn memory_repair_preview_value(db: &Connection, project_id: &str) -> rusqlite::Result<Value> {
    let overview = overview_value(db, project_id)?;
    let mut actions = Vec::new();
    for event in overview["events"].as_array().unwrap_or(&Vec::new()) {
        let summary = event["summary"].as_str().unwrap_or("");
        if summary.contains("Folder snapshot from ") && summary.len() > 2400 {
            actions.push(json!({"id": format!("archive-event:{}", event["id"].as_str().unwrap_or("")), "action_type":"archive-event", "title":"Archive oversized scan event", "description":"This scan event can flood active timeline memory. The folder snapshot remains preserved.", "record_type":"event", "record_id":event["id"], "severity":"warning"}));
        }
    }
    for draft in overview["pendingDrafts"].as_array().unwrap_or(&Vec::new()) {
        let payload_text = serde_json::to_string(&draft["payload"]).unwrap_or_default();
        if payload_text.len() > 3500 || draft["payload"]["projectSummary"].as_str().unwrap_or("").contains("Folder snapshot from ") {
            actions.push(json!({"id": format!("dismiss-draft:{}", draft["id"].as_str().unwrap_or("")), "action_type":"dismiss-draft", "title":"Dismiss noisy extraction draft", "description":"This draft appears to be derived from a large scan payload.", "record_type":"draft", "record_id":draft["id"], "severity":"warning"}));
        }
    }
    for check in overview["checks"].as_array().unwrap_or(&Vec::new()) {
        let source = check["source"].as_str().unwrap_or("");
        let command = check["command"].as_str().unwrap_or("");
        if source.starts_with("fixtures/") || is_fixture_or_generated_path(source) || is_generic_validation_reference(command) {
            actions.push(json!({"id": format!("archive-check:{}", check["id"].as_str().unwrap_or("")), "action_type":"archive-check", "title":"Archive fixture-derived detected check", "description":"Nested fixture checks should not dominate root project verification guidance.", "record_type":"check", "record_id":check["id"], "severity":"warning"}));
        }
    }
    for signal in overview["signals"].as_array().unwrap_or(&Vec::new()) {
        let source = signal["source"].as_str().unwrap_or("");
        let signal_type = signal["signal_type"].as_str().unwrap_or("");
        if signal_type != "docs-warning" && Regex::new("(?i)^(fixtures?|site|tests|docs)/").unwrap().is_match(source) {
            actions.push(json!({"id": format!("archive-signal:{}", signal["id"].as_str().unwrap_or("")), "action_type":"archive-signal", "title":"Archive low-value project signal", "description":"Root code/config evidence should drive health and packets.", "record_type":"signal", "record_id":signal["id"], "severity":"info"}));
        }
    }
    for branch in overview["branches"].as_array().unwrap_or(&Vec::new()) {
        let text = format!("{} {} {}", branch["branch_name"].as_str().unwrap_or(""), branch["description"].as_str().unwrap_or(""), branch["current_summary"].as_str().unwrap_or(""));
        if is_readme_product_noise(&text) || is_pytest_cache_noise(&text) {
            actions.push(json!({"id": format!("archive-branch:{}", branch["id"].as_str().unwrap_or("")), "action_type":"archive-branch", "title":"Archive README/cache-derived fake branch", "description":"This branch looks like product framing or generated cache text, not a real unresolved path.", "record_type":"branch", "record_id":branch["id"], "severity":"warning"}));
        }
    }
    for task in overview["tasks"].as_array().unwrap_or(&Vec::new()) {
        let text = format!("{} {}", task["task"].as_str().unwrap_or(""), task["rationale"].as_str().unwrap_or(""));
        if is_readme_product_noise(&text) || is_pytest_cache_noise(&text) {
            actions.push(json!({"id": format!("archive-task:{}", task["id"].as_str().unwrap_or("")), "action_type":"archive-task", "title":"Archive README-derived fake task", "description":"This task looks like descriptive product copy rather than an execution item.", "record_type":"task", "record_id":task["id"], "severity":"warning"}));
        }
    }
    for warning in overview["driftWarnings"].as_array().unwrap_or(&Vec::new()) {
        let evidence = serde_json::to_string(&warning["evidence"]).unwrap_or_default();
        let text = format!("{} {} {}", warning["drift_type"].as_str().unwrap_or(""), warning["description"].as_str().unwrap_or(""), evidence);
        if warning["drift_type"].as_str().unwrap_or("") == "direction-change" && is_readme_product_noise(&text) {
            actions.push(json!({"id": format!("archive-drift:{}", warning["id"].as_str().unwrap_or("")), "action_type":"archive-drift", "title":"Archive first-import README drift warning", "description":"This direction-change warning appears to come from first-import product copy rather than a real pivot.", "record_type":"drift", "record_id":warning["id"], "severity":"warning"}));
        }
    }
    let sources = query_json_table_all(db, "source_memory_records", project_id)?;
    for source in sources.iter().filter(|source| source["archived_at"].is_null()) {
        let paths = source["source_paths"].as_array().cloned().unwrap_or_default();
        let generated = !paths.is_empty() && paths.iter().all(|path| is_fixture_or_generated_path(path.as_str().unwrap_or("")));
        let text = format!("{} {}", source["title"].as_str().unwrap_or(""), source["summary"].as_str().unwrap_or(""));
        if generated || is_pytest_cache_noise(&text) {
            actions.push(json!({"id": format!("archive-source:{}", source["id"].as_str().unwrap_or("")), "action_type":"archive-source", "title":"Archive generated/cache source summary", "description":"Generated cache/output evidence should not drive project memory.", "record_type":"source", "record_id":source["id"], "severity":"warning"}));
        }
    }
    let project_text = format!("{} {}", overview["project"]["description"].as_str().unwrap_or(""), overview["project"]["current_state_summary"].as_str().unwrap_or(""));
    if is_pytest_cache_noise(&project_text) || is_readme_product_noise(&project_text) || !is_code_grounded_summary(&project_text) {
        if let Some(root_summary) = best_root_source_summary_value(&sources) {
            actions.push(json!({"id":"rebuild-summary:root-source", "action_type":"rebuild-summary", "title":"Rebuild stale cache-derived project summary", "description":"The current project summary appears to come from generated/cache or low-value evidence. Rebuild it from the best root README/source summary.", "severity":"strong", "preview_value": root_summary}));
        }
    }
    if overview["checks"].as_array().map(|items| !items.is_empty()).unwrap_or(false) && overview["validationSummary"].is_null() {
        actions.push(json!({"id":"refresh-validation:summary", "action_type":"refresh-validation", "title":"Build consolidated validation summary", "description":"Detected checks are available but no project-level validation summary exists yet.", "record_type":"validation", "severity":"info"}));
    }
    Ok(json!({"project_id": project_id, "generated_at": now(), "summary": if actions.is_empty() {"No obvious memory flood or stale-source repair actions were found."} else {"Memory repair actions are available for review."}, "actions": actions}))
}

fn project_memory_value(db: &Connection, project_id: &str) -> rusqlite::Result<Value> {
    let mut active = Vec::new();
    let mut archived = Vec::new();
    for (record_type, table) in [
        ("event", "project_events"),
        ("decision", "decision_records"),
        ("concept", "concept_nodes"),
        ("branch", "branch_records"),
        ("task", "task_records"),
        ("drift", "drift_warnings"),
        ("snapshot", "folder_snapshots"),
        ("check", "project_checks"),
        ("signal", "project_signals"),
        ("workflow", "workflow_runs"),
        ("source", "source_memory_records"),
        ("validation", "project_validation_summaries"),
    ] {
        for row in query_json_table_all(db, table, project_id)? {
            let item = memory_item(record_type, &row);
            if item["status"] == "archived" {
                archived.push(item);
            } else if record_type == "source" && row["status"].as_str().unwrap_or("") == "pending" {
                let mut pending_item = item;
                pending_item["status"] = json!("pending");
                active.push(pending_item);
            } else {
                active.push(item);
            }
        }
    }
    let dismissed = query_values(db, "SELECT id,run_id,project_id,event_id,payload,accepted_at,created_at,dismissed_at,dismissed_reason FROM extraction_drafts WHERE project_id=? AND accepted_at IS NULL AND dismissed_at IS NOT NULL ORDER BY created_at DESC", project_id, draft_row)?
        .into_iter()
        .map(|draft| json!({
            "id": draft["id"],
            "type": "draft",
            "title": "Dismissed extraction draft",
            "body": draft["payload"]["projectSummary"].as_str().unwrap_or("Dismissed extracted decisions, branches, tasks, and drift warnings."),
            "source": format!("event:{}", draft["event_id"].as_str().unwrap_or("")),
            "timestamp": draft["dismissed_at"],
            "status": "dismissed",
            "archived_at": draft["dismissed_at"],
            "archived_reason": draft["dismissed_reason"],
            "provenance": draft["run_id"]
        }))
        .collect::<Vec<_>>();
    let mut pending = query_values(db, "SELECT id,run_id,project_id,event_id,payload,accepted_at,created_at,dismissed_at,dismissed_reason FROM extraction_drafts WHERE project_id=? AND accepted_at IS NULL AND dismissed_at IS NULL ORDER BY created_at DESC", project_id, draft_row)?
        .into_iter()
        .map(|draft| json!({
            "id": draft["id"],
            "type": "draft",
            "title": "Pending extraction draft",
            "body": draft["payload"]["projectSummary"].as_str().unwrap_or("Review extracted decisions, branches, tasks, and drift warnings."),
            "source": format!("event:{}", draft["event_id"].as_str().unwrap_or("")),
            "timestamp": draft["created_at"],
            "status": "pending",
            "provenance": draft["run_id"]
        }))
        .collect::<Vec<_>>();
    let mut active_only = Vec::new();
    for item in active {
        if item["status"].as_str().unwrap_or("") == "pending" {
            pending.push(item);
        } else {
            active_only.push(item);
        }
    }
    archived.extend(dismissed);
    let operational = active_only.iter()
        .filter(|item| matches!(item["type"].as_str().unwrap_or(""), "snapshot" | "check" | "signal"))
        .cloned()
        .collect::<Vec<_>>();
    let source_group = active_only.iter()
        .filter(|item| item["type"].as_str().unwrap_or("") == "source")
        .cloned()
        .collect::<Vec<_>>();
    let mut active = active_only.into_iter()
        .filter(|item| !matches!(item["type"].as_str().unwrap_or(""), "snapshot" | "check" | "signal"))
        .collect::<Vec<_>>();
    let source_count = active.iter().chain(archived.iter()).filter_map(|item| item["source"].as_str()).collect::<HashSet<_>>().len();
    active.sort_by(|a, b| b["timestamp"].as_str().unwrap_or("").cmp(a["timestamp"].as_str().unwrap_or("")));
    archived.sort_by(|a, b| b["timestamp"].as_str().unwrap_or("").cmp(a["timestamp"].as_str().unwrap_or("")));
    let active_count = active.len();
    let pending_count = pending.len();
    let archived_count = archived.len();
    Ok(json!({
        "project_id": project_id,
        "generated_at": now(),
        "active": active,
        "pending": pending,
        "archived": archived,
        "counts": {"active": active_count, "pending": pending_count, "archived": archived_count, "sources": source_count},
        "groups": {"core": active, "source": source_group, "operational": operational, "pending": pending, "archived": archived}
    }))
}

fn value_string(row: &Value, key: &str) -> String {
    row[key].as_str().unwrap_or("").to_string()
}

fn memory_item(record_type: &str, row: &Value) -> Value {
    let archived_at = value_string(row, "archived_at");
    let status = if archived_at.is_empty() { "active" } else { "archived" };
    let (title, body, source, timestamp, provenance) = match record_type {
        "event" => (value_string(row, "summary"), value_string(row, "event_type"), value_string(row, "source"), value_string(row, "timestamp"), String::new()),
        "decision" => (value_string(row, "decision"), value_string(row, "rationale"), value_string(row, "source"), value_string(row, "timestamp"), value_string(row, "provenance_event_id")),
        "concept" => (value_string(row, "concept_name"), value_string(row, "description"), "concept".to_string(), value_string(row, "last_seen"), value_string(row, "provenance_event_id")),
        "branch" => (value_string(row, "branch_name"), value_string(row, "current_summary"), value_string(row, "status"), value_string(row, "timestamp"), value_string(row, "provenance_event_id")),
        "task" => (value_string(row, "task"), value_string(row, "rationale"), value_string(row, "status"), value_string(row, "updated_at"), value_string(row, "provenance_event_id")),
        "drift" => (value_string(row, "drift_type"), value_string(row, "description"), "drift warning".to_string(), value_string(row, "timestamp"), value_string(row, "provenance_event_id")),
        "snapshot" => (value_string(row, "folder_path"), value_string(row, "summary"), value_string(row, "source"), value_string(row, "timestamp"), String::new()),
        "check" => (value_string(row, "command"), value_string(row, "check_type"), value_string(row, "source"), value_string(row, "last_seen"), String::new()),
        "signal" => (value_string(row, "label"), value_string(row, "description"), value_string(row, "signal_type"), value_string(row, "timestamp"), String::new()),
        "workflow" => {
            let output = row["output"].as_str().and_then(|text| serde_json::from_str::<Value>(text).ok()).unwrap_or(json!({}));
            (value_string(row, "module_id"), output["summary"].as_str().unwrap_or("Workflow run").to_string(), value_string(row, "status"), value_string(row, "updated_at"), String::new())
        }
        "source" => (value_string(row, "title"), value_string(row, "summary"), format!("{} · {}", value_string(row, "source_kind"), row["source_paths"].as_array().map(|items| items.iter().take(3).filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).unwrap_or_default()), value_string(row, "updated_at"), value_string(row, "provenance_snapshot_id")),
        "validation" => (format!("Validation {}", value_string(row, "status")), validation_explanation(row), value_string(row, "source"), value_string(row, "updated_at"), String::new()),
        _ => ("Memory".to_string(), String::new(), String::new(), String::new(), String::new()),
    };
    json!({
        "id": row["id"],
        "type": record_type,
        "title": title,
        "body": body,
        "source": source,
        "timestamp": timestamp,
        "status": status,
        "archived_at": row["archived_at"],
        "archived_reason": row["archived_reason"],
        "provenance": provenance
    })
}

#[tauri::command]
fn get_azari_trial_benchmark() -> Result<Value, String> {
    Ok(json!({
        "id": "azari-continuity-trial",
        "name": "Azari Continuity Trial",
        "description": "Benchmark profile for testing whether a complex continuity/why-layer project can be tracked without being flattened into tasks.",
        "success_criteria": [
            "Detects validation, suite, system sweep, health, or test checks.",
            "Identifies core docs, source entrypoints, and likely why-layer files.",
            "Creates a useful current-state summary.",
            "Creates reviewable drafts instead of auto-accepting extracted decisions.",
            "Flags drift, stale assumptions, missing checks, blocked work, or unresolved branches.",
            "Produces a compact continuity packet suitable for agent handoff."
        ],
        "expected_signals": ["documentation", "entrypoint", "why-layer", "stability-risk", "stack"],
        "expected_checks": ["test", "validation", "build"]
    }))
}

#[tauri::command]
fn run_workflow(state: tauri::State<'_, AppState>, project_id: String, module_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let overview = overview_value(&db, &project_id).map_err(app_error)?;
    let report = input["validationReport"].as_str().unwrap_or("");
    let text = input["patch"].as_str().or_else(|| input["changeNotes"].as_str()).or_else(|| input["context"].as_str()).unwrap_or("");
    let project_evidence = workflow_project_evidence(&overview);
    let combined = format!("{}\n{}\n{}", report, text, project_evidence);
    if module_id != "refactor-tracker" && module_id != "systems-auditor" && text.trim().is_empty() {
        return Err("Workflow context is required.".to_string());
    }
    if module_id == "systems-auditor" && combined.trim().is_empty() {
        return Err("Systems Auditor needs a validation report, typed context, detected checks, health report, or tracked folder snapshot.".to_string());
    }
    let output = enrich_workflow_output(workflow_output(&module_id, combined.trim(), &input));
    let run_id = id();
    let ts = now();
    db.execute("INSERT INTO workflow_runs (id,project_id,module_id,status,input_summary,output,review_required,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
        params![run_id, project_id, module_id, "draft", combined.trim().chars().take(180).collect::<String>(), json_text(output.clone()), 1, ts, ts]).map_err(app_error)?;
    db.query_row("SELECT id,project_id,module_id,status,input_summary,output,review_required,rejection_reason,created_at,updated_at,accepted_at,rejected_at FROM workflow_runs WHERE id=?", [run_id], |row| {
        Ok(json!({"id": row.get::<_, String>(0)?, "project_id": row.get::<_, String>(1)?, "module_id": row.get::<_, String>(2)?, "status": row.get::<_, String>(3)?, "input_summary": row.get::<_, String>(4)?, "output": parse_json(row.get::<_, String>(5)?, json!({})), "review_required": row.get::<_, i64>(6)? == 1, "rejection_reason": row.get::<_, Option<String>>(7)?, "created_at": row.get::<_, String>(8)?, "updated_at": row.get::<_, String>(9)?, "accepted_at": row.get::<_, Option<String>>(10)?, "rejected_at": row.get::<_, Option<String>>(11)?}))
    }).map_err(app_error)
}

fn workflow_project_evidence(overview: &Value) -> String {
    let mut lines = Vec::new();
    if let Some(report) = overview["latestHealthReport"].as_object() {
        if let Some(summary) = report.get("summary").and_then(Value::as_str) {
            lines.push(format!("Health report: {summary}"));
        }
    }
    for check in overview["checks"].as_array().unwrap_or(&Vec::new()) {
        lines.push(format!(
            "Detected check: {} ({}) from {}",
            check["command"].as_str().unwrap_or("check"),
            check["check_type"].as_str().unwrap_or("unknown"),
            check["source"].as_str().unwrap_or("scan")
        ));
    }
    for signal in overview["signals"].as_array().unwrap_or(&Vec::new()) {
        lines.push(format!(
            "Project signal: {} - {}",
            signal["label"].as_str().unwrap_or("signal"),
            signal["description"].as_str().unwrap_or("")
        ));
    }
    for snapshot in overview["folderSnapshots"].as_array().unwrap_or(&Vec::new()) {
        lines.push(format!(
            "Folder snapshot: {} - {}",
            snapshot["folder_path"].as_str().unwrap_or("snapshot"),
            snapshot["summary"].as_str().unwrap_or("")
        ));
        for file in snapshot["files"].as_array().unwrap_or(&Vec::new()).iter().take(8) {
            lines.push(format!(
                "Snapshot file: {}\n{}",
                file["path"].as_str().unwrap_or("file"),
                file["excerpt"].as_str().unwrap_or("").chars().take(700).collect::<String>()
            ));
        }
    }
    lines.join("\n")
}

fn systems_auditor_output(text: &str, input: &Value) -> Value {
    let lane = input["lane"].as_str().unwrap_or("general");
    let preset = input["preset"].as_str().unwrap_or("universal");
    let suggested_verification = best_desktop_verification(text);
    let evidence = if text.trim().is_empty() {
        "Tracked project evidence was available but had no text excerpt.".to_string()
    } else {
        text.chars().take(260).collect::<String>()
    };
    let blocker = Regex::new("(?i)fail|error|blocked|regression|crash|unstable").unwrap().is_match(text);
    let authority_note = if preset == "azari-authority" {
        " Azari-style authority boundaries were included as checklist context."
    } else {
        ""
    };
    let finding_title = if blocker {
        "Validation or project evidence indicates current stability risk"
    } else {
        "Tracked project evidence audit checkpoint"
    };
    let evidence_grade = if Regex::new("(?i)fail|pass|error|warning|detected check|health report|folder snapshot").unwrap().is_match(text) {
        "confirmed"
    } else {
        "suspected"
    };
    let impact = if blocker { "blocks-current-stability" } else { "future-hardening" };
    let executive = if blocker {
        format!("{lane} audit found a possible current stability blocker using {preset} preset. Fix blocker-grade findings before handoff.")
    } else {
        format!("{lane} audit completed using {preset} preset. No confirmed current stability blocker was found from available evidence.")
    };
    json!({
        "summary": "Systems audit completed as evidence-graded continuity guidance pending review.",
        "executive_verdict": executive,
        "engineer_appendix": format!("Desktop Systems Auditor reviewed pasted input plus tracked project evidence. Lane: {lane}. Preset: {preset}.{authority_note}\n\nVerification: {suggested_verification}\n\nEvidence excerpt:\n{evidence}"),
        "patch_priority_order": [
            format!("1. Run {suggested_verification} and paste the result into the next audit."),
            "2. Address blocker-grade findings before future hardening."
        ],
        "findings": [{
            "title": finding_title,
            "severity": if blocker { 3 } else { 2 },
            "category": if blocker { "bug" } else { "maintainability" },
            "description": "Systems Auditor reviewed available validation/context and tracked Continuity Layer project evidence.",
            "evidence": [evidence],
            "recommendation": "Confirm with project validation before accepting this as implementation guidance.",
            "evidence_grade": evidence_grade,
            "stability_impact": impact,
            "suggested_verification": suggested_verification,
            "already_covered_by": desktop_coverage_sources(text),
            "audit_memory_status": "new",
            "lane": lane
        }],
        "draft_comments": ["Systems Auditor creates advisory findings with evidence, verification, and priority order."],
        "proposed_patches": [],
        "implementation_notes": [
            "Suggested only until reviewed.",
            "After acceptance, humans or AI agents may use this output as approved implementation guidance.",
            "Continuity Layer does not silently mutate project files."
        ],
        "continuity_updates": {
            "event_summary": "Systems Auditor recorded a validation-grounded continuity audit.",
            "branch_suggestions": ["Review Systems Auditor findings"],
            "drift_warnings": [{
                "drift_type": "workflow-maintainability",
                "description": "Systems audit recommends validation before handoff.",
                "severity": if blocker { 3 } else { 2 },
                "evidence": [text.chars().take(160).collect::<String>()],
                "suggested_review": "Run validation and rerun audit if needed."
            }]
        }
    })
}

fn best_desktop_verification(text: &str) -> String {
    let npm = Regex::new("npm run [A-Za-z0-9:_-]+|npm test").unwrap();
    if let Some(found) = npm.find(text) {
        return found.as_str().to_string();
    }
    if Regex::new("(?i)system_sweep").unwrap().is_match(text) {
        return "system_sweep".to_string();
    }
    if Regex::new("(?i)pytest").unwrap().is_match(text) {
        return "pytest".to_string();
    }
    "Run the strongest detected project test/build/validation check.".to_string()
}

fn desktop_coverage_sources(text: &str) -> Vec<String> {
    let mut sources = Vec::new();
    if Regex::new("npm run [A-Za-z0-9:_-]+|npm test").unwrap().is_match(text) {
        sources.push(best_desktop_verification(text));
    }
    if Regex::new("(?i)health report").unwrap().is_match(text) {
        sources.push("latest project health report".to_string());
    }
    if Regex::new("(?i)detected check").unwrap().is_match(text) {
        sources.push("detected project checks".to_string());
    }
    if sources.is_empty() {
        sources.push("tracked project evidence".to_string());
    }
    sources.truncate(5);
    sources
}

fn workflow_output(module_id: &str, text: &str, input: &Value) -> Value {
    match module_id {
        "doc-writer" => json!({"summary":"Documentation review created suggested docs guidance pending review.","findings":[{"title":"Potential documentation drift","severity":2,"category":"docs","description":"The supplied change context may need README or docs updates.","evidence":[text.chars().take(160).collect::<String>()],"recommendation":"Review README/docs for changed commands, behavior, or setup notes."}],"draft_comments":["Proposed docs should explain the user-visible change and any new validation steps."],"proposed_patches":[],"implementation_notes":["Suggested only until reviewed.","After acceptance, humans or AI agents may use this output as approved implementation guidance.","Continuity Layer does not silently mutate project files."],"continuity_updates":{"event_summary":"Doc Writer checked for documentation drift.","branch_suggestions":["Review documentation drift from recent change"],"drift_warnings":[{"drift_type":"documentation-drift","description":"Code or behavior may have changed without matching docs.","severity":2,"evidence":[text.chars().take(160).collect::<String>()],"suggested_review":"Update docs or explicitly mark no docs needed."}]}}),
        "refactor-tracker" => json!({"summary":"Refactor tracker produced suggested maintenance guidance pending review.","findings":[{"title":"Review TODO/FIXME and large files","severity":2,"category":"refactor","description":"Desktop parity uses tracked snapshots for deeper refactor scoring; this first pass records the review branch.","evidence":["Tracked project snapshot context"],"recommendation":"Prioritize TODO/FIXME clusters and files with broad responsibility."}],"draft_comments":[],"proposed_patches":[],"implementation_notes":["Suggested only until reviewed.","After acceptance, humans or AI agents may use this output as approved implementation guidance.","Continuity Layer does not silently mutate project files."],"continuity_updates":{"event_summary":"Refactor Tracker reviewed maintainability signals.","branch_suggestions":["Prioritize maintainability review"],"drift_warnings":[]}}),
        "systems-auditor" => systems_auditor_output(text, input),
        "continuity-qa" => json!({"summary":"Continuity QA completed as memory-quality guidance pending review.","executive_verdict":"Desktop Continuity QA checked tracked memory evidence and prepared repair guidance.","findings":[{"title":"Review memory repair preview","severity":2,"category":"maintainability","description":"Use the repair preview to check noisy drafts, oversized scan events, fixture-derived checks, duplicate source summaries, and stale project summaries.","evidence":["Desktop workflow reviewed tracked project context."],"recommendation":"Open the Memory tab repair preview and apply only reviewed SQLite memory repairs."}],"draft_comments":["Review memory repair preview before applying cleanup."],"proposed_patches":[],"implementation_notes":["Suggested only until reviewed.","Repairs affect Continuity Layer memory only.","Continuity Layer does not silently mutate project files."],"continuity_updates":{"event_summary":"Continuity QA recorded a memory stability review.","branch_suggestions":["Review memory repair preview"],"drift_warnings":[]}}),
        _ => json!({"summary":"PR review created suggested fix guidance pending review.","findings":[{"title":"Review patch validation","severity":2,"category":"missing-tests","description":"The patch should be backed by tests or a clear manual verification path.","evidence":[text.chars().take(160).collect::<String>()],"recommendation":"Run or document the smallest validation command that covers this change."}],"draft_comments":["Check for regressions, missing tests, security-sensitive changes, and style consistency."],"proposed_patches":[],"implementation_notes":["Suggested only until reviewed.","After acceptance, humans or AI agents may use this output as approved implementation guidance.","Continuity Layer does not silently mutate project files."],"continuity_updates":{"event_summary":"PR Reviewer inspected a patch/diff.","branch_suggestions":["Follow up on PR review findings"],"drift_warnings":[]}})
    }
}

fn enrich_workflow_output(mut output: Value) -> Value {
    if let Some(findings) = output["findings"].as_array_mut() {
        for finding in findings {
            let severity = finding["severity"].as_i64().unwrap_or(1);
            let evidence = finding["evidence_grade"].as_str().unwrap_or("suspected");
            let impact = finding["stability_impact"].as_str().unwrap_or(if severity >= 3 { "blocks-current-stability" } else { "future-hardening" });
            let priority = if severity >= 3 { "High priority." } else if severity == 2 { "Medium priority." } else { "Low priority." };
            let evidence_text = match evidence {
                "confirmed" => "confirmed by evidence",
                "future-risk" => "a future risk, not necessarily broken today",
                _ => "suspected and worth checking"
            };
            let impact_text = if impact == "blocks-current-stability" {
                "This may block current stability."
            } else {
                "This is good future hardening, not automatically a release blocker."
            };
            finding["result_meaning"] = json!(format!("{priority} {evidence_text}. {impact_text}"));
        }
    }
    output
}

#[tauri::command]
fn accept_workflow(state: tauri::State<'_, AppState>, project_id: String, run_id: String, _input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let output: Value = db.query_row("SELECT output FROM workflow_runs WHERE id=? AND project_id=? AND status='draft'", params![run_id, project_id], |row| Ok(parse_json(row.get::<_, String>(0)?, json!({})))).map_err(app_error)?;
    let ts = now();
    db.execute("UPDATE workflow_runs SET status='accepted', accepted_at=?, updated_at=? WHERE id=? AND project_id=?", params![ts, ts, run_id, project_id]).map_err(app_error)?;
    db.execute("INSERT INTO project_events (id,project_id,event_type,summary,source,timestamp,related_decision_ids,related_task_ids) VALUES (?,?,?,?,?,?,?,?)",
        params![id(), project_id, "workflow", output["continuity_updates"]["event_summary"].as_str().unwrap_or("Workflow output accepted."), "workflow-module", ts, "[]", "[]"]).map_err(app_error)?;
    for branch in output["continuity_updates"]["branch_suggestions"].as_array().unwrap_or(&Vec::new()) {
        db.execute("INSERT INTO branch_records (id,project_id,branch_name,description,status,reason_created,current_summary,linked_decisions,timestamp) VALUES (?,?,?,?,?,?,?,?,?)",
            params![id(), project_id, branch.as_str().unwrap_or("Workflow follow-up"), "Workflow-created review branch.", "unresolved", "Accepted workflow recommendation.", branch.as_str().unwrap_or(""), "[]", ts]).map_err(app_error)?;
    }
    overview_value(&db, &project_id).map_err(app_error)
}

#[tauri::command]
fn reject_workflow(state: tauri::State<'_, AppState>, project_id: String, run_id: String, input: Value) -> Result<Value, String> {
    require_premium(&state)?;
    let db = state.db.lock().map_err(app_error)?;
    let ts = now();
    db.execute("UPDATE workflow_runs SET status='rejected', rejection_reason=?, rejected_at=?, updated_at=? WHERE id=? AND project_id=?",
        params![input["reason"].as_str().unwrap_or("Rejected."), ts, ts, run_id, project_id]).map_err(app_error)?;
    overview_value(&db, &project_id).map_err(app_error)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data = app.path().app_data_dir().map_err(|err| Box::<dyn std::error::Error>::from(err))?;
            fs::create_dir_all(&app_data)?;
            let db_path: PathBuf = app_data.join("project-continuity.sqlite");
            let db = Connection::open(db_path)?;
            migrate(&db)?;
            let licensing = LicenseManager::new(&app_data).map_err(|err| Box::<dyn std::error::Error>::from(std::io::Error::other(err)))?;
            app.manage(AppState { db: Mutex::new(db), licensing: Mutex::new(licensing) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_license_state,
            activate_license,
            refresh_license,
            deactivate_license,
            list_projects,
            create_project,
            delete_project,
            get_overview,
            add_project_update,
            accept_extraction,
            get_decision_review,
            approve_decision_suggestion,
            dismiss_decision_suggestion,
            scan_local_projects,
            track_candidate,
            add_folder_snapshot,
            generate_health_report,
            get_health_report,
            get_validation_summary,
            refresh_validation_summary,
            export_project,
            get_context_packet,
            get_project_memory,
            archive_memory,
            restore_memory,
            accept_source_memory,
            dismiss_extraction_draft,
            memory_repair_preview,
            memory_repair_apply,
            get_azari_trial_benchmark,
            list_workflow_modules,
            run_workflow,
            accept_workflow,
            reject_workflow
        ])
        .run(tauri::generate_context!())
        .expect("error while running Continuity Layer");
}
