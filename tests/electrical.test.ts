import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/src/app";
import { createDb, createProject, listProjects } from "../server/src/db";
import { electricalBenchmarkProjectInput, runElectricalBenchmark } from "../server/src/electricalBenchmark";
import { createDrawingWorkspace, listDrawingProjects, migrateDrawingDomain } from "../server/src/drawingDb";
import { drawingProjectInputSchema } from "../server/src/electricalSchemas";

const tempDirectories: string[] = [];

function testDb() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "electrical-redline-test-"));
  tempDirectories.push(directory);
  return createDb(path.join(directory, "continuity.sqlite"));
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("Redline electrical compiler", () => {
  it("passes the complete 100-case milestone benchmark and continuity scenarios", () => {
    const report = runElectricalBenchmark();
    expect(report.total_cases).toBe(100);
    expect(report.operation_mix).toEqual({ ADD: 20, DELETE: 16, MOVE: 16, RELABEL: 16, MODIFY: 16, REROUTE: 16 });
    expect(report.outcomes.true_correct_change).toBe(75);
    expect(report.outcomes.correct_abstention).toBe(25);
    expect(report.outcomes.false_confident_change).toBe(0);
    expect(report.scoring.overall_correct_rate).toBe(1);
    expect(report.scoring.false_confident_change_rate).toBe(0);
    expect(report.scoring.continuity_scenario_accuracy).toBe(1);
    expect(report.continuity_scenarios).toHaveLength(8);
    expect(report.acceptance).toEqual(expect.objectContaining({ passed: true, failures: [] }));
  });

  it("adds drawing tables without changing existing software project persistence", () => {
    const db = testDb();
    createProject(db, { name: "Existing software project", category: "software" });
    migrateDrawingDomain(db);
    createDrawingWorkspace(db, drawingProjectInputSchema.parse(electricalBenchmarkProjectInput()));
    expect(listProjects(db)).toHaveLength(1);
    expect(listProjects(db)[0].name).toBe("Existing software project");
    expect(listDrawingProjects(db)).toHaveLength(1);
    db.close();
  });

  it("runs seed, review, apply, validation, revision, and output generation end to end", async () => {
    const db = testDb();
    const app = createApp(db);
    const seeded = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    expect(seeded.body.deltas).toHaveLength(75);
    expect(seeded.body.ambiguities).toHaveLength(25);
    const projectId = seeded.body.project.id as string;
    for (const delta of seeded.body.deltas) {
      await request(app)
        .post(`/api/electrical/projects/${projectId}/deltas/${delta.id}/review`)
        .send({ decision: "approved", reviewer: "benchmark-reviewer", reason: "Ground truth confirmed" })
        .expect(200);
    }
    const applied = await request(app).post(`/api/electrical/projects/${projectId}/apply`).expect(201);
    expect(applied.body.current_revision.status).toBe("accepted");
    expect(applied.body.current_revision.label).toBe("Rev 1");
    expect(applied.body.deltas.every((delta: { status: string }) => delta.status === "committed")).toBe(true);
    expect(applied.body.applied_changes).toHaveLength(75);
    const outputs = await request(app).get(`/api/electrical/projects/${projectId}/outputs`).expect(200);
    expect(outputs.body.revised_svg).toContain("<svg");
    expect(outputs.body.overlay_svg).toContain("#ef4444");
    expect(outputs.body.change_register).toHaveLength(75);
    expect(outputs.body.ambiguity_report).toHaveLength(25);
    db.close();
  });

  it("keeps rejected changes out of drawing state", async () => {
    const db = testDb();
    const app = createApp(db);
    const seeded = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    const projectId = seeded.body.project.id as string;
    const delta = seeded.body.deltas[0];
    const reviewed = await request(app).post(`/api/electrical/projects/${projectId}/deltas/${delta.id}/review`).send({ decision: "rejected", reviewer: "reviewer", reason: "Field evidence not accepted" }).expect(200);
    expect(reviewed.body.deltas.find((item: { id: string }) => item.id === delta.id).status).toBe("rejected");
    await request(app).post(`/api/electrical/projects/${projectId}/apply`).expect(400);
    db.close();
  });

  it("schema-validates human edits and keeps them proposed until approval", async () => {
    const db = testDb();
    const app = createApp(db);
    const seeded = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    const projectId = seeded.body.project.id as string;
    const move = seeded.body.deltas.find((delta: { action: string }) => delta.action === "MOVE");
    const edited = await request(app)
      .post(`/api/electrical/projects/${projectId}/deltas/${move.id}/edit`)
      .send({ reviewer: "field-reviewer", reason: "Corrected destination", edit: { action: "MOVE", target_label: "J-14", x: 440, y: 260 } })
      .expect(200);
    const updated = edited.body.deltas.find((delta: { id: string }) => delta.id === move.id);
    expect(updated.status).toBe("proposed");
    expect(updated.parameters.destination).toEqual({ x: 440, y: 260 });
    expect(updated.validation_results.slice(-2).map((item: { code: string }) => item.code)).toEqual(["HUMAN_EDIT_VALID", "CONTINUITY_VALID"]);
    expect(edited.body.reviews.at(-1).decision).toBe("modified");
    db.close();
  });

  it("flags duplicate and contradictory pending changes and blocks their approval", async () => {
    const db = testDb();
    const app = createApp(db);
    const seeded = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    const projectId = seeded.body.project.id as string;
    const checked = await request(app)
      .post(`/api/electrical/projects/${projectId}/redlines`)
      .send({
        name: "Continuity collision checks",
        kind: "structured-fixture",
        media_type: "application/json",
        markups: [
          { text: "MOVE J-14 TO 410,240" },
          { text: "MOVE J-14 TO 510,240" },
          { text: "ADD receptacle R-100 AT 120,90" }
        ]
      })
      .expect(201);
    const collisionDeltas = checked.body.deltas.slice(-3);
    expect(collisionDeltas[0].validation_results.at(-1).code).toBe("CONTINUITY_VALID");
    expect(collisionDeltas[1].validation_results.at(-1).code).toBe("CONFLICTING_CHANGE");
    expect(collisionDeltas[2].validation_results.at(-1).code).toBe("DUPLICATE_CHANGE");
    expect(collisionDeltas[1].confidence).toBe(0.35);
    expect(checked.body.ambiguities.slice(-2).map((item: { code: string }) => item.code)).toEqual(["CONFLICTING_CHANGE", "DUPLICATE_CHANGE"]);
    await request(app)
      .post(`/api/electrical/projects/${projectId}/deltas/${collisionDeltas[1].id}/review`)
      .send({ decision: "approved", reviewer: "reviewer", reason: "Should be blocked" })
      .expect(400);
    db.close();
  });

  it("can seed independent benchmark workspaces repeatedly", async () => {
    const db = testDb();
    const app = createApp(db);
    const first = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    const second = await request(app).post("/api/electrical/benchmark/seed").expect(201);
    expect(first.body.project.id).not.toBe(second.body.project.id);
    expect(first.body.markups).toHaveLength(100);
    expect(second.body.markups).toHaveLength(100);
    db.close();
  });
});
