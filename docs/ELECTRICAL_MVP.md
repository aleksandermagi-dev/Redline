# Redline Milestone 1

## Implemented outcome

Redline is the repository's primary product surface. It provides a local, review-first electrical redline workflow while preserving the original software continuity engine at `/continuity`.

The current workflow can:

1. Create a drawing workspace with a baseline revision and delivery profile.
2. Register structured markup evidence against the current accepted revision.
3. Interpret `ADD`, `DELETE`, `MOVE`, `RELABEL`, `MODIFY`, and `REROUTE`.
4. Preserve source, parser observation, confidence, validation, review, affected entity, and revision provenance.
5. Abstain when an operation, target, or required parameter is missing or ambiguous.
6. Detect duplicates, contradictory pending work, stale revisions, and changes already present in accepted state.
7. Allow explicit approve, edit, and reject decisions; failed validation cannot be approved.
8. Revalidate a human edit against current state and other pending changes.
9. Apply approved deltas and commit only after post-application validation.
10. Generate revised SVG, visual overlay, change register, and ambiguity report.

## Milestone benchmark

The explicit fixture at `fixtures/electrical-redline-benchmark/benchmark-100.json` contains:

| Operation | Total | Valid | Must abstain |
| --- | ---: | ---: | ---: |
| ADD | 20 | 15 | 5 |
| DELETE | 16 | 12 | 4 |
| MOVE | 16 | 12 | 4 |
| RELABEL | 16 | 12 | 4 |
| MODIFY | 16 | 12 | 4 |
| REROUTE | 16 | 12 | 4 |
| **Total** | **100** | **75** | **25** |

Formal acceptance requires:

- exactly 100 cases;
- at least 98% overall, operation, target, and parameter accuracy;
- at least 95% abstention accuracy;
- zero false-confident changes;
- 100% accuracy across eight continuity-safety scenarios.

The deterministic milestone currently reports 75 true correct changes, 25 correct abstentions, zero false-confident changes, and a passing acceptance gate.

## Continuity scenarios

The report separately verifies:

- identical duplicate change;
- contradictory moves on one target;
- delete versus modify conflict;
- compatible relabel plus property modification;
- stale base revision;
- entity addition already incorporated;
- property modification already incorporated;
- repeated identical reroute.

## Routes

- Redline UI: `/`, `/redline`, or `/electrical`
- Software compatibility UI: `/continuity` or `/software`
- Benchmark report: `GET /api/electrical/benchmark`
- Seed review workspace: `POST /api/electrical/benchmark/seed`

Project, redline, review, edit, apply, output, and SVG endpoints remain under `/api/electrical`.

## Persistence

Drawing persistence is additive and namespaced:

- `drawing_projects`
- `drawings`
- `drawing_sheets`
- `drawing_revisions`
- `redline_sources`
- `drawing_markups`
- `drawing_deltas`
- `drawing_change_reviews`
- `drawing_applied_changes`
- `drawing_ambiguities`

The original software tables and behavior are retained.

## Honest limitations

- The authoritative automatic adapter is structured SVG.
- Arbitrary PDF/image OCR and vision are not installed.
- Native DXF/DWG editing is not bundled.
- Electrical topology and code compliance are not inferred or certified.
- Arbitrary CAD blocks, xrefs, attributes, and proprietary metadata are not preserved.
- The benchmark is synthetic and bounded.

## Next customer step

Run one authorized base/marked-up drawing pair through a professionally transcribed 10–20-change trial. Measure correct operations, correct abstentions, review corrections, elapsed review time, and final-state agreement with a drafter before choosing production OCR or CAD adapters.
