import type { CoreWorkspace } from "../../shared/continuityCore";
import type { ProjectOverview } from "../../shared/types";

export function softwareOverviewToCore(overview: ProjectOverview): CoreWorkspace {
  return {
    id: overview.project.id,
    domain: "software",
    name: overview.project.name,
    current_snapshot_id: overview.folderSnapshots[0]?.id,
    artifacts: overview.folderSnapshots.map((snapshot) => ({
      id: snapshot.id,
      workspace_id: overview.project.id,
      kind: "repository-snapshot",
      name: snapshot.folder_path,
      source_uri: snapshot.folder_path
    })),
    entities: overview.concepts.map((concept) => ({
      id: concept.id,
      workspace_id: overview.project.id,
      kind: "concept",
      label: concept.concept_name,
      properties: { description: concept.description, weight: concept.weight }
    })),
    relationships: [],
    snapshots: overview.folderSnapshots.map((snapshot, index) => ({
      id: snapshot.id,
      workspace_id: overview.project.id,
      sequence: overview.folderSnapshots.length - index,
      state: { files: snapshot.files, summary: snapshot.summary },
      created_at: snapshot.timestamp
    })),
    events: overview.events.map((event) => ({
      id: event.id,
      workspace_id: overview.project.id,
      event_type: event.event_type,
      summary: event.summary,
      timestamp: event.timestamp,
      source: event.source
    })),
    candidate_deltas: overview.pendingDrafts.map((draft) => ({
      id: draft.id,
      workspace_id: overview.project.id,
      artifact_id: overview.folderSnapshots[0]?.id ?? overview.project.id,
      operation: draft.payload,
      status: "proposed",
      affected_entity_ids: [],
      validations: [],
      provenance: {
        source_artifact_id: draft.event_id,
        source_reference: draft.run_id,
        provider: "software-extraction",
        confidence: 0.5,
        created_at: draft.created_at,
        created_by: "continuity-layer"
      }
    })),
    accepted_deltas: overview.decisions.map((decision) => ({
      id: decision.id,
      workspace_id: overview.project.id,
      artifact_id: overview.folderSnapshots[0]?.id ?? overview.project.id,
      operation: { decision: decision.decision, rationale: decision.rationale },
      status: "committed",
      affected_entity_ids: [],
      validations: [],
      provenance: {
        source_artifact_id: decision.provenance_event_id ?? decision.id,
        source_reference: decision.provenance_extraction_run_id,
        provider: "software-review",
        confidence: decision.confidence,
        created_at: decision.timestamp,
        created_by: "reviewer"
      },
      review: {
        id: `review-${decision.id}`,
        delta_id: decision.id,
        decision: "approved",
        reviewer: "continuity-layer-review",
        reviewed_at: decision.timestamp
      }
    })),
    conflicts: overview.driftWarnings.map((warning) => ({
      id: warning.id,
      delta_ids: [],
      reason: warning.description
    }))
  };
}
