import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BenchmarkProfile, ContinuityPacket, DecisionReviewState, DecisionReviewSuggestion, ExtractionDraft, MemoryItem, MemoryRecordType, MemoryRepairPreview, MemoryRepairResult, Project, ProjectCandidate, ProjectCheck, ProjectDiscoveryScanResult, ProjectDiscoveryWarning, ProjectImportResult, ProjectMemory, ProjectOverview, ProjectValidationSummary, WorkflowAuditLane, WorkflowAuditPreset, WorkflowModuleDefinition, WorkflowRun } from "../../shared/types";
import { continuityExplanation, driftExplanation, validationExplanation, workflowEvidenceMeaning } from "../../shared/readability";
import { normalizeStringList } from "../../shared/listNormalization";
import { activateDesktopLicense, api, chooseNativeProjectFolder, deactivateDesktopLicense, getDesktopLicenseState, isTauriRuntime, refreshDesktopLicense, type LicenseState } from "./dataClient";
import { browserFileToPayload, prepareBrowserFolderPayload, selectedFolderName } from "./filePayload";
import { licenseHeadline, shouldShowActivation } from "./licensePresentation";
import "./styles.css";

const tabs = ["Overview", "Decision Review", "Validation", "Memory", "Project Health", "Workflows", "Timeline / History", "Decisions / Why", "Branches", "Tasks", "Drift / Contradictions", "Docs / Copy Warnings", "Reports", "Local Access"];

function SoftwareContinuityApp() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const selectedIdRef = useRef("");
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [memory, setMemory] = useState<ProjectMemory | null>(null);
  const [decisionReview, setDecisionReview] = useState<DecisionReviewState | null>(null);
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
  const [memoryTypeFilter, setMemoryTypeFilter] = useState<"all" | MemoryRecordType | "draft">("all");
  const [memorySearch, setMemorySearch] = useState("");
  const [memoryRepairPreview, setMemoryRepairPreview] = useState<MemoryRepairPreview | null>(null);
  const [memoryQaStatus, setMemoryQaStatus] = useState("Run Continuity QA to check for noisy memory, stale summaries, duplicate source records, and repair options.");
  const [reportPreview, setReportPreview] = useState<{ title: string; content: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [licenseState, setLicenseState] = useState<LicenseState | undefined>();
  const [licenseLoading, setLicenseLoading] = useState(isTauriRuntime());
  const [licenseKey, setLicenseKey] = useState("");

  function clearProjectTransientState() {
    setError("");
    setReportPreview(null);
    setMemoryRepairPreview(null);
    setMemoryQaStatus("Run Continuity QA to check for noisy memory, stale summaries, duplicate source records, and repair options.");
  }

  function setCurrentSelectedId(projectId: string) {
    selectedIdRef.current = projectId;
    setSelectedId(projectId);
  }

  function selectProject(projectId: string, availableProjects = projects) {
    if (!availableProjects.some((project) => project.id === projectId)) return;
    clearProjectTransientState();
    setCurrentSelectedId(projectId);
  }

  async function refreshProjects(selectId?: string, options: { forceSelect?: boolean } = {}) {
    const items = await api<Project[]>("/api/projects");
    setProjects(items);
    const currentId = selectedIdRef.current;
    const currentStillExists = Boolean(currentId && items.some((project) => project.id === currentId));
    const requestedStillExists = Boolean(selectId && items.some((project) => project.id === selectId));
    const requestedId = requestedStillExists ? selectId! : "";
    const nextId = options.forceSelect && requestedStillExists
      ? requestedId
      : currentStillExists
        ? currentId
        : requestedStillExists
          ? requestedId
          : items[0]?.id ?? "";
    if (nextId !== currentId) clearProjectTransientState();
    setCurrentSelectedId(nextId ?? "");
  }

  async function refreshOverview(id = selectedId) {
    if (!id) {
      setOverview(null);
      setMemory(null);
      setDecisionReview(null);
      return;
    }
    try {
      const [nextOverview, nextMemory, nextDecisionReview] = await Promise.all([
        api<ProjectOverview>(`/api/projects/${id}/overview`),
        api<ProjectMemory>(`/api/projects/${id}/memory`),
        api<DecisionReviewState>(`/api/projects/${id}/decision-review`)
      ]);
      if (selectedIdRef.current !== id) return;
      setOverview(nextOverview);
      setMemory(nextMemory);
      setDecisionReview(nextDecisionReview);
    } catch (err) {
      if (selectedIdRef.current === id) {
        setOverview(null);
        setMemory(null);
        setDecisionReview(null);
        await refreshProjects();
      }
      throw err;
    }
  }

  useEffect(() => {
    getDesktopLicenseState().then(setLicenseState).catch((err) => setError(err.message)).finally(() => setLicenseLoading(false));
    refreshProjects().catch((err) => setError(err.message));
    api<WorkflowModuleDefinition[]>("/api/workflows/modules").then((modules) => {
      setWorkflowModules(modules);
      setSelectedWorkflow(modules[0]?.id ?? "pr-reviewer");
    }).catch((err) => setError(err.message));
  }, []);

  async function activateSubscription() {
    if (!licenseKey.trim()) return;
    setBusy(true);
    setError("");
    try {
      setLicenseState(await activateDesktopLicense(licenseKey));
      setLicenseKey("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not activate license");
    } finally {
      setBusy(false);
    }
  }

  async function refreshSubscription() {
    setBusy(true);
    setError("");
    try {
      setLicenseState(await refreshDesktopLicense());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh license");
      setLicenseState(await getDesktopLicenseState());
    } finally {
      setBusy(false);
    }
  }

  async function deactivateSubscription() {
    if (!window.confirm("Deactivate this Continuity Layer license on this computer? Your local project memory will remain on disk.")) return;
    setBusy(true);
    setError("");
    try {
      setLicenseState(await deactivateDesktopLicense());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not deactivate license");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    refreshOverview().catch((err) => setError(err.message));
  }, [selectedId]);

  async function createProject() {
    setBusy(true);
    setError("");
    try {
      const project = await api<Project>("/api/projects", { method: "POST", body: JSON.stringify({ ...newProject, tags: ["demo"] }) });
      await refreshProjects(project.id, { forceSelect: true });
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
      if (nextId) selectProject(nextId, items);
      else {
        setCurrentSelectedId("");
        setOverview(null);
        setMemory(null);
        setDecisionReview(null);
        clearProjectTransientState();
      }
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

  async function approveDecisionSuggestion(suggestion: DecisionReviewSuggestion) {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<DecisionReviewState>(`/api/projects/${overview.project.id}/decision-review/${suggestion.draft_id}/${suggestion.decision_index}/approve`, { method: "POST", body: JSON.stringify({}) });
      setDecisionReview(next);
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
      setActiveTab("Decisions / Why");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not approve decision");
    } finally {
      setBusy(false);
    }
  }

  async function dismissDecisionSuggestion(suggestion: DecisionReviewSuggestion) {
    if (!overview) return;
    const reason = window.prompt("Why should this not become project rationale?", "Not an actual project decision.");
    if (reason === null) return;
    setBusy(true);
    setError("");
    try {
      const next = await api<DecisionReviewState>(`/api/projects/${overview.project.id}/decision-review/${suggestion.draft_id}/${suggestion.decision_index}/dismiss`, { method: "POST", body: JSON.stringify({ reason }) });
      setDecisionReview(next);
      await refreshOverview(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not dismiss decision");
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
      await refreshProjects(result.project.id, { forceSelect: true });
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
      await refreshProjects(result.project.id, { forceSelect: true });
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
      setActiveTab("Local Access");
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

  async function acceptSourceMemory(item: MemoryItem) {
    if (!overview || item.type !== "source") return;
    setBusy(true);
    setError("");
    try {
      const next = await api<ProjectMemory>(`/api/projects/${overview.project.id}/memory/source/${item.id}/accept`, { method: "POST", body: JSON.stringify({}) });
      setMemory(next);
      await refreshOverview(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept source memory");
    } finally {
      setBusy(false);
    }
  }

  async function dismissDraft(item: MemoryItem) {
    if (!overview || item.type !== "draft") return;
    setBusy(true);
    setError("");
    try {
      const next = await api<ProjectMemory>(`/api/projects/${overview.project.id}/drafts/${item.id}/dismiss`, { method: "POST", body: JSON.stringify({ reason: "Dismissed from Memory tab." }) });
      setMemory(next);
      await refreshOverview(overview.project.id);
      setMemoryQaStatus("Draft dismissed. It is preserved in archived memory and removed from active review pressure.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not dismiss draft");
    } finally {
      setBusy(false);
    }
  }

  async function runContinuityQa() {
    if (!overview) return;
    setBusy(true);
    setError("");
    setMemoryQaStatus("Running Continuity QA. I am checking memory quality and preparing a repair preview.");
    try {
      await api<WorkflowRun>(`/api/projects/${overview.project.id}/workflows/continuity-qa/run`, { method: "POST", body: JSON.stringify({}) });
      const preview = await api<MemoryRepairPreview>(`/api/projects/${overview.project.id}/memory/repair-preview`);
      setMemoryRepairPreview(preview);
      await refreshOverview(overview.project.id);
      setActiveTab("Memory");
      setMemoryQaStatus(preview.actions.length ? `Continuity QA found ${preview.actions.length} possible repair action${preview.actions.length === 1 ? "" : "s"}. Review them before applying.` : "Continuity QA did not find obvious memory flood repairs.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not run Continuity QA";
      setError(message);
      setMemoryQaStatus(`${message} No project files were changed.`);
    } finally {
      setBusy(false);
    }
  }

  async function applyMemoryRepair() {
    if (!overview || !memoryRepairPreview?.actions.length) return;
    const confirmed = window.confirm(`Apply ${memoryRepairPreview.actions.length} Continuity Layer memory repair action${memoryRepairPreview.actions.length === 1 ? "" : "s"}? This will not touch source files.`);
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<MemoryRepairResult>(`/api/projects/${overview.project.id}/memory/repair-apply`, { method: "POST", body: JSON.stringify({}) });
      setMemory(result.memory);
      setMemoryRepairPreview(null);
      await refreshOverview(overview.project.id);
      await refreshProjects(overview.project.id);
      setMemoryQaStatus(`Applied ${result.applied_actions.length} memory repair action${result.applied_actions.length === 1 ? "" : "s"}. Archived/dismissed records are preserved in history.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply memory repair");
    } finally {
      setBusy(false);
    }
  }

  async function refreshValidation() {
    if (!overview) return;
    setBusy(true);
    setError("");
    try {
      await api<ProjectValidationSummary>(`/api/projects/${overview.project.id}/validation/refresh`, { method: "POST", body: JSON.stringify({}) });
      await refreshOverview(overview.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh validation");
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
      setActiveTab("Local Access");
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
    drift: overview.driftWarnings.length,
    docsWarnings: overview.signals.filter((item) => item.signal_type === "docs-warning").length
  } : { decisions: 0, branches: 0, tasks: 0, drift: 0, docsWarnings: 0 }, [overview]);
  const readOnly = Boolean(licenseState?.read_only);

  if (licenseLoading) return <LicenseLoading />;
  if (isTauriRuntime() && shouldShowActivation(licenseState)) {
    return <ActivationScreen state={licenseState!} licenseKey={licenseKey} setLicenseKey={setLicenseKey} busy={busy} error={error} onActivate={activateSubscription} />;
  }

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
          <button onClick={createProject} disabled={busy || readOnly || !newProject.name.trim()}>Create project</button>
        </section>
        <nav className="projectList" aria-label="Projects">
          {projects.map((project) => (
            <button className={project.id === selectedId ? "selected" : ""} key={project.id} onClick={() => selectProject(project.id)}>
              <strong>{project.name}</strong>
              <span>{project.status} · health {project.health_score || "refresh needed"}</span>
            </button>
          ))}
        </nav>
      </aside>

      <section className="workspace">
        {error && <div className="error">{error}</div>}
        {licenseState && <LicenseBanner state={licenseState} busy={busy} onRefresh={refreshSubscription} onDeactivate={deactivateSubscription} />}
        <section className="onboardingPanel">
          <div>
            <p className="eyebrow">Project onboarding</p>
            <h3>{isTauriRuntime() ? "Add a project folder" : "Add a project folder or single file"}</h3>
            <p className="muted">Build shared project memory for humans and AI agents: scan a project, track decisions and drift, then hand assistants compact continuity packets instead of re-explaining the whole project.</p>
            <p className="helperText">{isTauriRuntime() ? "Pick a folder first. Continuity Layer will inspect it, explain what it found, and wait for you before saving suggested project memory." : "Pick a folder or file first. Continuity Layer will inspect it, explain what it found, and wait for you before saving suggested project memory."}</p>
          </div>
          <div className="launchTrust">
            <span>Local-first SQLite memory</span>
            <span>Agent updates create drafts</span>
            <span>Detected checks are not auto-run</span>
            <span>No silent file mutation</span>
          </div>
          <div className="onboardingActions">
            {isTauriRuntime() ? (
              <button className="filePicker nativePicker" onClick={addProjectFolder} disabled={busy || readOnly}>Add Project Folder</button>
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
                  disabled={busy || readOnly}
                />
              </label>
            )}
            {!isTauriRuntime() && <label className="filePicker secondaryPicker">
              Add Single File
              <input
                type="file"
                accept=".md,.txt,.json,.ts,.tsx,.js,.jsx,.css,.html,.py,.rs,.go,.java,.cs,.yaml,.yml,.toml,.sql"
                onChange={(event) => {
                  addFile(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
                disabled={busy || readOnly}
              />
            </label>}
            <div className="pathScan">
              <input placeholder="C:\Users\you\Projects" value={scanRootPath} onChange={(event) => setScanRootPath(event.target.value)} />
              <button onClick={scanProjectsFromPath} disabled={busy || readOnly || !scanRootPath.trim()}>Scan path</button>
            </div>
          </div>
          <p className="folderStatus">{scanStatus}</p>
          {!isTauriRuntime() && <section className="agentAccessCallout">
            <div>
              <p className="eyebrow">Agent access</p>
              <h4>Give Codex, Claude, Cursor-style tools, or local agents compact project context.</h4>
              <p className="muted">Use continuity packets, relevant decisions, detected checks, and draft-only agent updates through the local API, CLI, or MCP server.</p>
            </div>
            <div className="agentCommands">
              <code>npm run continuity -- packet --project "Project name" --budget small</code>
              <code>npm run mcp</code>
            </div>
          </section>}
          {scanWarnings.length > 0 && (
            <div className="scanWarnings">
              {scanWarnings.map((warning) => <p key={`${warning.code}-${warning.message}`} className={warning.severity === "warning" ? "scanWarning strong" : "scanWarning"}>{warning.warning_explanation ?? warning.message}</p>)}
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
                busy={busy || readOnly}
              />)}
            </div>
          )}
          {!busy && !candidates.length && scanWarnings.some((warning) => warning.code === "no-candidates") && (
            <p className="muted">{isTauriRuntime() ? "Try choosing the repository root or a parent folder that contains project folders." : "Try choosing the repository root, a parent folder that contains project folders, or a README/config file with Add Single File."}</p>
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
                  <Metric label="Drift Spots" value={counts.drift} />
                  <Metric label="Docs Warnings" value={counts.docsWarnings} />
                </div>
                <button className="dangerButton" onClick={deleteSelectedProject} disabled={busy || readOnly}>Delete project</button>
              </div>
            </header>

            <section className="intake">
              <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Paste a project summary, update, chat log excerpt, repo note, or decision context..." />
              <div className="intakeActions">
                <span>I will read this update, suggest memory changes, and wait for review before saving them.</span>
                <button onClick={submitUpdate} disabled={busy || readOnly || !note.trim()}>Extract update</button>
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

            <ViewErrorBoundary viewKey={`${overview.project.id}:${activeTab}`}>
              <TabContent
                tab={activeTab}
                overview={overview}
                memory={memory}
                decisionReview={decisionReview}
                onApproveDecision={approveDecisionSuggestion}
                onDismissDecision={dismissDecisionSuggestion}
                onGenerateHealth={generateHealth}
                onRefreshValidation={refreshValidation}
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
                onAcceptSourceMemory={acceptSourceMemory}
                onDismissDraft={dismissDraft}
                onRunContinuityQa={runContinuityQa}
                onApplyMemoryRepair={applyMemoryRepair}
                memoryRepairPreview={memoryRepairPreview}
                memoryQaStatus={memoryQaStatus}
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
            </ViewErrorBoundary>
          </>
        )}
      </section>
    </main>
  );
}

function Metric({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong>{hint && <small>{hint}</small>}</div>;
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
  decisionReview,
  onApproveDecision,
  onDismissDecision,
  onGenerateHealth,
  onRefreshValidation,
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
  onAcceptSourceMemory,
  onDismissDraft,
  onRunContinuityQa,
  onApplyMemoryRepair,
  memoryRepairPreview,
  memoryQaStatus,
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
  decisionReview: DecisionReviewState | null;
  onApproveDecision: (suggestion: DecisionReviewSuggestion) => void;
  onDismissDecision: (suggestion: DecisionReviewSuggestion) => void;
  onGenerateHealth: () => void;
  onRefreshValidation: () => void;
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
  onAcceptSourceMemory: (item: MemoryItem) => void;
  onDismissDraft: (item: MemoryItem) => void;
  onRunContinuityQa: () => void;
  onApplyMemoryRepair: () => void;
  memoryRepairPreview: MemoryRepairPreview | null;
  memoryQaStatus: string;
  memoryStatusFilter: "active" | "archived" | "all";
  setMemoryStatusFilter: (value: "active" | "archived" | "all") => void;
  memoryTypeFilter: "all" | MemoryRecordType | "draft";
  setMemoryTypeFilter: (value: "all" | MemoryRecordType | "draft") => void;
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
  if (tab === "Decision Review") {
    return <DecisionReviewPanel review={decisionReview} onApprove={onApproveDecision} onDismiss={onDismissDecision} busy={busy} />;
  }
  if (tab === "Validation") {
    return <ValidationPanel overview={overview} onRefreshValidation={onRefreshValidation} busy={busy} />;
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
      onAcceptSource={onAcceptSourceMemory}
      onDismissDraft={onDismissDraft}
      onRunContinuityQa={onRunContinuityQa}
      onApplyMemoryRepair={onApplyMemoryRepair}
      repairPreview={memoryRepairPreview}
      qaStatus={memoryQaStatus}
      busy={busy}
    />;
  }
  if (tab === "Project Health") {
    const report = overview.latestHealthReport;
    const healthIsStale = Boolean(report && report.health_model_version !== "health-v3");
    const activeDriftCount = report?.active_drift_count ?? overview.driftWarnings.length;
    const docsWarningCount = report?.docs_warning_count ?? overview.signals.filter((item) => item.signal_type === "docs-warning").length;
    const validationIssueCount = report?.validation_issue_count ?? (overview.validationSummary && ["failing", "stale", "needs-setup"].includes(overview.validationSummary.status) ? 1 : 0);
    const healthBlockers = normalizeStringList(report?.health_blockers);
    const recommendations = normalizeStringList(report?.recommendations);
    return <Panel title="Project Health" action={<button onClick={onGenerateHealth} disabled={busy}>Generate health report</button>}>
      {report ? (
        <>
          {healthIsStale && <p className="scanWarning strong">Refresh needed: this score was made with an older model. Treat it as a hint, not current truth, until you generate a fresh report.</p>}
          <div className="scoreGrid">
            <Metric label="Continuity Score" value={report.continuity_score} hint={report.health_interpretation ?? continuityExplanation(report.continuity_score)} />
            <Metric label="Drift Spots" value={activeDriftCount} hint="Count of active drift records. This is the number to use when asking how many drift spots exist." />
            <Metric label="Drift Risk Score" value={report.drift_score} hint={report.drift_interpretation ?? driftExplanation(report.drift_score)} />
            <Metric label="Docs / Copy Warnings" value={docsWarningCount} hint="Docs/copy warnings are tracked separately so product wording does not inflate drift." />
            <Metric label="Validation Issues" value={validationIssueCount} hint="Count of current validation states that need attention." />
            <Metric label="Unresolved Branches" value={report.unresolved_branch_count} hint="Open branches that need a decision, merge, pause, or archive." />
            <Metric label="Blocked" value={report.blocked_task_count} hint={report.blocked_task_count ? "Blocked tasks are work items that cannot move until something is resolved." : "No blocked tasks are currently recorded."} />
            <Metric label="Contradictions" value={report.contradiction_count} hint={report.contradiction_count ? "These are accepted warnings that explicitly mention conflict, contradiction, or divergence." : "No accepted conflict or contradiction warnings are currently recorded."} />
          </div>
          <p className="helperText">Generated {new Date(report.timestamp).toLocaleString()} · model {report.health_model_version || "legacy"}</p>
          <p className="helperText">{report.result_meaning ?? "Health is a review guide based on accepted memory. It does not prove tests pass."}</p>
          <p>{report.summary}</p>
          {healthBlockers.length ? <>
            <h4>What Prevents 100</h4>
            <List items={healthBlockers} empty="No health blockers." />
          </> : null}
          <List items={recommendations} empty="No recommendations." />
        </>
      ) : <p>No health report generated yet.</p>}
      <h4>Validation Summary</h4>
      {overview.validationSummary ? <RecordList items={[{ title: overview.validationSummary.status, meta: overview.validationSummary.primary_command || "No primary command", body: overview.validationSummary.validation_interpretation ?? validationExplanation(overview.validationSummary) }]} /> : <p className="muted">No validation summary yet.</p>}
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
                  <p className="helperText">{finding.result_meaning ?? workflowEvidenceMeaning(finding)}</p>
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
  if (tab === "Decisions / Why") return <Panel title="Decisions / Why Memory">
    <p className="helperText">These are approved why-layer decisions. Use Decision Review to approve or dismiss new suggestions one at a time.</p>
    <RecordList items={overview.decisions.map((item) => ({ title: item.decision, meta: `confidence ${item.confidence}`, body: item.rationale }))} />
  </Panel>;
  if (tab === "Branches") return <Panel title="Branches"><RecordList items={overview.branches.map((item) => ({ title: item.branch_name, meta: item.status, body: item.current_summary }))} /></Panel>;
  if (tab === "Tasks") return <Panel title="Tasks"><RecordList items={overview.tasks.map((item) => ({ title: item.task, meta: `${item.status} · priority ${item.priority}`, body: item.rationale || item.blocker_reason }))} /></Panel>;
  if (tab === "Drift / Contradictions") return <Panel title="Drift / Contradictions"><RecordList items={overview.driftWarnings.map((item) => ({ title: item.drift_type, meta: `severity ${item.severity}`, body: `${item.description} ${item.suggested_review}` }))} /></Panel>;
  if (tab === "Docs / Copy Warnings") return <Panel title="Docs / Copy Warnings">
    <p className="helperText">Docs and product-copy warnings are separate from true drift. They are useful review signals, but they do not count as active drift spots.</p>
    <RecordList items={overview.signals.filter((item) => item.signal_type === "docs-warning").map((item) => ({ title: item.label, meta: `severity ${item.severity}`, body: `${item.description} Source: ${item.source}` }))} />
  </Panel>;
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
  return <Panel title="Local Project Access">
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
    <p className="muted">Future integrations will be added carefully after the local project flow stays stable.</p>
  </Panel>;
}

function ValidationPanel({ overview, onRefreshValidation, busy }: { overview: ProjectOverview; onRefreshValidation: () => void; busy: boolean }) {
  const summary = overview.validationSummary;
  const groups = groupChecks(overview.checks);
  return <Panel title="Validation" action={<button onClick={onRefreshValidation} disabled={busy}>Refresh validation</button>}>
    <p className="helperText">Validation memory is consolidated here so repeated checks do not flood project memory. Commands are recommended only; Continuity Layer does not run them automatically.</p>
    <div className="scoreGrid">
      <Metric label="Status" value={statusScore(summary?.status)} />
      <Metric label="Checks" value={overview.checks.length} />
      <Metric label="Tests" value={groups.test.length} />
      <Metric label="Validation" value={groups.validation.length} />
    </div>
    <section className="recordList">
      <article>
        <div><strong>{summary?.status ?? "unknown"}</strong><span>{summary?.updated_at ? new Date(summary.updated_at).toLocaleString() : "not refreshed"}</span></div>
        <p>{summary?.validation_interpretation ?? validationExplanation(summary)}</p>
        <p>{summary?.primary_command ? `Recommended next command: ${summary.primary_command}` : "No primary verification command detected yet."}</p>
        {summary?.last_failure_summary && <p><strong>Last issue:</strong> {summary.last_failure_summary}</p>}
      </article>
    </section>
    {(["validation", "test", "build", "lint", "typecheck", "run", "unknown"] as ProjectCheck["check_type"][]).map((type) => (
      <section key={type}>
        <h4>{type}</h4>
        <RecordList items={groups[type].map((item) => ({ title: item.command, meta: `${Math.round(item.confidence * 100)}% confidence`, body: `Source: ${item.source}` }))} />
      </section>
    ))}
  </Panel>;
}

function statusScore(status: ProjectValidationSummary["status"] | undefined) {
  if (status === "passing") return 100;
  if (status === "failing") return 0;
  if (status === "stale") return 45;
  if (status === "needs-setup") return 25;
  return 50;
}

function groupChecks(checks: ProjectCheck[]) {
  const groups: Record<ProjectCheck["check_type"], ProjectCheck[]> = { test: [], build: [], lint: [], typecheck: [], validation: [], run: [], unknown: [] };
  checks.forEach((check) => groups[check.check_type].push(check));
  return groups;
}

function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="panel"><div className="panelHeader"><h3>{title}</h3>{action}</div>{children}</section>;
}

class ViewErrorBoundary extends React.Component<{ children: React.ReactNode; viewKey: string }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(previous: { viewKey: string }) {
    if (previous.viewKey !== this.props.viewKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <section className="panel viewError">
      <h3>This view hit a rendering error.</h3>
      <p>Your project files were not changed. Try reloading the app, switching tabs, or generating the report again after refresh.</p>
      <button onClick={() => window.location.reload()}>Reload app</button>
    </section>;
  }
}

function List({ items, empty }: { items: unknown; empty: string }) {
  const normalized = normalizeStringList(items);
  if (!normalized.length) return <p className="muted">{empty}</p>;
  return <ul>{normalized.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>;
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

function DecisionReviewPanel({
  review,
  onApprove,
  onDismiss,
  busy
}: {
  review: DecisionReviewState | null;
  onApprove: (suggestion: DecisionReviewSuggestion) => void;
  onDismiss: (suggestion: DecisionReviewSuggestion) => void;
  busy: boolean;
}) {
  return <Panel title="Decision Review">
    <p className="helperText">This is where Continuity Layer learns why. Approving a decision saves the rationale, tradeoffs, and reversal conditions. Dismissing teaches it not to treat that suggestion as project memory.</p>
    <div className="memoryStats">
      <Metric label="Accepted" value={review?.accepted_decision_count ?? 0} />
      <Metric label="Pending" value={review?.pending_decision_count ?? 0} />
      <Metric label="Dismissed" value={review?.dismissed_decision_count ?? 0} />
      <Metric label="Issues" value={review?.groups.length ?? 0} />
    </div>
    {!review ? <p className="muted">Select a project to review decision suggestions.</p> : null}
    {review && !review.groups.length ? <p className="muted">No pending decision suggestions. Add an update or scan a project to create reviewable why-layer drafts.</p> : null}
    <div className="recordList decisionReviewList">
      {review?.groups.map((group) => (
        <article key={group.issue_key} className="decisionGroup">
          <div>
            <strong>{group.issue_title}</strong>
            <span>{group.suggestions.length} suggestion{group.suggestions.length === 1 ? "" : "s"}</span>
          </div>
          {group.suggestions.map((suggestion) => (
            <section key={`${suggestion.draft_id}-${suggestion.decision_index}`} className="decisionSuggestion">
              <div className="memoryMeta">
                <span>{suggestion.source}</span>
                <span>draft {suggestion.draft_id.slice(0, 8)}</span>
                <span>{new Date(suggestion.created_at).toLocaleString()}</span>
                <span>confidence {suggestion.decision.confidence}</span>
              </div>
              <h4>{suggestion.decision.decision}</h4>
              <p>{suggestion.decision.rationale || "No rationale captured."}</p>
              {suggestion.decision.served_goal && <p><strong>Served goal:</strong> {suggestion.decision.served_goal}</p>}
              <div className="decisionDetails">
                <section>
                  <strong>Constraints</strong>
                  <List items={suggestion.decision.constraints ?? []} empty="No constraints captured." />
                </section>
                <section>
                  <strong>Tradeoffs</strong>
                  <List items={suggestion.decision.tradeoffs ?? []} empty="No tradeoffs captured." />
                </section>
                <section>
                  <strong>Alternatives</strong>
                  <List items={suggestion.decision.alternatives_considered ?? []} empty="No alternatives captured." />
                </section>
                <section>
                  <strong>Failed paths</strong>
                  <List items={suggestion.decision.failed_paths ?? []} empty="No failed paths captured." />
                </section>
                <section>
                  <strong>Reversal conditions</strong>
                  <List items={suggestion.decision.reversal_conditions ?? []} empty="No reversal conditions captured." />
                </section>
              </div>
              <div className="workflowActions">
                <button onClick={() => onApprove(suggestion)} disabled={busy}>Approve decision</button>
                <button className="secondaryButton" onClick={() => onDismiss(suggestion)} disabled={busy}>Dismiss decision</button>
              </div>
            </section>
          ))}
        </article>
      ))}
    </div>
  </Panel>;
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
  onAcceptSource,
  onDismissDraft,
  onRunContinuityQa,
  onApplyMemoryRepair,
  repairPreview,
  qaStatus,
  busy
}: {
  memory: ProjectMemory | null;
  statusFilter: "active" | "archived" | "all";
  setStatusFilter: (value: "active" | "archived" | "all") => void;
  typeFilter: "all" | MemoryRecordType | "draft";
  setTypeFilter: (value: "all" | MemoryRecordType | "draft") => void;
  search: string;
  setSearch: (value: string) => void;
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  onAcceptSource: (item: MemoryItem) => void;
  onDismissDraft: (item: MemoryItem) => void;
  onRunContinuityQa: () => void;
  onApplyMemoryRepair: () => void;
  repairPreview: MemoryRepairPreview | null;
  qaStatus: string;
  busy: boolean;
}) {
  const types: Array<"all" | MemoryRecordType | "draft"> = ["all", "draft", "event", "decision", "concept", "branch", "task", "drift", "snapshot", "check", "signal", "workflow", "source"];
  const searchText = search.trim().toLowerCase();
  const matches = (item: MemoryItem) => {
    if (typeFilter !== "all" && item.type !== typeFilter) return false;
    if (!searchText) return true;
    return [item.title, item.body, item.source, item.provenance, item.archived_reason]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(searchText));
  };
  const core = (memory?.groups?.core ?? memory?.active ?? []).filter(matches);
  const source = (memory?.groups?.source ?? []).filter(matches);
  const operational = (memory?.groups?.operational ?? []).filter(matches);
  const active = [...core, ...source].filter(matches);
  const pending = (memory?.groups?.pending ?? memory?.pending ?? []).filter(matches);
  const archived = (memory?.groups?.archived ?? memory?.archived ?? []).filter(matches);
  const visible = statusFilter === "active" ? active : statusFilter === "archived" ? archived : [...active, ...pending, ...archived];

  return <Panel title="Memory">
    <p className="muted">This is what Continuity Layer is remembering for the selected project.</p>
    <p className="helperText">Archive hides a record from active context and packets, but keeps the history. Restore brings it back into active memory.</p>
    <section className="workflowRunner memoryQaRunner">
      <div>
        <h4>Continuity QA</h4>
        <p className="helperText">This checks for memory floods, stale summaries, fixture-derived checks, noisy drafts, and duplicate source summaries. Reviewed repairs only change Continuity Layer SQLite memory, preserve archived history, and never touch source files.</p>
      </div>
      <div className="intakeActions">
        <span>{qaStatus}</span>
        <button onClick={onRunContinuityQa} disabled={busy}>Run Continuity QA</button>
      </div>
      {repairPreview && (
        <div className="repairPreview">
          <strong>{repairPreview.summary}</strong>
          {repairPreview.actions.length ? <RecordList items={repairPreview.actions.map((action) => ({ title: action.title, meta: `${action.action_type} · ${action.severity}`, body: action.description }))} /> : null}
          {repairPreview.actions.length ? <button onClick={onApplyMemoryRepair} disabled={busy}>Apply reviewed memory repair</button> : null}
        </div>
      )}
    </section>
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
        <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as "all" | MemoryRecordType | "draft")}>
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
        <MemorySection title="Core Memory" items={core} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
        <MemorySection title="Source Summaries" items={source} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
        <MemorySection title="Operational Evidence" items={operational} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
        <MemorySection title="Pending Review" items={pending} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
        <MemorySection title="Archived Memory" items={archived} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
      </div>
    ) : (
      <div className="memoryGrid">
        {visible.map((item) => <MemoryCard key={`${item.type}-${item.id}`} item={item} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />)}
      </div>
    )}
  </Panel>;
}

function MemorySection({ title, items, onArchive, onRestore, onAcceptSource, onDismissDraft, busy }: {
  title: string;
  items: MemoryItem[];
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  onAcceptSource: (item: MemoryItem) => void;
  onDismissDraft: (item: MemoryItem) => void;
  busy: boolean;
}) {
  return <section>
    <h4>{title}</h4>
    {items.length ? <div className="memoryGrid">{items.map((item) => (
        <MemoryCard key={`${item.type}-${item.id}`} item={item} onArchive={onArchive} onRestore={onRestore} onAcceptSource={onAcceptSource} onDismissDraft={onDismissDraft} busy={busy} />
    ))}</div> : <p className="muted">Nothing here yet.</p>}
  </section>;
}

function MemoryCard({ item, onArchive, onRestore, onAcceptSource, onDismissDraft, busy }: {
  item: MemoryItem;
  onArchive: (item: MemoryItem) => void;
  onRestore: (item: MemoryItem) => void;
  onAcceptSource: (item: MemoryItem) => void;
  onDismissDraft: (item: MemoryItem) => void;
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
    {item.status === "pending" && item.type === "source" && <button onClick={() => onAcceptSource(item)} disabled={busy}>Accept source summary</button>}
    {item.status === "pending" && item.type === "source" && <button className="secondaryButton" onClick={() => onArchive(item)} disabled={busy}>Archive source summary</button>}
    {item.status === "pending" && item.type === "draft" && <button className="secondaryButton" onClick={() => onDismissDraft(item)} disabled={busy}>Dismiss draft</button>}
    {item.status === "active" && <button className="secondaryButton" onClick={() => onArchive(item)} disabled={busy}>Archive</button>}
    {item.status === "archived" && <button onClick={() => onRestore(item)} disabled={busy}>Restore</button>}
  </article>;
}

function LicenseLoading() {
  return <main className="licenseShell">
    <section className="licensePanel">
      <p className="eyebrow">Continuity Layer</p>
      <h1>Checking subscription</h1>
      <p className="muted">Your project files and Continuity Layer memory stay on this computer.</p>
    </section>
  </main>;
}

function ActivationScreen({ state, licenseKey, setLicenseKey, busy, error, onActivate }: {
  state: LicenseState;
  licenseKey: string;
  setLicenseKey: (value: string) => void;
  busy: boolean;
  error: string;
  onActivate: () => void;
}) {
  return <main className="licenseShell">
    <section className="licensePanel">
      <p className="eyebrow">Continuity Layer Subscription</p>
      <h1>Activate your local workspace</h1>
      <p>{state.message}</p>
      <p className="helperText">Your scans, project files, reports, and SQLite memory remain local. Activation sends only license metadata to Lemon Squeezy.</p>
      {error && <div className="error">{error}</div>}
      <label>
        License key
        <input autoFocus type="password" autoComplete="off" placeholder="Paste the key from your receipt" value={licenseKey} onChange={(event) => setLicenseKey(event.target.value)} />
      </label>
      <div className="licenseActions">
        <button onClick={onActivate} disabled={busy || !licenseKey.trim()}>Activate license</button>
        <a className="secondaryButton" href={state.buy_url} target="_blank" rel="noreferrer">Buy subscription</a>
      </div>
      <p className="helperText">One subscription activates up to two computers. Temporary network outages receive a seven-day offline grace period.</p>
    </section>
  </main>;
}

function LicenseBanner({ state, busy, onRefresh, onDeactivate }: {
  state: LicenseState;
  busy: boolean;
  onRefresh: () => void;
  onDeactivate: () => void;
}) {
  const attention = state.read_only || state.mode === "offline-grace";
  return <section className={attention ? "licenseBanner attention" : "licenseBanner"}>
    <div>
      <strong>{licenseHeadline(state)}</strong>
      <p>{state.message}{state.mode === "offline-grace" ? ` ${state.grace_days_remaining ?? 0} day(s) remaining.` : ""}</p>
    </div>
    {state.mode !== "founder" && <div className="licenseActions">
      {state.read_only && <a className="secondaryButton" href={state.buy_url} target="_blank" rel="noreferrer">Renew subscription</a>}
      <button onClick={onRefresh} disabled={busy}>Refresh license</button>
      <button className="secondaryButton" onClick={onDeactivate} disabled={busy}>Deactivate device</button>
    </div>}
  </section>;
}

const softwareContinuityMode = window.location.pathname.startsWith("/continuity") || window.location.pathname.startsWith("/software");
const RedlineApp = lazy(() => import("./electricalApp"));

createRoot(document.getElementById("root")!).render(
  softwareContinuityMode
    ? <SoftwareContinuityApp />
    : <Suspense fallback={<main className="licenseShell"><section className="licensePanel"><h1>Loading Redline</h1></section></main>}><RedlineApp /></Suspense>
);
