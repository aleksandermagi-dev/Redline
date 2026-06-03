#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  api,
  apiBase,
  compactJson,
  generateHealthReport,
  getContextPacketWithMode,
  getDetectedChecks,
  getHealthReport,
  getProjectMemory,
  getProjectOverview,
  getRecentChanges,
  getRelevantDecisions,
  getReviewStatus,
  listProjects,
  recordProjectUpdate,
  recordProjectUpdateById,
  refreshValidation,
  resolveProject,
  scanProjectPath,
  trackCandidate
} from "./continuity-api.mjs";
import { createOfflinePacket, packetToMarkdown, scanOfflineProject } from "./continuity-offline.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const logDir = path.join(os.tmpdir(), "continuity-layer");
const apiLog = path.join(logDir, "api.log");
const apiErr = path.join(logDir, "api.err.log");
const apiPidFile = path.join(logDir, "api.pid");

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      args._.push(item);
      continue;
    }
    const key = item.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function help() {
  return [
    "Continuity Layer CLI",
    "",
    "Usage:",
    "  continuity agent-start --path <project-path> --budget small|medium|large",
    "  continuity packet --project <id-or-name> --budget small|medium|large --mode default|coding-agent",
    "  continuity packet --path <project-path> --offline --budget small|medium|large --mode coding-agent",
    "  continuity update --project <id-or-name> --note <text> --source <agent-name>",
    "  continuity update --path <project-path> --note <text> --source <agent-name>",
    "  continuity session-summary --path <project-path>",
    "  continuity handoff --path <project-path> --out <file.md> [--offline]",
    "  continuity review-status --project <id-or-name>",
    "  continuity review-status --path <project-path>",
    "  continuity doctor",
    "  continuity server status|start|stop|restart [--desktop-db|--db <sqlite-path>]",
    "  continuity projects",
    "  continuity recent --project <id-or-name>",
    "  continuity decisions --project <id-or-name> --topic <text>",
    "  continuity checks --project <id-or-name>",
    "  continuity health --project <id-or-name>",
    "  continuity memory --project <id-or-name>",
    "",
    "Environment:",
    "  CONTINUITY_API_URL=http://127.0.0.1:8787",
    "  PCA_DB_PATH=<sqlite-path>",
    "",
    "Desktop app data:",
    "  continuity server restart --desktop-db"
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] ?? "help";
  let output;

  if (command === "help" || args.help) {
    console.log(help());
    return;
  }
  if (command === "projects") output = await listProjects();
  else if (command === "packet") output = await packetCommand(args);
  else if (command === "agent-start") output = await agentStart(args);
  else if (command === "recent") output = await getRecentChanges(args.project);
  else if (command === "decisions") output = await getRelevantDecisions(args.project, args.topic ?? "");
  else if (command === "checks") output = await getDetectedChecks(args.project);
  else if (command === "health") output = await getHealthReport(args.project);
  else if (command === "memory") output = await getProjectMemory(args.project);
  else if (command === "update") output = await updateCommand(args);
  else if (command === "session-summary") output = await sessionSummary(args);
  else if (command === "handoff") output = await handoff(args);
  else if (command === "review-status") output = await reviewStatus(args);
  else if (command === "doctor") output = await doctor();
  else if (command === "server") output = await serverCommand(args._[1] ?? "status", args);
  else throw new Error(`Unknown command: ${command}`);

  console.log(typeof output === "string" ? output : compactJson(output));
}

async function packetCommand(args) {
  const budget = args.budget ?? "medium";
  const mode = args.mode ?? "default";
  if (args.path && args.offline) return createOfflinePacket(args.path, { budget, mode });
  if (args.path && !args.offline) {
    const project = await resolveProjectByPath(args.path);
    return getContextPacketWithMode(project.id, budget, mode);
  }
  return getContextPacketWithMode(args.project, budget, mode);
}

async function agentStart(args) {
  if (!args.path) throw new Error("agent-start requires --path <project-path>.");
  const budget = args.budget ?? "small";
  const mode = args.mode ?? "coding-agent";
  try {
    const project = await resolveOrTrackPath(args.path);
    await refreshValidation(project.id).catch(() => null);
    await generateHealthReport(project.id).catch(() => null);
    const packet = await getContextPacketWithMode(project.id, budget, mode);
    return { agent_start: true, project, packet };
  } catch (error) {
    if (!isApiConnectionError(error)) throw error;
    return {
      agent_start: true,
      api_available: false,
      retry: retryAdvice(args.path),
      packet: createOfflinePacket(args.path, { budget, mode })
    };
  }
}

async function updateCommand(args) {
  if (args.path) {
    try {
      const project = await resolveProjectByPath(args.path);
      const result = await recordProjectUpdateById(project.id, args.note, args.source ?? "agent-cli");
      return { project, review_required: result.review_required, result };
    } catch (error) {
      if (isApiConnectionError(error)) return { queued: false, review_required: true, error: String(error.message ?? error), retry: retryAdvice(args.path, "update") };
      throw error;
    }
  }
  return recordProjectUpdate(args.project, args.note, args.source ?? "agent-cli");
}

async function sessionSummary(args) {
  if (!args.path) throw new Error("session-summary requires --path <project-path>.");
  const offline = createOfflinePacket(args.path, { budget: "small", mode: "coding-agent" });
  try {
    const project = await resolveProjectByPath(args.path);
    const overview = await getProjectOverview(project.id);
    return {
      project: project.name,
      source: "continuity-memory-with-current-scan",
      changed_files: offline.changed_files,
      latest_changes: overview.events.slice(0, 5).map((event) => event.summary),
      detected_checks: offline.detected_checks,
      validation: overview.validationSummary ?? offline.validation_command,
      next_review: overview.latestHealthReport?.health_blockers?.[0] ?? offline.recommended_next_review
    };
  } catch {
    return {
      project: offline.project_name,
      source: "offline-scan-derived",
      summary: offline.summary,
      changed_files: offline.changed_files,
      detected_checks: offline.detected_checks,
      next_review: offline.recommended_next_review
    };
  }
}

async function handoff(args) {
  if (!args.path) throw new Error("handoff requires --path <project-path>.");
  if (!args.out) throw new Error("handoff writes only when --out <file.md> is provided.");
  const packet = args.offline ? createOfflinePacket(args.path, { budget: args.budget ?? "medium", mode: args.mode ?? "coding-agent" }) : await packetCommand({ ...args, mode: args.mode ?? "coding-agent" }).catch(() => createOfflinePacket(args.path, { budget: args.budget ?? "medium", mode: args.mode ?? "coding-agent" }));
  const outputPath = path.resolve(args.out);
  fs.writeFileSync(outputPath, packetToMarkdown(packet), "utf8");
  return { wrote: outputPath, source_files_modified: false, packet_mode: packet.mode, offline_scan_derived: Boolean(packet.offline_scan_derived) };
}

async function reviewStatus(args) {
  try {
    const project = args.path ? await resolveProjectByPath(args.path) : await resolveProject(args.project);
    return getReviewStatus(project.id);
  } catch (error) {
    if (args.path) {
      const offline = createOfflinePacket(args.path, { budget: "small", mode: "coding-agent" });
      return { api_available: false, project_name: offline.project_name, stale_health_report: true, pending_drafts: "unknown", next_action: retryAdvice(args.path).next_command };
    }
    throw error;
  }
}

async function resolveOrTrackPath(projectPath) {
  const existing = await resolveProjectByPath(projectPath).catch(() => null);
  if (existing) return existing;
  const scan = await scanProjectPath(path.resolve(projectPath));
  const candidate = scan.candidates?.[0];
  if (!candidate) throw new Error("No trackable project candidate found for path.");
  const tracked = await trackCandidate(candidate);
  return tracked.project;
}

async function resolveProjectByPath(projectPath) {
  const resolved = path.resolve(projectPath);
  const offline = scanOfflineProject(resolved);
  const projects = await listProjects();
  const matches = [];
  for (const project of projects) {
    if (project.name.toLowerCase() === offline.project_name.toLowerCase() || project.name.toLowerCase() === path.basename(resolved).toLowerCase()) matches.push(project);
    else {
      const overview = await api(`/api/projects/${encodeURIComponent(project.id)}/overview`).catch(() => null);
      if (overview?.folderSnapshots?.some((snapshot) => samePath(snapshot.folder_path, resolved))) matches.push(project);
    }
  }
  const unique = Array.from(new Map(matches.map((project) => [project.id, project])).values());
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) throw new Error(`Path matched multiple projects: ${unique.map((project) => project.name).join(", ")}`);
  throw new Error(`Project not found for path: ${resolved}`);
}

async function doctor() {
  const url = apiBase();
  const parsed = new URL(url);
  const reachable = await api("/api/projects").then(() => true).catch(() => false);
  return {
    api_url: url,
    reachable,
    expected_host: parsed.hostname,
    expected_port: parsed.port || (parsed.protocol === "https:" ? "443" : "80"),
    port_owner: portOwner(parsed.port || "8787"),
    continuity_processes: continuityProcesses(),
    managed_pid_file: apiPidFile,
    logs: { stdout: apiLog, stderr: apiErr, stderr_tail: tail(apiErr) },
    next_command: reachable ? "continuity packet --project <name> --budget small" : "continuity server start"
  };
}

async function serverCommand(action, args = {}) {
  if (action === "status") return doctor();
  if (action === "start") return startServer(args);
  if (action === "stop") return stopServer();
  if (action === "restart") {
    const stopped = await stopServer();
    const started = await startServer(args);
    return { stopped, started };
  }
  throw new Error(`Unknown server command: ${action}`);
}

async function startServer(args = {}) {
  fs.mkdirSync(logDir, { recursive: true });
  if (await api("/api/projects").then(() => true).catch(() => false)) return { started: false, already_running: true, api_url: apiBase() };
  const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const out = fs.openSync(apiLog, "a");
  const err = fs.openSync(apiErr, "a");
  const dbPath = resolveDbPath(args);
  const child = spawn(process.execPath, [tsxCli, "server/src/index.ts"], {
    cwd: repoRoot,
    env: { ...process.env, PORT: new URL(apiBase()).port || "8787", ...(dbPath ? { PCA_DB_PATH: dbPath } : {}) },
    detached: true,
    stdio: ["ignore", out, err],
    windowsHide: true
  });
  child.unref();
  fs.writeFileSync(apiPidFile, String(child.pid), "utf8");
  return { started: true, pid: child.pid, api_url: apiBase(), db_path: dbPath ?? "repo default", logs: { stdout: apiLog, stderr: apiErr } };
}

function resolveDbPath(args) {
  if (args.db) return path.resolve(String(args.db));
  if (args["desktop-db"]) return desktopDbPath();
  return process.env.PCA_DB_PATH;
}

function desktopDbPath() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "dev.aleksandermagi.continuitylayer", "project-continuity.sqlite");
  }
  return path.join(os.homedir(), ".local", "share", "dev.aleksandermagi.continuitylayer", "project-continuity.sqlite");
}

async function stopServer() {
  const managedPid = readManagedPid();
  if (!managedPid) {
    return {
      stopped: [],
      message: "No CLI-managed Continuity server pid file found. Use continuity doctor to inspect manually started processes."
    };
  }
  const stopped = [];
  try {
    process.kill(managedPid);
    stopped.push({ pid: managedPid });
  } catch (error) {
    stopped.push({ pid: managedPid, already_stopped: true, error: String(error.message ?? error) });
  }
  fs.rmSync(apiPidFile, { force: true });
  return { stopped };
}

function readManagedPid() {
  try {
    const value = Number(fs.readFileSync(apiPidFile, "utf8").trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function portOwner(port) {
  if (process.platform !== "win32") return "Port owner detection is Windows-only in this CLI pass.";
  try {
    const output = execFileSync("powershell", ["-NoProfile", "-Command", `Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object LocalPort,OwningProcess | ConvertTo-Json`], { encoding: "utf8" }).trim();
    return output ? JSON.parse(output) : null;
  } catch {
    return null;
  }
}

function continuityProcesses() {
  if (process.platform !== "win32") return [];
  try {
    const output = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'server/src/index.ts' -and $_.CommandLine -notmatch 'Get-CimInstance' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json"], { encoding: "utf8" }).trim();
    const parsed = output ? JSON.parse(output) : [];
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((item) => Number(item.ProcessId) !== process.pid).map((item) => ({ pid: item.ProcessId, name: item.Name, command: item.CommandLine }));
  } catch {
    return [];
  }
}

function retryAdvice(projectPath, command = "agent-start") {
  const note = command === "update"
    ? `continuity update --path "${path.resolve(projectPath)}" --note "<same note>" --source <agent>`
    : `continuity agent-start --path "${path.resolve(projectPath)}" --budget small`;
  return {
    reason: "Continuity API is not reachable.",
    fix: "Run continuity doctor, then continuity server start if the API is down.",
    next_command: note
  };
}

function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function isApiConnectionError(error) {
  return /fetch failed|ECONNREFUSED|not reachable|Failed to fetch/i.test(String(error?.message ?? error));
}

function tail(filePath) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    return text.split(/\r?\n/).filter(Boolean).slice(-8).join("\n");
  } catch {
    return "";
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
