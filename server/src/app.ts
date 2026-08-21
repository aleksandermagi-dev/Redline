import cors from "cors";
import express from "express";
import { z } from "zod";
import { createAiAdapter } from "./ai";
import {
  acceptExtraction,
  approveDecisionSuggestion,
  acceptWorkflowRun,
  archiveMemoryRecord,
  createDb,
  applyMemoryRepair,
  createProject,
  createMemoryRepairPreview,
  deleteProject,
  dismissExtractionDraft,
  dismissDecisionSuggestion,
  getDecisionReview,
  getOverview,
  getProject,
  getProjectChecks,
  getProjectValidationSummary,
  getProjectMemory,
  id,
  insertEvent,
  insertExtractionDraft,
  insertFolderSnapshot,
  insertHealthReport,
  insertSourceMemoryRecords,
  insertWorkflowRun,
  listWorkflowRuns,
  listProjects,
  now,
  replaceProjectChecks,
  replaceProjectSignals,
  restoreMemoryRecord,
  acceptSourceMemoryRecord,
  rejectWorkflowRun,
  refreshProjectValidationSummary,
  updateProjectSummary,
  type AppDb
} from "./db";
import {
  azariContinuityTrial,
  createContinuityPacket,
  recentChanges,
  relevantDecisions
} from "./continuity";
import {
  candidateFromFiles,
  createFileSnapshotFromBrowserFile,
  createFileSnapshotFromLocalPath,
  detectChecks,
  detectSignals,
  fileSnapshotToProjectFiles,
  scanBrowserProjectDiscovery,
  scanLocalProjectDiscovery,
  summarizeFileSnapshot
} from "./discovery";
import { toMarkdown } from "./export";
import { createSnapshotFromBrowserSelection, createSnapshotFromFiles, createSnapshotFromLocalPath, snapshotToUpdateNote } from "./folders";
import { buildSourceMemoryDrafts, sourceRecordFromDraft } from "./sourceMemory";
import { getWorkflowModule, getWorkflowModules, runWorkflowModule, workflowInputSummary } from "./workflows";
import { healthInterpretation, validationExplanation, warningExplanation } from "../../shared/readability";
import { registerElectricalRoutes } from "./electricalRoutes";

export function createApp(db: AppDb = createDb()) {
  const app = express();
  const ai = createAiAdapter();
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));
  registerElectricalRoutes(app, db);

  app.get("/", (_req, res) => {
    const frontendUrl = process.env.FRONTEND_URL ?? "http://127.0.0.1:5173";
    res.redirect(302, frontendUrl);
  });

  app.get("/api/projects", (_req, res) => {
    res.json(listProjects(db));
  });

  app.get("/api/workflows/modules", (_req, res) => {
    res.json(getWorkflowModules());
  });

  app.post("/api/projects", (req, res) => {
    const input = z.object({
      name: z.string().min(1),
      description: z.string().optional(),
      category: z.string().optional(),
      tags: z.array(z.string()).optional()
    }).parse(req.body);
    res.status(201).json(createProject(db, input));
  });

  app.delete("/api/projects/:id", (req, res) => {
    const deleted = deleteProject(db, req.params.id);
    if (!deleted) return res.status(404).json({ error: "Project not found" });
    res.status(204).send();
  });

  app.post("/api/projects/from-file", async (req, res, next) => {
    try {
      const input = z.object({
        filePath: z.string().optional(),
        fileName: z.string().optional(),
        path: z.string().optional(),
        parentFolderName: z.string().optional(),
        size: z.number().optional(),
        text: z.string().optional()
      }).parse(req.body);
      const fileSnapshot = input.filePath
        ? createFileSnapshotFromLocalPath(input.filePath)
        : createFileSnapshotFromBrowserFile({
          fileName: input.fileName ?? input.path ?? "Imported file",
          path: input.path,
          size: input.size ?? input.text?.length ?? 0,
          text: input.text
        });
      const projectName = input.parentFolderName || fileSnapshot.parent_folder_name;
      const summary = summarizeFileSnapshot(fileSnapshot);
      const project = createProject(db, { name: projectName, description: summary, category: "imported", tags: ["file-import"] });
      updateProjectSummary(db, project.id, summary);

      const files = fileSnapshotToProjectFiles(fileSnapshot);
      const snapshot = createSnapshotFromFiles(project.id, projectName, "browser-selection", files, 1);
      insertFolderSnapshot(db, snapshot);
      insertSourceMemoryRecords(db, buildSourceMemoryDrafts(snapshot).map((draft) => sourceRecordFromDraft(project.id, snapshot.id, draft)));
      const checks = replaceProjectChecks(db, project.id, detectChecks(files));
      const signals = replaceProjectSignals(db, project.id, detectSignals(files));
      const note = snapshotToUpdateNote(snapshot);
      const event = insertEvent(db, project.id, note, `file:${fileSnapshot.file_name}`);
      const payload = await ai.extractProjectUpdate({
        projectName: project.name,
        note,
        currentSummary: summary,
        goals: []
      });
      const draft = insertExtractionDraft(db, project.id, event.id, payload, ai.provider);
      res.status(201).json({ project: getProject(db, project.id), snapshot, draft, checks, signals });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/projects/:id", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    res.json(overview.project);
  });

  app.get("/api/projects/:id/overview", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    res.json(overview);
  });

  app.get("/api/projects/:id/context-packet", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    const budget = z.enum(["small", "medium", "large"]).default("medium").parse(req.query.budget ?? "medium");
    const mode = z.enum(["default", "coding-agent"]).default("default").parse(req.query.mode ?? "default");
    res.json(createContinuityPacket(overview, budget, mode));
  });

  app.get("/api/projects/:id/memory", (req, res) => {
    const memory = getProjectMemory(db, req.params.id);
    if (!memory) return res.status(404).json({ error: "Project not found" });
    res.json(memory);
  });

  app.get("/api/projects/:id/review-status", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    const repair = createMemoryRepairPreview(db, req.params.id);
    const staleHealth = !overview.latestHealthReport || overview.latestHealthReport.health_model_version !== "health-v3";
    const noisyDrafts = overview.pendingDrafts.filter((draft) => {
      const text = JSON.stringify(draft.payload).toLowerCase();
      return /folder snapshot|fixtures?|outputs?|dist|build|__pycache__|\.pytest_cache/.test(text);
    });
    res.json({
      project_id: overview.project.id,
      project_name: overview.project.name,
      pending_agent_updates: overview.pendingDrafts.filter((draft) => draft.payload.decisions.some((decision) => /agent|codex|mcp|cli/i.test(decision.source ?? ""))).length,
      pending_drafts: overview.pendingDrafts.length,
      pending_decision_suggestions: overview.pendingDrafts.reduce((total, draft) => total + draft.payload.decisions.length, 0),
      stale_health_report: staleHealth,
      noisy_scan_drafts: noisyDrafts.length,
      memory_repair_recommendations: repair?.actions.length ?? 0,
      next_action: staleHealth
        ? "Generate a fresh Project Health report."
        : overview.pendingDrafts.length
          ? "Review pending drafts before relying on durable memory."
          : repair?.actions.length
            ? "Review Continuity QA repair recommendations."
            : "No immediate review blocker found."
    });
  });

  app.post("/api/projects/:id/memory/:type/:recordId/archive", (req, res) => {
    const input = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
    const type = z.enum(["event", "decision", "concept", "branch", "task", "drift", "snapshot", "check", "signal", "workflow", "source"]).parse(req.params.type);
    const memory = archiveMemoryRecord(db, req.params.id, type, req.params.recordId, input.reason ?? "Archived from Memory tab.");
    if (!memory) return res.status(404).json({ error: "Memory record not found" });
    res.json(memory);
  });

  app.post("/api/projects/:id/memory/:type/:recordId/restore", (req, res) => {
    const type = z.enum(["event", "decision", "concept", "branch", "task", "drift", "snapshot", "check", "signal", "workflow", "source"]).parse(req.params.type);
    const memory = restoreMemoryRecord(db, req.params.id, type, req.params.recordId);
    if (!memory) return res.status(404).json({ error: "Memory record not found" });
    res.json(memory);
  });

  app.post("/api/projects/:id/memory/source/:recordId/accept", (req, res) => {
    const memory = acceptSourceMemoryRecord(db, req.params.id, req.params.recordId);
    if (!memory) return res.status(404).json({ error: "Source memory record not found" });
    res.json(memory);
  });

  app.post("/api/projects/:id/drafts/:draftId/dismiss", (req, res) => {
    const input = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
    const memory = dismissExtractionDraft(db, req.params.id, req.params.draftId, input.reason ?? "Dismissed from Memory tab.");
    if (!memory) return res.status(404).json({ error: "Pending extraction draft not found" });
    res.json(memory);
  });

  app.get("/api/projects/:id/memory/repair-preview", (req, res) => {
    const preview = createMemoryRepairPreview(db, req.params.id);
    if (!preview) return res.status(404).json({ error: "Project not found" });
    res.json(preview);
  });

  app.post("/api/projects/:id/memory/repair-apply", (req, res) => {
    const result = applyMemoryRepair(db, req.params.id);
    if (!result) return res.status(404).json({ error: "Project not found" });
    res.json(result);
  });

  app.get("/api/projects/:id/decisions/relevant", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    const topic = z.string().default("").parse(req.query.topic ?? "");
    res.json(relevantDecisions(overview, topic));
  });

  app.get("/api/projects/:id/decision-review", (req, res) => {
    const review = getDecisionReview(db, req.params.id);
    if (!review) return res.status(404).json({ error: "Project not found" });
    res.json(review);
  });

  app.post("/api/projects/:id/decision-review/:draftId/:decisionIndex/approve", (req, res) => {
    const decisionIndex = Number(req.params.decisionIndex);
    if (!Number.isInteger(decisionIndex) || decisionIndex < 0) return res.status(400).json({ error: "Decision index must be a non-negative integer" });
    const review = approveDecisionSuggestion(db, req.params.id, req.params.draftId, decisionIndex);
    if (!review) return res.status(404).json({ error: "Pending decision suggestion not found" });
    res.json(review);
  });

  app.post("/api/projects/:id/decision-review/:draftId/:decisionIndex/dismiss", (req, res) => {
    const input = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
    const decisionIndex = Number(req.params.decisionIndex);
    if (!Number.isInteger(decisionIndex) || decisionIndex < 0) return res.status(400).json({ error: "Decision index must be a non-negative integer" });
    const review = dismissDecisionSuggestion(db, req.params.id, req.params.draftId, decisionIndex, input.reason ?? "Dismissed from Decision Review.");
    if (!review) return res.status(404).json({ error: "Pending decision suggestion not found" });
    res.json(review);
  });

  app.get("/api/projects/:id/recent-changes", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    res.json(recentChanges(overview));
  });

  app.post("/api/projects/:id/updates", async (req, res, next) => {
    try {
      const input = z.object({
        note: z.string().min(1),
        source: z.string().default("manual")
      }).parse(req.body);
      const project = getProject(db, req.params.id);
      if (!project) return res.status(404).json({ error: "Project not found" });
      const event = insertEvent(db, project.id, input.note, input.source);
      const payload = await ai.extractProjectUpdate({
        projectName: project.name,
        note: input.note,
        currentSummary: project.current_state_summary,
        goals: project.goals
      });
      const draft = insertExtractionDraft(db, project.id, event.id, payload, ai.provider);
      res.status(201).json({ event, draft });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/:id/agent-updates", async (req, res, next) => {
    try {
      const input = z.object({
        note: z.string().min(1),
        source: z.string().default("agent")
      }).parse(req.body);
      const project = getProject(db, req.params.id);
      if (!project) return res.status(404).json({ error: "Project not found" });
      const event = insertEvent(db, project.id, input.note, `agent:${input.source}`);
      const payload = await ai.extractProjectUpdate({
        projectName: project.name,
        note: input.note,
        currentSummary: project.current_state_summary,
        goals: project.goals
      });
      const draft = insertExtractionDraft(db, project.id, event.id, payload, ai.provider);
      res.status(201).json({ event, draft, review_required: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/:id/workflows/:moduleId/run", (req, res, next) => {
    try {
      const input = z.object({
        patch: z.string().optional(),
        changeNotes: z.string().optional(),
        context: z.string().optional(),
        validationReport: z.string().optional(),
        lane: z.enum(["general", "ui-continuity", "identity-drift", "dataset-readiness", "packaging-runtime", "memory-retrieval", "safety-authority"]).optional(),
        preset: z.enum(["universal", "azari-authority"]).optional()
      }).parse(req.body ?? {});
      const overview = getOverview(db, req.params.id);
      if (!overview) return res.status(404).json({ error: "Project not found" });
      const module = getWorkflowModule(req.params.moduleId);
      if (!module) return res.status(404).json({ error: "Workflow module not found" });
      const timestamp = now();
      const run = insertWorkflowRun(db, {
        id: id(),
        project_id: overview.project.id,
        module_id: module.id,
        status: "draft",
        input_summary: workflowInputSummary(module.id, input),
        output: runWorkflowModule(module.id, overview, input),
        review_required: module.review_required ?? true,
        created_at: timestamp,
        updated_at: timestamp
      });
      res.status(201).json(run);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/projects/:id/workflows/runs", (req, res) => {
    if (!getProject(db, req.params.id)) return res.status(404).json({ error: "Project not found" });
    res.json(listWorkflowRuns(db, req.params.id));
  });

  app.post("/api/projects/:id/workflows/runs/:runId/accept", (req, res) => {
    const overview = acceptWorkflowRun(db, req.params.id, req.params.runId);
    if (!overview) return res.status(404).json({ error: "Draft workflow run not found" });
    res.json(overview);
  });

  app.post("/api/projects/:id/workflows/runs/:runId/reject", (req, res) => {
    const input = z.object({ reason: z.string().optional() }).parse(req.body ?? {});
    const run = rejectWorkflowRun(db, req.params.id, req.params.runId, input.reason ?? "");
    if (!run) return res.status(404).json({ error: "Draft workflow run not found" });
    res.json(run);
  });

  app.post("/api/projects/:id/folder-snapshots", async (req, res, next) => {
    try {
      const input = z.object({
        folderPath: z.string().optional(),
        folderName: z.string().optional(),
        files: z.array(z.object({
          path: z.string(),
          size: z.number(),
          text: z.string().optional()
        })).optional()
      }).parse(req.body);
      const project = getProject(db, req.params.id);
      if (!project) return res.status(404).json({ error: "Project not found" });
      if (!input.folderPath && !input.files?.length) return res.status(400).json({ error: "Provide a folderPath or selected files." });

      const snapshot = input.folderPath
        ? createSnapshotFromLocalPath(project.id, input.folderPath)
        : createSnapshotFromBrowserSelection(project.id, input.folderName ?? "Selected folder", input.files ?? []);
      insertFolderSnapshot(db, snapshot);
      insertSourceMemoryRecords(db, buildSourceMemoryDrafts(snapshot).map((draft) => sourceRecordFromDraft(project.id, snapshot.id, draft)));
      replaceProjectChecks(db, project.id, detectChecks(snapshot.files));
      replaceProjectSignals(db, project.id, detectSignals(snapshot.files));

      const note = snapshotToUpdateNote(snapshot);
      const event = insertEvent(db, project.id, note, `folder:${snapshot.source}`);
      const payload = await ai.extractProjectUpdate({
        projectName: project.name,
        note,
        currentSummary: project.current_state_summary,
        goals: project.goals
      });
      const draft = insertExtractionDraft(db, project.id, event.id, payload, ai.provider);
      res.status(201).json({ snapshot, event, draft });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/project-discovery/scan", (req, res, next) => {
    try {
      const input = z.object({
        rootPath: z.string().optional(),
        folderName: z.string().optional(),
        files: z.array(z.object({
          path: z.string(),
          size: z.number(),
          text: z.string().optional()
        })).optional()
      }).parse(req.body);
      if (!input.rootPath && !input.files?.length) return res.status(400).json({ error: "Provide a rootPath or selected folder files." });
      const result = input.rootPath
        ? scanLocalProjectDiscovery(input.rootPath)
        : scanBrowserProjectDiscovery(input.folderName ?? "Selected folder", input.files ?? []);
      res.json({ ...result, warnings: result.warnings.map((warning) => ({ ...warning, warning_explanation: warningExplanation(warning.code, warning.message) })) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/project-discovery/track", async (req, res, next) => {
    try {
      const input = z.object({
        candidate: z.object({
          name: z.string(),
          path: z.string(),
          evidence_files: z.array(z.string()),
          detection_reasons: z.array(z.string()).optional(),
          readme_preview: z.string(),
          detected_stack: z.array(z.string()),
          detected_checks: z.array(z.object({
            command: z.string(),
            check_type: z.enum(["test", "build", "lint", "typecheck", "validation", "run", "unknown"]),
            source: z.string(),
            confidence: z.number()
          })),
          signals: z.array(z.object({
            signal_type: z.enum(["documentation", "docs-warning", "entrypoint", "architecture", "why-layer", "stability-risk", "stack"]),
            label: z.string(),
            description: z.string(),
            severity: z.number(),
            source: z.string()
          })),
          files: z.array(z.object({
            path: z.string(),
            size: z.number(),
            kind: z.enum(["text", "binary", "skipped"]),
            excerpt: z.string().optional()
          })),
          source: z.enum(["browser-selection", "local-path"])
        })
      }).parse(req.body);
      const candidate = candidateFromFiles(input.candidate.name, input.candidate.path, input.candidate.source, input.candidate.files.map((file) => ({
        path: file.path,
        size: file.size,
        text: file.excerpt
      }))) ?? input.candidate;
      const summary = candidate.readme_preview || `Tracked project imported from ${candidate.path}.`;
      const project = createProject(db, { name: candidate.name, description: summary, category: candidate.detected_stack[0] ?? "imported", tags: ["tracked"] });
      updateProjectSummary(db, project.id, summary);
      const snapshot = createSnapshotFromFiles(project.id, candidate.path, candidate.source, candidate.files, candidate.files.length);
      insertFolderSnapshot(db, snapshot);
      insertSourceMemoryRecords(db, buildSourceMemoryDrafts(snapshot).map((draft) => sourceRecordFromDraft(project.id, snapshot.id, draft)));
      const checks = replaceProjectChecks(db, project.id, candidate.detected_checks);
      const signals = replaceProjectSignals(db, project.id, candidate.signals);
      const event = insertEvent(db, project.id, snapshotToUpdateNote(snapshot), `discovery:${candidate.source}`);
      const payload = await ai.extractProjectUpdate({
        projectName: project.name,
        note: snapshotToUpdateNote(snapshot),
        currentSummary: summary,
        goals: []
      });
      const draft = insertExtractionDraft(db, project.id, event.id, payload, ai.provider);
      res.status(201).json({ project: getProject(db, project.id), snapshot, draft, checks, signals });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/projects/:id/extractions/:runId/accept", (req, res) => {
    const input = z.object({ sections: z.array(z.string()).optional() }).parse(req.body ?? {});
    const overview = acceptExtraction(db, req.params.id, req.params.runId, input.sections);
    if (!overview) return res.status(404).json({ error: "Pending extraction not found" });
    res.json(overview);
  });

  app.get("/api/projects/:id/health", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    res.json(overview.latestHealthReport ?? null);
  });

  app.get("/api/projects/:id/checks", (req, res) => {
    if (!getProject(db, req.params.id)) return res.status(404).json({ error: "Project not found" });
    res.json(getProjectChecks(db, req.params.id));
  });

  app.get("/api/projects/:id/validation", (req, res) => {
    const project = getProject(db, req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found" });
    res.json(getProjectValidationSummary(db, req.params.id) ?? refreshProjectValidationSummary(db, req.params.id));
  });

  app.post("/api/projects/:id/validation/refresh", (req, res) => {
    const input = z.object({
      status: z.enum(["unknown", "passing", "failing", "stale", "needs-setup"]).optional(),
      failure: z.string().optional(),
      source: z.string().optional()
    }).parse(req.body ?? {});
    const summary = refreshProjectValidationSummary(db, req.params.id, input);
    if (!summary) return res.status(404).json({ error: "Project not found" });
    res.status(201).json(summary);
  });

  app.get("/api/benchmarks/azari-continuity-trial", (_req, res) => {
    res.json(azariContinuityTrial);
  });

  app.post("/api/projects/:id/reports/health", async (req, res, next) => {
    try {
      const overview = getOverview(db, req.params.id);
      if (!overview) return res.status(404).json({ error: "Project not found" });
      const report = await ai.generateHealthReport(overview);
      insertHealthReport(db, report);
      res.status(201).json(report);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/projects/:id/export", (req, res) => {
    const overview = getOverview(db, req.params.id);
    if (!overview) return res.status(404).json({ error: "Project not found" });
    const memory = getProjectMemory(db, req.params.id);
    if (req.query.format === "json") return res.json({
      ...overview,
      memory,
      how_to_read_report: {
        continuity: "Continuity score means how easy the project should be to understand and resume from accepted memory.",
        drift: "Drift spots count active drift records. Drift score is a separate risk score, not a count. Docs/copy warnings are separate.",
        validation: validationExplanation(overview.validationSummary),
        health: healthInterpretation(overview.latestHealthReport, overview.validationSummary)
      }
    });
    res.type("text/markdown").send(toMarkdown(overview, memory));
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = error instanceof Error ? error.message : "Unexpected error";
    const status = error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : 400;
    res.status(status).json({ error: message });
  });

  return app;
}
