import { describe, expect, it } from "vitest";
import { HeuristicAdapter } from "../server/src/ai";
import type { ProjectOverview } from "../shared/types";

describe("heuristic adapter", () => {
  it("extracts draft records from a project update without mutating durable state", async () => {
    const adapter = new HeuristicAdapter();
    const draft = await adapter.extractProjectUpdate({
      projectName: "Azari Tendril Reach",
      currentSummary: "",
      goals: [],
      note: [
        "Goal: keep the project coherent over time.",
        "Decision: use a local-first SQLite persistence layer because project state should remain durable.",
        "Task: build the first intake workflow.",
        "Branch: maybe integrate with GitHub later.",
        "No longer treat this as a normal chatbot."
      ].join("\n")
    });

    expect(draft.goals).toContain("keep the project coherent over time.");
    expect(draft.decisions[0].decision).toContain("use a local-first SQLite persistence layer");
    expect(draft.tasks[0].task).toContain("build the first intake workflow");
    expect(draft.branches[0].branch_name).toContain("maybe integrate");
    expect(draft.driftWarnings.some((warning) => warning.drift_type === "direction-change")).toBe(true);
  });

  it("generates health scores from accepted overview state", async () => {
    const adapter = new HeuristicAdapter();
    const report = await adapter.generateHealthReport({
      project: { id: "p1", name: "Demo", description: "", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "", health_score: 0, tags: [] },
      events: [],
      decisions: [{ id: "d1", project_id: "p1", decision: "Use review flow", rationale: "", constraints: [], tradeoffs: [], alternatives_considered: [], failed_paths: [], served_goal: "", reversal_conditions: ["If users need speed"], confidence: 0.5, source: "", timestamp: "" }],
      concepts: [],
      branches: [{ id: "b1", project_id: "p1", branch_name: "GitHub", description: "", status: "unresolved", reason_created: "", current_summary: "", linked_decisions: [], timestamp: "" }],
      tasks: [{ id: "t1", project_id: "p1", task: "Wire export", status: "blocked", priority: 2, rationale: "", linked_decision: "", blocker_reason: "waiting", created_at: "", updated_at: "" }],
      driftWarnings: [{ id: "w1", project_id: "p1", drift_type: "contradiction", description: "Goals conflict", severity: 3, evidence: [], suggested_review: "", timestamp: "" }],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [],
      signals: [],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview);

    expect(report.unresolved_branch_count).toBe(1);
    expect(report.blocked_task_count).toBe(1);
    expect(report.stale_assumption_count).toBe(1);
    expect(report.active_drift_count).toBe(1);
    expect(report.contradiction_count).toBe(1);
    expect(report.validation_issue_count).toBe(1);
    expect(report.recommendations.length).toBeGreaterThan(0);
  });

  it("varies health scores based on project-specific evidence", async () => {
    const adapter = new HeuristicAdapter();
    const base = {
      project: { id: "p1", name: "Demo", description: "", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "", health_score: 0, tags: [] },
      events: [],
      decisions: [],
      concepts: [],
      branches: [],
      tasks: [],
      driftWarnings: [],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [],
      signals: [],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview;

    const thin = await adapter.generateHealthReport(base);
    const tracked = await adapter.generateHealthReport({
      ...base,
      events: [{ id: "e1", project_id: "p1", event_type: "scan", summary: "Tracked project", source: "scan", timestamp: "", related_decision_ids: [], related_task_ids: [] }],
      decisions: [{ id: "d1", project_id: "p1", decision: "Use validation", rationale: "", constraints: [], tradeoffs: [], alternatives_considered: [], failed_paths: [], served_goal: "", reversal_conditions: [], confidence: 0.8, source: "", timestamp: "" }],
      folderSnapshots: [{ id: "s1", project_id: "p1", folder_path: "demo", source: "local-path", file_count: 1, tracked_extensions: [".md"], summary: "README", files: [], timestamp: "" }],
      checks: [{ id: "c1", project_id: "p1", command: "npm test", check_type: "test", source: "package.json", confidence: 0.9, last_seen: "" }]
    });

    expect(tracked.continuity_score).toBeGreaterThan(thin.continuity_score);
    expect(tracked.continuity_score).not.toBe(82);
  });

  it("does not treat README product framing as tasks, branches, or first-import drift", async () => {
    const adapter = new HeuristicAdapter();
    const draft = await adapter.extractProjectUpdate({
      projectName: "Continuity Layer",
      currentSummary: "",
      goals: [],
      note: [
        "# Continuity Layer",
        "Continuity Layer tracks not just what changed, but why it changed.",
        "A local-first project continuity and coherence layer for long-running, evolving work.",
        "Stop re-explaining your project to AI."
      ].join("\n")
    });

    expect(draft.tasks).toHaveLength(0);
    expect(draft.branches).toHaveLength(0);
    expect(draft.driftWarnings.some((warning) => warning.drift_type === "direction-change")).toBe(false);
  });

  it("keeps generic drift separate from contradictions in health reports", async () => {
    const adapter = new HeuristicAdapter();
    const report = await adapter.generateHealthReport({
      project: { id: "p1", name: "Demo", description: "", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "", health_score: 0, tags: [] },
      events: [],
      decisions: [],
      concepts: [],
      branches: [],
      tasks: [],
      driftWarnings: [{ id: "w1", project_id: "p1", drift_type: "direction-change", description: "Update language suggests the project direction changed.", severity: 2, evidence: ["pivot"], suggested_review: "", timestamp: "" }],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [{ id: "c1", project_id: "p1", command: "npm test", check_type: "test", source: "package.json", confidence: 0.9, last_seen: "" }],
      signals: [],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview);

    expect(report.contradiction_count).toBe(0);
    expect(report.active_drift_count).toBe(1);
    expect(report.drift_score).toBeGreaterThan(0);
  });

  it("separates docs warnings from active drift counts in health reports", async () => {
    const adapter = new HeuristicAdapter();
    const report = await adapter.generateHealthReport({
      project: { id: "p1", name: "Docs Demo", description: "React Express SQLite app with CLI and MCP.", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "React Express SQLite app with CLI and MCP.", health_score: 0, tags: [] },
      events: [],
      decisions: [],
      concepts: [],
      branches: [],
      tasks: [],
      driftWarnings: [],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [{ id: "c1", project_id: "p1", command: "npm test", check_type: "test", source: "package.json", confidence: 0.9, last_seen: "" }],
      validationSummary: { id: "v1", project_id: "p1", status: "passing", primary_command: "npm test", detected_commands: [], last_failure_summary: "", source: "detected-checks", updated_at: "" },
      signals: [{ id: "s1", project_id: "p1", signal_type: "docs-warning", label: "Product copy uses drift language", description: "Docs mention drift.", severity: 1, source: "README.md", timestamp: "" }],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview);

    expect(report.active_drift_count).toBe(0);
    expect(report.docs_warning_count).toBe(1);
    expect(report.summary).toContain("0 active drift");
    expect(report.summary).toContain("1 docs/copy");
    expect(report.continuity_score).toBe(100);
    expect(report.health_blockers).toEqual([]);
  });

  it("does not award 100 to minimal clean memory without passing validation and code grounding", async () => {
    const adapter = new HeuristicAdapter();
    const report = await adapter.generateHealthReport({
      project: { id: "p1", name: "Thin Demo", description: "A product idea.", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "A product idea.", health_score: 0, tags: [] },
      events: [],
      decisions: [],
      concepts: [],
      branches: [],
      tasks: [],
      driftWarnings: [],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [],
      signals: [],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview);

    expect(report.continuity_score).toBeLessThan(100);
    expect(report.health_blockers).toContain("validation is not marked passing");
    expect(report.health_blockers).toContain("summary/source memory is not code-grounded");
  });

  it("keeps noisy fixture checks from earning a perfect score", async () => {
    const adapter = new HeuristicAdapter();
    const report = await adapter.generateHealthReport({
      project: { id: "p1", name: "Noisy Demo", description: "React Express SQLite app with CLI and MCP.", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "React Express SQLite app with CLI and MCP.", health_score: 0, tags: [] },
      events: [],
      decisions: [],
      concepts: [],
      branches: [],
      tasks: [],
      driftWarnings: [],
      pendingDrafts: [],
      folderSnapshots: [],
      checks: [
        { id: "c1", project_id: "p1", command: "npm test", check_type: "test", source: "package.json", confidence: 0.9, last_seen: "" },
        { id: "c2", project_id: "p1", command: "npm run system_sweep", check_type: "validation", source: "fixtures/demo/package.json", confidence: 0.9, last_seen: "" }
      ],
      validationSummary: { id: "v1", project_id: "p1", status: "passing", primary_command: "npm test", detected_commands: [], last_failure_summary: "", source: "manual", updated_at: "" },
      signals: [],
      workflowRuns: [],
      sourceMemory: []
    } satisfies ProjectOverview);

    expect(report.continuity_score).toBeLessThan(100);
    expect(report.health_blockers?.some((item) => item.includes("noisy fixture/docs"))).toBe(true);
  });
});
