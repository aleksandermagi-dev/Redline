# Redline refactor record

## Milestone 0 — completed

- Extracted a domain-neutral continuity core.
- Preserved the existing software continuity data model through an adapter.
- Added drawing types, schemas, namespaced SQLite persistence, API routes, and review UI.
- Implemented the six drawing operations and deterministic SVG adapter.
- Added the first 20-case synthetic acceptance fixture.

## Milestone 1 — completed

- Promoted Redline to the default web and desktop product surface.
- Retained the software continuity workspace at `/continuity`.
- Retired the superseded hosted campaign experiment.
- Expanded ground truth to 100 explicit cases with balanced operation coverage and 25 required abstentions.
- Added duplicate, contradiction, stale-revision, and already-incorporated validation.
- Revalidated human edits before they can become approvable.
- Added machine-readable thresholds and a pass/fail acceptance result.
- Added end-to-end persistence, review, application, output, and collision tests.

## Invariants

- Inference creates candidates, not accepted truth.
- Every executable change targets the current accepted revision.
- Ambiguous, stale, conflicting, duplicate, and already-incorporated work cannot be approved.
- Only approved changes reach an adapter.
- A revision commits only after successful application and validation.
- Rejected and failed work remains auditable.
- Source evidence and human review provenance survive the entire lifecycle.

## Next milestone decision

Do not choose a production OCR/vision or CAD integration from synthetic evidence alone. First run one customer-authorized base/marked-up drawing pair with 10–20 professionally grounded changes. Use the observed error types, correction time, and required drawing fidelity to decide between:

1. PDF/image extraction plus SVG review output;
2. DXF-first native editing;
3. an external CAD automation adapter.
