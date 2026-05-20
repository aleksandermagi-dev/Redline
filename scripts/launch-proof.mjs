#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiBase, api, compactJson } from "./continuity-api.mjs";
import { callTool, tools } from "./continuity-mcp.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = path.join(repoRoot, "fixtures", "azari-continuity-trial");
const fixtureReadme = path.join(fixturePath, "README.md");

function log(message) {
  console.log(`[launch-proof] ${message}`);
}

function cli(command, args, env) {
  const output = execFileSync(process.execPath, [path.join(repoRoot, "scripts", "continuity-cli.mjs"), command, ...args], {
    cwd: repoRoot,
    env,
    encoding: "utf8"
  });
  return JSON.parse(output);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const apiUrl = apiBase();
  const readmeBefore = fs.readFileSync(fixtureReadme, "utf8");
  const env = { ...process.env, CONTINUITY_API_URL: apiUrl };

  log(`Using API ${apiUrl}`);
  await api("/api/projects");

  log("Scanning the synthetic Azari Continuity Trial fixture");
  const scan = await api("/api/project-discovery/scan", {
    method: "POST",
    body: JSON.stringify({ rootPath: fixturePath })
  });
  assert(scan.candidates?.length, "Expected at least one project candidate from the demo fixture.");
  const candidate = scan.candidates[0];
  assert(candidate.path === fixturePath, "Launch proof must track the synthetic fixture path only.");
  assert(candidate.detected_checks?.length, "Expected detected checks from the demo fixture.");

  log("Tracking candidate without accepting generated memory");
  const tracked = await api("/api/project-discovery/track", {
    method: "POST",
    body: JSON.stringify({ candidate })
  });
  const projectId = tracked.project.id;

  const overviewBefore = await api(`/api/projects/${encodeURIComponent(projectId)}/overview`);
  assert(overviewBefore.pendingDrafts.length > 0, "Tracking should create reviewable pending drafts.");
  assert(overviewBefore.decisions.length === 0, "Tracking must not auto-accept decisions.");
  assert(overviewBefore.validationSummary, "Tracking should create a validation summary.");

  log("Generating health and checking memory/export surfaces");
  await api(`/api/projects/${encodeURIComponent(projectId)}/reports/health`, { method: "POST", body: JSON.stringify({}) });
  const memory = await api(`/api/projects/${encodeURIComponent(projectId)}/memory`);
  assert(memory.pending.some((item) => item.type === "source"), "Source memory should start pending for review.");
  assert(memory.groups.operational.some((item) => item.type === "check"), "Detected checks should remain operational evidence.");
  const exportMarkdown = await api(`/api/projects/${encodeURIComponent(projectId)}/export?format=markdown`);
  assert(exportMarkdown.includes("## Validation"), "Markdown export should include Validation.");

  log("Exercising CLI agent access");
  cli("projects", [], env);
  const packet = cli("packet", ["--project", projectId, "--budget", "small"], env);
  cli("recent", ["--project", projectId], env);
  cli("decisions", ["--project", projectId, "--topic", "review-safe"], env);
  cli("checks", ["--project", projectId], env);
  cli("health", ["--project", projectId], env);
  cli("memory", ["--project", projectId], env);
  assert(packet.budget === "small", "CLI packet should honor the small budget.");
  const cliUpdate = cli("update", ["--project", projectId, "--note", "Decision: launch proof keeps agent writes draft-only.", "--source", "launch-proof-cli"], env);
  assert(cliUpdate.review_required === true, "CLI update should create a review-required draft.");

  log("Exercising MCP tool access");
  const requiredTools = ["list_projects", "get_context_packet", "get_recent_changes", "get_relevant_decisions", "get_detected_checks", "get_health_report", "get_project_memory", "record_project_update"];
  for (const tool of requiredTools) assert(tools.some((item) => item.name === tool), `Missing MCP tool: ${tool}`);
  await callTool("list_projects");
  const mcpPacket = await callTool("get_context_packet", { project: projectId, budget: "small" });
  await callTool("get_recent_changes", { project: projectId });
  await callTool("get_relevant_decisions", { project: projectId, topic: "review-safe" });
  await callTool("get_detected_checks", { project: projectId });
  await callTool("get_health_report", { project: projectId });
  await callTool("get_project_memory", { project: projectId });
  const mcpUpdate = await callTool("record_project_update", { project: projectId, note: "Decision: MCP writes remain pending drafts.", source: "launch-proof-mcp" });
  assert(mcpPacket.budget === "small", "MCP packet should honor the small budget.");
  assert(mcpUpdate.review_required === true, "MCP update should create a review-required draft.");

  const overviewAfter = await api(`/api/projects/${encodeURIComponent(projectId)}/overview`);
  assert(overviewAfter.pendingDrafts.length >= overviewBefore.pendingDrafts.length + 2, "Agent updates should remain pending drafts.");
  assert(fs.readFileSync(fixtureReadme, "utf8") === readmeBefore, "Launch proof must not modify imported fixture files.");

  log("Launch proof passed");
  console.log(compactJson({
    project_id: projectId,
    project_name: tracked.project.name,
    cli_packet_budget: packet.budget,
    mcp_packet_budget: mcpPacket.budget,
    pending_drafts: overviewAfter.pendingDrafts.length,
    source_files_modified: false
  }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
