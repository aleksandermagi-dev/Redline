import type express from "express";
import { drawingProjectInputSchema, editDeltaInputSchema, redlineInputSchema, reviewInputSchema } from "./electricalSchemas";
import { electricalBenchmarkProjectInput, electricalBenchmarkRedlineInput, runElectricalBenchmark } from "./electricalBenchmark";
import {
  applyApprovedDrawingChanges,
  createDrawingWorkspace,
  deleteDrawingProject,
  drawingOutputs,
  editDrawingDelta,
  getDrawingWorkspace,
  ingestRedline,
  listDrawingProjects,
  migrateDrawingDomain,
  reviewDrawingDelta
} from "./drawingDb";
import type { AppDb } from "./db";

export function registerElectricalRoutes(app: express.Express, db: AppDb) {
  migrateDrawingDomain(db);

  app.get("/api/electrical/projects", (_req, res) => res.json(listDrawingProjects(db)));

  app.post("/api/electrical/projects", (req, res) => {
    const input = drawingProjectInputSchema.parse(req.body);
    res.status(201).json(createDrawingWorkspace(db, input));
  });

  app.get("/api/electrical/projects/:id", (req, res) => {
    const workspace = getDrawingWorkspace(db, req.params.id);
    if (!workspace) return res.status(404).json({ error: "Drawing project not found" });
    res.json(workspace);
  });

  app.post("/api/electrical/projects/:id/redlines", (req, res) => {
    const workspace = ingestRedline(db, req.params.id, redlineInputSchema.parse(req.body));
    if (!workspace) return res.status(404).json({ error: "Drawing project not found" });
    res.status(201).json(workspace);
  });

  app.post("/api/electrical/projects/:id/deltas/:deltaId/review", (req, res) => {
    const workspace = reviewDrawingDelta(db, req.params.id, req.params.deltaId, reviewInputSchema.parse(req.body));
    if (!workspace) return res.status(404).json({ error: "Drawing delta not found" });
    res.json(workspace);
  });

  app.post("/api/electrical/projects/:id/deltas/:deltaId/edit", (req, res) => {
    const workspace = editDrawingDelta(db, req.params.id, req.params.deltaId, editDeltaInputSchema.parse(req.body));
    if (!workspace) return res.status(404).json({ error: "Drawing delta not found" });
    res.json(workspace);
  });

  app.post("/api/electrical/projects/:id/apply", (req, res) => {
    const workspace = applyApprovedDrawingChanges(db, req.params.id);
    if (!workspace) return res.status(404).json({ error: "Drawing project not found" });
    res.status(201).json(workspace);
  });

  app.get("/api/electrical/projects/:id/outputs", (req, res) => {
    const outputs = drawingOutputs(db, req.params.id);
    if (!outputs) return res.status(404).json({ error: "Drawing project not found" });
    res.json(outputs);
  });

  app.get("/api/electrical/projects/:id/outputs/revised.svg", (req, res) => {
    const outputs = drawingOutputs(db, req.params.id);
    if (!outputs) return res.status(404).json({ error: "Drawing project not found" });
    res.type("image/svg+xml").send(outputs.revised_svg);
  });

  app.get("/api/electrical/projects/:id/outputs/overlay.svg", (req, res) => {
    const outputs = drawingOutputs(db, req.params.id);
    if (!outputs) return res.status(404).json({ error: "Drawing project not found" });
    res.type("image/svg+xml").send(outputs.overlay_svg);
  });

  app.get("/api/electrical/benchmark", (_req, res) => res.json(runElectricalBenchmark()));

  app.post("/api/electrical/benchmark/seed", (_req, res) => {
    const workspace = createDrawingWorkspace(db, drawingProjectInputSchema.parse(electricalBenchmarkProjectInput()));
    try {
      const seeded = ingestRedline(db, workspace.project.id, redlineInputSchema.parse(electricalBenchmarkRedlineInput()));
      res.status(201).json(seeded);
    } catch (error) {
      deleteDrawingProject(db, workspace.project.id);
      throw error;
    }
  });
}
