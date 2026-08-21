# Redline Milestone 1 checklist

## Product

- [x] Redline is the default route and desktop name.
- [x] Software continuity remains available at `/continuity`.
- [x] Superseded hosted campaign code is removed.
- [x] Review, edit, reject, apply, and revision outputs remain usable.

## Safety

- [x] Ambiguous input abstains.
- [x] Duplicate and contradictory pending work is blocked.
- [x] Stale and already-incorporated work is blocked.
- [x] Failed validation cannot be approved.
- [x] Human edits are revalidated.
- [x] Only approved changes reach the adapter.

## Evidence

- [x] 100 explicit ground-truth cases.
- [x] 75 valid changes and 25 required abstentions.
- [x] Eight continuity scenarios.
- [x] Formal machine-readable thresholds.
- [x] Zero false-confident changes required.
- [ ] One customer-authorized drawing trial.

## Verification

- [x] Full automated test suite (13 files, 81 tests)
- [x] Strict TypeScript and production build
- [x] Desktop Rust check
- [x] Browser review of default Redline route
- [x] Browser review of compatibility route
