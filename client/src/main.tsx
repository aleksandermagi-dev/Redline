import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BenchmarkProfile, ContinuityPacket, ExtractionDraft, MemoryItem, MemoryRecordType, Project, ProjectCandidate, ProjectDiscoveryScanResult, ProjectDiscoveryWarning, ProjectImportResult, ProjectMemory, ProjectOverview, WorkflowAuditLane, WorkflowAuditPreset, WorkflowModuleDefinition, WorkflowRun } from "../../shared/types";
import { api, chooseNativeProjectFolder, isTauriRuntime } from "./dataClient";
import { browserFileToPayload, prepareBrowserFolderPayload, selectedFolderName } from "./filePayload";
import "./styles.css";

const tabs = ["Overview", "Memory", "Project Health", "Workflows", "Timeline / History", "Decisions / Why", "Branches", "Tasks", "Drift / Contradictions", "Connected Ideas", "Reports", "Settings / Integrations"];

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [memory, setMemory] = useState<ProjectMemory | null>(null);
  const [activeTab, setActiveTab] = useState(tabs[0]);
  const [newProject, setNewProject] = useState({ name: "", description: "", category: "software" });
  const [note, setNote] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [folderSelectionStatus, setFolderSelectionStatus] = useState("No folder snapshot selected yet.");
  const [scanRootPath, setScanRootPath] = useState("");
  const [scanStatus, setScanStatus] = useState("Choose a project folder, single file, or local path. Continuity Layer will scan it and show what it found before anything becomes project memory.");
  const [candidates, setCandidates] = useState<ProjectCandidate[]>([]);
  const [scanWarnings, setScanWarnings] = useState<ProjectDiscoveryWarning[]>([]);
  const [expandedCandidates, setExpandedCandidates] = useState<Set<string>>(new Set());
  const [workflowModules, setWorkflowModules] = useState<WorkflowModuleDefinition[]>([]);
  const [selectedWorkflow, setSelectedWorkflow] = useState("pr-reviewer");
  const [workflowInput, setWorkflowInput] = useState("");
  const [workflowValidationReport, setWorkflowValidationReport] = useState("");
  const [workflowLane, setWorkflowLane] = useState<WorkflowAuditLane>("general");
  const [workflowPreset, setWorkflowPreset] = useState<WorkflowAuditPreset>("universal");
  const [workflowStatus, setWorkflowStatus] = useState("Choose a workflow and provide context. Continuity Layer will create reviewed guidance; it will not change project files.");
  const [workflowRunning, setWorkflowRunning] = useState(false);
  const [memoryStatusFilter, setMemoryStatusFilter] = useState<"active" | "archived" | "all">("active");
  const [memoryTypeFilter, setMemoryTypeFilter] = useState<"all" | MemoryRecordType>("all");
  const [memorySearch, setMemorySearch] = useState("");
  const [reportPreview, setReportPreview] = useState<{ title: string; content: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function refreshProjects(selectId?: string) {
    const items = await api<Project[]>("/api/projects");
    setProjects(items);
    const nextId = selectId ?? selectedId ?? items[0]?.id ?? "";
    if (nextId) setSelectedId(nextId);
    else setSelectedId("");
  }

  async function refreshOverview(id = selectedId) {
    if (!id) {
      setOverview(null);
      setMemory(null);
      return;
    }
    setOverview(await api<ProjectOverview>(`/api/projects/${id}/overview`));
    setMemory(await api<ProjectMemory>(`/api/projects/${id}/memory`));
  }

  useEffect(() => {
    refreshProjects().catch((err) => setError(err.message));
    api<WorkflowModuleDefinition[]>("/api/workflows/modules").then((modules) => {
      setWorkflowModules(modules);
      setSelectedWorkflow(modules[0]?.id ?? "pr-reviewer");
    }).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    refreshOverview().catch((err) => setError(err.message));
  }, [selectedId]);

  async function createProject() {
    setBusy(true);
    setError("");
    try {
      const project = await api<Project>("/api/projects", { method: "POST", body: JSON.stringify({ ...newProject, tags: ["demo"] }) });
      await refreshProjects(project.id);
      setSelectedId(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create project");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelectedProject() {
    if (!overview) return;
    const confirmed = window.confirm(`Delete "${overview.project.name}" from Continuity Layer memory? This will not delete files from disk.`);
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      await api<void>(`/api/projects/${overview.project.id}`, { method: "DELETE" });
      const items = await api<Project[]>("/api/projects");
      setProjects(items);
      const nextId = items[0]?.id ?? "";
      setSelectedId(nextId);
      if (!nextId) setOverview(null);
      if (!nextId) setMemory(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete project");
    } finally {
      setBusy(false);
    }
  }

  async function submitUpdate() {
    if (!overview || !note.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${overview.project.id}/updates`, { method: "POST", body: JSON.stringify({ note, source: "manual" }) });
      setNote("");
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process update");
    } finally {
      setBusy(false);
    }
  }

  async function acceptDraft(draft: ExtractionDraft) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      await api<ProjectOverview>(`/api/projects/${overview.project.id}/extractions/${draft.run_id}/accept`, { method: "POST", body: JSON.stringify({}) });
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept draft");
    } finally {
      setBusy(false);
    }
  }

  async function generateHealth() {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${overview.project.id}/reports/health`, { method: "POST", body: JSON.stringify({}) });
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
      setActiveTab("Project Health");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate health report");
    } finally {
      setBusy(false);
    }
  }

  async function addFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    setError("");
    setScanStatus(`Reading ${file.name}. I will summarize the file, look for useful checks, and create a draft for review.`);
    try {
      const payloadFile = await browserFileToPayload(file);
      const result = await api<ProjectImportResult>("/api/projects/from-file", {
        method: "POST",
        body: JSON.stringify({
          fileName: file.name,
          path: payloadFile.path,
          size: file.size,
          text: payloadFile.text
        })
      });
      await refreshProjects(result.project.id);
      setSelectedId(result.project.id);
      setActiveTab("Project Health");
      setScanStatus(`Created ${result.project.name} from ${file.name}. I found enough context to start tracking it; review the draft before saving any suggested memory.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add file");
      setScanStatus("Single file import did not complete. Pick a README, docs file, config file, or source entrypoint and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function scanProjectsFromPath() {
    if (!scanRootPath.trim()) return;
    setBusy(true);
    setError("");
    setCandidates([]);
    setScanWarnings([]);
    setScanStatus(`Scanning ${scanRootPath.trim()}. I am looking for README files, configs, source entrypoints, and validation commands.`);
    try {
      const response = await api<ProjectDiscoveryScanResult>("/api/project-discovery/scan", { method: "POST", body: JSON.stringify({ rootPath: scanRootPath }) });
      setCandidates(response.candidates);
      setScanWarnings(response.warnings);
      setScanStatus(response.candidates.length ? `Found ${response.candidates.length} possible project${response.candidates.length === 1 ? "" : "s"}. Review the evidence below, then click Track project for the one you want.` : "I did not find a strong project root here. Try the repository root, a parent folder, or a README/config file.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not scan for projects");
      setScanStatus("Project scan failed. Check that the path is readable, then try the project root or a smaller parent folder.");
    } finally {
      setBusy(false);
    }
  }

  async function scanProjectsFromFolder(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError("");
    setCandidates([]);
    setScanWarnings([]);
    const selected = Array.from(files);
    const folderName = selectedFolderName(selected);
    setScanStatus(`Scanning ${folderName}. I am reading the most useful files first and skipping large generated files.`);
    try {
      const prepared = await prepareBrowserFolderPayload(selected);
      const response = await api<ProjectDiscoveryScanResult>("/api/project-discovery/scan", { method: "POST", body: JSON.stringify({ folderName, files: prepared.files }) });
      setCandidates(response.candidates);
      setScanWarnings(response.warnings);
      const skipped = prepared.skippedCount ? ` Skipped or capped ${prepared.skippedCount} large/low-priority file${prepared.skippedCount === 1 ? "" : "s"}.` : "";
      setScanStatus(response.candidates.length ? `Found ${response.candidates.length} possible project${response.candidates.length === 1 ? "" : "s"} in ${folderName}.${skipped} Review the cards below, then track the right one.` : `I did not find a strong project root in ${folderName}.${skipped} Try selecting the repository root or a README/config file.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not scan selected folder";
      setError(message);
      setScanStatus(message.includes("request entity too large") ? "Selected folder is too large for one browser upload. Try scanning the local path or select a smaller project root." : "Project scan failed. Try the project root, or paste a local path if the folder is very large.");
    } finally {
      setBusy(false);
    }
  }

  async function addProjectFolder() {
    if (!isTauriRuntime()) return;
    setBusy(true);
    setError("");
    setCandidates([]);
    setScanWarnings([]);
    setScanStatus("Opening the folder picker. After you choose a folder, I will scan it and show candidates before tracking anything.");
    try {
      const selectedPath = await chooseNativeProjectFolder();
      if (!selectedPath) {
        setScanStatus("No folder selected. Choose Add Project Folder when you are ready to scan a project.");
        return;
      }
      setScanRootPath(selectedPath);
      setScanStatus(`Scanning ${selectedPath}. I am checking docs, configs, source files, and validation commands.`);
      const response = await api<ProjectDiscoveryScanResult>("/api/project-discovery/scan", { method: "POST", body: JSON.stringify({ rootPath: selectedPath }) });
      setCandidates(response.candidates);
      setScanWarnings(response.warnings);
      setScanStatus(response.candidates.length ? `Found ${response.candidates.length} possible project${response.candidates.length === 1 ? "" : "s"} from the selected folder. Review the evidence below, then track the right one.` : "I did not find a strong project root in that folder. Try the repo root or a folder with a README/config file.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not scan selected folder");
      setScanStatus("Native folder scan failed. The folder may be unreadable, missing, or too large for this pass.");
    } finally {
      setBusy(false);
    }
  }

  async function trackCandidate(candidate: ProjectCandidate) {
    setBusy(true);
    setError("");
    setScanStatus(`Tracking ${candidate.name}. I am creating the project shell, saving the folder snapshot, and preparing a review draft.`);
    try {
      const result = await api<ProjectImportResult>("/api/project-discovery/track", { method: "POST", body: JSON.stringify({ candidate }) });
      await refreshProjects(result.project.id);
      setSelectedId(result.project.id);
      setActiveTab("Project Health");
      setScanStatus(`${result.project.name} is now tracked. I saved the snapshot and detected checks; review the draft before accepting suggested memory.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not track project");
      setScanStatus("Track project did not complete. The source files were not changed; you can retry from the candidate card.");
    } finally {
      setBusy(false);
    }
  }

  function toggleCandidatePreview(candidateId: string) {
    setExpandedCandidates((current) => {
      const next = new Set(current);
      if (next.has(candidateId)) next.delete(candidateId);
      else next.add(candidateId);
      return next;
    });
  }

  async function scanLocalPath() {
    if (!overview || !folderPath.trim()) return;
    setBusy(true);
    setError("");
    setFolderSelectionStatus(`Scanning ${folderPath.trim()}. I will add a snapshot and prepare suggested memory for review.`);
    try {
      await api(`/api/projects/${overview.project.id}/folder-snapshots`, { method: "POST", body: JSON.stringify({ folderPath }) });
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
      setActiveTab("Settings / Integrations");
      setFolderSelectionStatus(`Scanned ${folderPath.trim()}. I saved the snapshot and created a draft you can review before accepting.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not scan folder");
      setFolderSelectionStatus("Folder scan did not complete. No source files were changed; check the path and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function runWorkflow() {
    if (!overview) return;
    setBusy(true);
    setWorkflowRunning(true);
    setError("");
    setWorkflowStatus("Running the workflow. I am reading the supplied context and turning it into reviewable guidance only.");
    try {
      const body = selectedWorkflow === "pr-reviewer"
        ? { patch: workflowInput }
        : selectedWorkflow === "doc-writer"
          ? { changeNotes: workflowInput, patch: workflowInput }
          : selectedWorkflow === "systems-auditor"
            ? { context: workflowInput, validationReport: workflowValidationReport, lane: workflowLane, preset: workflowPreset }
            : { context: workflowInput };
      const run = await api<WorkflowRun>(`/api/projects/${overview.project.id}/workflows/${selectedWorkflow}/run`, { method: "POST", body: JSON.stringify(body) });
      await refreshOverview(overview.project.id);
      setWorkflowStatus(`${run.module_id} created suggested guidance. Review it below; accepting records the guidance but does not edit project files.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not run workflow";
      setError(message);
      setWorkflowStatus(`${message} No memory or project files were changed.`);
    } finally {
      setWorkflowRunning(false);
      setBusy(false);
    }
  }

  async function acceptWorkflow(run: WorkflowRun) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<ProjectOverview>(`/api/projects/${overview.project.id}/workflows/runs/${run.id}/accept`, { method: "POST", body: JSON.stringify({}) });
      setOverview(next);
      setMemory(await api<ProjectMemory>(`/api/projects/${overview.project.id}/memory`));
      await refreshProjects(overview.project.id);
      setWorkflowStatus(`${run.module_id} is approved as guidance and recorded in continuity memory. It still did not edit source files.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept workflow");
    } finally {
      setBusy(false);
    }
  }

  async function rejectWorkflow(run: WorkflowRun) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      await api<WorkflowRun>(`/api/projects/${overview.project.id}/workflows/runs/${run.id}/reject`, { method: "POST", body: JSON.stringify({ reason: "Rejected from dashboard review." }) });
      await refreshOverview(overview.project.id);
      setWorkflowStatus(`${run.module_id} was rejected. I kept the run in history so the reasoning trail is still visible.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reject workflow");
    } finally {
      setBusy(false);
    }
  }

  async function archiveMemory(item: MemoryItem) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<ProjectMemory>(`/api/projects/${overview.project.id}/memory/${item.type}/${item.id}/archive`, { method: "POST", body: JSON.stringify({ reason: "Archived from Memory tab." }) });
      setMemory(next);
      await refreshOverview(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not archive memory");
    } finally {
      setBusy(false);
    }
  }

  async function restoreMemory(item: MemoryItem) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<ProjectMemory>(`/api/projects/${overview.project.id}/memory/${item.type}/${item.id}/restore`, { method: "POST", body: JSON.stringify({}) });
      setMemory(next);
      await refreshOverview(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore memory");
    } finally {
      setBusy(false);
    }
  }

  async function showReport(title: string, path: string) {
    setBusy(true);
    setError("");
    try {
      const result = await api<unknown>(path);
      const content = typeof result === "string"
        ? result
        : typeof result === "object" && result && "content" in result && typeof (result as { content?: unknown }).content === "string"
          ? String((result as { content: string }).content)
          : JSON.stringify(result, null, 2);
      setReportPreview({ title, content });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load report");
    } finally {
      setBusy(false);
    }
  }

  async function uploadBrowserFolder(files: FileList | null) {
    if (!overview || !files?.length) return;
    const selected = Array.from(files);
    const selectedCount = selected.length;
    const folderName = selectedFolderName(selected);
    setBusy(true);
    setError("");
    setFolderSelectionStatus(`Reading ${selectedCount} selected file${selectedCount === 1 ? "" : "s"} from ${folderName}. I will keep useful excerpts and skip files that are too large or low-value.`);
    try {
      const prepared = await prepareBrowserFolderPayload(selected);
      await api(`/api/projects/${overview.project.id}/folder-snapshots`, { method: "POST", body: JSON.stringify({ folderName, files: prepared.files }) });
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
      setActiveTab("Settings / Integrations");
      setFolderSelectionStatus(`Imported ${prepared.files.length} prioritized file${prepared.files.length === 1 ? "" : "s"} from ${folderName}. ${prepared.skippedCount ? `${prepared.skippedCount} file${prepared.skippedCount === 1 ? "" : "s"} skipped or capped. ` : ""}I created a draft for review before saving suggested memory.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not import selected folder";
      setError(message);
      setFolderSelectionStatus(message.includes("request entity too large") ? "Selected folder is too large for one browser upload. Try scanning a local path or selecting fewer files." : "Folder selection did not import. No source files were changed.");
    } finally {
      setBusy(false);
    }
  }

  const counts = useMemo(() => overview ? {
    decisions: overview.decisions.length,
    branches: overview.branches.filter((item) => item.status !== "merged" && item.status !== "abandoned").length,
    tasks: overview.tasks.filter((item) => item.status !== "complete").length,
    drift: overview.driftWarnings.length
  } : { decisions: 0, branches: 0, tasks: 0, drift: 0 }, [overview]);

  return (
    <main className="appShell">
      <aside className="sidebar">
        <div>
          <p className="eyebrow">Local-first cognition layer</p>
          <h1>Continuity Layer</h1>
        </div>
        <section className="createPanel">
          <input aria-label="Project name" placeholder="Project name" value={newProject.name} onChange={(event) => setNewProject({ ...newProject, name: event.target.value })} />
          <textarea aria-label="Project description" placeholder="Short project description" value={newProject.description} onChange={(event) => setNewProject({ ...newProject, description: event.target.value })} />
          <button onClick={createProject} disabled={busy || !newProject.name.trim()}>Create project</button>
        </section>
        <nav className="projectList" aria-label="Projects">
          {projects.map((project) => (
            <button className={project.id === selectedId ? "selected" : ""} key={project.id} onClick={() => setSelectedId(project.id)}>
              <strong>{project.name}</strong>
              <span>{project.status} · health {project.health_score || "new"}</span>
            </button>
          ))}
        </nav>
      </aside>

      <section className="workspace">
        {error && <div className="error">{error}</div>}
        <section className="onboardingPanel">
          <div>
            <p className="eyebrow">Project onboarding</p>
            <h3>Add a project folder or single file</h3>
            <p className="muted">Build shared project memory for humans and AI agents: scan a project, track decisions and drift, then hand assistants compact continuity packets instead of re-explaining the whole project.</p>
            <p className="helperText">Pick a folder or file first. Continuity Layer will inspect it, explain what it found, and wait for you before saving suggested project memory.</p>
          </div>
          <div className="launchTrust">
            <span>Local-first SQLite memory</span>
            <span>Agent updates create drafts</span>
            <span>Detected checks are not auto-run</span>
            <span>No silent file mutation</span>
          </div>
          <div className="onboardingActions">
            {isTauriRuntime() ? (
              <button className="filePicker nativePicker" onClick={addProjectFolder} disabled={busy}>Add Project Folder</button>
            ) : (
              <label className="filePicker">
                Add Project Folder
                <input
                  type="file"
                  multiple
                  {...{ webkitdirectory: "", directory: "" }}
                  onChange={(event) => {
                    scanProjectsFromFolder(event.currentTarget.files);
                    event.currentTarget.value = "";
                  }}
                  disabled={busy}
                />
              </label>
            )}
            <label className="filePicker secondaryPicker">
              Add Single File
              <input
                type="file"
                accept=".md,.txt,.json,.ts,.tsx,.js,.jsx,.css,.html,.py,.rs,.go,.java,.cs,.yaml,.yml,.toml,.sql"
                onChange={(event) => {
                  addFile(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
                disabled={busy}
              />
            </label>
            <div className="pathScan">
              <input placeholder="C:\Users\you\Projects" value={scanRootPath} onChange={(event) => setScanRootPath(event.target.value)} />
              <button onClick={scanProjectsFromPath} disabled={busy || !scanRootPath.trim()}>Scan path</button>
            </div>
          </div>
          <p className="folderStatus">{scanStatus}</p>
          <section className="agentAccessCallout">
            <div>
              <p className="eyebrow">Agent access</p>
              <h4>Give Codex, Claude, Cursor-style tools, or local agents compact project context.</h4>
              <p className="muted">Use continuity packets, relevant decisions, detected checks, and draft-only agent updates through the local API, CLI, or MCP server.</p>
            </div>
            <div className="agentCommands">
              <code>npm run continuity -- packet --project "Project name" --budget small</code>
              <code>npm run mcp</code>
            </div>
          </section>
          {scanWarnings.length > 0 && (
            <div className="scanWarnings">
              {scanWarnings.map((warning) => <p key={`${warning.code}-${warning.message}`} className={warning.severity === "warning" ? "scanWarning strong" : "scanWarning"}>{warning.message}</p>)}
            </div>
          )}
          {candidates.length > 0 && (
            <div className="candidateGrid">
              {candidates.map((candidate) => <CandidateCard
                key={candidate.id}
                candidate={candidate}
                expanded={expandedCandidates.has(candidate.id)}
                onToggle={() => toggleCandidatePreview(candidate.id)}
                onTrack={() => trackCandidate(candidate)}
                busy={busy}
              />)}
            </div>
          )}
          {!busy && !candidates.length && scanWarnings.some((warning) => warning.code === "no-candidates") && (
            <p className="muted">Try choosing the repository root, a parent folder that contains project folders, or a README/config file with Add Single File.</p>
          )}
        </section>
        {!overview ? (
          <div className="emptyState">Create a project to begin the continuity loop.</div>
        ) : (
          <>
            <header className="projectHeader">
              <div>
                <p className="eyebrow">{overview.project.category} · {overview.project.status}</p>
                <h2>{overview.project.name}</h2>
              </div>
              <div className="headerActions">
                <div className="metricStrip">
                  <Metric label="Decisions" value={counts.decisions} />
                  <Metric label="Branches" value={counts.branches} />
                  <Metric label="Tasks" value={counts.tasks} />
                  <Metric label="Drift" value={counts.drift} />
                </div>
                <button className="dangerButton" onClick={deleteSelectedProject} disabled={busy}>Delete project</button>
              </div>
            </header>

            <section className="intake">
              <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Paste a project summary, update, chat log excerpt, repo note, or decision context..." />
              <div className="intakeActions">
                <span>I will read this update, suggest memory changes, and wait for review before saving them.</span>
                <button onClick={submitUpdate} disabled={busy || !note.trim()}>Extract update</button>
              </div>
            </section>

            {overview.pendingDrafts.length > 0 && (
              <section className="draftRail">
                <h3>Drafts awaiting review</h3>
                {overview.pendingDrafts.map((draft) => <DraftCard key={draft.id} draft={draft} onAccept={() => acceptDraft(draft)} busy={busy} />)}
              </section>
            )}

            <nav className="tabs" aria-label="Project sections">
              {tabs.map((tab) => <button className={activeTab === tab ? "active" : ""} key={tab} onClick={() => setActiveTab(tab)}>{tab}</button>)}
            </nav>

            <TabContent
              tab={activeTab}
              overview={overview}
              memory={memory}
              onGenerateHealth={generateHealth}
              onScanLocalPath={scanLocalPath}
              onUploadBrowserFolder={uploadBrowserFolder}
              folderPath={folderPath}
              setFolderPath={setFolderPath}
              folderSelectionStatus={folderSelectionStatus}
              workflowModules={workflowModules}
              selectedWorkflow={selectedWorkflow}
              setSelectedWorkflow={setSelectedWorkflow}
              workflowInput={workflowInput}
              setWorkflowInput={setWorkflowInput}
              workflowValidationReport={workflowValidationReport}
              setWorkflowValidationReport={setWorkflowValidationReport}
              workflowLane={workflowLane}
              setWorkflowLane={setWorkflowLane}
              workflowPreset={workflowPreset}
              setWorkflowPreset={setWorkflowPreset}
              workflowStatus={workflowStatus}
              workflowRunning={workflowRunning}
              onRunWorkflow={runWorkflow}
              onAcceptWorkflow={acceptWorkflow}
              onRejectWorkflow={rejectWorkflow}
              onArchiveMemory={archiveMemory}
              onRestoreMemory={restoreMemory}
              memoryStatusFilter={memoryStatusFilter}
              setMemoryStatusFilter={setMemoryStatusFilter}
              memoryTypeFilter={memoryTypeFilter}
              setMemoryTypeFilter={setMemoryTypeFilter}
              memorySearch={memorySearch}
              setMemorySearch={setMemorySearch}
              reportPreview={reportPreview}
              onShowReport={showReport}
              busy={busy}
            />
          </>
        )}
      </section>
    </main>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong></div>;
}

function DraftCard({ draft, onAccept, busy }: { draft: ExtractionDraft; onAccept: () => void; busy: boolean }) {
  const payload = draft.payload;
  return (
    <article className="draftCard">
      <div>
        <strong>Advisory extraction draft</strong>
        <span>{new Date(draft.created_at).toLocaleString()}</span>
      </div>
      <p>{payload.projectSummary || "No summary update suggested."}</p>
      <div className="draftCounts">
        <span>{payload.decisions.length} decisions</span>
        <span>{payload.tasks.length} tasks</span>
        <span>{payload.branches.length} branches</span>
        <span>{payload.driftWarnings.length} drift warnings</span>
      </div>
      <button onClick={onAccept} disabled={busy}>Accept all into project memory</button>
    </article>
  );
}

function CandidateCard({
  candidate,
  expanded,
  onToggle,
  onTrack,
  busy
}: {
  candidate: ProjectCandidate;
  expanded: boolean;
  onToggle: () => void;
  onTrack: () => void;
  busy: boolean;
}) {
  const preview = candidate.readme_preview || "No README preview available.";
  const canExpand = preview.length > 220;
  return (
    <article className="candidateCard">
      <div>
        <strong>{candidate.name}</strong>
        <span>{Math.round(candidate.confidence * 100)}% confidence</span>
      </div>
      <div className="reasonPills">
        {(candidate.detection_reasons.length ? candidate.detection_reasons : ["Low evidence"]).map((reason) => <span key={reason}>{reason}</span>)}
      </div>
      <p className={expanded ? "candidatePreview expanded" : "candidatePreview"}>{preview}</p>
      {canExpand && <button className="textButton" onClick={onToggle}>{expanded ? "Show less" : "View more"}</button>}
      <div className="draftCounts">
        <span>{candidate.detected_stack.join(", ") || "Unknown stack"}</span>
        <span>{candidate.detected_checks.length} checks</span>
        <span>{candidate.evidence_files.length} evidence files</span>
      </div>
      <button onClick={onTrack} disabled={busy}>Track project</button>
    </article>
  );
}

function TabContent({
  tab,
  overview,
  memory,
  onGenerateHealth,
  onScanLocalPath,
  onUploadBrowserFolder,
  folderPath,
  setFolderPath,
  folderSelectionStatus,
  workflowModules,
  selectedWorkflow,
  setSelectedWorkflow,
  workflowInput,
  setWorkflowInput,
  workflowValidationReport,
  setWorkflowValidationReport,
  workflowLane,
  setWorkflowLane,
  workflowPreset,
  setWorkflowPreset,
  workflowStatus,
  workflowRunning,
  onRunWorkflow,
  onAcceptWorkflow,
  onRejectWorkflow,
  onArchiveMemory,
  onRestoreMemory,
  memoryStatusFilter,
  setMemoryStatusFilter,
  memoryTypeFilter,
  setMemoryTypeFilter,
  memorySearch,
  setMemorySearch,
  reportPreview,
  onShowReport,
  busy
}: {
  tab: string;
  overview: ProjectOverview;
  memory: ProjectMemory | null;
  onGenerateHealth: () => void;
  onScanLocalPath: () => void;
  onUploadBrowserFolder: (files: FileList | null) => void;
  folderPath: string;
  setFolderPath: (value: string) => void;
  folderSelectionStatus: string;
  workflowModules: WorkflowModuleDefinition[];
  selectedWorkflow: string;
  setSelectedWorkflow: (value: string) => void;
  workflowInput: string;
  setWorkflowInput: (value: string) => void;
  workflowValidationReport: string;
  setWorkflowValidationReport: (value: string) => void;
  workflowLane: WorkflowAuditLane;
  setWorkflowLane: (value: WorkflowAuditLane) => void;
  workflowPreset: WorkflowAuditPreset;
  setWorkflowPreset: (value: WorkflowAuditPreset) => void;
  workflowStatus: string;
  workflowRunning: boolean;
  onRunWorkflow: () => void;
  onAcceptWorkflow: (run: WorkflowRun) => void;
  onRejectWorkflow: (run: WorkflowRun) => void;
  onArchiveMemory: (item: MemoryItem) => void;
  onRestoreMemory: (item: MemoryItem) => void;
  memoryStatusFilter: "active" | "archived" | "all";
  setMemoryStatusFilter: (value: "active" | "archived" | "all") => void;
  memoryTypeFilter: "all" | MemoryRecordType;
  setMemoryTypeFilter: (value: "all" | MemoryRecordType) => void;
  memorySearch: string;
  setMemorySearch: (value: string) => void;
  reportPreview: { title: string; content: string } | null;
  onShowReport: (title: string, path: string) => void;
  busy: boolean;
}) {
  if (tab === "Overview") {
    return <Panel title="Project Overview">
      <p className="summaryText">{overview.project.current_state_summary || "No accepted summary yet."}</p>
      <h4>Goals</h4>
      <List items={overview.project.goals} empty="No accepted goals yet." />
      <h4>Recent Changes</h4>
      <List items={overview.events.slice(0, 4).map((event) => event.summary)} empty="No updates yet." />
    </Panel>;
  }
  if (tab === "Memory") {
    return <MemoryPanel
      memory={memory}
      statusFilter={memoryStatusFilter}
      setStatusFilter={setMemoryStatusFilter}
      typeFilter={memoryTypeFilter}
      setTypeFilter={setMemoryTypeFilter}
      search={memorySearch}
      setSearch={setMemorySearch}
      onArchive={onArchiveMemory}
      onRestore={onRestoreMemory}
      busy={busy}
    />;
  }
  if (tab === "Project Health") {
    const report = overview.latestHealthReport;
    return <Panel title="Project Health" action={<button onClick={onGenerateHealth} disabled={busy}>Generate health report</button>}>
      {report ? (
        <>
          <div className="scoreGrid">
            <Metric label="Continuity" value={report.continuity_score} />
            <Metric label="Drift" value={report.drift_score} />
            <Metric label="Blocked" value={report.blocked_task_count} />
            <Metric label="Contradictions" value={report.contradiction_count} />
          </div>
          <p>{report.summary}</p>
          <List items={report.recommendations} empty="No recommendations." />
        </>
      ) : <p>No health report generated yet.</p>}
      <h4>Detected Checks</h4>
      <RecordList items={overview.checks.map((item) => ({ title: item.command, meta: `${item.check_type} · confidence ${Math.round(item.confidence * 100)}%`, body: `Source: ${item.source}` }))} />
      <h4>Project Signals</h4>
      <RecordList items={overview.signals.map((item) => ({ title: item.label, meta: `${item.signal_type} · severity ${item.severity}`, body: item.description }))} />
    </Panel>;
  }
  if (tab === "Workflows") {
    const selected = workflowModules.find((module) => module.id === selectedWorkflow);
    const isAuditor = selectedWorkflow === "systems-auditor";
    return <Panel title="Continuity-Aware Workflows">
      <p className="muted">These are shared workflow modules on top of project memory. They produce suggested fixes, docs, or refactor guidance first. After review, accepting a run records it as approved implementation guidance without silently changing project files.</p>
      <div className="workflowGrid">
        {workflowModules.map((module) => (
          <button className={module.id === selectedWorkflow ? "workflowCard selected" : "workflowCard"} key={module.id} onClick={() => setSelectedWorkflow(module.id)}>
            <strong>{module.name}</strong>
            <span>{module.output_type} · {module.risk_level} risk</span>
            <small>{module.purpose}</small>
          </button>
        ))}
      </div>
      <section className="workflowRunner">
        <div>
          <h4>{selected?.name ?? "Workflow"}</h4>
          <p className="muted">Required context: {selected?.required_context.join(", ") ?? "context"}. Review required: {selected?.review_required ? "yes" : "yes"}.</p>
          <p className="helperText">This workflow reads the context you provide, writes a reviewable report, and leaves your project files alone. Systems Auditor can also use tracked project evidence like checks, health reports, signals, and folder snapshots.</p>
        </div>
        {isAuditor && (
          <div className="auditorControls">
            <label>
              Lane
              <select value={workflowLane} onChange={(event) => setWorkflowLane(event.target.value as WorkflowAuditLane)}>
                <option value="general">General</option>
                <option value="ui-continuity">UI continuity</option>
                <option value="identity-drift">Identity drift</option>
                <option value="dataset-readiness">Dataset readiness</option>
                <option value="packaging-runtime">Packaging/runtime</option>
                <option value="memory-retrieval">Memory/retrieval</option>
                <option value="safety-authority">Safety/authority</option>
              </select>
            </label>
            <label>
              Preset
              <select value={workflowPreset} onChange={(event) => setWorkflowPreset(event.target.value as WorkflowAuditPreset)}>
                <option value="universal">Universal</option>
                <option value="azari-authority">Azari-style authority</option>
              </select>
            </label>
          </div>
        )}
        {isAuditor && (
          <textarea
            value={workflowValidationReport}
            onChange={(event) => setWorkflowValidationReport(event.target.value)}
            placeholder="Paste validation report first: test output, system sweep, health report, QA notes, or current stability report..."
          />
        )}
        <textarea
          value={workflowInput}
          onChange={(event) => setWorkflowInput(event.target.value)}
          placeholder={selectedWorkflow === "refactor-tracker" ? "Optional note. Refactor Tracker uses tracked folder snapshots." : isAuditor ? "Optional extra code/context after validation report..." : "Paste a diff, patch, change summary, or local context..."}
        />
        <div className="intakeActions">
          <span className={workflowRunning ? "runningStatus" : ""}>{workflowRunning && <span className="spinner" aria-hidden="true" />}{workflowStatus}</span>
          <button onClick={onRunWorkflow} disabled={busy || workflowRunning || (selectedWorkflow !== "refactor-tracker" && !isAuditor && !workflowInput.trim())}>{workflowRunning ? "Running..." : "Run workflow"}</button>
        </div>
      </section>
      <h4>Workflow Runs</h4>
      <div className="recordList">
        {overview.workflowRuns.length ? overview.workflowRuns.map((run) => (
          <article key={run.id}>
            <div><strong>{run.module_id}</strong><span>{run.status} · {new Date(run.created_at).toLocaleString()}</span></div>
            <p>{run.output.summary}</p>
            {run.output.executive_verdict && <section className="auditVerdict"><strong>Executive Verdict</strong><p>{run.output.executive_verdict}</p></section>}
            {run.output.patch_priority_order?.length ? <section><strong>Patch Priority Order</strong><List items={run.output.patch_priority_order} empty="No priority order." /></section> : null}
            {run.output.engineer_appendix && <details className="engineerAppendix"><summary>Engineer Appendix</summary><pre className="patchPreview">{run.output.engineer_appendix}</pre></details>}
            {run.output.implementation_notes?.length ? <List items={run.output.implementation_notes} empty="No implementation notes." /> : null}
            <div className="workflowFindings">
              {run.output.findings.length ? run.output.findings.map((finding) => (
                <article key={`${finding.title}-${finding.category}-${finding.lane ?? "general"}`} className="findingCard">
                  <div><strong>{finding.title}</strong><span>severity {finding.severity}</span></div>
                  <div className="reasonPills">
                    {finding.evidence_grade && <span>{finding.evidence_grade}</span>}
                    {finding.stability_impact && <span>{finding.stability_impact}</span>}
                    {finding.lane && <span>{finding.lane}</span>}
                    {finding.audit_memory_status && <span>{finding.audit_memory_status}</span>}
                    {finding.already_covered_by?.length ? <span>covered: {finding.already_covered_by.join(", ")}</span> : null}
                  </div>
                  <p>{finding.description}</p>
                  <p><strong>Verify:</strong> {finding.suggested_verification ?? "Run relevant project checks."}</p>
                  <p><strong>Recommendation:</strong> {finding.recommendation}</p>
                </article>
              )) : <p className="muted">No findings.</p>}
            </div>
            {run.output.proposed_patches.length > 0 && <pre className="patchPreview">{run.output.proposed_patches.join("\n\n")}</pre>}
            {run.status === "draft" && (
              <div className="workflowActions">
                <button onClick={() => onAcceptWorkflow(run)} disabled={busy}>Approve as guidance</button>
                <button className="secondaryButton" onClick={() => onRejectWorkflow(run)} disabled={busy}>Reject</button>
              </div>
            )}
          </article>
        )) : <p className="muted">No workflow runs yet.</p>}
      </div>
    </Panel>;
  }
  if (tab === "Timeline / History") return <Panel title="Timeline / History"><RecordList items={overview.events.map((event) => ({ title: event.summary, meta: event.timestamp, body: event.source }))} /></Panel>;
  if (tab === "Decisions / Why") return <Panel title="Decisions / Why"><RecordList items={overview.decisions.map((item) => ({ title: item.decision, meta: `confidence ${item.confidence}`, body: item.rationale }))} /></Panel>;
  if (tab === "Branches") return <Panel title="Branches"><RecordList items={overview.branches.map((item) => ({ title: item.branch_name, meta: item.status, body: item.current_summary }))} /></Panel>;
  if (tab === "Tasks") return <Panel title="Tasks"><RecordList items={overview.tasks.map((item) => ({ title: item.task, meta: `${item.status} · priority ${item.priority}`, body: item.rationale || item.blocker_reason }))} /></Panel>;
  if (tab === "Drift / Contradictions") return <Panel title="Drift / Contradictions"><RecordList items={overview.driftWarnings.map((item) => ({ title: item.drift_type, meta: `severity ${item.severity}`, body: `${item.description} ${item.suggested_review}` }))} /></Panel>;
  if (tab === "Connected Ideas") return <Panel title="Connected Ideas"><RecordList items={overview.concepts.map((item) => ({ title: item.concept_name, meta: `weight ${item.weight}`, body: item.description }))} /><p className="muted">Cross-project linking is prepared but disabled in v1 unless explicitly approved later.</p></Panel>;
  if (tab === "Reports") return <Panel title="Reports">
    <p className="helperText">Choose a report or packet. I will generate a preview here so you can inspect it before sharing or copying anything.</p>
    <div className="exportActions">
      <button onClick={() => onShowReport("Export Markdown", `/api/projects/${overview.project.id}/export?format=markdown`)} disabled={busy}>Export Markdown</button>
      <button onClick={() => onShowReport("Export JSON", `/api/projects/${overview.project.id}/export?format=json`)} disabled={busy}>Export JSON</button>
      <button onClick={() => onShowReport("Small Packet", `/api/projects/${overview.project.id}/context-packet?budget=small`)} disabled={busy}>Small Packet</button>
      <button onClick={() => onShowReport("Medium Packet", `/api/projects/${overview.project.id}/context-packet?budget=medium`)} disabled={busy}>Medium Packet</button>
      <button onClick={() => onShowReport("Large Packet", `/api/projects/${overview.project.id}/context-packet?budget=large`)} disabled={busy}>Large Packet</button>
      <button onClick={() => onShowReport("Azari Trial", "/api/benchmarks/azari-continuity-trial")} disabled={busy}>Azari Trial</button>
    </div>
    {reportPreview ? <section className="reportPreview"><h4>{reportPreview.title}</h4><pre className="patchPreview">{reportPreview.content}</pre></section> : <p className="muted">Nothing generated yet. Pick one button above and the preview will appear here.</p>}
  </Panel>;
  return <Panel title="Settings / Integrations">
    <section className="folderConnect">
      <div>
        <h4>Local Folder</h4>
        <p className="muted">Select a folder snapshot or scan a local path. I will index useful files, create a draft review, and wait for approval before adding memory.</p>
      </div>
      <div className="folderControls">
        <label className="filePicker">
          Select folder snapshot
          <input
            type="file"
            multiple
            // Browser-supported folder picker attributes.
            {...{ webkitdirectory: "", directory: "" }}
            onChange={(event) => {
              onUploadBrowserFolder(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
            disabled={busy}
          />
        </label>
        <div className="pathScan">
          <input placeholder="C:\Users\you\Projects\example" value={folderPath} onChange={(event) => setFolderPath(event.target.value)} />
          <button onClick={onScanLocalPath} disabled={busy || !folderPath.trim()}>Scan path</button>
        </div>
      </div>
      <p className="folderStatus">{folderSelectionStatus}</p>
      <RecordList items={overview.folderSnapshots.map((item) => ({
        title: item.folder_path,
        meta: `${item.source} · ${item.file_count} files`,
        body: `${item.summary} Extensions: ${item.tracked_extensions.join(", ") || "none"}`
      }))} />
    </section>
    <div className="integrationGrid">
      {["GitHub", "Local folders", "Markdown notes", "Google Docs", "Discord exports", "ChatGPT exports", "Email", "Calendar", "Notion", "Trello", "Obsidian"].map((item) => <span key={item}>{item}</span>)}
    </div>
    <p className="muted">Integration extension points are reserved for later builds.</p>
  </Panel>;
}

function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="panel"><div className="panelHeader"><h3>{title}</h3>{action}</div>{children}</section>;
}

function List({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return <ul>{items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>;
}

function RecordList({ items }: { items: { title: string; meta: string; body: string }[] }) {
  if (!items.length) return <p className="muted">Nothing accepted here yet.</p>;
  return <div className="recordList">{items.map((item, index) => (
    <article key={`${item.title}-${index}`}>
      <div><strong>{item.title}</strong><span>{item.meta}</span></div>
      <p>{item.body}</p>
    </article>
  ))}</div>;
}

function MemoryPanel({
  memory,
  statusFilter,
  setStatusFilter,
  typeFilter,
  setTypeFilter,
  search,
  setSearch,
  onArchive,
  onRestore,
  busy
}: {
  memory: ProjectMemory | null;
  statusFilter: "active" | "archived" | "all";
  setStatusFilter: (value: "active" | "archived" | "all") => void;
  typeFilter: "all" | MemoryRecordType;
  setTypeFilter: (value: "all" | MemoryRecordType) => void;
  search: string;
  setSearch: (value: string) => void;
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  busy: boolean;
}) {
  const types: Array<"all" | MemoryRecordType> = ["all", "event", "decision", "concept", "branch", "task", "drift", "snapshot", "check", "signal", "workflow"];
  const searchText = search.trim().toLowerCase();
  const matches = (item: MemoryItem) => {
    if (typeFilter !== "all" && item.type !== typeFilter) return false;
    if (!searchText) return true;
    return [item.title, item.body, item.source, item.provenance, item.archived_reason]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(searchText));
  };
  const active = (memory?.active ?? []).filter(matches);
  const pending = (memory?.pending ?? []).filter(matches);
  const archived = (memory?.archived ?? []).filter(matches);
  const visible = statusFilter === "active" ? active : statusFilter === "archived" ? archived : [...active, ...pending, ...archived];

  return <Panel title="Memory">
    <p className="muted">This is what Continuity Layer is remembering for the selected project.</p>
    <p className="helperText">Archive hides a record from active context and packets, but keeps the history. Restore brings it back into active memory.</p>
    <div className="memoryStats">
      <Metric label="Active" value={memory?.counts.active ?? 0} />
      <Metric label="Pending" value={memory?.counts.pending ?? 0} />
      <Metric label="Archived" value={memory?.counts.archived ?? 0} />
      <Metric label="Sources" value={memory?.counts.sources ?? 0} />
    </div>
    <div className="memoryControls">
      <label>
        Status
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as "active" | "archived" | "all")}>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>
      </label>
      <label>
        Type
        <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as "all" | MemoryRecordType)}>
          {types.map((type) => <option key={type} value={type}>{type === "all" ? "All types" : type}</option>)}
        </select>
      </label>
      <label>
        Search
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Source, title, provenance..." />
      </label>
    </div>
    {!memory ? <p className="muted">Select a project to inspect memory.</p> : null}
    {memory && !visible.length ? <p className="muted">No memory records match this filter.</p> : null}
    {statusFilter === "all" ? (
      <div className="memorySections">
        <MemorySection title="Active Memory" items={active} onArchive={onArchive} onRestore={onRestore} busy={busy} />
        <MemorySection title="Pending Drafts" items={pending} onArchive={onArchive} onRestore={onRestore} busy={busy} />
        <MemorySection title="Archived Memory" items={archived} onArchive={onArchive} onRestore={onRestore} busy={busy} />
      </div>
    ) : (
      <div className="memoryGrid">
        {visible.map((item) => <MemoryCard key={`${item.type}-${item.id}`} item={item} onArchive={onArchive} onRestore={onRestore} busy={busy} />)}
      </div>
    )}
  </Panel>;
}

function MemorySection({ title, items, onArchive, onRestore, busy }: {
  title: string;
  items: MemoryItem[];
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  busy: boolean;
}) {
  return <section>
    <h4>{title}</h4>
    {items.length ? <div className="memoryGrid">{items.map((item) => (
      <MemoryCard key={`${item.type}-${item.id}`} item={item} onArchive={onArchive} onRestore={onRestore} busy={busy} />
    ))}</div> : <p className="muted">Nothing here yet.</p>}
  </section>;
}

function MemoryCard({ item, onArchive, onRestore, busy }: {
  item: MemoryItem;
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  busy: boolean;
}) {
  return <article className="memoryCard">
    <div className="memoryCardHeader">
      <strong>{item.title}</strong>
      <span>{item.type} · {item.status}</span>
    </div>
    <p>{item.body || "No summary captured."}</p>
    <div className="memoryMeta">
      <span>{item.source}</span>
      {item.provenance && <span>{item.provenance}</span>}
      <span>{new Date(item.timestamp).toLocaleString()}</span>
      {item.archived_reason && <span>Archived: {item.archived_reason}</span>}
    </div>
    {item.status === "active" && <button className="secondaryButton" onClick={() => onArchive(item)} disabled={busy}>Archive</button>}
    {item.status === "archived" && <button onClick={() => onRestore(item)} disabled={busy}>Restore</button>}
  </article>;
}

createRoot(document.getElementById("root")!).render(<App />);
