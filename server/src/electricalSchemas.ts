import { z } from "zod";

export const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
export const boundsSchema = pointSchema.extend({ width: z.number().nonnegative(), height: z.number().nonnegative() });
export const entityKindSchema = z.enum(["panel", "circuit", "conductor", "conduit", "junction-box", "receptacle", "switch", "luminaire", "equipment", "disconnect", "transformer", "breaker", "control-device", "fire-alarm-device", "annotation", "path", "generic"]);
export const sourceKindSchema = z.enum(["svg", "pdf", "image", "dxf", "dwg", "structured-fixture"]);
export const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const drawingEntitySchema = z.object({
  id: z.string().min(1),
  sheet_id: z.string().min(1),
  entity_kind: entityKindSchema,
  bounds: boundsSchema,
  label: z.string().optional(),
  properties: z.record(z.string(), scalarSchema).default({}),
  layer: z.string().optional(),
  source_information: z.string().optional(),
  relationship_ids: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  provenance: z.record(z.string(), z.unknown()).optional()
});

export const drawingProjectInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  drawing: z.object({
    name: z.string().min(1),
    source_kind: sourceKindSchema.default("structured-fixture"),
    media_type: z.string().default("image/svg+xml"),
    source_uri: z.string().optional(),
    width: z.number().positive().default(1200),
    height: z.number().positive().default(800),
    sheet_number: z.string().default("E-101"),
    sheet_title: z.string().default("Electrical Plan"),
    entities: z.array(drawingEntitySchema)
  }),
  profile: z.object({
    output_format: z.enum(["svg", "pdf", "dxf"]).default("svg"),
    units: z.enum(["px", "in", "ft", "mm"]).default("px"),
    preserve_title_block: z.boolean().default(true),
    layer_conventions: z.record(z.string(), z.string()).default({}),
    redline_layer: z.string().default("REDLINE"),
    revision_convention: z.string().default("Rev {n}"),
    file_naming: z.string().default("{project}-{sheet}-{revision}"),
    customer_standards: z.array(z.string()).default([])
  }).default({
    output_format: "svg",
    units: "px",
    preserve_title_block: true,
    layer_conventions: {},
    redline_layer: "REDLINE",
    revision_convention: "Rev {n}",
    file_naming: "{project}-{sheet}-{revision}",
    customer_standards: []
  })
});

export const redlineInputSchema = z.object({
  name: z.string().min(1),
  kind: sourceKindSchema.default("structured-fixture"),
  media_type: z.string().default("application/json"),
  source_uri: z.string().optional(),
  base_revision_id: z.string().optional(),
  markups: z.array(z.object({
    id: z.string().optional(),
    sheet_id: z.string().optional(),
    text: z.string().min(1),
    region: boundsSchema.extend({ page: z.number().int().positive().optional() }).optional()
  })).min(1)
});

export const reviewInputSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  reviewer: z.string().min(1),
  reason: z.string().default("")
});

export const editDeltaInputSchema = z.object({
  reviewer: z.string().min(1),
  reason: z.string().default("Candidate corrected during human review."),
  edit: z.discriminatedUnion("action", [
    z.object({ action: z.literal("ADD"), label: z.string().min(1), x: z.number().finite(), y: z.number().finite() }),
    z.object({ action: z.literal("DELETE"), target_label: z.string().min(1) }),
    z.object({ action: z.literal("MOVE"), target_label: z.string().min(1).optional(), x: z.number().finite(), y: z.number().finite() }),
    z.object({ action: z.literal("RELABEL"), target_label: z.string().min(1).optional(), new_label: z.string().min(1) }),
    z.object({ action: z.literal("MODIFY"), target_label: z.string().min(1).optional(), property: z.string().min(1), value: scalarSchema }),
    z.object({ action: z.literal("REROUTE"), target_label: z.string().min(1).optional(), proposed_route: z.array(pointSchema).min(2) })
  ])
});
