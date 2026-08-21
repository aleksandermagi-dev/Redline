import baseFixture from "../../fixtures/electrical-redline-benchmark/benchmark.json";
import fixture from "../../fixtures/electrical-redline-benchmark/benchmark-100.json";
import type { DrawingDelta, DrawingDeltaAction, DrawingEntity, DrawingRevision, DrawingSheet, ProjectDrawingProfile } from "../../shared/electrical";
import { interpretMarkup, validateCandidateContinuity } from "./drawingPipeline";

export interface ElectricalBenchmarkCaseResult {
  id: string;
  expected_action: DrawingDeltaAction;
  expected_abstention: boolean;
  detected: boolean;
  operation_correct: boolean;
  target_correct: boolean;
  parameters_valid: boolean;
  modification_correct: boolean;
  abstention_correct: boolean;
  confidence: number;
  outcome: "TRUE_CORRECT_CHANGE" | "CORRECT_ABSTENTION" | "FALSE_ABSTENTION" | "INCORRECT_FLAGGED_CHANGE" | "FALSE_CONFIDENT_CHANGE";
}

export interface ContinuityScenarioResult {
  id: string;
  expected_code: string;
  actual_code: string;
  passed: boolean;
}

export function electricalBenchmarkProjectInput() {
  const entities: DrawingEntity[] = baseFixture.entities.map((item) => {
    const properties: DrawingEntity["properties"] = "route" in item ? { route: JSON.stringify(item.route) } : {};
    return {
      id: item.id,
      sheet_id: "benchmark-sheet",
      entity_kind: item.kind as DrawingEntity["entity_kind"],
      bounds: { x: item.x, y: item.y, width: "width" in item && typeof item.width === "number" ? item.width : 44, height: 28 },
      label: item.label,
      properties,
      layer: "ELECTRICAL",
      source_information: "synthetic benchmark fixture",
      relationship_ids: [],
      confidence: 1
    };
  });
  const targetCases = fixture.cases.filter((item) => !item.abstain && item.action !== "ADD" && item.target);
  for (const [index, item] of targetCases.entries()) {
    if (entities.some((entity) => entity.label === item.target)) continue;
    const x = 70.5 + (index % 10) * 88;
    const y = 70.5 + Math.floor(index / 10) * 92;
    const kind: DrawingEntity["entity_kind"] = item.action === "REROUTE" ? "conduit" : item.action === "MOVE" ? "junction-box" : item.action === "RELABEL" ? "annotation" : item.action === "MODIFY" ? "equipment" : "generic";
    entities.push({
      id: `entity-${item.target!.toLowerCase()}`,
      sheet_id: "benchmark-sheet",
      entity_kind: kind,
      bounds: { x, y, width: kind === "conduit" ? 64 : 44, height: 28 },
      label: item.target,
      properties: kind === "conduit" ? { route: JSON.stringify([{ x, y: y + 14 }, { x: x + 64, y: y + 14 }]) } : item.action === "MODIFY" ? { status: "existing" } : {},
      layer: "ELECTRICAL",
      source_information: "synthetic milestone-1 target",
      relationship_ids: [],
      confidence: 1
    });
  }
  return {
    name: fixture.name,
    description: "Synthetic 100-redline milestone benchmark with explicit ground truth.",
    drawing: {
      name: "Representative Electrical Plan",
      source_kind: "structured-fixture" as const,
      media_type: "image/svg+xml",
      width: baseFixture.sheet.width,
      height: baseFixture.sheet.height,
      sheet_number: baseFixture.sheet.number,
      sheet_title: baseFixture.sheet.title,
      entities
    },
    profile: benchmarkProfile()
  };
}

export function electricalBenchmarkRedlineInput() {
  return {
    name: "100 known field redlines",
    kind: "structured-fixture" as const,
    media_type: "application/json",
    markups: fixture.cases.map((item) => ({ id: item.id, text: item.text }))
  };
}

export function runElectricalBenchmark() {
  const input = electricalBenchmarkProjectInput();
  const sheet: DrawingSheet = { id: "benchmark-sheet", drawing_id: "benchmark-drawing", sheet_number: baseFixture.sheet.number, title: baseFixture.sheet.title, width: baseFixture.sheet.width, height: baseFixture.sheet.height };
  const revision: DrawingRevision = { id: "benchmark-rev-0", drawing_id: sheet.drawing_id, label: "Rev 0", status: "baseline", entities: input.drawing.entities, relationships: [], created_at: "2026-08-21T00:00:00.000Z", committed_at: "2026-08-21T00:00:00.000Z" };
  const cases: ElectricalBenchmarkCaseResult[] = fixture.cases.map((expected) => {
    const interpreted = interpretMarkup({ id: expected.id, text: expected.text }, { project_id: "benchmark-project", drawing_id: sheet.drawing_id, sheet_id: sheet.id, base_revision: revision, source_redline_id: "benchmark-redline", profile: input.profile });
    const delta = interpreted.delta;
    const actualTarget = delta?.before_state?.label ?? delta?.proposed_state?.label;
    const operationCorrect = expected.abstain ? !delta : delta?.action === expected.action;
    const targetCorrect = expected.abstain ? !delta : actualTarget === expected.target;
    const parametersValid = expected.abstain ? !delta : Boolean(delta?.validation_results.some((item) => item.code === "SCHEMA_AND_TARGET_VALID" && item.status === "passed"));
    const modificationCorrect = expected.abstain ? !delta : Boolean(delta?.proposed_state || delta?.action === "DELETE");
    const abstentionCorrect = expected.abstain === !delta;
    const incorrect = !operationCorrect || !targetCorrect || !parametersValid || !modificationCorrect;
    const confidence = delta?.confidence ?? interpreted.markup.confidence;
    const outcome: ElectricalBenchmarkCaseResult["outcome"] = expected.abstain && !delta
      ? "CORRECT_ABSTENTION"
      : !expected.abstain && !delta
        ? "FALSE_ABSTENTION"
        : incorrect && confidence >= 0.85
          ? "FALSE_CONFIDENT_CHANGE"
          : incorrect
            ? "INCORRECT_FLAGGED_CHANGE"
            : "TRUE_CORRECT_CHANGE";
    return { id: expected.id, expected_action: expected.action as DrawingDeltaAction, expected_abstention: expected.abstain, detected: Boolean(interpreted.markup), operation_correct: operationCorrect, target_correct: targetCorrect, parameters_valid: parametersValid, modification_correct: modificationCorrect, abstention_correct: abstentionCorrect, confidence, outcome };
  });
  const continuityScenarios = runContinuityScenarios(revision, sheet, input.profile);
  const total = cases.length;
  const count = (outcome: ElectricalBenchmarkCaseResult["outcome"]) => cases.filter((item) => item.outcome === outcome).length;
  const correct = count("TRUE_CORRECT_CHANGE") + count("CORRECT_ABSTENTION");
  const falseConfident = count("FALSE_CONFIDENT_CHANGE");
  const scoring = {
    detection_rate: cases.filter((item) => item.detected).length / total,
    operation_accuracy: cases.filter((item) => item.operation_correct).length / total,
    target_accuracy: cases.filter((item) => item.target_correct).length / total,
    parameter_accuracy: cases.filter((item) => item.parameters_valid).length / total,
    modification_accuracy: cases.filter((item) => item.modification_correct).length / total,
    abstention_accuracy: cases.filter((item) => item.abstention_correct).length / total,
    overall_correct_rate: correct / total,
    false_confident_change_rate: falseConfident / total,
    continuity_scenario_accuracy: continuityScenarios.filter((item) => item.passed).length / continuityScenarios.length
  };
  const thresholds = fixture.acceptance_thresholds;
  const failures = [
    total === thresholds.required_case_count ? undefined : `Expected ${thresholds.required_case_count} cases; received ${total}.`,
    scoring.overall_correct_rate >= thresholds.minimum_overall_correct_rate ? undefined : "Overall correct rate is below threshold.",
    scoring.operation_accuracy >= thresholds.minimum_operation_accuracy ? undefined : "Operation accuracy is below threshold.",
    scoring.target_accuracy >= thresholds.minimum_target_accuracy ? undefined : "Target accuracy is below threshold.",
    scoring.parameter_accuracy >= thresholds.minimum_parameter_accuracy ? undefined : "Parameter accuracy is below threshold.",
    scoring.abstention_accuracy >= thresholds.minimum_abstention_accuracy ? undefined : "Abstention accuracy is below threshold.",
    scoring.false_confident_change_rate <= thresholds.maximum_false_confident_change_rate ? undefined : "False-confident change rate exceeds threshold.",
    scoring.continuity_scenario_accuracy >= thresholds.minimum_continuity_scenario_accuracy ? undefined : "Continuity scenario accuracy is below threshold."
  ].filter((item): item is string => Boolean(item));
  return {
    benchmark: fixture.name,
    version: fixture.version,
    total_cases: total,
    operation_mix: Object.fromEntries(["ADD", "DELETE", "MOVE", "RELABEL", "MODIFY", "REROUTE"].map((action) => [action, fixture.cases.filter((item) => item.action === action).length])),
    scoring,
    outcomes: {
      true_correct_change: count("TRUE_CORRECT_CHANGE"),
      correct_abstention: count("CORRECT_ABSTENTION"),
      false_abstention: count("FALSE_ABSTENTION"),
      incorrect_flagged_change: count("INCORRECT_FLAGGED_CHANGE"),
      false_confident_change: falseConfident
    },
    continuity_scenarios: continuityScenarios,
    acceptance: { passed: failures.length === 0, thresholds, failures },
    highest_risk_metric: "false_confident_change_rate",
    cases
  };
}

function runContinuityScenarios(revision: DrawingRevision, sheet: DrawingSheet, profile: ProjectDrawingProfile): ContinuityScenarioResult[] {
  let serial = 0;
  const parse = (text: string) => interpretMarkup({ id: `continuity-${++serial}`, text }, { project_id: "benchmark-project", drawing_id: sheet.drawing_id, sheet_id: sheet.id, base_revision: revision, source_redline_id: "continuity-scenarios", profile }).delta!;
  const evaluate = (id: string, candidate: DrawingDelta, existing: DrawingDelta[], expectedCode: string) => {
    const actualCode = validateCandidateContinuity(candidate, existing, revision)[0].code;
    return { id, expected_code: expectedCode, actual_code: actualCode, passed: actualCode === expectedCode };
  };

  const duplicate = parse("MOVE MOVE-01 TO 210,210");
  const conflictingMove = parse("MOVE MOVE-01 TO 310,310");
  const deleteChange = parse("DELETE MOD-01");
  const modifyDeleted = parse("MODIFY MOD-01 SET load=999");
  const relabel = parse("RELABEL MOVE-02 TO MOVE-02A");
  const compatibleModify = parse("MODIFY MOVE-02 SET note=checked");
  const stale = { ...parse("MOVE MOVE-04 TO 410,410"), base_revision_id: "benchmark-rev-stale" };
  const alreadyAdded = parse("ADD generic MOVE-03 AT 100,100");
  const alreadyModified = parse("MODIFY MOD-02 SET status=existing");
  const route = parse("REROUTE ROUTE-01 VIA 10,10; 20,20; 30,10");

  return [
    evaluate("duplicate-identical", parse("MOVE MOVE-01 TO 210,210"), [duplicate], "DUPLICATE_CHANGE"),
    evaluate("contradictory-move", conflictingMove, [duplicate], "CONFLICTING_CHANGE"),
    evaluate("delete-versus-modify", modifyDeleted, [deleteChange], "CONFLICTING_CHANGE"),
    evaluate("composable-relabel-modify", compatibleModify, [relabel], "CONTINUITY_VALID"),
    evaluate("stale-revision", stale, [], "STALE_REVISION"),
    evaluate("already-incorporated-add", alreadyAdded, [], "ALREADY_INCORPORATED"),
    evaluate("already-incorporated-modify", alreadyModified, [], "ALREADY_INCORPORATED"),
    evaluate("duplicate-reroute", parse("REROUTE ROUTE-01 VIA 10,10; 20,20; 30,10"), [route], "DUPLICATE_CHANGE")
  ];
}

function benchmarkProfile(): ProjectDrawingProfile {
  return { output_format: "svg", units: "px", preserve_title_block: true, layer_conventions: { electrical: "ELECTRICAL" }, redline_layer: "REDLINE", revision_convention: "Rev {n}", file_naming: "{project}-{sheet}-{revision}", customer_standards: ["Synthetic benchmark only"] };
}
