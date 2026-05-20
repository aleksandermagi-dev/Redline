import type { ProjectMemory, ProjectOverview } from "../../shared/types";
import { healthInterpretation, validationExplanation } from "../../shared/readability";

export function toMarkdown(overview: ProjectOverview, memory?: ProjectMemory) {
  const { project } = overview;
  return [
    `# ${project.name}`,
    "",
    `Status: ${project.status}`,
    `Category: ${project.category}`,
    `Health Score: ${project.health_score}`,
    "",
    "## How To Read This Report",
    [
      "- Continuity score means how easy this project should be to understand and resume from accepted memory.",
      "- Drift spots are a count of active drift records. Drift score is only a risk score, not a count.",
      "- Docs/copy warnings are tracked separately from true drift.",
      "- Validation commands are recommended only. Continuity Layer does not run them automatically.",
      "- Workflow findings marked as future hardening are useful improvements, not automatic blockers.",
      overview.latestHealthReport ? `- Current health meaning: ${healthInterpretation(overview.latestHealthReport, overview.validationSummary)}` : "- No health report has been generated yet."
    ].join("\n"),
    "",
    "## Current State",
    project.current_state_summary || "_No current state summary accepted yet._",
    "",
    "## Goals",
    list(project.goals),
    "",
    "## Decisions / Why",
    overview.decisions.map((item) => `- ${item.decision} - ${item.rationale}`).join("\n") || "_No accepted decisions yet._",
    "",
    "## Branches",
    overview.branches.map((item) => `- [${item.status}] ${item.branch_name}: ${item.current_summary}`).join("\n") || "_No accepted branches yet._",
    "",
    "## Tasks",
    overview.tasks.map((item) => `- [${item.status}] ${item.task}`).join("\n") || "_No accepted tasks yet._",
    "",
    "## Drift / Contradictions",
    overview.driftWarnings.map((item) => `- Severity ${item.severity}: ${item.description}`).join("\n") || "_No accepted drift warnings yet._",
    "",
    "## Docs / Copy Warnings",
    overview.signals.filter((item) => item.signal_type === "docs-warning").map((item) => `- Severity ${item.severity}: ${item.label} (${item.source}) - ${item.description}`).join("\n") || "_No docs/copy warnings yet._",
    "",
    "## Folder Snapshots",
    overview.folderSnapshots.map((item) => `- ${item.timestamp}: ${item.folder_path} (${item.file_count} files, ${item.source})`).join("\n") || "_No folder snapshots yet._",
    "",
    "## Validation",
    overview.validationSummary
      ? [
        `Status: ${overview.validationSummary.status}`,
        `Meaning: ${validationExplanation(overview.validationSummary)}`,
        `Recommended command: ${overview.validationSummary.primary_command || "_None detected._"}`,
        overview.validationSummary.last_failure_summary ? `Last issue: ${overview.validationSummary.last_failure_summary}` : "",
        "",
        overview.validationSummary.detected_commands.map((item) => `- [${item.check_type}] ${item.command} (${item.source})`).join("\n") || "_No detected checks yet._"
      ].filter(Boolean).join("\n")
      : "_No validation summary yet._",
    "",
    "## Project Signals",
    overview.signals.map((item) => `- [${item.signal_type}] ${item.label}: ${item.description}`).join("\n") || "_No project signals yet._",
    "",
    "## Source Memory",
    overview.sourceMemory.map((item) => `- [${item.source_kind}] ${item.title}: ${item.summary}`).join("\n") || "_No accepted source memory yet._",
    "",
    "## Workflow Runs",
    overview.workflowRuns.map((item) => `- [${item.status}] ${item.module_id}: ${item.output.summary}`).join("\n") || "_No workflow runs yet._",
    "",
    "## Latest Health Report",
    overview.latestHealthReport
      ? `${overview.latestHealthReport.summary}\n\nMeaning: ${healthInterpretation(overview.latestHealthReport, overview.validationSummary)}\n\nWhat prevents 100:\n${list(overview.latestHealthReport.health_blockers ?? [])}\n\nModel: ${overview.latestHealthReport.health_model_version || "legacy"}\n\n${list(overview.latestHealthReport.recommendations)}`
      : "_No health report generated yet._",
    "",
    "## Timeline",
    overview.events.map((event) => `- ${event.timestamp}: ${event.summary}`).join("\n") || "_No events yet._",
    "",
    "## Archived Memory",
    memory?.archived.length
      ? memory.archived.map((item) => `- [${item.type}] ${item.title} - ${item.archived_reason || "Archived"} (${item.archived_at})`).join("\n")
      : "_No archived memory._"
  ].join("\n");
}

function list(items: string[]) {
  return items.length ? items.map((item) => `- ${item}`).join("\n") : "_None recorded._";
}
