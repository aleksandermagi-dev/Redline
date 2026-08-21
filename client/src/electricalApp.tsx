import { useCallback, useEffect, useMemo, useState } from "react";
import type { DrawingDelta, DrawingMvpOutputs, DrawingProject, DrawingWorkspace } from "../../shared/electrical";
import { confidenceBand } from "../../shared/continuityCore";
import { api } from "./dataClient";
import "./electrical.css";

type BenchmarkReport = {
  total_cases: number;
  scoring: { overall_correct_rate: number; false_confident_change_rate: number; continuity_scenario_accuracy: number };
  outcomes: { true_correct_change: number; correct_abstention: number; false_confident_change: number };
  acceptance: { passed: boolean; failures: string[] };
};

export default function ElectricalReviewApp() {
  const [projects, setProjects] = useState<DrawingProject[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [workspace, setWorkspace] = useState<DrawingWorkspace | null>(null);
  const [outputs, setOutputs] = useState<DrawingMvpOutputs | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const refreshProjects = useCallback(async (preferredId?: string) => {
    const items = await api<DrawingProject[]>("/api/electrical/projects");
    setProjects(items);
    setSelectedId((current) => preferredId ?? (current || items[0]?.id || ""));
  }, []);

  const refreshWorkspace = useCallback(async (projectId: string) => {
    const [nextWorkspace, nextOutputs] = await Promise.all([
      api<DrawingWorkspace>(`/api/electrical/projects/${projectId}`),
      api<DrawingMvpOutputs>(`/api/electrical/projects/${projectId}/outputs`)
    ]);
    setWorkspace(nextWorkspace);
    setOutputs(nextOutputs);
    setRefreshKey((value) => value + 1);
  }, []);

  useEffect(() => {
    Promise.all([refreshProjects(), api<BenchmarkReport>("/api/electrical/benchmark").then(setBenchmark)]).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load electrical workspace"));
  }, [refreshProjects]);

  useEffect(() => {
    if (!selectedId) { setWorkspace(null); setOutputs(null); return; }
    refreshWorkspace(selectedId).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load drawing project"));
  }, [selectedId, refreshWorkspace]);

  const proposed = useMemo(() => workspace?.deltas.filter((delta) => delta.status === "proposed") ?? [], [workspace?.deltas]);
  const approved = useMemo(() => workspace?.deltas.filter((delta) => delta.status === "approved") ?? [], [workspace?.deltas]);

  async function runAction(action: () => Promise<DrawingWorkspace | void>) {
    setBusy(true);
    setError("");
    try {
      const next = await action();
      if (next) {
        setWorkspace(next);
        await refreshWorkspace(next.project.id);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The drawing operation failed");
    } finally {
      setBusy(false);
    }
  }

  async function seedBenchmark() {
    await runAction(async () => {
      const created = await api<DrawingWorkspace>("/api/electrical/benchmark/seed", { method: "POST", body: "{}" });
      await refreshProjects(created.project.id);
      return created;
    });
  }

  async function review(delta: DrawingDelta, decision: "approved" | "rejected") {
    await runAction(() => api<DrawingWorkspace>(`/api/electrical/projects/${workspace!.project.id}/deltas/${delta.id}/review`, {
      method: "POST",
      body: JSON.stringify({ decision, reviewer: "Local reviewer", reason: decision === "approved" ? "Field evidence confirmed" : "Rejected during drawing review" })
    }));
  }

  async function edit(delta: DrawingDelta, editPayload: Record<string, unknown>) {
    await runAction(() => api<DrawingWorkspace>(`/api/electrical/projects/${workspace!.project.id}/deltas/${delta.id}/edit`, {
      method: "POST",
      body: JSON.stringify({ reviewer: "Local reviewer", reason: "Candidate corrected during drawing review", edit: editPayload })
    }));
  }

  async function applyApproved() {
    await runAction(() => api<DrawingWorkspace>(`/api/electrical/projects/${workspace!.project.id}/apply`, { method: "POST", body: "{}" }));
  }

  return <main className="ercShell">
    <header className="ercHeader">
      <div>
        <p className="ercEyebrow">Electrical drawing continuity</p>
        <h1>Redline</h1>
        <p>Review-ready record drawing changes. Nothing ambiguous becomes authoritative.</p>
      </div>
      <div className="ercHeaderActions">
        <a href="/continuity">Software continuity workspace</a>
        <button onClick={seedBenchmark} disabled={busy}>Load 100-case fixture</button>
      </div>
    </header>

    {error ? <div className="ercError" role="alert">{error}</div> : null}

    <section className="ercControlBar" aria-label="Drawing project controls">
      <label>
        Drawing project
        <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
          <option value="">No drawing project selected</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      {workspace ? <>
        <Stat label="Revision" value={workspace.current_revision.label} />
        <Stat label="Needs review" value={proposed.length} tone={proposed.length ? "warn" : "good"} />
        <Stat label="Approved" value={approved.length} tone={approved.length ? "good" : undefined} />
        <Stat label="Ambiguities" value={workspace.ambiguities.filter((item) => item.status === "open").length} tone="warn" />
        <button className="ercApply" disabled={busy || approved.length === 0} onClick={applyApproved}>Apply approved + validate</button>
      </> : null}
    </section>

    {workspace ? <>
      <section className="ercDrawingGrid" aria-label="Drawing comparison">
        <DrawingPane title="Base / accepted" subtitle={`${workspace.sheets[0].sheet_number} · ${workspace.current_revision.label}`} image={`/api/electrical/projects/${workspace.project.id}/outputs/revised.svg?v=${refreshKey}`} />
        <EvidencePane workspace={workspace} />
        <DrawingPane title="Proposed revision" subtitle="Candidate overlay; red is not yet authoritative" image={`/api/electrical/projects/${workspace.project.id}/outputs/overlay.svg?v=${refreshKey}`} />
      </section>

      <section className="ercWorkArea">
        <div>
          <div className="ercSectionHeading">
            <div><p className="ercEyebrow">Human review queue</p><h2>Candidate drawing changes</h2></div>
            <span>{workspace.deltas.length} interpreted / {workspace.markups.length} markups</span>
          </div>
          <div className="ercCandidateList">
            {workspace.deltas.map((delta) => <CandidateCard key={delta.id} delta={delta} busy={busy} onReview={review} onEdit={edit} />)}
            {!workspace.deltas.length ? <p className="ercEmpty">No executable candidates. Ingest a structured redline or load the benchmark fixture.</p> : null}
          </div>
        </div>
        <aside className="ercSidebar">
          <BenchmarkCard report={benchmark} />
          <section className="ercCard">
            <p className="ercEyebrow">Unresolved evidence</p>
            <h3>Ambiguity report</h3>
            {workspace.ambiguities.filter((item) => item.status === "open").map((item) => <article className="ercAmbiguity" key={item.id}><strong>{item.code.replaceAll("_", " ")}</strong><p>{item.description}</p><small>{item.required_information}</small></article>)}
            {!workspace.ambiguities.some((item) => item.status === "open") ? <p className="ercEmpty">No open ambiguities.</p> : null}
          </section>
          <section className="ercCard">
            <p className="ercEyebrow">MVP outputs</p>
            <h3>Revision package</h3>
            <p>{outputs?.change_register.length ?? 0} registered changes with provenance.</p>
            <a href={`/api/electrical/projects/${workspace.project.id}/outputs/revised.svg`} target="_blank" rel="noreferrer">Open revised SVG</a>
            <a href={`/api/electrical/projects/${workspace.project.id}/outputs/overlay.svg`} target="_blank" rel="noreferrer">Open visual overlay</a>
          </section>
        </aside>
      </section>
    </> : <section className="ercWelcome"><p className="ercEyebrow">Milestone 1</p><h2>Load the 100-change drawing fixture</h2><p>The fixture covers all six operations, deliberate ambiguity, duplicate and contradiction checks, ground truth, provenance, and deterministic acceptance thresholds.</p><button onClick={seedBenchmark} disabled={busy}>Create benchmark workspace</button></section>}
  </main>;
}

function DrawingPane({ title, subtitle, image }: { title: string; subtitle: string; image: string }) {
  return <article className="ercDrawingPane"><header><strong>{title}</strong><span>{subtitle}</span></header><div className="ercCanvas"><img src={image} alt={`${title} electrical drawing`} /></div></article>;
}

function EvidencePane({ workspace }: { workspace: DrawingWorkspace }) {
  return <article className="ercDrawingPane ercEvidencePane"><header><strong>Field redline</strong><span>Supplied change evidence</span></header><div className="ercEvidenceList">{workspace.markups.map((markup) => <div key={markup.id} className={markup.status === "ambiguous" ? "ambiguous" : "interpreted"}><span>{markup.status}</span><strong>{markup.raw_text}</strong><small>{Math.round(markup.confidence * 100)}% parser confidence</small></div>)}</div></article>;
}

function CandidateCard({ delta, busy, onReview, onEdit }: { delta: DrawingDelta; busy: boolean; onReview: (delta: DrawingDelta, decision: "approved" | "rejected") => void; onEdit: (delta: DrawingDelta, edit: Record<string, unknown>) => void }) {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(() => formatDeltaEdit(delta));
  const [editError, setEditError] = useState("");
  const target = delta.before_state?.label ?? delta.proposed_state?.label ?? delta.target_entity_id ?? "new entity";
  const band = confidenceBand(delta.confidence);
  const approvalBlocked = delta.validation_results.some((item) => item.status === "failed");
  function saveEdit() {
    const parsed = parseDeltaEdit(delta, editText);
    if (!parsed) {
      setEditError(`Use the expected ${delta.action} format shown in the field.`);
      return;
    }
    setEditError("");
    setEditing(false);
    onEdit(delta, parsed);
  }
  return <article className={`ercCandidate ${delta.status}`}>
    <div className="ercActionBadge">{delta.action}</div>
    <div className="ercCandidateBody">
      <div className="ercCandidateTitle"><h3>{target}</h3><span className={`confidence ${band}`}>{Math.round(delta.confidence * 100)}% {band}</span><span className={`status ${delta.status}`}>{delta.status}</span></div>
      <p>{describeDelta(delta)}</p>
      <small>Source: {delta.source_redline_id} / {delta.markup_id} · {delta.validation_results.at(-1)?.message}</small>
    </div>
    {delta.status === "proposed" ? <div className="ercReviewActions"><button onClick={() => onReview(delta, "approved")} disabled={busy || approvalBlocked} title={approvalBlocked ? "Resolve failed continuity validation before approval" : undefined}>Approve</button><button className="edit" onClick={() => setEditing((value) => !value)} disabled={busy}>Edit</button><button className="reject" onClick={() => onReview(delta, "rejected")} disabled={busy}>Reject</button></div> : null}
    {editing ? <div className="ercInlineEdit"><label>Edit {delta.action}<input value={editText} onChange={(event) => setEditText(event.target.value)} /></label><div><button onClick={saveEdit} disabled={busy}>Save edit</button><button className="reject" onClick={() => { setEditing(false); setEditError(""); }} disabled={busy}>Cancel</button></div>{editError ? <p role="alert">{editError}</p> : null}</div> : null}
  </article>;
}

function BenchmarkCard({ report }: { report: BenchmarkReport | null }) {
  return <section className="ercCard benchmark"><p className="ercEyebrow">Milestone 1 benchmark</p><h3>{report?.total_cases ?? 100} known redlines</h3><div className="ercBenchmarkMetric"><strong>{report ? Math.round(report.scoring.overall_correct_rate * 100) : "–"}%</strong><span>correct or correct abstention</span></div><div className="ercBenchmarkMetric risk"><strong>{report ? Math.round(report.scoring.false_confident_change_rate * 100) : "–"}%</strong><span>false-confident change rate</span></div><div className="ercBenchmarkMetric"><strong>{report ? Math.round(report.scoring.continuity_scenario_accuracy * 100) : "–"}%</strong><span>continuity safety scenarios</span></div><p className="ercBenchmarkNote">{report?.acceptance.passed ? "All formal milestone thresholds pass." : report?.acceptance.failures.join(" ") || "Loading acceptance report…"}</p></section>;
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "good" | "warn" }) {
  return <div className={`ercStat ${tone ?? ""}`}><span>{label}</span><strong>{value}</strong></div>;
}

function describeDelta(delta: DrawingDelta) {
  if (delta.action === "ADD") return `Add ${delta.parameters.entity.entity_kind} ${delta.parameters.entity.label} at ${delta.parameters.entity.bounds.x}, ${delta.parameters.entity.bounds.y}.`;
  if (delta.action === "DELETE") return `Remove ${delta.before_state?.label ?? delta.parameters.target_entity_id} from the proposed revision.`;
  if (delta.action === "MOVE") return `Move from ${delta.parameters.origin?.x}, ${delta.parameters.origin?.y} to ${delta.proposed_state?.bounds.x}, ${delta.proposed_state?.bounds.y} ${delta.parameters.units}.`;
  if (delta.action === "RELABEL") return `Change label ${delta.parameters.old_label ?? "(unknown)"} to ${delta.parameters.new_label}.`;
  if (delta.action === "MODIFY") return `Set ${Object.entries(delta.parameters.changes).map(([key, value]) => `${key}=${value}`).join(", ")}.`;
  return `Route through ${delta.parameters.proposed_route.map((point) => `${point.x},${point.y}`).join(" → ")}.`;
}

function formatDeltaEdit(delta: DrawingDelta) {
  const target = delta.before_state?.label ?? delta.proposed_state?.label ?? "";
  if (delta.action === "ADD") return `${delta.parameters.entity.label} @ ${delta.parameters.entity.bounds.x},${delta.parameters.entity.bounds.y}`;
  if (delta.action === "DELETE") return target;
  if (delta.action === "MOVE") return `${target} -> ${delta.proposed_state?.bounds.x},${delta.proposed_state?.bounds.y}`;
  if (delta.action === "RELABEL") return `${target} -> ${delta.parameters.new_label}`;
  if (delta.action === "MODIFY") {
    const [property, value] = Object.entries(delta.parameters.changes)[0] ?? ["property", "value"];
    return `${target} ${property}=${value}`;
  }
  return `${target} -> ${delta.parameters.proposed_route.map((point) => `${point.x},${point.y}`).join("; ")}`;
}

function parseDeltaEdit(delta: DrawingDelta, answer: string): Record<string, unknown> | undefined {
  if (delta.action === "ADD") {
    const match = answer.match(/^\s*(\S+)\s*@\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    return match ? { action: "ADD", label: match[1], x: Number(match[2]), y: Number(match[3]) } : undefined;
  }
  if (delta.action === "DELETE") return answer.trim() ? { action: "DELETE", target_label: answer.trim() } : undefined;
  if (delta.action === "MOVE") {
    const match = answer.match(/^\s*(\S+)\s*->\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    return match ? { action: "MOVE", target_label: match[1], x: Number(match[2]), y: Number(match[3]) } : undefined;
  }
  if (delta.action === "RELABEL") {
    const match = answer.match(/^\s*(\S+)\s*->\s*(\S+)\s*$/);
    return match ? { action: "RELABEL", target_label: match[1], new_label: match[2] } : undefined;
  }
  if (delta.action === "MODIFY") {
    const match = answer.match(/^\s*(\S+)\s+(\S+)\s*=\s*(\S+)\s*$/);
    if (!match) return undefined;
    const parsedValue = /^-?\d+(?:\.\d+)?$/.test(match[3]) ? Number(match[3]) : /^(true|false)$/i.test(match[3]) ? match[3].toLowerCase() === "true" : match[3];
    return { action: "MODIFY", target_label: match[1], property: match[2], value: parsedValue };
  }
  const [targetPart, routePart] = answer?.split("->").map((item) => item.trim()) ?? [];
  const proposedRoute = routePart?.split(";").map((pair) => pair.trim().split(",").map(Number)).filter((pair) => pair.length === 2 && pair.every(Number.isFinite)).map(([x, y]) => ({ x, y })) ?? [];
  return targetPart && proposedRoute.length >= 2 ? { action: "REROUTE", target_label: targetPart, proposed_route: proposedRoute } : undefined;
}
