import crypto from "node:crypto";
import type {
  Ambiguity,
  Bounds,
  DrawingDelta,
  DrawingEntity,
  DrawingMvpOutputs,
  DrawingRevision,
  DrawingSheet,
  Markup,
  Point,
  ProjectDrawingProfile,
  ValidationResult
} from "../../shared/electrical";

export interface InterpretationContext {
  project_id: string;
  drawing_id: string;
  sheet_id: string;
  base_revision: DrawingRevision;
  source_redline_id: string;
  profile: ProjectDrawingProfile;
}

export interface InterpretationResult {
  markup: Markup;
  delta?: DrawingDelta;
  ambiguity?: Ambiguity;
}

const timestamp = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

export function interpretMarkup(raw: { id?: string; text: string; region?: Bounds & { page?: number } }, context: InterpretationContext): InterpretationResult {
  const createdAt = timestamp();
  const text = raw.text.trim();
  const upper = text.toUpperCase();
  const markup: Markup = {
    id: raw.id ?? uid("markup"),
    redline_source_id: context.source_redline_id,
    sheet_id: context.sheet_id,
    raw_text: text,
    region: raw.region,
    parser_observation: `Deterministic parser observed: ${text}`,
    confidence: 0.97,
    provider: "deterministic-redline-v0",
    status: "detected"
  };

  const action = detectAction(upper);
  if (!action) return ambiguous(markup, context, "UNRECOGNIZED_OPERATION", "No supported top-level drawing operation was found.", "Rewrite the markup using ADD, DELETE, MOVE, RELABEL, MODIFY, or REROUTE.");

  const validationResults: ValidationResult[] = [];
  const base = {
    id: uid("delta"),
    project_id: context.project_id,
    drawing_id: context.drawing_id,
    sheet_id: context.sheet_id,
    base_revision_id: context.base_revision.id,
    source_redline_id: context.source_redline_id,
    markup_id: markup.id,
    confidence: 0.97,
    affected_entity_ids: [] as string[],
    validation_results: validationResults,
    status: "proposed" as const,
    provenance: {
      source_artifact_id: context.source_redline_id,
      source_redline_id: context.source_redline_id,
      markup_id: markup.id,
      sheet_id: context.sheet_id,
      source_region: raw.region,
      observed_text: text,
      parser_observation: markup.parser_observation,
      provider: markup.provider,
      confidence: 0.97,
      created_at: createdAt,
      created_by: markup.provider
    },
    created_at: createdAt,
    updated_at: createdAt
  };

  try {
    let delta: DrawingDelta;
    if (action === "ADD") {
      const match = text.match(/^\s*(?:ADD|INSTALL|PLACE)\s+([A-Z-]+)\s+([A-Z0-9._-]+)\s+AT\s+(-?\d+(?:\.\d+)?)\s*[,/]\s*(-?\d+(?:\.\d+)?)/i);
      if (!match) return ambiguous(markup, context, "MISSING_ADD_PARAMETERS", "ADD needs an entity kind, label, and x/y location.", "Provide: ADD <kind> <label> AT <x>,<y>.");
      const entity = newEntity(context.sheet_id, normalizeKind(match[1]), match[2], Number(match[3]), Number(match[4]));
      delta = { ...base, action, parameters: { entity }, proposed_state: entity, affected_entity_ids: [entity.id] };
    } else {
      const targetLabel = targetFor(action, text);
      const matches = context.base_revision.entities.filter((entity) => entity.label?.toUpperCase() === targetLabel?.toUpperCase());
      if (!targetLabel) return ambiguous(markup, context, "MISSING_TARGET", `${action} needs an explicit target label.`, "Identify the exact drawing entity label.");
      if (matches.length !== 1) return ambiguous(markup, context, matches.length ? "AMBIGUOUS_TARGET" : "TARGET_NOT_FOUND", matches.length ? `More than one entity is labeled ${targetLabel}.` : `No entity labeled ${targetLabel} exists in the baseline revision.`, "Identify one stable entity ID or correct the target label.");
      const target = matches[0];
      base.affected_entity_ids = [target.id];
      if (action === "DELETE") {
        delta = { ...base, action, target_entity_id: target.id, before_state: target, parameters: { target_entity_id: target.id } };
      } else if (action === "MOVE") {
        const destination = coordinateAfter(text, /\bTO\b/i);
        const displacement = displacementFrom(text);
        if (!destination && !displacement) return ambiguous(markup, context, "MISSING_MOVE_DESTINATION", "MOVE needs a destination or an explicit displacement.", "Provide TO <x>,<y> or a distance and cardinal direction.");
        const nextBounds = destination
          ? { ...target.bounds, x: destination.x, y: destination.y }
          : { ...target.bounds, x: target.bounds.x + displacement!.x, y: target.bounds.y + displacement!.y };
        const proposed = { ...target, bounds: nextBounds };
        delta = { ...base, action, target_entity_id: target.id, before_state: target, proposed_state: proposed, parameters: { target_entity_id: target.id, origin: { x: target.bounds.x, y: target.bounds.y }, destination, displacement, units: context.profile.units } };
      } else if (action === "RELABEL") {
        const match = text.match(/\b(?:TO|AS)\s+([A-Z0-9._-]+)\s*$/i);
        if (!match) return ambiguous(markup, context, "MISSING_NEW_LABEL", "RELABEL needs the replacement label.", "Provide RELABEL <target> TO <new-label>.");
        const proposed = { ...target, label: match[1] };
        delta = { ...base, action, target_entity_id: target.id, before_state: target, proposed_state: proposed, parameters: { target_entity_id: target.id, old_label: target.label, new_label: match[1] } };
      } else if (action === "MODIFY") {
        const match = text.match(/\bSET\s+([A-Z0-9_-]+)\s*=\s*([^\s]+)\s*$/i);
        if (!match) return ambiguous(markup, context, "MISSING_MODIFICATION", "MODIFY needs one explicit property assignment.", "Provide MODIFY <target> SET <property>=<value>.");
        const value = scalar(match[2]);
        const changes = { [match[1].toLowerCase()]: value };
        const proposed = { ...target, properties: { ...target.properties, ...changes } };
        delta = { ...base, action, target_entity_id: target.id, before_state: target, proposed_state: proposed, parameters: { target_entity_id: target.id, changes } };
      } else {
        const via = text.match(/\bVIA\s+(.+)$/i)?.[1];
        const proposedRoute = via ? coordinates(via) : [];
        if (proposedRoute.length < 2) return ambiguous(markup, context, "INCOMPLETE_ROUTE", "REROUTE needs at least two explicit route points.", "Provide REROUTE <target> VIA <x1>,<y1>; <x2>,<y2>.");
        const oldRoute = parseStoredRoute(target.properties.route);
        const proposed = { ...target, properties: { ...target.properties, route: JSON.stringify(proposedRoute) } };
        delta = { ...base, action, target_entity_id: target.id, before_state: target, proposed_state: proposed, parameters: { target_entity_id: target.id, old_route: oldRoute, proposed_route: proposedRoute, affected_endpoints: [] } };
      }
    }
    validationResults.push(result(delta.id, "candidate", "passed", "SCHEMA_AND_TARGET_VALID", "Candidate operation is structurally valid against the selected baseline revision."));
    markup.status = "interpreted";
    return { markup, delta };
  } catch (error) {
    return ambiguous(markup, context, "PARSER_FAILURE", error instanceof Error ? error.message : "Candidate parser failed.", "Review the source markup manually.");
  }
}

export function validateCandidateContinuity(candidate: DrawingDelta, existingDeltas: DrawingDelta[], currentRevision: DrawingRevision): ValidationResult[] {
  if (candidate.base_revision_id !== currentRevision.id) {
    return [result(candidate.id, "candidate", "failed", "STALE_REVISION", `Candidate targets ${candidate.base_revision_id}, but the current accepted revision is ${currentRevision.id}.`)];
  }

  const incorporated = alreadyIncorporated(candidate, currentRevision);
  if (incorporated) return [result(candidate.id, "candidate", "failed", "ALREADY_INCORPORATED", incorporated)];

  const active = existingDeltas.filter((delta) => delta.base_revision_id === candidate.base_revision_id && ["proposed", "approved"].includes(delta.status));
  if (active.some((delta) => deltaSignature(delta) === deltaSignature(candidate))) {
    return [result(candidate.id, "candidate", "failed", "DUPLICATE_CHANGE", "An equivalent uncommitted change already exists against this revision.")];
  }

  const conflict = active.find((delta) => changesConflict(delta, candidate));
  if (conflict) {
    return [result(candidate.id, "candidate", "failed", "CONFLICTING_CHANGE", `Candidate conflicts with ${conflict.action} change ${conflict.id} against the same entity or label.`)];
  }

  return [result(candidate.id, "candidate", "passed", "CONTINUITY_VALID", "Candidate is current, not already incorporated, and compatible with the other pending changes.")];
}

export function applyApprovedDeltas(baseRevision: DrawingRevision, deltas: DrawingDelta[], label: string): { revision: DrawingRevision; applied: DrawingDelta[]; failed: DrawingDelta[] } {
  let entities = structuredClone(baseRevision.entities);
  const applied: DrawingDelta[] = [];
  const failed: DrawingDelta[] = [];
  for (const original of deltas) {
    const delta = structuredClone(original);
    if (delta.status !== "approved" || delta.base_revision_id !== baseRevision.id) {
      delta.status = "failed";
      delta.validation_results.push(result(delta.id, "pre-apply", "failed", "NOT_APPROVED_OR_STALE", "Only approved deltas against the current revision may be applied."));
      failed.push(delta);
      continue;
    }
    const index = delta.target_entity_id ? entities.findIndex((entity) => entity.id === delta.target_entity_id) : -1;
    if (delta.action !== "ADD" && index < 0) {
      delta.status = "failed";
      delta.validation_results.push(result(delta.id, "pre-apply", "failed", "TARGET_MISSING", "The target no longer exists in the current revision."));
      failed.push(delta);
      continue;
    }
    if (delta.action === "ADD") entities.push(delta.parameters.entity);
    else if (delta.action === "DELETE") entities.splice(index, 1);
    else if (delta.action === "MOVE") {
      const current = entities[index];
      const destination = delta.parameters.destination;
      const displacement = delta.parameters.displacement;
      entities[index] = {
        ...current,
        bounds: {
          ...current.bounds,
          x: destination?.x ?? current.bounds.x + (displacement?.x ?? 0),
          y: destination?.y ?? current.bounds.y + (displacement?.y ?? 0)
        }
      };
    } else if (delta.action === "RELABEL") {
      entities[index] = { ...entities[index], label: delta.parameters.new_label };
    } else if (delta.action === "MODIFY") {
      entities[index] = { ...entities[index], properties: { ...entities[index].properties, ...delta.parameters.changes } };
    } else if (delta.action === "REROUTE") {
      entities[index] = { ...entities[index], properties: { ...entities[index].properties, route: JSON.stringify(delta.parameters.proposed_route) } };
    }
    delta.status = "applied";
    delta.validation_results.push(result(delta.id, "post-apply", "passed", "CHANGE_PRESENT", "The approved operation is reflected in the proposed revision state."));
    applied.push(delta);
  }
  const createdAt = timestamp();
  const revision: DrawingRevision = {
    id: uid("revision"),
    drawing_id: baseRevision.drawing_id,
    parent_revision_id: baseRevision.id,
    label,
    status: failed.length ? "failed" : "accepted",
    entities,
    relationships: structuredClone(baseRevision.relationships),
    created_at: createdAt,
    committed_at: failed.length ? undefined : createdAt
  };
  if (!failed.length) for (const delta of applied) {
    delta.status = "committed";
    delta.provenance.applied_revision_id = revision.id;
    delta.validation_results.push(result(delta.id, "commit", "passed", "REVISION_COMMITTED", `Committed to ${revision.label}.`));
  }
  return { revision, applied, failed };
}

export function renderDrawingOutputs(sheet: DrawingSheet, revision: DrawingRevision, baseRevision: DrawingRevision, deltas: DrawingDelta[], ambiguities: Ambiguity[]): DrawingMvpOutputs {
  const revised = svgDocument(sheet, revision.entities, []);
  const highlights = deltas.filter((delta) => !["rejected", "failed"].includes(delta.status)).map((delta) => delta.proposed_state?.bounds ?? delta.before_state?.bounds).filter(Boolean) as Bounds[];
  const overlay = svgDocument(sheet, revision.entities, highlights);
  return {
    revised_svg: revised,
    overlay_svg: overlay,
    change_register: deltas.map((delta) => ({
      delta_id: delta.id,
      sheet: sheet.sheet_number,
      action: delta.action,
      target: delta.before_state?.label ?? delta.proposed_state?.label,
      before: delta.before_state ? summarizeEntity(delta.before_state) : undefined,
      after: delta.proposed_state ? summarizeEntity(delta.proposed_state) : delta.action === "DELETE" ? "Deleted" : undefined,
      confidence: delta.confidence,
      review: delta.status,
      revision: delta.provenance.applied_revision_id,
      source: `${delta.source_redline_id}/${delta.markup_id}`
    })),
    ambiguity_report: ambiguities.filter((item) => item.status === "open")
  };
}

function detectAction(text: string) {
  if (/^\s*(ADD|INSTALL|PLACE)\b/.test(text)) return "ADD" as const;
  if (/^\s*(DELETE|REMOVE)\b/.test(text)) return "DELETE" as const;
  if (/^\s*(MOVE|RELOCATE)\b/.test(text)) return "MOVE" as const;
  if (/^\s*(RELABEL|RENAME)\b/.test(text)) return "RELABEL" as const;
  if (/^\s*(MODIFY|CHANGE|SET)\b/.test(text)) return "MODIFY" as const;
  if (/^\s*(REROUTE|RE-ROUTE)\b/.test(text)) return "REROUTE" as const;
}

function targetFor(action: Exclude<ReturnType<typeof detectAction>, undefined | "ADD">, text: string) {
  const patterns: Record<typeof action, RegExp> = {
    DELETE: /^\s*(?:DELETE|REMOVE)\s+([A-Z0-9._-]+)/i,
    MOVE: /^\s*(?:MOVE|RELOCATE)\s+([A-Z0-9._-]+)/i,
    RELABEL: /^\s*(?:RELABEL|RENAME)\s+([A-Z0-9._-]+)/i,
    MODIFY: /^\s*(?:MODIFY|CHANGE|SET)\s+([A-Z0-9._-]+)/i,
    REROUTE: /^\s*(?:REROUTE|RE-ROUTE)\s+([A-Z0-9._-]+)/i
  };
  return text.match(patterns[action])?.[1];
}

function coordinateAfter(text: string, marker: RegExp): Point | undefined {
  const rest = text.split(marker)[1];
  return rest ? coordinates(rest)[0] : undefined;
}

function coordinates(value: string): Point[] {
  return Array.from(value.matchAll(/(-?\d+(?:\.\d+)?)\s*[,/]\s*(-?\d+(?:\.\d+)?)/g)).map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
}

function displacementFrom(text: string): Point | undefined {
  const match = text.match(/(-?\d+(?:\.\d+)?)\s*(?:PX|FT|FEET|IN|MM)?\s*(EAST|WEST|NORTH|SOUTH)\b/i);
  if (!match) return undefined;
  const distance = Number(match[1]);
  if (match[2].toUpperCase() === "EAST") return { x: distance, y: 0 };
  if (match[2].toUpperCase() === "WEST") return { x: -distance, y: 0 };
  if (match[2].toUpperCase() === "NORTH") return { x: 0, y: -distance };
  return { x: 0, y: distance };
}

function normalizeKind(value: string): DrawingEntity["entity_kind"] {
  const kind = value.toLowerCase().replace(/_/g, "-");
  const supported: DrawingEntity["entity_kind"][] = ["panel", "circuit", "conductor", "conduit", "junction-box", "receptacle", "switch", "luminaire", "equipment", "disconnect", "transformer", "breaker", "control-device", "fire-alarm-device", "annotation", "path", "generic"];
  return supported.includes(kind as DrawingEntity["entity_kind"]) ? kind as DrawingEntity["entity_kind"] : "generic";
}

function newEntity(sheetId: string, kind: DrawingEntity["entity_kind"], label: string, x: number, y: number): DrawingEntity {
  return { id: uid("entity"), sheet_id: sheetId, entity_kind: kind, bounds: { x, y, width: 36, height: 24 }, label, properties: {}, layer: "ELECTRICAL", relationship_ids: [], confidence: 0.97 };
}

function ambiguous(markup: Markup, context: InterpretationContext, code: string, description: string, required: string): InterpretationResult {
  markup.status = "ambiguous";
  markup.confidence = 0.35;
  return {
    markup,
    ambiguity: { id: uid("ambiguity"), project_id: context.project_id, markup_id: markup.id, code, description, required_information: required, status: "open", created_at: timestamp() }
  };
}

function result(deltaId: string, phase: ValidationResult["phase"], status: ValidationResult["status"], code: string, message: string): ValidationResult {
  return { id: uid("validation"), delta_id: deltaId, phase, status, code, message, created_at: timestamp() };
}

function scalar(value: string): string | number | boolean {
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return value;
}

function parseStoredRoute(value: unknown): Point[] | undefined {
  if (typeof value !== "string") return undefined;
  try { return JSON.parse(value) as Point[]; } catch { return undefined; }
}

function alreadyIncorporated(candidate: DrawingDelta, revision: DrawingRevision): string | undefined {
  if (candidate.action === "ADD") {
    const label = candidate.parameters.entity.label?.toUpperCase();
    return label && revision.entities.some((entity) => entity.label?.toUpperCase() === label)
      ? `Entity ${candidate.parameters.entity.label} already exists in the current revision.`
      : undefined;
  }
  const current = revision.entities.find((entity) => entity.id === candidate.target_entity_id);
  if (!current) return candidate.action === "DELETE" ? "The target is already absent from the current revision." : undefined;
  if (candidate.action === "MOVE") {
    const destination = candidate.parameters.destination ?? (candidate.parameters.displacement
      ? { x: (candidate.parameters.origin?.x ?? current.bounds.x) + candidate.parameters.displacement.x, y: (candidate.parameters.origin?.y ?? current.bounds.y) + candidate.parameters.displacement.y }
      : undefined);
    if (destination && current.bounds.x === destination.x && current.bounds.y === destination.y) return "The target is already at the proposed location.";
  }
  if (candidate.action === "RELABEL" && current.label === candidate.parameters.new_label) return "The target already has the proposed label.";
  if (candidate.action === "MODIFY" && Object.entries(candidate.parameters.changes).every(([key, value]) => current.properties[key] === value)) return "All proposed property values are already present.";
  if (candidate.action === "REROUTE" && stable(candidate.parameters.proposed_route) === stable(parseStoredRoute(current.properties.route))) return "The proposed route is already present.";
  return undefined;
}

function changesConflict(left: DrawingDelta, right: DrawingDelta) {
  const leftKey = deltaTargetKey(left);
  const rightKey = deltaTargetKey(right);
  if (!leftKey || leftKey !== rightKey) return false;
  if (left.action === "DELETE" || right.action === "DELETE") return true;
  if (left.action === "ADD" || right.action === "ADD") return true;
  if (left.action !== right.action) return false;
  if (["MOVE", "RELABEL", "REROUTE"].includes(left.action)) return true;
  if (left.action === "MODIFY" && right.action === "MODIFY") {
    return Object.keys(left.parameters.changes).some((key) => key in right.parameters.changes && left.parameters.changes[key] !== right.parameters.changes[key]);
  }
  return false;
}

function deltaTargetKey(delta: DrawingDelta) {
  return delta.action === "ADD" ? `label:${delta.parameters.entity.label?.toUpperCase() ?? delta.parameters.entity.id}` : `entity:${delta.target_entity_id}`;
}

function deltaSignature(delta: DrawingDelta) {
  if (delta.action === "ADD") return stable({ action: delta.action, label: delta.parameters.entity.label?.toUpperCase(), kind: delta.parameters.entity.entity_kind, bounds: delta.parameters.entity.bounds });
  if (delta.action === "DELETE") return stable({ action: delta.action, target: delta.target_entity_id });
  if (delta.action === "MOVE") return stable({ action: delta.action, target: delta.target_entity_id, destination: delta.parameters.destination, displacement: delta.parameters.displacement });
  if (delta.action === "RELABEL") return stable({ action: delta.action, target: delta.target_entity_id, label: delta.parameters.new_label });
  if (delta.action === "MODIFY") return stable({ action: delta.action, target: delta.target_entity_id, changes: delta.parameters.changes });
  return stable({ action: delta.action, target: delta.target_entity_id, route: delta.parameters.proposed_route });
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

function summarizeEntity(entity: DrawingEntity) {
  return `${entity.label ?? entity.id} @ ${entity.bounds.x},${entity.bounds.y} ${JSON.stringify(entity.properties)}`;
}

function svgDocument(sheet: DrawingSheet, entities: DrawingEntity[], highlights: Bounds[]) {
  const content = entities.map(renderEntity).join("\n");
  const overlay = highlights.map((bounds) => `<rect x="${bounds.x - 8}" y="${bounds.y - 8}" width="${bounds.width + 16}" height="${bounds.height + 16}" rx="8" fill="none" stroke="#ef4444" stroke-width="4" stroke-dasharray="8 5"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheet.width} ${sheet.height}" role="img" aria-label="${escapeXml(sheet.title)}"><rect width="100%" height="100%" fill="#fbfaf5"/><g stroke="#d4d4d0" stroke-width="1">${grid(sheet.width, sheet.height)}</g><g>${content}</g><g>${overlay}</g><text x="24" y="${sheet.height - 20}" font-family="Arial" font-size="15" fill="#444">${escapeXml(sheet.sheet_number)} · ${escapeXml(sheet.title)}</text></svg>`;
}

function renderEntity(entity: DrawingEntity) {
  const { x, y, width, height } = entity.bounds;
  const route = parseStoredRoute(entity.properties.route);
  if (entity.entity_kind === "path" || entity.entity_kind === "conduit") {
    const points = route?.length ? route : [{ x, y: y + height / 2 }, { x: x + width, y: y + height / 2 }];
    return `<polyline points="${points.map((point) => `${point.x},${point.y}`).join(" ")}" fill="none" stroke="#334155" stroke-width="4"/><text x="${x}" y="${y - 6}" font-family="Arial" font-size="14">${escapeXml(entity.label ?? "")}</text>`;
  }
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="4" fill="#fff" stroke="#334155" stroke-width="2"/><text x="${x + width / 2}" y="${y + height / 2 + 5}" text-anchor="middle" font-family="Arial" font-size="13">${escapeXml(entity.label ?? entity.entity_kind)}</text>`;
}

function grid(width: number, height: number) {
  const lines: string[] = [];
  for (let x = 0; x <= width; x += 50) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}"/>`);
  for (let y = 0; y <= height; y += 50) lines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}"/>`);
  return lines.join("");
}

function escapeXml(value: string) {
  return value.replace(/[<>&\"]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;" })[char] ?? char);
}
