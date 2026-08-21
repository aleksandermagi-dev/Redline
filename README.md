# Redline

Redline is a review-first electrical drawing continuity system. It turns structured field markups into explicit drawing changes, checks those changes against the accepted revision and one another, and keeps every accepted edit tied to its source evidence.

The active product is Redline. The repository's original software project-continuity system is preserved as a compatibility workspace at `/continuity`.

## Milestone 1 status

- 100 explicit ground-truth redline cases: 75 valid changes and 25 required abstentions.
- Six supported operations: `ADD`, `DELETE`, `MOVE`, `RELABEL`, `MODIFY`, and `REROUTE`.
- Duplicate, contradictory, stale-revision, and already-incorporated checks.
- Human approval required before any candidate reaches the drawing adapter.
- Deterministic revised SVG, redline overlay, change register, ambiguity report, provenance, and revision history.
- Machine-readable acceptance thresholds with false-confident changes capped at zero.

This milestone passes its closed synthetic benchmark. That result is not a claim about arbitrary handwritten PDFs or production CAD files.

## Run

```bash
npm install
npm run dev
```

Open:

- Redline: `http://127.0.0.1:5173/`
- Software continuity compatibility workspace: `http://127.0.0.1:5173/continuity`
- API: `http://127.0.0.1:8787`

Select **Load 100-case fixture**, review candidate changes and ambiguities, approve the intended changes, then select **Apply approved + validate**.

## Verify

```bash
npm run verify
```

The electrical benchmark is also available directly:

- `GET /api/electrical/benchmark` — run and score the suite without persistence.
- `POST /api/electrical/benchmark/seed` — create a reviewable local workspace.

The report includes operation mix, per-stage accuracy, outcome counts, eight continuity-safety scenarios, thresholds, failures, and a single acceptance result.

## Safety model

1. Input evidence is registered against one accepted drawing revision.
2. Interpretation creates candidate deltas, never drawing truth.
3. Schema and target validation run before review.
4. Continuity validation blocks duplicates, conflicts, stale bases, and already-present work.
5. A person approves, edits, or rejects each candidate.
6. Only approved deltas reach the deterministic drawing adapter.
7. A new revision commits only after application and post-application validation.

Failed or rejected candidates remain visible in history. Every change retains source, markup, parser observation, confidence, reviewer, timestamps, affected entities, and applied revision.

## Current format boundary

The authoritative automatic path uses a structured SVG drawing fixture plus supplied markup text. PDF and image sources can be registered when structured markups are supplied, but OCR/vision extraction is not bundled. DXF and DWG are modeled as future adapter inputs; Redline does not claim native editing for them yet. Electrical code compliance and topology certification are outside this milestone.

## Architecture

```text
source drawing + redline evidence
              |
              v
 deterministic interpretation
              |
              v
 candidate DrawingDelta + provenance
              |
              v
 schema, target, and continuity validation
              |
              v
 explicit human review
              |
              v
 deterministic SVG adapter
              |
              v
 post-apply validation + accepted revision
              |
      +-------+--------+
      |       |        |
 revised   overlay   register + ambiguities
```

The domain-neutral continuity core lives in `shared/continuityCore.ts`. Drawing types live in `shared/electrical.ts`. The original software system uses `server/src/softwareContinuityAdapter.ts` so the shared lifecycle can evolve without rewriting its persistence model.

## Key files

- `fixtures/electrical-redline-benchmark/benchmark-100.json` — explicit milestone ground truth and thresholds.
- `server/src/drawingPipeline.ts` — interpretation, continuity validation, application, and rendering.
- `server/src/drawingDb.ts` — additive drawing persistence and revision transactions.
- `server/src/electricalBenchmark.ts` — scoring, continuity scenarios, and acceptance gate.
- `client/src/electricalApp.tsx` — Redline review workspace.
- `docs/ELECTRICAL_MVP.md` — milestone behavior and limitations.

## Next validation step

Obtain one customer-authorized base drawing and its matching marked-up revision. Have a professional drafter transcribe 10–20 changes into Redline's structured evidence format, then compare operation accuracy, abstentions, review time, and final drawing state with the drafter's ground truth. That evidence should drive the choice of OCR/vision and CAD adapters.
