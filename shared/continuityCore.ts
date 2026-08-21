export type ContinuityDomain = "software" | "drawing" | string;
export type DeltaLifecycleStatus = "proposed" | "approved" | "rejected" | "applied" | "failed" | "committed" | "rolled_back";
export type ReviewDecision = "approved" | "rejected" | "modified";

export interface CoreProvenance {
  source_artifact_id: string;
  source_reference?: string;
  source_region?: { x: number; y: number; width: number; height: number; page?: number };
  observed_text?: string;
  provider: string;
  confidence: number;
  created_at: string;
  created_by: string;
}
export interface CoreArtifact {
  id: string;
  workspace_id: string;
  kind: string;
  name: string;
  revision?: string;
  media_type?: string;
  source_uri?: string;
}

export interface CoreEntity<TProperties = Record<string, unknown>> {
  id: string;
  workspace_id: string;
  artifact_id?: string;
  kind: string;
  label?: string;
  properties: TProperties;
}

export interface CoreRelationship {
  id: string;
  workspace_id: string;
  kind: string;
  from_entity_id: string;
  to_entity_id: string;
  properties?: Record<string, unknown>;
}

export interface CoreSnapshot<TState = unknown> {
  id: string;
  workspace_id: string;
  artifact_id?: string;
  sequence: number;
  state: TState;
  created_at: string;
  checksum?: string;
}

export interface CoreEvent {
  id: string;
  workspace_id: string;
  event_type: string;
  summary: string;
  timestamp: string;
  source: string;
}

export interface CoreReview {
  id: string;
  delta_id: string;
  decision: ReviewDecision;
  reviewer: string;
  reason?: string;
  reviewed_at: string;
}

export interface CoreValidationResult {
  id: string;
  delta_id?: string;
  phase: "candidate" | "pre-apply" | "post-apply" | "commit";
  status: "passed" | "warning" | "failed";
  code: string;
  message: string;
  created_at: string;
}

export interface CoreDelta<TOperation = unknown> {
  id: string;
  workspace_id: string;
  artifact_id: string;
  base_snapshot_id?: string;
  operation: TOperation;
  status: DeltaLifecycleStatus;
  provenance: CoreProvenance;
  affected_entity_ids: string[];
  validations: CoreValidationResult[];
  review?: CoreReview;
}

export interface CoreWorkspace<TState = unknown, TOperation = unknown> {
  id: string;
  domain: ContinuityDomain;
  name: string;
  current_snapshot_id?: string;
  artifacts: CoreArtifact[];
  entities: CoreEntity[];
  relationships: CoreRelationship[];
  snapshots: CoreSnapshot<TState>[];
  events: CoreEvent[];
  candidate_deltas: CoreDelta<TOperation>[];
  accepted_deltas: CoreDelta<TOperation>[];
  conflicts: Array<{ id: string; delta_ids: string[]; reason: string; resolved_at?: string }>;
}

const allowedTransitions: Record<DeltaLifecycleStatus, DeltaLifecycleStatus[]> = {
  proposed: ["approved", "rejected"],
  approved: ["applied", "failed"],
  rejected: [],
  applied: ["committed", "failed"],
  failed: [],
  committed: ["rolled_back"],
  rolled_back: []
};

export function canTransitionDelta(from: DeltaLifecycleStatus, to: DeltaLifecycleStatus) {
  return allowedTransitions[from].includes(to);
}

export function transitionDelta<TOperation>(delta: CoreDelta<TOperation>, to: DeltaLifecycleStatus): CoreDelta<TOperation> {
  if (!canTransitionDelta(delta.status, to)) {
    throw new Error(`Invalid delta transition: ${delta.status} -> ${to}`);
  }
  if (to === "approved" && delta.validations.some((item) => item.status === "failed")) {
    throw new Error("A delta with failed candidate validation cannot be approved.");
  }
  if (to === "applied" && delta.status !== "approved") {
    throw new Error("Only an approved delta can be applied.");
  }
  if (to === "committed" && (!delta.review || delta.review.decision === "rejected")) {
    throw new Error("A committed delta requires an approving review.");
  }
  return { ...delta, status: to };
}

export function confidenceBand(confidence: number): "high" | "medium" | "low" {
  if (confidence >= 0.85) return "high";
  if (confidence >= 0.55) return "medium";
  return "low";
}
