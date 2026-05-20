import { HeuristicAdapter } from "../server/src/ai";
import type { ProjectOverview } from "../shared/types";

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const adapter = new HeuristicAdapter();

function overview(partial: Partial<ProjectOverview> = {}): ProjectOverview {
  return {
    project: {
      id: "proof",
      name: "Health Proof",
      description: "React Express SQLite app with CLI and MCP access.",
      category: "software",
      status: "active",
      created_at: "",
      updated_at: "",
      goals: [],
      current_state_summary: "React Express SQLite app with CLI, MCP, Tauri, package.json validation, and TypeScript server/client code.",
      health_score: 0,
      tags: []
    },
    events: [],
    decisions: [],
    concepts: [],
    branches: [],
    tasks: [],
    driftWarnings: [],
    pendingDrafts: [],
    folderSnapshots: [],
    checks: [{ id: "check-test", project_id: "proof", command: "npm test", check_type: "test", source: "package.json", confidence: 0.95, last_seen: "" }],
    validationSummary: { id: "validation", project_id: "proof", status: "passing", primary_command: "npm test", detected_commands: [], last_failure_summary: "", source: "health-proof", updated_at: "" },
    signals: [],
    workflowRuns: [],
    sourceMemory: [],
    ...partial
  };
}

async function main() {
  const green = await adapter.generateHealthReport(overview());
  assert(green.continuity_score === 100, "Clean code-grounded memory with passing validation should reach 100.");
  assert(green.active_drift_count === 0, "Active drift count should report stored active drift records.");
  assert(green.drift_score !== green.active_drift_count, "Drift risk score must remain separate from active drift count.");

  const docsOnly = await adapter.generateHealthReport(overview({
    signals: [{ id: "docs", project_id: "proof", signal_type: "docs-warning", label: "Docs mention old copy", description: "Product copy uses drift wording.", severity: 1, source: "README.md", timestamp: "" }]
  }));
  assert(docsOnly.continuity_score === 100, "Docs/copy warnings alone should not block 100.");
  assert(docsOnly.docs_warning_count === 1, "Docs/copy warnings should be counted separately.");

  const unknownValidation = await adapter.generateHealthReport(overview({
    validationSummary: { id: "validation", project_id: "proof", status: "unknown", primary_command: "npm test", detected_commands: [], last_failure_summary: "", source: "health-proof", updated_at: "" }
  }));
  assert(unknownValidation.continuity_score < 100, "Unknown validation should block 100.");
  assert(unknownValidation.health_blockers?.includes("validation is not marked passing"), "Unknown validation should be explained as a blocker.");

  const noGrounding = await adapter.generateHealthReport(overview({
    project: {
      id: "proof",
      name: "Thin Health Proof",
      description: "A product idea.",
      category: "software",
      status: "active",
      created_at: "",
      updated_at: "",
      goals: [],
      current_state_summary: "A product idea.",
      health_score: 0,
      tags: []
    }
  }));
  assert(noGrounding.continuity_score < 100, "Passing validation without code-grounded memory should not reach 100.");
  assert(noGrounding.health_blockers?.includes("summary/source memory is not code-grounded"), "Thin summaries should be explained as blockers.");

  const noisy = await adapter.generateHealthReport(overview({
    checks: [
      { id: "check-test", project_id: "proof", command: "npm test", check_type: "test", source: "package.json", confidence: 0.95, last_seen: "" },
      { id: "check-noisy", project_id: "proof", command: "npm run system_sweep", check_type: "validation", source: "fixtures/azari-continuity-trial/package.json", confidence: 0.9, last_seen: "" }
    ]
  }));
  assert(noisy.continuity_score < 100, "Fixture/docs/generic check noise should block 100 until repaired.");
  assert(noisy.health_blockers?.some((item) => item.includes("noisy fixture/docs")), "Noisy checks should be explained as blockers.");

  console.log(JSON.stringify({
    proof: "health",
    green_score: green.continuity_score,
    docs_warning_score: docsOnly.continuity_score,
    unknown_validation_score: unknownValidation.continuity_score,
    noisy_check_score: noisy.continuity_score,
    active_drift_count: green.active_drift_count,
    drift_risk_score: green.drift_score
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
