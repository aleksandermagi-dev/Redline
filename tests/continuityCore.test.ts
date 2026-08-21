import { describe, expect, it } from "vitest";
import { confidenceBand, transitionDelta, type CoreDelta } from "../shared/continuityCore";
import { softwareOverviewToCore } from "../server/src/softwareContinuityAdapter";
import type { ProjectOverview } from "../shared/types";

const delta: CoreDelta = {
  id: "delta-1",
  workspace_id: "workspace-1",
  artifact_id: "artifact-1",
  operation: { kind: "example" },
  status: "proposed",
  provenance: {
    source_artifact_id: "source-1",
    provider: "fixture",
    confidence: 0.9,
    created_at: "2026-08-21T00:00:00.000Z",
    created_by: "test"
  },
  affected_entity_ids: [],
  validations: []
};

describe("domain-neutral continuity core", () => {
  it("enforces review-first delta transitions", () => {
    expect(() => transitionDelta(delta, "applied")).toThrow(/Invalid delta transition/);
    const approved = transitionDelta(delta, "approved");
    expect(transitionDelta(approved, "applied").status).toBe("applied");
    expect(() => transitionDelta({ ...delta, validations: [{ id: "v", phase: "candidate", status: "failed", code: "bad", message: "bad", created_at: "now" }] }, "approved")).toThrow(/failed candidate validation/);
  });

  it("uses conservative confidence bands", () => {
    expect(confidenceBand(0.9)).toBe("high");
    expect(confidenceBand(0.7)).toBe("medium");
    expect(confidenceBand(0.3)).toBe("low");
  });

  it("projects existing software state without changing its vocabulary", () => {
    const overview = {
      project: { id: "p", name: "Software project", description: "", category: "software", status: "active", created_at: "now", updated_at: "now", goals: [], current_state_summary: "", health_score: 0, tags: [] },
      events: [], decisions: [], concepts: [], branches: [], tasks: [], driftWarnings: [], pendingDrafts: [], folderSnapshots: [], checks: [], signals: [], workflowRuns: [], sourceMemory: []
    } as ProjectOverview;
    const core = softwareOverviewToCore(overview);
    expect(core.domain).toBe("software");
    expect(core.name).toBe("Software project");
  });
});
