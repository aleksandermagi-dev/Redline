import type {
  FolderSnapshotFile,
  ProjectOverview,
  WorkflowAuditLane,
  WorkflowAuditMemoryStatus,
  WorkflowAuditPreset,
  WorkflowFinding,
  WorkflowModuleDefinition,
  WorkflowOutput
} from "../../shared/types";
import { workflowEvidenceMeaning } from "../../shared/readability";

const auditLanes: WorkflowAuditLane[] = ["general", "ui-continuity", "identity-drift", "dataset-readiness", "packaging-runtime", "memory-retrieval", "safety-authority"];

export const workflowModules: WorkflowModuleDefinition[] = [
  {
    id: "pr-reviewer",
    name: "PR Reviewer",
    purpose: "Review a provided diff or patch for bugs, missing tests, security concerns, regressions, and maintainability issues.",
    trigger_type: "patch",
    required_context: ["patch"],
    output_type: "review-report",
    risk_level: "medium",
    review_required: true
  },
  {
    id: "doc-writer",
    name: "Doc Writer",
    purpose: "Detect whether changes need README, docs, or docstring updates and draft documentation changes for review.",
    trigger_type: "change-notes",
    required_context: ["patch or changeNotes"],
    output_type: "documentation-draft",
    risk_level: "low",
    review_required: true
  },
  {
    id: "refactor-tracker",
    name: "Refactor Tracker",
    purpose: "Inspect tracked project snapshots for TODO/FIXME markers, large files, duplicate-looking patterns, and maintainability risks.",
    trigger_type: "project-snapshot",
    required_context: ["folder snapshot"],
    output_type: "refactor-report",
    risk_level: "medium",
    review_required: true
  },
  {
    id: "systems-auditor",
    name: "Systems Auditor",
    purpose: "Run a validation-grounded continuity/stability audit with evidence grades, lane specialization, and prior-audit memory.",
    trigger_type: "manual",
    required_context: ["validation report, project checks, health report, folder snapshot, patch, or context"],
    output_type: "review-report",
    risk_level: "high",
    review_required: true
  },
  {
    id: "continuity-qa",
    name: "Continuity QA",
    purpose: "Inspect Continuity Layer memory itself for floods, stale summaries, noisy drafts, duplicate source memory, stale health, and save/review issues.",
    trigger_type: "manual",
    required_context: ["project memory, snapshots, health, checks, and workflow history"],
    output_type: "review-report",
    risk_level: "medium",
    review_required: true
  }
];

export interface WorkflowRunInput {
  patch?: string;
  changeNotes?: string;
  context?: string;
  validationReport?: string;
  lane?: WorkflowAuditLane;
  preset?: WorkflowAuditPreset;
}

export function getWorkflowModules() {
  return workflowModules.map((module) => ({ ...module, review_required: module.review_required ?? true }));
}

export function getWorkflowModule(moduleId: string) {
  return getWorkflowModules().find((module) => module.id === moduleId);
}

export function runWorkflowModule(moduleId: string, overview: ProjectOverview, input: WorkflowRunInput): WorkflowOutput {
  if (moduleId === "pr-reviewer") return runPrReviewer(input);
  if (moduleId === "doc-writer") return runDocWriter(input);
  if (moduleId === "refactor-tracker") return runRefactorTracker(overview);
  if (moduleId === "systems-auditor") return runSystemsAuditor(overview, input);
  if (moduleId === "continuity-qa") return runContinuityQa(overview);
  throw new Error(`Unknown workflow module: ${moduleId}`);
}

export function workflowInputSummary(moduleId: string, input: WorkflowRunInput) {
  const text = [input.validationReport, input.patch, input.changeNotes, input.context].filter(Boolean).join("\n").trim();
  if (text) return `${moduleId} reviewed ${text.length} characters of supplied context.`;
  return `${moduleId} reviewed tracked project context.`;
}

function runPrReviewer(input: WorkflowRunInput): WorkflowOutput {
  const patch = (input.patch ?? input.context ?? "").trim();
  requireContext(patch, "PR Reviewer requires patch or diff text.");
  const findings: WorkflowFinding[] = [];
  const lower = patch.toLowerCase();

  if (/\beval\s*\(|innerhtml|child_process|exec\s*\(/i.test(patch)) {
    findings.push(finding(
      "Potential unsafe execution or injection surface",
      "security",
      3,
      "The patch appears to introduce dynamic execution, shell execution, or raw HTML assignment.",
      evidenceLines(patch, /(eval\s*\(|innerHTML|child_process|exec\s*\()/i),
      "Review the trust boundary, sanitize inputs, and prefer safer APIs before accepting the change."
    ));
  }
  if (/^\+/.test(patch) && !/(test|spec|vitest|jest|pytest|assert|expect\()/i.test(patch)) {
    findings.push(finding(
      "Code change has no visible test coverage",
      "missing-tests",
      2,
      "The provided patch adds behavior but does not include obvious test files or assertions.",
      ["Patch contains added lines but no test/spec/assertion indicators."],
      "Add or update focused tests for the behavior changed by this patch."
    ));
  }
  if (/TODO|FIXME/i.test(patch)) {
    findings.push(finding(
      "Patch introduces unresolved maintenance markers",
      "maintainability",
      2,
      "TODO/FIXME markers can become unresolved branches if they are not tracked explicitly.",
      evidenceLines(patch, /(TODO|FIXME)/i),
      "Convert the marker into a tracked follow-up or resolve it before merge."
    ));
  }
  if (/catch\s*\([^)]*\)\s*\{\s*\}/i.test(patch) || /console\.log/i.test(patch)) {
    findings.push(finding(
      "Debug or swallowed-error pattern detected",
      "style",
      1,
      "The patch may swallow errors or leave debugging output in a production path.",
      evidenceLines(patch, /(catch\s*\([^)]*\)\s*\{\s*\}|console\.log)/i),
      "Replace with explicit error handling or project-standard logging."
    ));
  }
  if (!findings.length) {
    findings.push(finding(
      "No obvious blocker found in supplied patch",
      "maintainability",
      1,
      "The heuristic reviewer did not detect high-risk patterns in the supplied context.",
      ["Heuristic pass completed against the provided patch text."],
      "Still run the detected project checks and review domain-specific behavior."
    ));
  }

  return output("PR review completed as suggested fix guidance pending review.", findings, "Workflow PR review recorded for human review.");
}

function runDocWriter(input: WorkflowRunInput): WorkflowOutput {
  const context = [input.patch, input.changeNotes, input.context].filter(Boolean).join("\n").trim();
  requireContext(context, "Doc Writer requires patch text, change notes, or supplied context.");
  const docsChanged = /(README|docs\/|\.md|docstring|documentation)/i.test(context);
  const likelyPublicChange = /(api\/|route|endpoint|export function|interface |type |config|env|command|script)/i.test(context);
  const findings: WorkflowFinding[] = [];

  if (likelyPublicChange && !docsChanged) {
    findings.push(finding(
      "Public behavior changed without visible documentation update",
      "docs",
      2,
      "The change context suggests API, configuration, command, or exported type changes, but no docs update was provided.",
      evidenceLines(context, /(api\/|route|endpoint|export function|interface |type |config|env|command|script)/i),
      "Draft README/API documentation before approving this as implementation guidance."
    ));
  } else {
    findings.push(finding(
      "Documentation impact reviewed",
      "docs",
      1,
      docsChanged ? "The supplied context already references docs changes." : "No strong documentation drift signal was detected.",
      ["Doc Writer reviewed the supplied change context."],
      docsChanged ? "Review the proposed docs for accuracy." : "No docs action is required unless the user-facing behavior changed."
    ));
  }

  const proposed = [
    "Proposed documentation draft:",
    "- Explain what changed and why it matters to project continuity.",
    "- Add any new command, endpoint, configuration, or workflow input.",
    "- Note review/approval requirements if the change affects durable project memory."
  ].join("\n");

  return {
    ...output("Documentation impact reviewed as suggested docs guidance pending review.", findings, "Workflow documentation review recorded for human review."),
    proposed_patches: [proposed]
  };
}

function runRefactorTracker(overview: ProjectOverview): WorkflowOutput {
  const files = overview.folderSnapshots.flatMap((snapshot) => snapshot.files);
  requireContext(files.length ? "snapshot" : "", "Refactor Tracker requires at least one folder snapshot.");
  const findings: WorkflowFinding[] = [];
  const todoFiles = files.filter((file) => /TODO|FIXME/i.test(file.excerpt ?? ""));
  const largeFiles = files.filter((file) => file.kind === "text" && file.size > 15_000);
  const duplicateSignals = duplicateLookingLines(files);

  todoFiles.slice(0, 5).forEach((file) => {
    findings.push(finding(
      `Unresolved marker in ${file.path}`,
      "refactor",
      2,
      "TODO/FIXME markers should become tracked branches or explicit tasks so they do not vanish from project continuity.",
      evidenceLines(file.excerpt ?? "", /(TODO|FIXME)/i).map((line) => `${file.path}: ${line}`),
      "Review whether this should become an accepted branch or task."
    ));
  });
  largeFiles.slice(0, 5).forEach((file) => {
    findings.push(finding(
      `Large file may need ownership review: ${file.path}`,
      "maintainability",
      2,
      "Large files can hide multiple responsibilities and make future continuity harder to preserve.",
      [`${file.path} is ${file.size} bytes.`],
      "Check whether this file should be split or documented with clearer responsibility boundaries."
    ));
  });
  duplicateSignals.slice(0, 5).forEach((line) => {
    findings.push(finding(
      "Duplicate-looking logic signal",
      "refactor",
      1,
      "A repeated line pattern appears across tracked excerpts.",
      [line],
      "Review whether the repeated pattern represents intentional symmetry or extractable shared logic."
    ));
  });
  if (!findings.length) {
    findings.push(finding(
      "No immediate refactor hotspot found",
      "maintainability",
      1,
      "The tracked snapshots did not show TODO/FIXME markers, large text files, or simple duplicate-looking patterns.",
      ["Refactor Tracker reviewed tracked folder snapshot excerpts."],
      "Keep running this workflow after larger scans or major architecture changes."
    ));
  }

  return output("Refactor tracking completed as suggested maintenance guidance pending review.", findings, "Workflow refactor tracking recorded for human review.");
}

function runSystemsAuditor(overview: ProjectOverview, input: WorkflowRunInput): WorkflowOutput {
  const lane = auditLanes.includes(input.lane as WorkflowAuditLane) ? input.lane as WorkflowAuditLane : "general";
  const preset: WorkflowAuditPreset = input.preset === "azari-authority" ? "azari-authority" : "universal";
  const validationReport = (input.validationReport ?? "").trim();
  const suppliedContext = [input.patch, input.changeNotes, input.context].filter(Boolean).join("\n").trim();
  const files = overview.folderSnapshots.flatMap((snapshot) => snapshot.files);
  const snapshotContext = files.map((file) => `${file.path}\n${file.excerpt ?? ""}`).join("\n");
  const healthSummary = overview.latestHealthReport?.summary ?? "";
  const grounding = [validationReport, suppliedContext, healthSummary, snapshotContext].join("\n").trim();

  if (!grounding && !overview.checks.length && !overview.signals.length) {
    throw new Error("Systems Auditor requires a validation report, supplied context, project checks, health report, or tracked folder snapshot.");
  }

  const findings: WorkflowFinding[] = [];
  const suggestedVerification = bestVerificationCommand(overview, grounding);
  const coveredBy = coverageSources(overview, grounding);
  const validationEvidence = validationReport ? evidenceFromText("validation-report", validationReport, /fail|error|blocked|unstable|drift|missing|warning|risk|regression|authority|consent|routing|dataset|export|memory|retrieval|package|runtime|ui/i) : [];
  const validationFirstEvidence = validationEvidence.length ? validationEvidence : ["No validation report was supplied; audit used project checks, health, snapshots, and provided context."];
  const validationLooksPassing = /(^|\b)(pass|passed|passing|green|ok|succeeded|success)/i.test(validationReport) && !/(fail|error|blocked|regression|crash|unstable)/i.test(validationReport);

  if (/fail|error|blocked|regression|crash|unstable/i.test(validationReport)) {
    findings.push(auditFinding({
      title: "Validation report indicates current stability blocker",
      category: "bug",
      severity: 3,
      description: "The validation report contains failing, blocked, unstable, crash, or regression language that should be treated as current stability evidence.",
      evidence: validationFirstEvidence,
      recommendation: "Fix the failing path first, then rerun the exact validation report before broader hardening.",
      authority_boundary: authorityBoundaryForLane(lane),
      smallest_safe_fix: "Patch only the failing behavior named in the validation report; defer unrelated hardening.",
      evidence_grade: "confirmed",
      stability_impact: "blocks-current-stability",
      suggested_verification: suggestedVerification,
      already_covered_by: coveredBy,
      lane
    }));
  }

  if (!validationReport) {
    findings.push(auditFinding({
      title: "No fresh validation report supplied",
      category: "missing-tests",
      severity: coveredBy.length ? 1 : 2,
      description: "The audit could not inspect a current validation report before code/context evidence.",
      evidence: validationFirstEvidence,
      recommendation: "Run the most relevant detected checks and paste the report into the next Systems Auditor pass.",
      authority_boundary: "validation-report authority",
      smallest_safe_fix: "Run the smallest detected test/build/validation command that covers this change.",
      evidence_grade: "suspected",
      stability_impact: "future-hardening",
      suggested_verification: suggestedVerification,
      already_covered_by: coveredBy,
      lane
    }));
  }

  const continuityEvidence = [
    ...evidenceFromText("validation-report", validationReport, /(TODO|FIXME|blocked|unresolved|contradiction|drift)/i),
    ...evidenceFromText("context", suppliedContext, /(TODO|FIXME|blocked|unresolved|contradiction|drift)/i),
    ...evidenceFromText("health-report", healthSummary, /(TODO|FIXME|blocked|unresolved|contradiction|drift)/i),
    ...evidenceFromFiles(files, /(TODO|FIXME|blocked|unresolved|contradiction|drift)/i)
  ]
    .filter((line) => !isUiOnlyContinuityLabel(line));
  const hasHardBlockerEvidence = continuityEvidence.some((line) => /blocked task|status:\s*blocked|blocker|validation.*(fail|error)|fail|error|regression|crash|contradiction|drift warning|explicit drift/i.test(line));
  const hasUnvalidatedTodoEvidence = !validationLooksPassing && continuityEvidence.some((line) => /TODO|FIXME/i.test(line));
  const hasBlockerEvidence = hasHardBlockerEvidence || hasUnvalidatedTodoEvidence;
  const hasContinuityEvidence = continuityEvidence.length > 0;

  if (hasContinuityEvidence) {
    const coveredFutureRisk = validationLooksPassing && coveredBy.length > 0 && !hasBlockerEvidence;
    findings.push(auditFinding({
      title: "Open continuity or drift signal needs review",
      category: "drift",
      severity: hasBlockerEvidence ? 3 : coveredFutureRisk ? 1 : 2,
      description: "The audit found unresolved, blocked, contradiction, drift, TODO, or FIXME language in the grounded context.",
      evidence: continuityEvidence,
      recommendation: "Classify this as either a current blocker or an intentional tracked branch before implementation continues.",
      authority_boundary: "continuity-memory authority",
      smallest_safe_fix: "Record or dismiss the specific branch/drift item; do not broaden into unrelated project cleanup.",
      evidence_grade: validationLooksPassing && !hasBlockerEvidence ? "future-risk" : validationReport ? "confirmed" : "suspected",
      stability_impact: hasBlockerEvidence ? "blocks-current-stability" : "future-hardening",
      suggested_verification: suggestedVerification,
      already_covered_by: coveredBy,
      lane
    }));
  }

  if (preset === "azari-authority") {
    findings.push(...authorityChecklistFindings(grounding, validationReport, suggestedVerification, coveredBy, lane));
  }

  if (/legacy|alias|old authority|compat/i.test(grounding) && !/(conflict|unsafe|bypass|without approval|without consent|failed|error)/i.test(grounding)) {
    findings.push(auditFinding({
      title: "Legacy or alias surface appears intentional unless tied to a concrete conflict",
      category: "maintainability",
      severity: 1,
      description: "The do-not-over-clean rule applies: older names, aliases, and compatibility notes should not be treated as rot without concrete evidence.",
      evidence: evidenceLines(grounding, /(legacy|alias|old authority|compat)/i),
      recommendation: "Preserve intentional compatibility surfaces unless validation or authority checks show a real conflict.",
      authority_boundary: "compatibility/legacy authority",
      smallest_safe_fix: "Leave the alias in place unless a failing validation report ties it to current breakage.",
      evidence_grade: "future-risk",
      stability_impact: "future-hardening",
      suggested_verification: suggestedVerification,
      already_covered_by: coveredBy,
      lane
    }));
  }

  if (!findings.length) {
    findings.push(auditFinding({
      title: "No current stability blocker found",
      category: "maintainability",
      severity: 1,
      description: "The Systems Auditor did not find a confirmed blocker in the supplied validation/context and project signals.",
      evidence: validationFirstEvidence,
      recommendation: "Keep this as a clean audit checkpoint and rerun after the next meaningful change.",
      authority_boundary: "validation and continuity audit boundary",
      smallest_safe_fix: "No patch is needed; preserve this as a validation checkpoint.",
      evidence_grade: validationReport ? "confirmed" : "future-risk",
      stability_impact: "future-hardening",
      suggested_verification: suggestedVerification,
      already_covered_by: coveredBy,
      lane
    }));
  }

  applyAuditMemory(findings, overview);
  const priority = findings
    .filter((item) => item.stability_impact === "blocks-current-stability" || item.severity >= 2)
    .sort((a, b) => b.severity - a.severity)
    .map((item, index) => `${index + 1}. ${item.title} — ${item.suggested_verification ?? "rerun relevant validation"}`);
  const blockerCount = findings.filter((item) => item.stability_impact === "blocks-current-stability").length;
  const healthyPhrase = projectHealthyPhrase(overview);
  const verdict = blockerCount
    ? `${blockerCount} current stability blocker${blockerCount === 1 ? "" : "s"} found. Fix blocker-grade findings before release/handoff.`
    : `${healthyPhrase} No confirmed current stability blocker found. Treat remaining findings as review queue or future hardening.`;
  const appendix = findings.map((item) => [
    `${item.title}`,
    `Lane: ${item.lane ?? lane}; evidence: ${item.evidence_grade ?? "suspected"}; impact: ${item.stability_impact ?? "future-hardening"}; memory: ${item.audit_memory_status ?? "new"}.`,
    `Authority boundary: ${item.authority_boundary ?? authorityBoundaryForLane(item.lane ?? lane)}.`,
    `Smallest safe fix: ${item.smallest_safe_fix ?? item.recommendation}`,
    `Evidence: ${item.evidence.join("; ")}`,
    `Already covered by: ${item.already_covered_by?.length ? item.already_covered_by.join(", ") : "no current coverage signal found"}.`,
    `Verification: ${item.suggested_verification ?? "Run detected checks."}`,
    `Recommendation: ${item.recommendation}`
  ].join("\n")).join("\n\n");

  return {
    ...output("Systems audit completed as evidence-graded continuity guidance pending review.", findings, "Systems Auditor recorded a validation-grounded continuity audit."),
    executive_verdict: verdict,
    scope_boundary: "Validation partner only: report current actionable risks from supplied validation/code/context evidence; separate suspected gaps and future hardening; do not author patches or expand beyond the requested lane.",
    engineer_appendix: appendix,
    patch_priority_order: priority.length ? priority : ["1. No blocker patch required; rerun validation after the next meaningful change."]
  };
}

function runContinuityQa(overview: ProjectOverview): WorkflowOutput {
  const findings: WorkflowFinding[] = [];
  const oversizedEvents = overview.events.filter((event) => event.summary.length > 2400 && /Folder snapshot from /.test(event.summary));
  const noisyDrafts = overview.pendingDrafts.filter((draft) => JSON.stringify(draft.payload).length > 3500 || /Folder snapshot from /.test(draft.payload.projectSummary ?? ""));
  const fixtureChecks = overview.checks.filter((check) => /^fixtures?\//i.test(check.source) && !/(^|[\\/])fixtures?([\\/]|$)/i.test(overview.folderSnapshots[0]?.folder_path ?? ""));
  const legacyHealth = overview.latestHealthReport && overview.latestHealthReport.health_model_version !== "health-v3";
  const pendingPressure = overview.pendingDrafts.length + overview.folderSnapshots.length > 14;
  const rootReadmeAccepted = overview.sourceMemory.some((source) => source.status === "active" && source.source_paths.some((sourcePath) => /(^|\/)readme\.md$/i.test(sourcePath)));
  const validationClutter = overview.checks.length > 8 && !overview.validationSummary;

  if (oversizedEvents.length) {
    findings.push(finding(
      "Active timeline contains oversized scan events",
      "maintainability",
      3,
      "Some folder scan events still contain large excerpt payloads, which can flood Memory, packets, and audit grounding.",
      oversizedEvents.slice(0, 3).map((event) => `${event.id}: ${event.summary.length} characters from ${event.source}`),
      "Use Memory Repair Preview to soft-archive oversized scan events while preserving folder snapshots."
    ));
  }
  if (noisyDrafts.length) {
    findings.push(finding(
      "Pending drafts include noisy scan-derived payloads",
      "maintainability",
      2,
      "Large extraction drafts make review feel broken and can bury useful source summaries.",
      noisyDrafts.slice(0, 3).map((draft) => `${draft.id}: ${JSON.stringify(draft.payload).length} characters`),
      "Dismiss noisy drafts and rely on compact scan summaries plus source-memory review."
    ));
  }
  if (fixtureChecks.length) {
    findings.push(finding(
      "Nested fixture checks are active for the root project",
      "drift",
      2,
      "Detected checks from nested fixtures can make the project look like the fixture instead of the tracked root.",
      fixtureChecks.slice(0, 5).map((check) => `${check.command} from ${check.source}`),
      "Archive fixture-derived checks and rescan the root so root package/config evidence wins."
    ));
  }
  if (legacyHealth) {
    findings.push(finding(
      "Latest health report is stale",
      "maintainability",
      1,
      "The latest health report was generated by an older or missing scoring model.",
      [`Model: ${overview.latestHealthReport?.health_model_version ?? "legacy"}`],
      "Generate a fresh health-v3 report after memory repair."
    ));
  }
  if (validationClutter) {
    findings.push(finding(
      "Validation checks need consolidation",
      "maintainability",
      2,
      "Many raw checks are active but no consolidated validation summary is present.",
      overview.checks.slice(0, 5).map((check) => `${check.command} from ${check.source}`),
      "Refresh validation so Memory and packets use one compact verification summary."
    ));
  }
  if (!rootReadmeAccepted && overview.folderSnapshots.length) {
    findings.push(finding(
      "Root documentation summary is not accepted into active source memory",
      "docs",
      1,
      "The project has tracked snapshots, but no active root README source summary is currently shaping context.",
      ["No active source memory record points at a root README.md."],
      "Accept the root README/source summary after confirming it describes this project."
    ));
  }
  if (pendingPressure) {
    findings.push(finding(
      "Review queue may be too crowded",
      "maintainability",
      1,
      "The project has enough pending drafts/snapshots that useful memory may be hard to find.",
      [`Pending drafts: ${overview.pendingDrafts.length}; snapshots: ${overview.folderSnapshots.length}`],
      "Dismiss noisy drafts, accept useful source summaries, and archive stale memory before deeper audits."
    ));
  }
  if (!findings.length) {
    findings.push(finding(
      "Continuity memory looks stable",
      "maintainability",
      1,
      "No obvious memory flood, stale health, fixture-check drift, or review queue pressure was detected.",
      ["Continuity QA reviewed active events, pending drafts, checks, source memory, snapshots, and latest health."],
      "Keep running Continuity QA after large scans or before packaging/release."
    ));
  }

  return {
    ...output("Continuity QA completed as memory-quality guidance pending review.", findings, "Continuity QA recorded a memory stability review."),
    executive_verdict: findings.some((item) => item.severity >= 3)
      ? "Memory repair is recommended before relying on packets or audit output."
      : "No blocker-grade memory flood found. Review lower-priority cleanup items as needed.",
    patch_priority_order: findings
      .filter((item) => item.severity >= 2)
      .sort((a, b) => b.severity - a.severity)
      .map((item, index) => `${index + 1}. ${item.title} — ${item.recommendation}`),
    engineer_appendix: findings.map((item) => `${item.title}\nEvidence: ${item.evidence.join("; ")}\nRecommendation: ${item.recommendation}`).join("\n\n")
  };
}

function output(summary: string, findings: WorkflowFinding[], eventSummary: string): WorkflowOutput {
  return {
    summary,
    findings,
    draft_comments: findings.map((item) => `[${item.category}] ${item.title}: ${item.recommendation}`),
    proposed_patches: [],
    implementation_notes: [
      "Suggested only until reviewed.",
      "After acceptance, humans or AI agents may use this output as approved implementation guidance.",
      "Continuity Layer does not silently mutate project files."
    ],
    continuity_updates: {
      event_summary: eventSummary,
      branch_suggestions: findings.filter((item) => item.severity >= 2).map((item) => item.title),
      drift_warnings: findings
        .filter((item) => item.evidence_grade !== "future-risk")
        .filter((item) => ["docs", "drift", "maintainability", "refactor", "missing-tests"].includes(item.category))
        .map((item) => ({
          drift_type: `workflow-${item.category}`,
          description: item.description,
          severity: item.severity,
          evidence: item.evidence,
          suggested_review: item.recommendation
        }))
    }
  };
}

function finding(
  title: string,
  category: WorkflowFinding["category"],
  severity: number,
  description: string,
  evidence: string[],
  recommendation: string
): WorkflowFinding {
  const item = { title, category, severity, description, evidence, recommendation };
  return { ...item, result_meaning: workflowEvidenceMeaning(item) };
}

function auditFinding(item: WorkflowFinding): WorkflowFinding {
  const enriched: WorkflowFinding = {
    ...item,
    evidence_grade: item.evidence_grade ?? "suspected",
    stability_impact: item.stability_impact ?? (item.severity >= 3 ? "blocks-current-stability" : "future-hardening"),
    suggested_verification: item.suggested_verification ?? "Run the strongest detected validation command for this project.",
    already_covered_by: item.already_covered_by ?? []
  };
  return { ...enriched, result_meaning: workflowEvidenceMeaning(enriched) };
}

function isUiOnlyContinuityLabel(line: string) {
  const cleaned = line
    .replace(/<[^>]+>/g, " ")
    .replace(/className="[^"]*"/g, " ")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (/Metric label="?(Drift|Blocked|Contradictions)"?/i.test(line)) return true;
  if (/health report.*active memory.*checks.*snapshots.*tasks.*branches.*drift/i.test(cleaned)) return true;
  if (/^(Drift|Blocked|Contradictions|Project Health)$/i.test(cleaned)) return true;
  return false;
}

function authorityChecklistFindings(
  grounding: string,
  validationReport: string,
  suggestedVerification: string,
  alreadyCoveredBy: string[],
  lane: WorkflowAuditLane
) {
  const items = [
    ["Safety boundary not explicitly evidenced", /safety/i],
    ["Tool authority boundary not explicitly evidenced", /tools?|command|execution/i],
    ["Memory consent boundary not explicitly evidenced", /memory consent|consent/i],
    ["Tendril approval boundary not explicitly evidenced", /tendril approval|approval/i],
    ["Routing boundary not explicitly evidenced", /routing|route/i],
    ["Dataset export boundary not explicitly evidenced", /dataset export|export/i]
  ] as const;
  return items
    .filter(([, pattern]) => !pattern.test(grounding))
    .map(([title]) => auditFinding({
      title,
      category: "security",
      severity: validationReport ? 2 : 1,
      description: "The Azari-style authority checklist did not find explicit evidence for this boundary in the grounded audit context.",
      evidence: ["Authority checklist item was absent from validation/context evidence."],
      recommendation: "Document or verify the boundary before treating the system as authority-stable.",
      authority_boundary: title.replace(" not explicitly evidenced", "").toLowerCase(),
      smallest_safe_fix: "Add or point to one concrete validation/doc/code line proving this boundary before treating it as closed.",
      evidence_grade: "future-risk",
      stability_impact: "future-hardening",
      suggested_verification: suggestedVerification,
      already_covered_by: alreadyCoveredBy,
      audit_memory_status: "new",
      lane: lane === "general" ? "safety-authority" : lane
    }));
}

function bestVerificationCommand(overview: ProjectOverview, text: string) {
  const checks = overview.checks;
  const validation = checks.find((check) => check.check_type === "validation");
  const test = checks.find((check) => check.check_type === "test");
  const build = checks.find((check) => check.check_type === "build");
  if (validation) return validation.command;
  if (/npm test/i.test(text)) return "npm test";
  if (/system_sweep/i.test(text)) return "system_sweep";
  if (test) return test.command;
  if (build) return build.command;
  return "Run the detected project test/build/validation checks, then paste the report into Systems Auditor.";
}

function coverageSources(overview: ProjectOverview, text: string) {
  const sources = new Set<string>();
  for (const check of overview.checks) {
    if (/(test|validation|health|sweep|build|lint|typecheck)/i.test(check.command)) sources.add(check.command);
  }
  if (overview.latestHealthReport) sources.add("latest project health report");
  if (/pass|passed|green|ok/i.test(text)) sources.add("supplied validation report");
  return Array.from(sources).slice(0, 5);
}

function authorityBoundaryForLane(lane: WorkflowAuditLane) {
  if (lane === "safety-authority") return "tool/safety/memory authority";
  if (lane === "memory-retrieval") return "continuity memory retrieval authority";
  if (lane === "packaging-runtime") return "packaged runtime and sidecar authority";
  if (lane === "ui-continuity") return "UI health and continuity presentation authority";
  if (lane === "identity-drift") return "identity and naming continuity authority";
  if (lane === "dataset-readiness") return "dataset/export readiness authority";
  return "project validation and continuity authority";
}

function projectHealthyPhrase(overview: ProjectOverview) {
  const name = overview.project.name || "Project";
  if (/azari/i.test(name)) return "Azari is healthy overall.";
  if (overview.latestHealthReport?.continuity_score && overview.latestHealthReport.continuity_score >= 75) return `${name} is healthy overall.`;
  return `${name} has no confirmed system-wide failure in this audit.`;
}

function applyAuditMemory(findings: WorkflowFinding[], overview: ProjectOverview) {
  const prior = overview.workflowRuns
    .filter((run) => run.module_id === "systems-auditor")
    .flatMap((run) => run.output.findings ?? []);
  const priorKeys = new Set(prior.map(auditKey));
  for (const item of findings) {
    item.audit_memory_status = priorKeys.has(auditKey(item)) ? "previously-flagged-open" : item.audit_memory_status ?? "new";
  }
  for (const item of prior) {
    if (!findings.some((current) => auditKey(current) === auditKey(item))) {
      findings.push({
        ...item,
        title: `Previously flagged appears fixed or not evidenced: ${item.title}`,
        severity: 1,
        evidence: ["Prior audit finding was not reproduced in this pass."],
        recommendation: "Confirm with validation before closing the loop.",
        evidence_grade: "suspected",
        stability_impact: "future-hardening",
        audit_memory_status: "previously-flagged-fixed"
      });
    }
  }
}

function auditKey(item: WorkflowFinding) {
  return `${item.lane ?? "general"}:${item.category}:${item.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

function evidenceLines(text: string, pattern: RegExp) {
  return text
    .split(/\r?\n/)
    .filter((line) => pattern.test(line))
    .slice(0, 5)
    .map((line) => line.trim().slice(0, 220));
}

function evidenceFromText(label: string, text: string, pattern: RegExp) {
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => pattern.test(line))
    .slice(0, 5)
    .map(({ line, index }) => `${label}:L${index + 1}: ${line.trim().slice(0, 220)}`);
}

function evidenceFromFiles(files: FolderSnapshotFile[], pattern: RegExp) {
  const evidence: string[] = [];
  for (const file of files) {
    for (const [index, line] of (file.excerpt ?? "").split(/\r?\n/).entries()) {
      if (!pattern.test(line)) continue;
      evidence.push(`${file.path}:L${index + 1}: ${line.trim().slice(0, 220)}`);
      if (evidence.length >= 5) return evidence;
    }
  }
  return evidence;
}

function duplicateLookingLines(files: FolderSnapshotFile[]) {
  const counts = new Map<string, number>();
  for (const file of files) {
    for (const line of (file.excerpt ?? "").split(/\r?\n/)) {
      const normalized = line.trim();
      if (normalized.length < 35 || normalized.startsWith("//") || normalized.startsWith("#")) continue;
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([line, count]) => `${count} repeats: ${line.slice(0, 180)}`);
}

function requireContext(value: string, message: string) {
  if (!value.trim()) throw new Error(message);
}
