import type { ProjectHealthReport, ProjectValidationSummary, WorkflowFinding } from "./types";

export function continuityLabel(score: number) {
  if (score >= 90) return "strong";
  if (score >= 75) return "healthy";
  if (score >= 60) return "needs review";
  if (score >= 40) return "fragile";
  return "at risk";
}

export function continuityExplanation(score: number) {
  const label = continuityLabel(score);
  if (label === "strong") return "Strong: the project has clear memory, recent context, and few obvious blockers.";
  if (label === "healthy") return "Healthy: the project is understandable, with a few items worth reviewing.";
  if (label === "needs review") return "Needs review: the project can be followed, but unresolved work or missing checks may slow people down.";
  if (label === "fragile") return "Fragile: important context may be missing, stale, blocked, or spread across too many places.";
  return "At risk: do not rely on this project memory until the missing context, blockers, or drift are reviewed.";
}

export function driftLabel(score: number) {
  if (score <= 20) return "low drift";
  if (score <= 45) return "some drift";
  if (score <= 70) return "high drift";
  return "serious drift";
}

export function driftExplanation(score: number) {
  const label = driftLabel(score);
  if (label === "low drift") return "Low drift: the project direction looks mostly stable.";
  if (label === "some drift") return "Some drift: there are open paths or small risks to review before major work.";
  if (label === "high drift") return "High drift: the project may be changing faster than its reasoning is being recorded.";
  return "Serious drift: pause and review the project direction before trusting this context.";
}

export function validationExplanation(summary?: Pick<ProjectValidationSummary, "status" | "primary_command" | "last_failure_summary">) {
  if (!summary) return "No validation summary yet. Add or scan project checks so Continuity Layer can recommend what to verify.";
  const command = summary.primary_command ? ` Recommended next command: ${summary.primary_command}.` : "";
  if (summary.status === "passing") return `Passing: the last known validation state was good.${command}`;
  if (summary.status === "failing") return `Failing: something needs attention before this project should be treated as stable.${summary.last_failure_summary ? ` Last issue: ${summary.last_failure_summary}` : ""}${command}`;
  if (summary.status === "stale") return `Stale: validation exists, but it may no longer reflect the current project state.${command}`;
  if (summary.status === "needs-setup") return "Needs setup: Continuity Layer has not found a clear test, build, or validation command yet.";
  return `Unknown: checks were detected, but no one has recorded whether they pass or fail yet.${command}`;
}

export function healthInterpretation(report?: ProjectHealthReport | null, validation?: Pick<ProjectValidationSummary, "status" | "primary_command" | "last_failure_summary">) {
  if (!report) return "No health report has been generated yet. Generate one after adding project context.";
  const stale = report.health_model_version && report.health_model_version !== "health-v3";
  const activeDrift = report.active_drift_count ?? 0;
  const docsWarnings = report.docs_warning_count ?? 0;
  const validationIssues = report.validation_issue_count ?? 0;
  const parts = [
    continuityExplanation(report.continuity_score),
    `${activeDrift} active drift warning${activeDrift === 1 ? "" : "s"} are recorded. Drift score is a risk score, not a spot count.`,
    report.unresolved_branch_count ? `${report.unresolved_branch_count} unresolved branch${report.unresolved_branch_count === 1 ? "" : "es"} need a decision, merge, pause, or archive.` : "No unresolved branches are currently raising pressure.",
    report.blocked_task_count ? `${report.blocked_task_count} blocked task${report.blocked_task_count === 1 ? "" : "s"} should be cleared before adding more execution work.` : "No blocked tasks are currently recorded.",
    report.contradiction_count ? `${report.contradiction_count} explicit conflict or contradiction warning${report.contradiction_count === 1 ? "" : "s"} need review.` : "No accepted conflict or contradiction warnings are currently recorded.",
    docsWarnings ? `${docsWarnings} docs/copy warning${docsWarnings === 1 ? "" : "s"} should be reviewed separately from true drift.` : "No docs/copy warnings are currently separated from drift.",
    validationIssues ? `${validationIssues} validation issue${validationIssues === 1 ? "" : "s"} need attention.` : "No validation issue count is currently raised.",
    validationExplanation(validation)
  ];
  if (stale) parts.unshift("Refresh needed: this score was made with an older model, so treat it as a hint rather than current truth.");
  return parts.join(" ");
}

export function workflowEvidenceMeaning(finding: Pick<WorkflowFinding, "evidence_grade" | "stability_impact" | "severity">) {
  const evidence = finding.evidence_grade === "confirmed"
    ? "confirmed by evidence"
    : finding.evidence_grade === "future-risk"
      ? "a future risk, not necessarily broken today"
      : "suspected and worth checking";
  const impact = finding.stability_impact === "blocks-current-stability"
    ? "This may block current stability."
    : "This is good future hardening, not automatically a release blocker.";
  const severity = finding.severity >= 3 ? "High priority." : finding.severity === 2 ? "Medium priority." : "Low priority.";
  return `${severity} ${evidence}. ${impact}`;
}

export function warningExplanation(code: string, fallback: string) {
  if (code === "generated-folders-skipped") return "Continuity Layer skipped generated/cache folders so scan results stay focused on source and docs.";
  if (code === "unreadable-files-skipped") return "Some files could not be read. They were skipped safely; the scan can still be useful.";
  if (code === "low-confidence-scan") return "The scan found weak evidence. Pick the real project root if this does not look right.";
  if (code === "no-strong-project-root" || code === "no-candidates") return "No strong project root was found. Try selecting a folder with a README, package/config file, or source entrypoint.";
  if (code === "mostly-generated-output") return "Most files looked like logs, builds, or temporary output. Choose the source project folder instead.";
  return fallback;
}
