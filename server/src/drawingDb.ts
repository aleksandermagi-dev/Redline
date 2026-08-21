import type Database from "better-sqlite3";
import crypto from "node:crypto";
import type {
  Ambiguity,
  AppliedChange,
  ChangeReview,
  Drawing,
  DrawingDelta,
  DrawingMvpOutputs,
  DrawingProject,
  DrawingRevision,
  DrawingSheet,
  DrawingWorkspace,
  Markup,
  RedlineSource
} from "../../shared/electrical";
import type { AppDb } from "./db";
import { applyApprovedDeltas, interpretMarkup, renderDrawingOutputs, validateCandidateContinuity } from "./drawingPipeline";
import type { z } from "zod";
import type { drawingProjectInputSchema, editDeltaInputSchema, redlineInputSchema, reviewInputSchema } from "./electricalSchemas";

type ProjectInput = z.infer<typeof drawingProjectInputSchema>;
type RedlineInput = z.infer<typeof redlineInputSchema>;
type ReviewInput = z.infer<typeof reviewInputSchema>;
type EditInput = z.infer<typeof editDeltaInputSchema>;

const uid = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const now = () => new Date().toISOString();
const encode = (value: unknown) => JSON.stringify(value);
const decode = <T>(value: unknown, fallback: T): T => {
  try { return value ? JSON.parse(String(value)) as T : fallback; } catch { return fallback; }
};

export function migrateDrawingDomain(db: AppDb) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drawing_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      profile TEXT NOT NULL,
      current_revision_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES drawing_projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      media_type TEXT NOT NULL,
      source_uri TEXT,
      width REAL NOT NULL,
      height REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_sheets (
      id TEXT PRIMARY KEY,
      drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
      sheet_number TEXT NOT NULL,
      title TEXT NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_revisions (
      id TEXT PRIMARY KEY,
      drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
      parent_revision_id TEXT REFERENCES drawing_revisions(id),
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      entities TEXT NOT NULL,
      relationships TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      committed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS redline_sources (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES drawing_projects(id) ON DELETE CASCADE,
      drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
      base_revision_id TEXT NOT NULL REFERENCES drawing_revisions(id),
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      media_type TEXT NOT NULL,
      source_uri TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_markups (
      id TEXT PRIMARY KEY,
      redline_source_id TEXT NOT NULL REFERENCES redline_sources(id) ON DELETE CASCADE,
      sheet_id TEXT NOT NULL REFERENCES drawing_sheets(id),
      raw_text TEXT NOT NULL,
      region TEXT,
      parser_observation TEXT NOT NULL,
      confidence REAL NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_deltas (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES drawing_projects(id) ON DELETE CASCADE,
      drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
      sheet_id TEXT NOT NULL REFERENCES drawing_sheets(id),
      base_revision_id TEXT NOT NULL REFERENCES drawing_revisions(id),
      action TEXT NOT NULL,
      target_entity_id TEXT,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      confidence REAL NOT NULL,
      source_redline_id TEXT NOT NULL REFERENCES redline_sources(id),
      markup_id TEXT NOT NULL REFERENCES drawing_markups(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_change_reviews (
      id TEXT PRIMARY KEY,
      delta_id TEXT NOT NULL REFERENCES drawing_deltas(id) ON DELETE CASCADE,
      decision TEXT NOT NULL,
      reviewer TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_applied_changes (
      id TEXT PRIMARY KEY,
      delta_id TEXT NOT NULL REFERENCES drawing_deltas(id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES drawing_revisions(id),
      adapter TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drawing_ambiguities (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES drawing_projects(id) ON DELETE CASCADE,
      delta_id TEXT REFERENCES drawing_deltas(id),
      markup_id TEXT REFERENCES drawing_markups(id),
      code TEXT NOT NULL,
      description TEXT NOT NULL,
      required_information TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS drawing_deltas_project_status ON drawing_deltas(project_id, status);
    CREATE INDEX IF NOT EXISTS drawing_markups_source ON drawing_markups(redline_source_id);
  `);
}

export function createDrawingWorkspace(db: AppDb, input: ProjectInput): DrawingWorkspace {
  const createdAt = now();
  const projectId = uid("drawing-project");
  const drawingId = uid("drawing");
  const sheetId = uid("sheet");
  const revisionId = uid("revision");
  const entities = input.drawing.entities.map((entity) => ({ ...entity, sheet_id: sheetId }));
  const profile = input.profile;
  const transaction = db.transaction(() => {
    db.prepare("INSERT INTO drawing_projects (id, name, description, profile, current_revision_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(projectId, input.name, input.description, encode(profile), revisionId, createdAt, createdAt);
    db.prepare("INSERT INTO drawings (id, project_id, name, source_kind, media_type, source_uri, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(drawingId, projectId, input.drawing.name, input.drawing.source_kind, input.drawing.media_type, input.drawing.source_uri ?? null, input.drawing.width, input.drawing.height, createdAt);
    db.prepare("INSERT INTO drawing_sheets (id, drawing_id, sheet_number, title, width, height) VALUES (?, ?, ?, ?, ?, ?)").run(sheetId, drawingId, input.drawing.sheet_number, input.drawing.sheet_title, input.drawing.width, input.drawing.height);
    db.prepare("INSERT INTO drawing_revisions (id, drawing_id, parent_revision_id, label, status, entities, relationships, created_at, committed_at) VALUES (?, ?, NULL, ?, 'baseline', ?, '[]', ?, ?)").run(revisionId, drawingId, "Rev 0", encode(entities), createdAt, createdAt);
  });
  transaction();
  return getDrawingWorkspace(db, projectId)!;
}

export function listDrawingProjects(db: AppDb): DrawingProject[] {
  return (db.prepare("SELECT * FROM drawing_projects ORDER BY updated_at DESC").all() as Row[]).map(toProject);
}

export function deleteDrawingProject(db: AppDb, projectId: string) {
  return db.prepare("DELETE FROM drawing_projects WHERE id = ?").run(projectId).changes > 0;
}

export function getDrawingWorkspace(db: AppDb, projectId: string): DrawingWorkspace | undefined {
  const projectRow = db.prepare("SELECT * FROM drawing_projects WHERE id = ?").get(projectId) as Row | undefined;
  if (!projectRow) return undefined;
  const drawingRow = db.prepare("SELECT * FROM drawings WHERE project_id = ? ORDER BY created_at LIMIT 1").get(projectId) as Row;
  const sheetRows = db.prepare("SELECT * FROM drawing_sheets WHERE drawing_id = ? ORDER BY sheet_number").all(drawingRow.id) as Row[];
  const revisionRow = db.prepare("SELECT * FROM drawing_revisions WHERE id = ?").get(projectRow.current_revision_id) as Row;
  return {
    project: toProject(projectRow),
    drawing: toDrawing(drawingRow),
    sheets: sheetRows.map(toSheet),
    current_revision: toRevision(revisionRow),
    redline_sources: (db.prepare("SELECT * FROM redline_sources WHERE project_id = ? ORDER BY created_at").all(projectId) as Row[]).map(toSource),
    markups: (db.prepare("SELECT m.* FROM drawing_markups m JOIN redline_sources s ON s.id = m.redline_source_id WHERE s.project_id = ? ORDER BY s.created_at, m.id").all(projectId) as Row[]).map(toMarkup),
    deltas: (db.prepare("SELECT payload FROM drawing_deltas WHERE project_id = ? ORDER BY created_at").all(projectId) as Row[]).map((row) => decode<DrawingDelta>(row.payload, {} as DrawingDelta)),
    reviews: (db.prepare("SELECT r.* FROM drawing_change_reviews r JOIN drawing_deltas d ON d.id = r.delta_id WHERE d.project_id = ? ORDER BY r.reviewed_at").all(projectId) as Row[]).map(toReview),
    ambiguities: (db.prepare("SELECT * FROM drawing_ambiguities WHERE project_id = ? ORDER BY created_at").all(projectId) as Row[]).map(toAmbiguity),
    applied_changes: (db.prepare("SELECT a.* FROM drawing_applied_changes a JOIN drawing_deltas d ON d.id = a.delta_id WHERE d.project_id = ? ORDER BY a.applied_at").all(projectId) as Row[]).map(toApplied)
  };
}

export function ingestRedline(db: AppDb, projectId: string, input: RedlineInput): DrawingWorkspace | undefined {
  const workspace = getDrawingWorkspace(db, projectId);
  if (!workspace) return undefined;
  const baseRevisionId = input.base_revision_id ?? workspace.current_revision.id;
  if (baseRevisionId !== workspace.current_revision.id) throw new Error("Redlines must be interpreted against the current accepted revision.");
  if (["pdf", "image", "dxf", "dwg"].includes(input.kind) && !input.markups.length) throw new Error(`${input.kind.toUpperCase()} interpretation requires an installed adapter or supplied structured markups.`);
  const source: RedlineSource = { id: uid("redline"), project_id: projectId, drawing_id: workspace.drawing.id, base_revision_id: baseRevisionId, kind: input.kind, name: input.name, media_type: input.media_type, source_uri: input.source_uri, created_at: now() };
  const transaction = db.transaction(() => {
    db.prepare("INSERT INTO redline_sources (id, project_id, drawing_id, base_revision_id, kind, name, media_type, source_uri, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(source.id, source.project_id, source.drawing_id, source.base_revision_id, source.kind, source.name, source.media_type, source.source_uri ?? null, source.created_at);
    const continuityContext = [...workspace.deltas];
    for (const raw of input.markups) {
      const interpreted = interpretMarkup({ ...raw, id: raw.id ? `${source.id}-${raw.id}` : undefined }, { project_id: projectId, drawing_id: workspace.drawing.id, sheet_id: raw.sheet_id ?? workspace.sheets[0].id, base_revision: workspace.current_revision, source_redline_id: source.id, profile: workspace.project.profile });
      insertMarkup(db, interpreted.markup);
      if (interpreted.delta) {
        const continuity = validateCandidateContinuity(interpreted.delta, continuityContext, workspace.current_revision);
        interpreted.delta.validation_results.push(...continuity);
        const failure = continuity.find((item) => item.status === "failed");
        if (failure) {
          interpreted.delta.confidence = 0.35;
          interpreted.delta.provenance.confidence = 0.35;
          insertDelta(db, interpreted.delta);
          insertAmbiguity(db, {
            id: uid("ambiguity"),
            project_id: projectId,
            delta_id: interpreted.delta.id,
            markup_id: interpreted.markup.id,
            code: failure.code,
            description: failure.message,
            required_information: "Resolve the duplicate, conflict, revision mismatch, or already-incorporated state before approval.",
            status: "open",
            created_at: now()
          });
        } else {
          insertDelta(db, interpreted.delta);
          continuityContext.push(interpreted.delta);
        }
      }
      if (interpreted.ambiguity) insertAmbiguity(db, interpreted.ambiguity);
    }
    db.prepare("UPDATE drawing_projects SET updated_at = ? WHERE id = ?").run(now(), projectId);
  });
  transaction();
  return getDrawingWorkspace(db, projectId);
}

export function reviewDrawingDelta(db: AppDb, projectId: string, deltaId: string, input: ReviewInput): DrawingWorkspace | undefined {
  const row = db.prepare("SELECT payload FROM drawing_deltas WHERE id = ? AND project_id = ?").get(deltaId, projectId) as Row | undefined;
  if (!row) return undefined;
  const delta = decode<DrawingDelta>(row.payload, {} as DrawingDelta);
  if (delta.status !== "proposed") throw new Error("Only proposed drawing changes can be reviewed.");
  if (input.decision === "approved" && delta.validation_results.some((item) => item.status === "failed")) throw new Error("A candidate with failed validation cannot be approved.");
  const reviewedAt = now();
  const review: ChangeReview = { id: uid("review"), delta_id: delta.id, decision: input.decision, reviewer: input.reviewer, reason: input.reason, reviewed_at: reviewedAt };
  delta.status = input.decision;
  delta.updated_at = reviewedAt;
  delta.provenance.reviewed_by = input.reviewer;
  delta.provenance.reviewed_at = reviewedAt;
  const transaction = db.transaction(() => {
    db.prepare("UPDATE drawing_deltas SET payload = ?, status = ?, updated_at = ? WHERE id = ?").run(encode(delta), delta.status, reviewedAt, delta.id);
    db.prepare("INSERT INTO drawing_change_reviews (id, delta_id, decision, reviewer, reason, reviewed_at) VALUES (?, ?, ?, ?, ?, ?)").run(review.id, review.delta_id, review.decision, review.reviewer, review.reason, review.reviewed_at);
  });
  transaction();
  return getDrawingWorkspace(db, projectId);
}

export function editDrawingDelta(db: AppDb, projectId: string, deltaId: string, input: EditInput): DrawingWorkspace | undefined {
  const workspace = getDrawingWorkspace(db, projectId);
  if (!workspace) return undefined;
  const delta = workspace.deltas.find((item) => item.id === deltaId);
  if (!delta) return undefined;
  if (delta.status !== "proposed") throw new Error("Only proposed drawing changes can be edited.");
  if (delta.action !== input.edit.action) throw new Error("The edited operation must keep its original top-level action.");
  const targetLabel = "target_label" in input.edit ? input.edit.target_label : undefined;
  if (targetLabel) {
    const targets = workspace.current_revision.entities.filter((entity) => entity.label?.toUpperCase() === targetLabel.toUpperCase());
    if (targets.length !== 1) throw new Error(`Edit target ${targetLabel} must identify exactly one current entity.`);
    const target = targets[0];
    delta.target_entity_id = target.id;
    delta.before_state = target;
    delta.affected_entity_ids = [target.id];
  }
  if (delta.action === "ADD" && input.edit.action === "ADD") {
    const entity = { ...delta.parameters.entity, label: input.edit.label, bounds: { ...delta.parameters.entity.bounds, x: input.edit.x, y: input.edit.y } };
    delta.parameters = { entity };
    delta.proposed_state = entity;
  } else if (delta.action === "DELETE" && input.edit.action === "DELETE") {
    delta.parameters = { target_entity_id: delta.target_entity_id! };
  } else if (delta.action === "MOVE" && input.edit.action === "MOVE") {
    delta.parameters = { ...delta.parameters, target_entity_id: delta.target_entity_id!, destination: { x: input.edit.x, y: input.edit.y }, displacement: undefined };
    delta.proposed_state = { ...delta.before_state!, bounds: { ...delta.before_state!.bounds, x: input.edit.x, y: input.edit.y } };
  } else if (delta.action === "RELABEL" && input.edit.action === "RELABEL") {
    delta.parameters = { target_entity_id: delta.target_entity_id!, old_label: delta.before_state?.label, new_label: input.edit.new_label };
    delta.proposed_state = { ...delta.before_state!, label: input.edit.new_label };
  } else if (delta.action === "MODIFY" && input.edit.action === "MODIFY") {
    const changes = { [input.edit.property.toLowerCase()]: input.edit.value };
    delta.parameters = { target_entity_id: delta.target_entity_id!, changes };
    delta.proposed_state = { ...delta.before_state!, properties: { ...delta.before_state!.properties, ...changes } };
  } else if (delta.action === "REROUTE" && input.edit.action === "REROUTE") {
    delta.parameters = { ...delta.parameters, target_entity_id: delta.target_entity_id!, proposed_route: input.edit.proposed_route };
    delta.proposed_state = { ...delta.before_state!, properties: { ...delta.before_state!.properties, route: encode(input.edit.proposed_route) } };
  }
  const reviewedAt = now();
  delta.updated_at = reviewedAt;
  delta.provenance.reviewed_by = input.reviewer;
  delta.provenance.reviewed_at = reviewedAt;
  const continuityCodes = new Set(["CONTINUITY_VALID", "STALE_REVISION", "ALREADY_INCORPORATED", "DUPLICATE_CHANGE", "CONFLICTING_CHANGE", "HUMAN_EDIT_VALID"]);
  delta.validation_results = delta.validation_results.filter((item) => !continuityCodes.has(item.code));
  delta.validation_results.push({ id: uid("validation"), delta_id: delta.id, phase: "candidate", status: "passed", code: "HUMAN_EDIT_VALID", message: "Human edit was schema-validated and remains proposed until explicitly approved.", created_at: reviewedAt });
  const continuity = validateCandidateContinuity(delta, workspace.deltas.filter((item) => item.id !== delta.id), workspace.current_revision);
  delta.validation_results.push(...continuity);
  const continuityPassed = continuity.every((item) => item.status !== "failed");
  delta.confidence = continuityPassed ? 0.97 : 0.35;
  delta.provenance.confidence = delta.confidence;
  const review: ChangeReview = { id: uid("review"), delta_id: delta.id, decision: "modified", reviewer: input.reviewer, reason: input.reason, reviewed_at: reviewedAt };
  const transaction = db.transaction(() => {
    db.prepare("UPDATE drawing_deltas SET payload = ?, target_entity_id = ?, updated_at = ? WHERE id = ?").run(encode(delta), delta.target_entity_id ?? null, reviewedAt, delta.id);
    db.prepare("INSERT INTO drawing_change_reviews (id, delta_id, decision, reviewer, reason, reviewed_at) VALUES (?, ?, ?, ?, ?, ?)").run(review.id, review.delta_id, review.decision, review.reviewer, review.reason, review.reviewed_at);
    if (continuityPassed) db.prepare("UPDATE drawing_ambiguities SET status = 'resolved', resolved_at = ? WHERE delta_id = ? AND status = 'open'").run(reviewedAt, delta.id);
  });
  transaction();
  return getDrawingWorkspace(db, projectId);
}

export function applyApprovedDrawingChanges(db: AppDb, projectId: string): DrawingWorkspace | undefined {
  const workspace = getDrawingWorkspace(db, projectId);
  if (!workspace) return undefined;
  const approved = workspace.deltas.filter((delta) => delta.status === "approved");
  if (!approved.length) throw new Error("No approved drawing changes are ready to apply.");
  const revisionNumber = (db.prepare("SELECT COUNT(*) AS count FROM drawing_revisions WHERE drawing_id = ?").get(workspace.drawing.id) as { count: number }).count;
  const output = applyApprovedDeltas(workspace.current_revision, approved, workspace.project.profile.revision_convention.replace("{n}", String(revisionNumber)));
  const transaction = db.transaction(() => {
    db.prepare("INSERT INTO drawing_revisions (id, drawing_id, parent_revision_id, label, status, entities, relationships, created_at, committed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(output.revision.id, output.revision.drawing_id, output.revision.parent_revision_id ?? null, output.revision.label, output.revision.status, encode(output.revision.entities), encode(output.revision.relationships), output.revision.created_at, output.revision.committed_at ?? null);
    for (const delta of [...output.applied, ...output.failed]) {
      db.prepare("UPDATE drawing_deltas SET payload = ?, status = ?, updated_at = ? WHERE id = ?").run(encode(delta), delta.status, now(), delta.id);
      const applied: AppliedChange = { id: uid("applied"), delta_id: delta.id, revision_id: output.revision.id, adapter: "deterministic-svg-v0", status: delta.status === "committed" ? "applied" : "failed", message: delta.status === "committed" ? `Applied and validated in ${output.revision.label}.` : "Application failed; revision was not committed.", applied_at: now() };
      db.prepare("INSERT INTO drawing_applied_changes (id, delta_id, revision_id, adapter, status, message, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(applied.id, applied.delta_id, applied.revision_id, applied.adapter, applied.status, applied.message, applied.applied_at);
    }
    if (!output.failed.length) db.prepare("UPDATE drawing_projects SET current_revision_id = ?, updated_at = ? WHERE id = ?").run(output.revision.id, now(), projectId);
  });
  transaction();
  return getDrawingWorkspace(db, projectId);
}

export function drawingOutputs(db: AppDb, projectId: string): DrawingMvpOutputs | undefined {
  const workspace = getDrawingWorkspace(db, projectId);
  if (!workspace) return undefined;
  const parent = workspace.current_revision.parent_revision_id
    ? toRevision(db.prepare("SELECT * FROM drawing_revisions WHERE id = ?").get(workspace.current_revision.parent_revision_id) as Row)
    : workspace.current_revision;
  return renderDrawingOutputs(workspace.sheets[0], workspace.current_revision, parent, workspace.deltas, workspace.ambiguities);
}

function insertMarkup(db: AppDb, markup: Markup) {
  db.prepare("INSERT INTO drawing_markups (id, redline_source_id, sheet_id, raw_text, region, parser_observation, confidence, provider, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(markup.id, markup.redline_source_id, markup.sheet_id, markup.raw_text, markup.region ? encode(markup.region) : null, markup.parser_observation, markup.confidence, markup.provider, markup.status);
}

function insertDelta(db: AppDb, delta: DrawingDelta) {
  db.prepare("INSERT INTO drawing_deltas (id, project_id, drawing_id, sheet_id, base_revision_id, action, target_entity_id, payload, status, confidence, source_redline_id, markup_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(delta.id, delta.project_id, delta.drawing_id, delta.sheet_id, delta.base_revision_id, delta.action, delta.target_entity_id ?? null, encode(delta), delta.status, delta.confidence, delta.source_redline_id, delta.markup_id, delta.created_at, delta.updated_at);
}

function insertAmbiguity(db: AppDb, item: Ambiguity) {
  db.prepare("INSERT INTO drawing_ambiguities (id, project_id, delta_id, markup_id, code, description, required_information, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(item.id, item.project_id, item.delta_id ?? null, item.markup_id ?? null, item.code, item.description, item.required_information, item.status, item.created_at, item.resolved_at ?? null);
}

type Row = Record<string, unknown>;
function toProject(row: Row): DrawingProject { return { id: String(row.id), name: String(row.name), description: String(row.description ?? ""), profile: decode(row.profile, {} as DrawingProject["profile"]), current_revision_id: row.current_revision_id ? String(row.current_revision_id) : undefined, created_at: String(row.created_at), updated_at: String(row.updated_at) }; }
function toDrawing(row: Row): Drawing { return { id: String(row.id), project_id: String(row.project_id), name: String(row.name), source_kind: String(row.source_kind) as Drawing["source_kind"], media_type: String(row.media_type), source_uri: row.source_uri ? String(row.source_uri) : undefined, width: Number(row.width), height: Number(row.height), created_at: String(row.created_at) }; }
function toSheet(row: Row): DrawingSheet { return { id: String(row.id), drawing_id: String(row.drawing_id), sheet_number: String(row.sheet_number), title: String(row.title), width: Number(row.width), height: Number(row.height) }; }
function toRevision(row: Row): DrawingRevision { return { id: String(row.id), drawing_id: String(row.drawing_id), parent_revision_id: row.parent_revision_id ? String(row.parent_revision_id) : undefined, label: String(row.label), status: String(row.status) as DrawingRevision["status"], entities: decode(row.entities, []), relationships: decode(row.relationships, []), created_at: String(row.created_at), committed_at: row.committed_at ? String(row.committed_at) : undefined }; }
function toSource(row: Row): RedlineSource { return { id: String(row.id), project_id: String(row.project_id), drawing_id: String(row.drawing_id), base_revision_id: String(row.base_revision_id), kind: String(row.kind) as RedlineSource["kind"], name: String(row.name), media_type: String(row.media_type), source_uri: row.source_uri ? String(row.source_uri) : undefined, created_at: String(row.created_at) }; }
function toMarkup(row: Row): Markup { return { id: String(row.id), redline_source_id: String(row.redline_source_id), sheet_id: String(row.sheet_id), raw_text: String(row.raw_text), region: row.region ? decode(row.region, undefined) : undefined, parser_observation: String(row.parser_observation), confidence: Number(row.confidence), provider: String(row.provider), status: String(row.status) as Markup["status"] }; }
function toReview(row: Row): ChangeReview { return { id: String(row.id), delta_id: String(row.delta_id), decision: String(row.decision) as ChangeReview["decision"], reviewer: String(row.reviewer), reason: String(row.reason), reviewed_at: String(row.reviewed_at) }; }
function toAmbiguity(row: Row): Ambiguity { return { id: String(row.id), project_id: String(row.project_id), delta_id: row.delta_id ? String(row.delta_id) : undefined, markup_id: row.markup_id ? String(row.markup_id) : undefined, code: String(row.code), description: String(row.description), required_information: String(row.required_information), status: String(row.status) as Ambiguity["status"], created_at: String(row.created_at), resolved_at: row.resolved_at ? String(row.resolved_at) : undefined }; }
function toApplied(row: Row): AppliedChange { return { id: String(row.id), delta_id: String(row.delta_id), revision_id: String(row.revision_id), adapter: String(row.adapter), status: String(row.status) as AppliedChange["status"], message: String(row.message), applied_at: String(row.applied_at) }; }
