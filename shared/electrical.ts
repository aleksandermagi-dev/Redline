import type { CoreProvenance } from "./continuityCore";

export type DrawingSourceKind = "svg" | "pdf" | "image" | "dxf" | "dwg" | "structured-fixture";
export type ElectricalEntityKind = "panel" | "circuit" | "conductor" | "conduit" | "junction-box" | "receptacle" | "switch" | "luminaire" | "equipment" | "disconnect" | "transformer" | "breaker" | "control-device" | "fire-alarm-device" | "annotation" | "path" | "generic";
export type DrawingDeltaAction = "ADD" | "DELETE" | "MOVE" | "RELABEL" | "MODIFY" | "REROUTE";
export type DrawingDeltaStatus = "proposed" | "approved" | "rejected" | "applied" | "failed" | "committed";

export interface Point { x: number; y: number }
export interface Bounds extends Point { width: number; height: number }

export interface ProjectDrawingProfile {
  output_format: "svg" | "pdf" | "dxf";
  units: "px" | "in" | "ft" | "mm";
  preserve_title_block: boolean;
  layer_conventions: Record<string, string>;
  redline_layer: string;
  revision_convention: string;
  file_naming: string;
  customer_standards: string[];
}
export interface DrawingProject {
  id: string;
  name: string;
  description: string;
  profile: ProjectDrawingProfile;
  current_revision_id?: string;
  created_at: string;
  updated_at: string;
}

export interface Drawing {
  id: string;
  project_id: string;
  name: string;
  source_kind: DrawingSourceKind;
  media_type: string;
  source_uri?: string;
  width: number;
  height: number;
  created_at: string;
}

export interface DrawingSheet {
  id: string;
  drawing_id: string;
  sheet_number: string;
  title: string;
  width: number;
  height: number;
}

export interface ChangeProvenance extends CoreProvenance {
  source_redline_id: string;
  markup_id: string;
  sheet_id: string;
  parser_observation: string;
  reviewed_by?: string;
  reviewed_at?: string;
  applied_revision_id?: string;
}

export interface DrawingEntity {
  id: string;
  sheet_id: string;
  entity_kind: ElectricalEntityKind;
  bounds: Bounds;
  label?: string;
  properties: Record<string, string | number | boolean | null>;
  layer?: string;
  source_information?: string;
  relationship_ids: string[];
  confidence: number;
  provenance?: Partial<ChangeProvenance>;
}

export interface ElectricalEntity extends DrawingEntity {
  entity_kind: ElectricalEntityKind;
}

export interface DrawingRelationship {
  id: string;
  sheet_id: string;
  kind: "connected-to" | "feeds" | "contains" | "controls" | "references" | string;
  from_entity_id: string;
  to_entity_id: string;
  properties: Record<string, unknown>;
}

export interface DrawingRevision {
  id: string;
  drawing_id: string;
  parent_revision_id?: string;
  label: string;
  status: "baseline" | "proposed" | "accepted" | "failed";
  entities: DrawingEntity[];
  relationships: DrawingRelationship[];
  created_at: string;
  committed_at?: string;
}

export interface RedlineSource {
  id: string;
  project_id: string;
  drawing_id: string;
  base_revision_id: string;
  kind: DrawingSourceKind;
  name: string;
  media_type: string;
  source_uri?: string;
  created_at: string;
}

export interface Markup {
  id: string;
  redline_source_id: string;
  sheet_id: string;
  raw_text: string;
  region?: Bounds & { page?: number };
  parser_observation: string;
  confidence: number;
  provider: string;
  status: "detected" | "ambiguous" | "interpreted";
}

interface DrawingDeltaBase {
  id: string;
  project_id: string;
  drawing_id: string;
  sheet_id: string;
  base_revision_id: string;
  target_entity_id?: string;
  before_state?: DrawingEntity;
  proposed_state?: DrawingEntity;
  source_redline_id: string;
  markup_id: string;
  confidence: number;
  affected_entity_ids: string[];
  validation_results: ValidationResult[];
  status: DrawingDeltaStatus;
  provenance: ChangeProvenance;
  created_at: string;
  updated_at: string;
}

export type DrawingDelta =
  | (DrawingDeltaBase & { action: "ADD"; parameters: { entity: DrawingEntity } })
  | (DrawingDeltaBase & { action: "DELETE"; parameters: { target_entity_id: string } })
  | (DrawingDeltaBase & { action: "MOVE"; parameters: { target_entity_id: string; origin?: Point; destination?: Point; displacement?: Point; units: ProjectDrawingProfile["units"] } })
  | (DrawingDeltaBase & { action: "RELABEL"; parameters: { target_entity_id: string; old_label?: string; new_label: string } })
  | (DrawingDeltaBase & { action: "MODIFY"; parameters: { target_entity_id: string; changes: Record<string, string | number | boolean | null> } })
  | (DrawingDeltaBase & { action: "REROUTE"; parameters: { target_entity_id: string; old_route?: Point[]; proposed_route: Point[]; affected_endpoints: string[] } });

export interface ChangeReview {
  id: string;
  delta_id: string;
  decision: "approved" | "rejected" | "modified";
  reviewer: string;
  reason: string;
  reviewed_at: string;
}

export interface AppliedChange {
  id: string;
  delta_id: string;
  revision_id: string;
  adapter: string;
  status: "applied" | "failed";
  message: string;
  applied_at: string;
}

export interface Ambiguity {
  id: string;
  project_id: string;
  delta_id?: string;
  markup_id?: string;
  code: string;
  description: string;
  required_information: string;
  status: "open" | "resolved";
  created_at: string;
  resolved_at?: string;
}

export interface ValidationResult {
  id: string;
  delta_id?: string;
  phase: "candidate" | "pre-apply" | "post-apply" | "commit";
  status: "passed" | "warning" | "failed";
  code: string;
  message: string;
  created_at: string;
}

export interface DrawingWorkspace {
  project: DrawingProject;
  drawing: Drawing;
  sheets: DrawingSheet[];
  current_revision: DrawingRevision;
  redline_sources: RedlineSource[];
  markups: Markup[];
  deltas: DrawingDelta[];
  reviews: ChangeReview[];
  ambiguities: Ambiguity[];
  applied_changes: AppliedChange[];
}

export interface DrawingMvpOutputs {
  revised_svg: string;
  overlay_svg: string;
  change_register: Array<{ delta_id: string; sheet: string; action: DrawingDeltaAction; target?: string; before?: string; after?: string; confidence: number; review: string; revision?: string; source: string }>;
  ambiguity_report: Ambiguity[];
}
