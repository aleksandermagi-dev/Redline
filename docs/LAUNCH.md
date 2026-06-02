# Continuity Layer Launch Notes

## Positioning

Continuity Layer is shared project memory for humans and AI agents.

Launch line:

```text
Stop re-explaining your project to AI.
```

The product helps AI builders preserve project context, decisions, checks, branches, drift risks, and review-safe updates so assistants can resume work with compact sourced context instead of a giant prompt dump.

Use [Product Page Copy](PRODUCT_PAGE_COPY.md) for Lemon Squeezy, Tally, and short sales-page descriptions.

## First Buyer

Primary buyer:

- AI builders using Codex, Claude, Cursor-style tools, local agents, or custom assistant workflows.

Secondary buyers:

- Solo developers with messy long-running projects.
- Indie founders building with AI-heavy iteration.
- Researchers or technical creators with evolving notes, repos, and decisions.

## Early Access Offer

Price:

```text
$19/month desktop subscription
```

What buyers get:

- Windows desktop app.
- Local-first SQLite project memory.
- Project folder scanning and detected checks.
- Project health reports and drift warnings.
- Continuity packets for humans and agents.
- Continuity packet exports for AI handoff.
- Direct feedback path while the product is still shaping.

Payment:

- Use the Lemon Squeezy `$19/month` subscription variant with generated license keys and a two-device activation limit.
- Attach the public Windows installer and release notes to Lemon Squeezy delivery.
- Monthly checkout URL: `https://linnuteeinnovations.lemonsqueezy.com/checkout/buy/d672a3ab-665e-488d-ba78-44f59c0b0140`
- Feedback/contact form: customize the Tally draft at `https://tally.so/r/VLbJVy` before adding it back to the public page.

Buyer promise:

```text
Scan one real project, generate a health report, and give your assistant a compact continuity packet instead of re-explaining the whole project again.
```

## Subscription Access

- Public builds require a Lemon Squeezy subscription license key.
- Premium actions validate at launch and at most once per day.
- Temporary outages receive a seven-day offline grace period.
- Expired subscriptions keep existing local memory readable and exportable.
- Project files, scans, reports, and SQLite memory stay local.

## Demo Script

Use only the synthetic fixture:

```text
fixtures/azari-continuity-trial
```

Demo flow:

1. Open Continuity Layer.
2. Choose `Add Project Folder`.
3. Select the synthetic Azari Continuity Trial fixture.
4. Track the candidate and show detection reasons.
5. Generate Project Health.
6. Show Detected Checks and Project Signals.
7. Fetch a continuity packet:

```bash
npm run continuity -- packet --project "azari-continuity-trial" --budget small
```

8. Record an agent update as a draft:

```bash
npm run continuity -- update --project "azari-continuity-trial" --note "Decision: agent writes stay draft-only until reviewed." --source demo-agent
```

9. Show that the update is pending review and not accepted durable memory.

Release proof command:

```bash
npm run proof:launch
```

Run this with `npm run dev` active to verify the fixture scan, health generation, CLI packet/update path, MCP packet/update path, and no source-file modification.

## Example Prompts

Use these in videos, docs, or live demos:

- “Get a small continuity packet for this project.”
- “What changed recently and what checks should I run?”
- “Record this update as a draft, don’t accept memory automatically.”

## Feedback Path

Feedback form:

```text
https://tally.so/r/VLbJVy
```

Customize the form title and intro before linking it publicly. Use it for subscriber feedback, bug reports, and follow-up permission.

Ask early users:

- What project did you scan?
- Did the continuity packet reduce explanation time?
- Which agent/tool did you connect?
- What was confusing in setup?
- What would make this worth renewing or recommending?

## Manual Collaborator And Referral Tracking

Start manually before adding affiliate software:

- Give 3-5 collaborators free access.
- Give each collaborator a simple code such as `BUILDER-ALICE`.
- Ask buyers to enter or mention the code at checkout or in the feedback form.
- Track source, buyer name, date, and notes in a spreadsheet or project note.
- Offer a simple manual reward, such as 30% of first sale or free setup help, only after a real sale is attributed.

## Launch Post Templates

Direct founder post:

```text
I built Continuity Layer because I got tired of re-explaining the same project context to AI tools.

It is local-first project memory for humans and AI agents: decisions, drift, detected checks, and compact continuity packet exports.

The Windows desktop subscription is $19/month. Looking for AI builders who want to test it on real messy projects.
```

AI-builder pain-point post:

```text
AI coding tools are powerful, but they still forget why your project is shaped the way it is.

Continuity Layer gives agents a compact, sourced project packet: what changed, why, what is unresolved, and what checks matter.

If you are building with Codex/Claude/Cursor/local agents, I am opening the $19/month Windows desktop subscription.
```

Collaborator outreach DM:

```text
Hey, I built a local-first project memory tool for AI builders called Continuity Layer.

It helps agents stop losing project context through continuity packets, decisions, checks, and review-safe local memory.

Would you want a free early copy to test or demo? If it fits your audience, I can also track referrals manually for the first launch.
```

## Known Limitations To State Honestly

- Windows is the first packaged target.
- Installer is not code-signed yet.
- No hosted sync or hosted project storage.
- Subscription validation requires periodic internet access.
- No automatic command execution.
- No automatic patch application.
- Agent updates create drafts until reviewed.
