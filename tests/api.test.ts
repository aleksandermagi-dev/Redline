import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/src/app";
import { createDb, createMemoryRepairPreview, createProject } from "../server/src/db";

const tempRoots: string[] = [];
const dbs: ReturnType<typeof createDb>[] = [];

function testApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-"));
  tempRoots.push(root);
  const db = createDb(path.join(root, "test.sqlite"));
  dbs.push(db);
  return createApp(db);
}

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("project continuity api", () => {
  it("redirects root browser opens to the frontend dev surface", async () => {
    const app = testApp();
    const response = await request(app).get("/").expect(302);

    expect(response.headers.location).toBe("http://127.0.0.1:5173");
  });

  it("creates a project, drafts an update, accepts it, reports health, and exports markdown", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Azari Tendril Reach", description: "Demo continuity project" }).expect(201);
    const projectId = created.body.id;

    const update = await request(app)
      .post(`/api/projects/${projectId}/updates`)
      .send({ note: "Goal: preserve why-layer continuity.\nDecision: use review-before-accept because AI output is advisory.\nTask: generate a health report.\nBranch: explore GitHub integration later." })
      .expect(201);

    const overviewBefore = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overviewBefore.body.pendingDrafts).toHaveLength(1);
    expect(overviewBefore.body.decisions).toHaveLength(0);

    await request(app).post(`/api/projects/${projectId}/extractions/${update.body.draft.run_id}/accept`).send({}).expect(200);
    const overviewAfter = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overviewAfter.body.pendingDrafts).toHaveLength(0);
    expect(overviewAfter.body.decisions).toHaveLength(1);
    expect(overviewAfter.body.tasks).toHaveLength(1);

    const health = await request(app).post(`/api/projects/${projectId}/reports/health`).send({}).expect(201);
    expect(health.body.summary).toContain("Azari Tendril Reach");
    expect(health.body.health_interpretation).toContain("Continuity Layer");
    expect(health.body.drift_interpretation).toContain("drift");

    const markdown = await request(app).get(`/api/projects/${projectId}/export?format=markdown`).expect(200);
    expect(markdown.text).toContain("# Azari Tendril Reach");
    expect(markdown.text).toContain("How To Read This Report");
    expect(markdown.text).toContain("review-before-accept");
  });

  it("reviews decisions individually without accepting unrelated draft sections", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Decision Review Demo" }).expect(201);
    const projectId = created.body.id;
    const update = await request(app)
      .post(`/api/projects/${projectId}/updates`)
      .send({
        note: [
          "Goal: teach the continuity layer why choices were made.",
          "Decision: keep decisions review-safe because rationale should be approved deliberately.",
          "Decision: do not auto-accept tasks because execution artifacts are separate from why memory.",
          "Task: verify decision review.",
          "Branch: explore richer issue grouping later."
        ].join("\n")
      })
      .expect(201);

    const review = await request(app).get(`/api/projects/${projectId}/decision-review`).expect(200);
    expect(review.body.pending_decision_count).toBeGreaterThanOrEqual(2);
    expect(review.body.groups.length).toBeGreaterThan(0);

    const suggestions = review.body.groups.flatMap((group: { suggestions: unknown[] }) => group.suggestions) as Array<{ draft_id: string; decision_index: number }>;
    const first = suggestions[0];
    await request(app).post(`/api/projects/${projectId}/decision-review/${first.draft_id}/${first.decision_index}/approve`).send({}).expect(200);
    for (const suggestion of suggestions.slice(1)) {
      await request(app).post(`/api/projects/${projectId}/decision-review/${suggestion.draft_id}/${suggestion.decision_index}/dismiss`).send({ reason: "This is not project rationale." }).expect(200);
    }

    const overviewAfterReview = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overviewAfterReview.body.decisions).toHaveLength(1);
    expect(overviewAfterReview.body.tasks).toHaveLength(0);
    expect(overviewAfterReview.body.branches).toHaveLength(0);

    const afterReview = await request(app).get(`/api/projects/${projectId}/decision-review`).expect(200);
    expect(afterReview.body.pending_decision_count).toBe(0);
    expect(afterReview.body.dismissed_decision_count).toBe(suggestions.length - 1);

    await request(app).post(`/api/projects/${projectId}/extractions/${update.body.draft.run_id}/accept`).send({}).expect(200);
    const overviewAfterDraftAccept = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overviewAfterDraftAccept.body.decisions).toHaveLength(1);
    expect(overviewAfterDraftAccept.body.tasks.length).toBeGreaterThan(0);
    expect(overviewAfterDraftAccept.body.branches.length).toBeGreaterThan(0);

    const packet = await request(app).get(`/api/projects/${projectId}/context-packet?budget=small`).expect(200);
    expect(packet.body.active_decisions.some((decision: { decision: string }) => decision.decision.includes("review-safe"))).toBe(true);
    expect(packet.body.active_decisions.some((decision: { decision: string }) => decision.decision.includes("do not auto-accept tasks"))).toBe(false);
    expect(packet.body.validation_interpretation).toBeDefined();

    await request(app).post(`/api/projects/${projectId}/decision-review/not-real/0/approve`).send({}).expect(404);
  });

  it("deletes a project and cascades continuity memory without touching source files", async () => {
    const app = testApp();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pca-delete-source-"));
    tempRoots.push(projectRoot);
    const readmePath = path.join(projectRoot, "README.md");
    fs.writeFileSync(readmePath, "Goal: deletion should only remove database memory.\nRun npm test.");
    const created = await request(app).post("/api/projects").send({ name: "Delete Demo" }).expect(201);
    const projectId = created.body.id;
    await request(app).post(`/api/projects/${projectId}/updates`).send({ note: "Decision: delete only stored continuity memory." }).expect(201);
    await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: projectRoot }).expect(201);

    await request(app).delete(`/api/projects/${projectId}`).expect(204);
    await request(app).get(`/api/projects/${projectId}`).expect(404);
    const projects = await request(app).get("/api/projects").expect(200);
    expect(projects.body.some((project: { id: string }) => project.id === projectId)).toBe(false);
    expect(fs.existsSync(readmePath)).toBe(true);
  });

  it("returns 404 when deleting a missing project", async () => {
    const app = testApp();
    await request(app).delete("/api/projects/not-a-project").expect(404);
  });

  it("creates a folder snapshot from a local path and turns it into a review draft", async () => {
    const app = testApp();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pca-folder-"));
    tempRoots.push(projectRoot);
    fs.writeFileSync(path.join(projectRoot, "README.md"), "Goal: connect this repo folder to project memory.\nDecision: scan folders as advisory snapshots.");

    const created = await request(app).post("/api/projects").send({ name: "Folder Demo" }).expect(201);
    const projectId = created.body.id;
    const snapshot = await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: projectRoot }).expect(201);

    expect(snapshot.body.snapshot.file_count).toBe(1);
    expect(snapshot.body.snapshot.tracked_extensions).toContain(".md");

    const overview = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overview.body.folderSnapshots).toHaveLength(1);
    expect(overview.body.pendingDrafts).toHaveLength(1);

    const memory = await request(app).get(`/api/projects/${projectId}/memory`).expect(200);
    const sourceDraft = memory.body.pending.find((item: { type: string }) => item.type === "source");
    expect(sourceDraft).toBeDefined();
    const accepted = await request(app).post(`/api/projects/${projectId}/memory/source/${sourceDraft.id}/accept`).send({}).expect(200);
    expect(accepted.body.groups.source.some((item: { id: string; type: string }) => item.id === sourceDraft.id && item.type === "source")).toBe(true);
  });

  it("creates a project from a selected file with summary, checks, signals, and a draft", async () => {
    const app = testApp();
    const response = await request(app)
      .post("/api/projects/from-file")
      .send({
        fileName: "README.md",
        path: "Azari Tendril Reach/README.md",
        size: 128,
        text: "Goal: keep continuity stable.\nDecision: use suite checks.\nRun npm test and system_sweep before handoff."
      })
      .expect(201);

    expect(response.body.project.name).toBe("Azari Tendril Reach");
    expect(response.body.project.current_state_summary).toContain("keep continuity stable");
    expect(response.body.checks.some((check: { command: string }) => check.command === "npm test")).toBe(true);

    const overview = await request(app).get(`/api/projects/${response.body.project.id}/overview`).expect(200);
    expect(overview.body.pendingDrafts).toHaveLength(1);
    expect(overview.body.checks.length).toBeGreaterThan(0);
    expect(overview.body.signals.length).toBeGreaterThan(0);
  });

  it("scans project candidates and tracks one without auto-accepting extracted decisions", async () => {
    const app = testApp();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-scan-"));
    tempRoots.push(root);
    const projectRoot = path.join(root, "Azari Example");
    fs.mkdirSync(projectRoot, { recursive: true });
    fs.writeFileSync(path.join(projectRoot, "README.md"), "Goal: demonstrate project scanning.\nRun npm test.");
    fs.writeFileSync(path.join(projectRoot, "package.json"), JSON.stringify({ scripts: { test: "vitest run", build: "tsc -p tsconfig.json" } }));

    const scan = await request(app).post("/api/project-discovery/scan").send({ rootPath: root }).expect(200);
    expect(scan.body.candidates.length).toBeGreaterThan(0);
    expect(scan.body.warnings).toBeDefined();
    expect(scan.body.scanned_at).toBeDefined();
    if (scan.body.warnings.length) expect(scan.body.warnings[0].warning_explanation).toBeDefined();
    expect(scan.body.candidates[0].detection_reasons).toContain("README found");
    expect(scan.body.candidates[0].detected_checks.some((check: { command: string }) => check.command === "npm run test")).toBe(true);

    const tracked = await request(app).post("/api/project-discovery/track").send({ candidate: scan.body.candidates[0] }).expect(201);
    const overview = await request(app).get(`/api/projects/${tracked.body.project.id}/overview`).expect(200);
    expect(overview.body.decisions).toHaveLength(0);
    expect(overview.body.pendingDrafts).toHaveLength(1);
    expect(overview.body.checks.length).toBeGreaterThan(0);
    expect(overview.body.validationSummary.primary_command).toBe("npm run test");
    expect(overview.body.sourceMemory).toHaveLength(0);

    const memory = await request(app).get(`/api/projects/${tracked.body.project.id}/memory`).expect(200);
    expect(memory.body.pending.some((item: { type: string }) => item.type === "source")).toBe(true);

    const markdown = await request(app).get(`/api/projects/${tracked.body.project.id}/export?format=markdown`).expect(200);
    expect(markdown.text).toContain("## Validation");
  });

  it("consolidates validation into a summary and keeps checks out of default active memory", async () => {
    const app = testApp();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-validation-"));
    tempRoots.push(root);
    fs.writeFileSync(path.join(root, "README.md"), "Run npm test before release.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", build: "tsc -p tsconfig.json", validate: "node tools/check.js" } }));
    const created = await request(app).post("/api/projects").send({ name: "Validation Demo" }).expect(201);
    const projectId = created.body.id;
    await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: root }).expect(201);

    const validation = await request(app).get(`/api/projects/${projectId}/validation`).expect(200);
    expect(validation.body.primary_command).toBe("npm run validate");
    expect(validation.body.detected_commands.length).toBeGreaterThan(1);

    const refreshed = await request(app)
      .post(`/api/projects/${projectId}/validation/refresh`)
      .send({ status: "failing", failure: "npm run validate failed in smoke check.", source: "manual-qa" })
      .expect(201);
    expect(refreshed.body.status).toBe("failing");

    const memory = await request(app).get(`/api/projects/${projectId}/memory`).expect(200);
    expect(memory.body.active.some((item: { type: string }) => item.type === "check")).toBe(false);
    expect(memory.body.groups.operational.some((item: { type: string }) => item.type === "check")).toBe(true);
    expect(memory.body.groups.core.some((item: { type: string }) => item.type === "validation")).toBe(true);
  });

  it("marks legacy health reports stale and writes versioned health reports", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Health Version Demo" }).expect(201);
    const projectId = created.body.id;
    await request(app).post(`/api/projects/${projectId}/updates`).send({ note: "Decision: use current health scoring." }).expect(201);

    const health = await request(app).post(`/api/projects/${projectId}/reports/health`).send({}).expect(201);
    expect(health.body.health_model_version).toBe("health-v3");
    expect(health.body.active_drift_count).toBe(0);
    expect(health.body.summary).toContain("active drift");

    const projects = await request(app).get("/api/projects").expect(200);
    const project = projects.body.find((item: { id: string }) => item.id === projectId);
    expect(project.health_score).toBe(health.body.continuity_score);
  });

  it("serves continuity packets, relevant decisions, recent changes, and draft-only agent updates", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Agent Helper Demo", description: "Compact context service" }).expect(201);
    const projectId = created.body.id;
    const update = await request(app)
      .post(`/api/projects/${projectId}/updates`)
      .send({ note: "Decision: expose a local API bridge because assistants need token-budgeted continuity.\nTask: keep writes review-safe." })
      .expect(201);
    await request(app).post(`/api/projects/${projectId}/extractions/${update.body.draft.run_id}/accept`).send({}).expect(200);

    const packet = await request(app).get(`/api/projects/${projectId}/context-packet?budget=small`).expect(200);
    expect(packet.body.budget).toBe("small");
    expect(packet.body.summary).toContain("local API bridge");
    expect(packet.body.provenance.event_count).toBeGreaterThan(0);

    const relevant = await request(app).get(`/api/projects/${projectId}/decisions/relevant?topic=local%20API%20bridge`).expect(200);
    expect(relevant.body.decisions[0].decision).toContain("local API bridge");

    const recent = await request(app).get(`/api/projects/${projectId}/recent-changes`).expect(200);
    expect(recent.body.changes.length).toBeGreaterThan(0);

    const agentUpdate = await request(app)
      .post(`/api/projects/${projectId}/agent-updates`)
      .send({ note: "Decision: keep agent writes as drafts because durable memory needs review.", source: "azari-plugin-prototype" })
      .expect(201);
    expect(agentUpdate.body.review_required).toBe(true);

    const overview = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overview.body.pendingDrafts.length).toBe(1);
    expect(overview.body.decisions).toHaveLength(1);
  });

  it("runs workflow modules and accepts or rejects advisory outputs", async () => {
    const app = testApp();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pca-workflows-"));
    tempRoots.push(projectRoot);
    fs.writeFileSync(path.join(projectRoot, "README.md"), "Goal: workflow demo.\nTODO document workflow review.");
    fs.writeFileSync(path.join(projectRoot, "index.ts"), "export function run() { return true; }\n".repeat(800));
    const created = await request(app).post("/api/projects").send({ name: "Workflow Demo" }).expect(201);
    const projectId = created.body.id;
    await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: projectRoot }).expect(201);

    const modules = await request(app).get("/api/workflows/modules").expect(200);
    expect(modules.body.map((module: { id: string }) => module.id)).toEqual(["pr-reviewer", "doc-writer", "refactor-tracker", "systems-auditor", "continuity-qa"]);
    expect(modules.body.every((module: { review_required: boolean }) => module.review_required)).toBe(true);

    const missing = await request(app).post(`/api/projects/${projectId}/workflows/pr-reviewer/run`).send({}).expect(400);
    expect(missing.body.error).toContain("requires patch");

    const prRun = await request(app)
      .post(`/api/projects/${projectId}/workflows/pr-reviewer/run`)
      .send({ patch: "+ const html = input.innerHTML;\n+ console.log(html);" })
      .expect(201);
    expect(prRun.body.status).toBe("draft");
    expect(prRun.body.review_required).toBe(true);
    expect(prRun.body.output.findings.some((finding: { category: string }) => finding.category === "security")).toBe(true);

    const docRun = await request(app)
      .post(`/api/projects/${projectId}/workflows/doc-writer/run`)
      .send({ changeNotes: "Added POST /api/projects/:id/workflows/:moduleId/run for workflow execution." })
      .expect(201);
    await request(app).post(`/api/projects/${projectId}/workflows/runs/${docRun.body.id}/reject`).send({ reason: "Will document later." }).expect(200);

    const refactorRun = await request(app).post(`/api/projects/${projectId}/workflows/refactor-tracker/run`).send({}).expect(201);
    const accepted = await request(app).post(`/api/projects/${projectId}/workflows/runs/${refactorRun.body.id}/accept`).send({}).expect(200);
    expect(accepted.body.events.some((event: { source: string }) => event.source === "workflow:refactor-tracker")).toBe(true);
    expect(accepted.body.branches.length).toBeGreaterThan(0);
    expect(accepted.body.driftWarnings.length).toBeGreaterThan(0);

    const runs = await request(app).get(`/api/projects/${projectId}/workflows/runs`).expect(200);
    expect(runs.body.some((run: { status: string }) => run.status === "rejected")).toBe(true);
    expect(runs.body.some((run: { status: string }) => run.status === "accepted")).toBe(true);
  });

  it("runs Systems Auditor with Azari preset and preserves audit memory", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Systems Audit Demo" }).expect(201);
    const projectId = created.body.id;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-audit-"));
    tempRoots.push(root);
    fs.writeFileSync(path.join(root, "README.md"), "Run npm test and system_sweep before handoff. Safety and memory consent are documented.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", system_sweep: "node tools/system_sweep.js" } }));
    await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: root }).expect(201);

    const first = await request(app)
      .post(`/api/projects/${projectId}/workflows/systems-auditor/run`)
      .send({
        validationReport: "FAIL: routing regression blocked current stability.",
        context: "Tendril approval is documented. Legacy alias remains for compatibility.",
        lane: "safety-authority",
        preset: "azari-authority"
      })
      .expect(201);
    expect(first.body.output.executive_verdict).toContain("current stability blocker");
    expect(first.body.output.findings.some((finding: { evidence_grade: string }) => finding.evidence_grade === "confirmed")).toBe(true);
    expect(first.body.output.findings.some((finding: { suggested_verification: string }) => finding.suggested_verification.includes("system_sweep") || finding.suggested_verification.includes("npm"))).toBe(true);

    const accepted = await request(app).post(`/api/projects/${projectId}/workflows/runs/${first.body.id}/accept`).send({}).expect(200);
    expect(accepted.body.events.some((event: { source: string }) => event.source === "workflow:systems-auditor")).toBe(true);
    expect(accepted.body.branches.length).toBeGreaterThan(0);
    expect(accepted.body.driftWarnings.length).toBeGreaterThan(0);

    const second = await request(app)
      .post(`/api/projects/${projectId}/workflows/systems-auditor/run`)
      .send({ validationReport: "PASS: routing regression fixed.", lane: "safety-authority", preset: "azari-authority" })
      .expect(201);
    expect(second.body.output.findings.some((finding: { audit_memory_status: string }) => finding.audit_memory_status === "previously-flagged-fixed" || finding.audit_memory_status === "previously-flagged-open")).toBe(true);

    await request(app).post(`/api/projects/${projectId}/workflows/runs/${second.body.id}/reject`).send({ reason: "Audit noted for later." }).expect(200);
  });

  it("runs Systems Auditor from tracked project evidence without pasted context", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Evidence Audit Demo" }).expect(201);
    const projectId = created.body.id;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-evidence-audit-"));
    tempRoots.push(root);
    fs.writeFileSync(path.join(root, "README.md"), "Run npm test and system_sweep before handoff. TODO review unresolved branch.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", validate: "node tools/system_sweep.js" } }));
    await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: root }).expect(201);

    const run = await request(app)
      .post(`/api/projects/${projectId}/workflows/systems-auditor/run`)
      .send({ lane: "general", preset: "universal" })
      .expect(201);

    expect(run.body.output.summary).toContain("Systems audit");
    expect(run.body.output.findings.length).toBeGreaterThan(0);
    expect(run.body.output.findings.some((finding: { suggested_verification: string }) => finding.suggested_verification.includes("npm") || finding.suggested_verification.includes("system_sweep"))).toBe(true);
  });

  it("returns a clear Systems Auditor error for an empty project with no evidence", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Empty Audit Demo" }).expect(201);

    const response = await request(app)
      .post(`/api/projects/${created.body.id}/workflows/systems-auditor/run`)
      .send({ lane: "general", preset: "universal" })
      .expect(400);

    expect(response.body.error).toContain("Systems Auditor requires a validation report");
  });

  it("lists, archives, restores, and exports soft archived memory", async () => {
    const app = testApp();
    const created = await request(app).post("/api/projects").send({ name: "Memory Demo", description: "Archive behavior" }).expect(201);
    const projectId = created.body.id;
    const update = await request(app)
      .post(`/api/projects/${projectId}/updates`)
      .send({ note: "Decision: archived memory should be hidden from packets.\nBranch: stale launch branch can be archived.\nTask: verify restore." })
      .expect(201);
    await request(app).post(`/api/projects/${projectId}/extractions/${update.body.draft.run_id}/accept`).send({}).expect(200);

    const memory = await request(app).get(`/api/projects/${projectId}/memory`).expect(200);
    expect(memory.body.counts.active).toBeGreaterThan(0);
    const branch = memory.body.active.find((item: { type: string }) => item.type === "branch");
    expect(branch).toBeDefined();

    const archived = await request(app)
      .post(`/api/projects/${projectId}/memory/branch/${branch.id}/archive`)
      .send({ reason: "No longer part of active direction." })
      .expect(200);
    expect(archived.body.archived.some((item: { id: string }) => item.id === branch.id)).toBe(true);

    const overview = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overview.body.branches.some((item: { id: string }) => item.id === branch.id)).toBe(false);

    const packet = await request(app).get(`/api/projects/${projectId}/context-packet?budget=small`).expect(200);
    expect(packet.body.unresolved_branches.some((item: { id: string }) => item.id === branch.id)).toBe(false);
    expect(packet.body.provenance.archived_memory_count).toBeGreaterThan(0);

    const markdown = await request(app).get(`/api/projects/${projectId}/export?format=markdown`).expect(200);
    expect(markdown.text).toContain("Archived Memory");
    expect(markdown.text).toContain("No longer part of active direction");

    const restored = await request(app).post(`/api/projects/${projectId}/memory/branch/${branch.id}/restore`).send({}).expect(200);
    expect(restored.body.active.some((item: { id: string }) => item.id === branch.id)).toBe(true);

    await request(app).post(`/api/projects/${projectId}/memory/branch/not-real/archive`).send({}).expect(404);
  });

  it("keeps scan memory compact and supports draft dismissal plus repair preview/apply", async () => {
    const app = testApp();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-memory-repair-"));
    tempRoots.push(root);
    fs.mkdirSync(path.join(root, "fixtures", "trial"), { recursive: true });
    fs.writeFileSync(path.join(root, "README.md"), "# Root Project\nGoal: root continuity should win.\nRun npm test.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    fs.writeFileSync(path.join(root, "fixtures", "trial", "README.md"), "# Azari Continuity Trial\nSynthetic fixture docs.");
    fs.writeFileSync(path.join(root, "fixtures", "trial", "package.json"), JSON.stringify({ scripts: { system_sweep: "node sweep.js" } }));

    const created = await request(app).post("/api/projects").send({ name: "Memory Repair Demo" }).expect(201);
    const projectId = created.body.id;
    const snapshot = await request(app).post(`/api/projects/${projectId}/folder-snapshots`).send({ folderPath: root }).expect(201);

    expect(snapshot.body.event.summary.length).toBeLessThan(1800);
    expect(snapshot.body.event.summary).toContain("Full file excerpts are stored");

    const memory = await request(app).get(`/api/projects/${projectId}/memory`).expect(200);
    const pendingDraft = memory.body.pending.find((item: { type: string }) => item.type === "draft");
    expect(pendingDraft).toBeDefined();
    expect(memory.body.pending.some((item: { type: string; source: string }) => item.type === "source" && item.source.includes("fixtures/"))).toBe(false);

    await request(app).post(`/api/projects/${projectId}/drafts/${pendingDraft.id}/dismiss`).send({ reason: "Noisy scan draft." }).expect(200);
    const overview = await request(app).get(`/api/projects/${projectId}/overview`).expect(200);
    expect(overview.body.pendingDrafts).toHaveLength(0);

    const qa = await request(app).post(`/api/projects/${projectId}/workflows/continuity-qa/run`).send({}).expect(201);
    expect(qa.body.output.summary).toContain("Continuity QA");

    const preview = await request(app).get(`/api/projects/${projectId}/memory/repair-preview`).expect(200);
    expect(preview.body.actions).toBeDefined();
    const afterPreview = await request(app).get(`/api/projects/${projectId}/memory`).expect(200);
    expect(afterPreview.body.archived.some((item: { id: string }) => item.id === pendingDraft.id)).toBe(true);

    const applied = await request(app).post(`/api/projects/${projectId}/memory/repair-apply`).send({}).expect(200);
    expect(applied.body.applied_actions).toBeDefined();
  });

  it("previews repair for cache-derived summaries, branches, and generated checks", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-repair-cache-"));
    tempRoots.push(root);
    const db = createDb(path.join(root, "test.sqlite"));
    dbs.push(db);
    const project = createProject(db, { name: "Astra", description: "# pytest cache directory #", category: "software" });
    const timestamp = new Date().toISOString();
    db.prepare("INSERT INTO branch_records (id, project_id, branch_name, description, status, reason_created, current_summary, linked_decisions, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("branch-cache", project.id, "which provides the --lf and --ff options", "which provides the cache fixture.", "unresolved", "cache text", "which provides the cache fixture.", "[]", timestamp);
    db.prepare("INSERT INTO project_checks (id, project_id, command, check_type, source, confidence, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("check-cache", project.id, "system_sweep or validation command referenced in docs", "validation", ".pytest_cache/README.md", 0.72, timestamp);
    db.prepare("INSERT INTO source_memory_records (id, project_id, source_kind, title, summary, source_paths, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("source-cache", project.id, "markdown", "pytest cache directory #", "Summary of .pytest_cache/README.md. This directory contains data from pytest cache.", "[\".pytest_cache/README.md\"]", "pending", timestamp, timestamp);
    db.prepare("INSERT INTO source_memory_records (id, project_id, source_kind, title, summary, source_paths, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("source-root", project.id, "markdown", "Astra v1", "Astra is a Python project with CLI workflows and pytest validation.", "[\"README.md\"]", "pending", timestamp, timestamp);

    const preview = createMemoryRepairPreview(db, project.id)!;
    expect(preview.actions.some((action) => action.id === "archive-branch:branch-cache")).toBe(true);
    expect(preview.actions.some((action) => action.id === "archive-check:check-cache")).toBe(true);
    expect(preview.actions.some((action) => action.id === "archive-source:source-cache")).toBe(true);
    expect(preview.actions.some((action) => action.action_type === "rebuild-summary" && action.preview_value?.includes("Astra is a Python project"))).toBe(true);
  });

  it("exposes the Azari Continuity Trial benchmark profile", async () => {
    const app = testApp();
    const profile = await request(app).get("/api/benchmarks/azari-continuity-trial").expect(200);

    expect(profile.body.name).toBe("Azari Continuity Trial");
    expect(profile.body.success_criteria.some((item: string) => item.includes("validation"))).toBe(true);
    expect(profile.body.expected_checks).toContain("validation");
  });
});
