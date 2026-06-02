# Release Checklist

## Build

Run:

```bash
npm test
npm run build
npm run verify
```

Run launch and agent proof with the API already running:

```bash
npm run dev
npm run proof:launch
```

Run Rust/Tauri checks:

```bash
cd src-tauri
cargo test
cd ..
npm run tauri:build
```

Before building the public installer, set the Lemon Squeezy subscription identifiers and final monthly checkout URL in the build environment:

```powershell
$env:CONTINUITY_LEMON_PRODUCT_ID="<monthly-product-id>"
$env:CONTINUITY_LEMON_VARIANT_ID="<monthly-variant-id>"
$env:CONTINUITY_CHECKOUT_URL="<monthly-checkout-url>"
npm run tauri:build
```

Founder-only offline builds are separate private artifacts:

```powershell
cd src-tauri
cargo build --release --features founder-build
```

Never upload a `founder-build` artifact to Lemon Squeezy.

Current Windows installer output:

```text
src-tauri\target\release\bundle\nsis\Continuity Layer_0.1.0_x64-setup.exe
```

Current standalone app output:

```text
src-tauri\target\release\continuity-layer.exe
```

## Smoke Test

- Open the web app at `http://127.0.0.1:5173`.
- Confirm the API responds at `http://127.0.0.1:8787/api/projects`.
- Install or run the Tauri app.
- Confirm a fresh public install opens the license activation screen.
- Activate a Lemon Squeezy test subscription license.
- Scan `fixtures/azari-continuity-trial`.
- Track the candidate.
- Generate Project Health.
- Confirm Detected Checks and Project Signals appear.
- Fetch a continuity packet with the CLI.
- Record an agent update and confirm it creates a pending draft.
- Fetch a continuity packet and record a draft update through MCP.
- Confirm no imported source files are modified.
- Confirm an expired license keeps local memory readable and exportable while premium mutations are blocked.

## Launch Page

- Open `site/index.html` through a local static server.
- Confirm the page contains:
  - `Continuity Layer Subscription - $19/month`
  - the final Lemon Squeezy monthly checkout URL
  - `Known limitations`
  - `What happens after purchase`
- Confirm demo copy only references `fixtures/azari-continuity-trial`.

## Developer-Preview Agent Access

CLI and MCP remain internal developer-preview proof until standalone licensed connectors are packaged. They are not public desktop subscription claims yet.

CLI:

```bash
npm run continuity -- projects
npm run continuity -- packet --project "Project name" --budget small
```

MCP:

```bash
npm run mcp
```

Confirm tools:

- `list_projects`
- `get_context_packet`
- `get_recent_changes`
- `get_relevant_decisions`
- `get_detected_checks`
- `record_project_update`

Both CLI and MCP must still be exercised as internal regression coverage. `npm run proof:launch` scans only `fixtures/azari-continuity-trial`, generates health, verifies CLI packet/update behavior, verifies MCP packet/update behavior, and confirms the fixture README was not modified.

## Subscription Acceptance

- Confirm the implementation repository is private before distributing the installer.
- Configure the Lemon Squeezy `$19/month` subscription variant.
- Enable generated license keys with a two-device activation limit.
- Attach the verified public installer and release notes.
- Confirm the receipt includes the license key and first-run activation instructions.
- Complete Lemon Squeezy test-mode proof and one refunded live subscription order.
- Confirm first activation, second-machine activation, third-machine rejection, refresh, deactivation, expired read-only mode, and seven-day offline grace.
- Customize the Tally feedback form title and intro before restoring any public feedback link.

## Signing Status

Current status:

```text
Not code-signed yet.
```

Before a broader paid release, add code signing so Windows SmartScreen is less alarming.

## Do Not Commit

These must remain ignored/generated:

- `node_modules/`
- `dist/`
- `data/`
- `pics/`
- `src-tauri/target/`
- `.env`
- `.vite/`
- coverage output

## Known Limitations

- Windows is the first packaged target.
- Desktop app is local-first only.
- No hosted project storage or sync.
- Subscription validation requires periodic internet access.
- No automatic project command execution.
- No automatic patch application.
- Agent updates and workflow outputs require review.

## Release Notes Template

```md
# Continuity Layer 0.1.0 Desktop Subscription

Continuity Layer is shared project memory for humans and AI agents.

Included:
- Windows desktop app
- Local SQLite project memory
- Project folder scanning
- Health and drift reports
- Continuity packets
- Continuity packet exports for agent handoff
- Lemon Squeezy subscription activation
- Seven-day offline grace period
- Read-only local memory after subscription expiry
- Review-safe agent updates
- $19/month desktop subscription

Known limitations:
- Not code-signed yet
- Windows-first package
- No hosted sync
- No automatic command execution
```
