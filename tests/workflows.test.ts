import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getWorkflowModules, runWorkflowModule } from "../server/src/workflows";
import type { ProjectOverview } from "../shared/types";

function overview(files: ProjectOverview["folderSnapshots"][number]["files"] = []): ProjectOverview {
  return {
    project: { id: "p1", name: "Workflow Demo", description: "", category: "software", status: "active", created_at: "", updated_at: "", goals: [], current_state_summary: "", health_score: 0, tags: [] },
    events: [],
    decisions: [],
    concepts: [],
    branches: [],
    tasks: [],
    driftWarnings: [],
    latestHealthReport: undefined,
    pendingDrafts: [],
    folderSnapshots: files.length ? [{ id: "s1", project_id: "p1", folder_path: "demo", source: "browser-selection", file_count: files.length, tracked_extensions: [".ts"], summary: "", files, timestamp: "" }] : [],
    checks: [],
    signals: [],
    workflowRuns: [],
    sourceMemory: []
  };
}

describe("workflow modules", () => {
  it("registers the three MVP modules with review required by default", () => {
    const modules = getWorkflowModules();

    expect(modules.map((module) => module.id)).toEqual(["pr-reviewer", "doc-writer", "refactor-tracker", "systems-auditor", "continuity-qa"]);
    expect(modules.every((module) => module.review_required)).toBe(true);
  });

  it("returns stable advisory output for PR review", () => {
    const output = runWorkflowModule("pr-reviewer", overview(), { patch: "+ const result = eval(userInput);" });

    expect(output.summary).toContain("PR review");
    expect(output.findings.some((finding) => finding.category === "security")).toBe(true);
    expect(output.findings[0].result_meaning).toBeDefined();
    expect(output.draft_comments.length).toBeGreaterThan(0);
    expect(output.continuity_updates.branch_suggestions.length).toBeGreaterThan(0);
  });

  it("fails gracefully when required context is missing", () => {
    expect(() => runWorkflowModule("pr-reviewer", overview(), {})).toThrow("requires patch");
    expect(() => runWorkflowModule("refactor-tracker", overview(), {})).toThrow("requires at least one folder snapshot");
  });

  it("detects documentation drift and refactor signals without writing files", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-workflow-"));
    const target = path.join(root, "README.md");
    fs.writeFileSync(target, "original");

    const docs = runWorkflowModule("doc-writer", overview(), { changeNotes: "Added GET /api/workflows/modules endpoint." });
    const refactor = runWorkflowModule("refactor-tracker", overview([{ path: "src/app.ts", size: 20_000, kind: "text", excerpt: "// TODO split workflow handling" }]), {});

    expect(docs.findings.some((finding) => finding.category === "docs")).toBe(true);
    expect(refactor.findings.some((finding) => finding.title.includes("Unresolved marker"))).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("original");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("runs Systems Auditor with validation-first evidence, coverage, lanes, and priority order", () => {
    const output = runWorkflowModule("systems-auditor", {
      ...overview(),
      checks: [{ id: "c1", project_id: "p1", command: "npm test", check_type: "test", source: "package.json", confidence: 0.9, last_seen: "" }]
    }, {
      validationReport: "FAIL: memory retrieval regression blocked current stability.",
      context: "TODO review routing branch.",
      lane: "memory-retrieval",
      preset: "universal"
    });

    expect(output.executive_verdict).toContain("current stability blocker");
    expect(output.patch_priority_order?.length).toBeGreaterThan(0);
    expect(output.findings[0].evidence[0]).toContain("FAIL");
    expect(output.findings.some((finding) => finding.lane === "memory-retrieval")).toBe(true);
    expect(output.findings.some((finding) => finding.already_covered_by?.includes("npm test"))).toBe(true);
    expect(output.scope_boundary).toContain("Validation partner only");
    expect(output.findings[0].authority_boundary).toBe("continuity memory retrieval authority");
    expect(output.findings[0].smallest_safe_fix).toContain("failing behavior");
    expect(output.findings[0].evidence[0]).toContain("validation-report:L1");
    expect(output.findings.every((finding) => finding.audit_memory_status)).toBe(true);
    expect(output.findings.every((finding) => finding.result_meaning)).toBe(true);
  });

  it("uses Azari authority preset without over-cleaning intentional legacy aliases", () => {
    const output = runWorkflowModule("systems-auditor", overview(), {
      context: "Legacy alias remains for compatibility. Safety and memory consent are documented.",
      preset: "azari-authority",
      lane: "safety-authority"
    });

    expect(output.findings.some((finding) => finding.title.includes("Legacy or alias surface appears intentional"))).toBe(true);
    expect(output.findings.some((finding) => finding.title.includes("Tool authority boundary"))).toBe(true);
    expect(output.findings.every((finding) => finding.stability_impact !== "blocks-current-stability")).toBe(true);
  });

  it("states Azari is healthy overall while separating future risks from current blockers", () => {
    const output = runWorkflowModule("systems-auditor", {
      ...overview(),
      project: { ...overview().project, name: "Azari" },
      checks: [{ id: "c1", project_id: "p1", command: "pytest", check_type: "test", source: "pyproject.toml", confidence: 0.9, last_seen: "" }]
    }, {
      validationReport: "PASS: pytest completed successfully.",
      context: "TODO: consider a future routing cleanup after release.",
      lane: "general"
    });

    expect(output.executive_verdict).toContain("Azari is healthy overall");
    expect(output.findings.some((finding) => finding.evidence_grade === "future-risk")).toBe(true);
    expect(output.findings.some((finding) => finding.stability_impact === "blocks-current-stability")).toBe(false);
    expect(output.engineer_appendix).toContain("Already covered by: pytest");
    expect(output.engineer_appendix).toContain("context:L1");
  });

  it("uses prior Systems Auditor runs as audit memory", () => {
    const first = runWorkflowModule("systems-auditor", overview(), { context: "TODO review routing branch.", lane: "general" });
    const second = runWorkflowModule("systems-auditor", { ...overview(), workflowRuns: [{
      id: "w1",
      project_id: "p1",
      module_id: "systems-auditor",
      status: "accepted",
      input_summary: "",
      output: first,
      review_required: true,
      created_at: "",
      updated_at: ""
    }] }, { context: "TODO review routing branch.", lane: "general" });

    expect(second.findings.some((finding) => finding.audit_memory_status === "previously-flagged-open")).toBe(true);
  });

  it("does not escalate plain UI continuity labels as blocker drift", () => {
    const output = runWorkflowModule("systems-auditor", overview(), {
      validationReport: "PASS: npm test and npm run build completed.",
      context: [
        '<Metric label="Drift Spots" value={activeDriftCount} />',
        '<Metric label="Blocked" value={report.blocked_task_count} />',
        '<Metric label="Contradictions" value={report.contradiction_count} />',
        "The health report explains active memory, checks, snapshots, tasks, branches, and drift."
      ].join("\n")
    });

    expect(output.findings.some((finding) => finding.stability_impact === "blocks-current-stability")).toBe(false);
  });

  it("runs Continuity QA against memory quality signals", () => {
    const output = runWorkflowModule("continuity-qa", {
      ...overview(),
      events: [{ id: "e1", project_id: "p1", event_type: "update", summary: `Folder snapshot from demo\n${"x".repeat(2500)}`, source: "folder:local-path", timestamp: "", related_decision_ids: [], related_task_ids: [] }],
      pendingDrafts: [{ id: "d1", run_id: "r1", project_id: "p1", event_id: "e1", payload: { projectSummary: "Folder snapshot from demo", decisions: [], concepts: [], branches: [], tasks: [], driftWarnings: [] }, created_at: "" }],
      checks: [{ id: "c1", project_id: "p1", command: "npm run test", check_type: "test", source: "fixtures/demo/package.json", confidence: 0.9, last_seen: "" }],
      folderSnapshots: [{ id: "s1", project_id: "p1", folder_path: "C:/repo", source: "local-path", file_count: 1, tracked_extensions: [".md"], summary: "", files: [], timestamp: "" }]
    }, {});

    expect(output.summary).toContain("Continuity QA");
    expect(output.findings.some((finding) => finding.title.includes("oversized scan events"))).toBe(true);
    expect(output.findings.some((finding) => finding.title.includes("fixture checks"))).toBe(true);
  });
});
