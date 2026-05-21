import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/src/app";
import { createDb } from "../server/src/db";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const tempRoots: string[] = [];
const servers: http.Server[] = [];
const dbs: ReturnType<typeof createDb>[] = [];

async function startTestServer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-agent-proof-"));
  tempRoots.push(root);
  const db = createDb(path.join(root, "test.sqlite"));
  dbs.push(db);
  const server = await new Promise<http.Server>((resolve) => {
    const instance = createApp(db).listen(0, "127.0.0.1", () => resolve(instance));
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start test server.");
  return `http://127.0.0.1:${address.port}`;
}

async function api<T>(baseUrl: string, route: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {})
    }
  });
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) throw new Error(typeof payload === "string" ? payload : payload.error);
  return payload as T;
}

async function cli<T>(baseUrl: string, command: string, args: string[] = []): Promise<T> {
  const { stdout } = await execFileAsync(process.execPath, ["scripts/continuity-cli.mjs", command, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, CONTINUITY_API_URL: baseUrl },
    encoding: "utf8"
  });
  return JSON.parse(stdout) as T;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))));
  for (const db of dbs.splice(0)) db.close();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("launch agent proof", () => {
  it("proves the demo fixture, CLI, and MCP keep agent writes review-safe", async () => {
    const baseUrl = await startTestServer();
    const previousApiUrl = process.env.CONTINUITY_API_URL;
    process.env.CONTINUITY_API_URL = baseUrl;

    try {
      // @ts-expect-error mjs helper modules are exercised directly by this integration proof.
      const { callTool, tools } = await import("../scripts/continuity-mcp.mjs") as {
        callTool: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown> | unknown[]>;
        tools: Array<{ name: string }>;
      };
      const fixturePath = path.resolve("fixtures", "azari-continuity-trial");
      const fixtureReadme = path.join(fixturePath, "README.md");
      const readmeBefore = fs.readFileSync(fixtureReadme, "utf8");

      const scan = await api<{ candidates: Array<Record<string, unknown>> }>(baseUrl, "/api/project-discovery/scan", {
        method: "POST",
        body: JSON.stringify({ rootPath: fixturePath })
      });
      expect(scan.candidates.length).toBeGreaterThan(0);
      expect(scan.candidates[0].path).toBe(fixturePath);

      const tracked = await api<{ project: { id: string; name: string } }>(baseUrl, "/api/project-discovery/track", {
        method: "POST",
        body: JSON.stringify({ candidate: scan.candidates[0] })
      });
      const projectId = tracked.project.id;
      await api(baseUrl, `/api/projects/${projectId}/reports/health`, { method: "POST", body: JSON.stringify({}) });

      const beforeAgents = await api<{ pendingDrafts: unknown[]; decisions: unknown[]; validationSummary?: unknown }>(baseUrl, `/api/projects/${projectId}/overview`);
      expect(beforeAgents.pendingDrafts.length).toBeGreaterThan(0);
      expect(beforeAgents.decisions).toHaveLength(0);
      expect(beforeAgents.validationSummary).toBeDefined();

      expect((await cli<Array<unknown>>(baseUrl, "projects")).length).toBeGreaterThan(0);
      expect((await cli<{ budget: string }>(baseUrl, "packet", ["--project", projectId, "--budget", "small"])).budget).toBe("small");
      expect((await cli<{ changes: unknown[] }>(baseUrl, "recent", ["--project", projectId])).changes.length).toBeGreaterThan(0);
      await cli(baseUrl, "decisions", ["--project", projectId, "--topic", "review-safe"]);
      expect((await cli<Array<unknown>>(baseUrl, "checks", ["--project", projectId])).length).toBeGreaterThan(0);
      expect(await cli<Record<string, unknown>>(baseUrl, "health", ["--project", projectId])).not.toBeNull();
      await cli(baseUrl, "memory", ["--project", projectId]);
      expect((await cli<{ review_required: boolean }>(baseUrl, "update", ["--project", projectId, "--note", "Decision: CLI writes stay draft-only.", "--source", "test-cli"])).review_required).toBe(true);

      const requiredTools = ["list_projects", "get_context_packet", "get_recent_changes", "get_relevant_decisions", "get_detected_checks", "get_health_report", "get_project_memory", "record_project_update"];
      expect(requiredTools.every((name) => tools.some((tool) => tool.name === name))).toBe(true);
      expect(await callTool("list_projects")).toBeTruthy();
      expect((await callTool("get_context_packet", { project: projectId, budget: "small" }) as { budget: string }).budget).toBe("small");
      await callTool("get_recent_changes", { project: projectId });
      await callTool("get_relevant_decisions", { project: projectId, topic: "review-safe" });
      await callTool("get_detected_checks", { project: projectId });
      await callTool("get_health_report", { project: projectId });
      await callTool("get_project_memory", { project: projectId });
      expect((await callTool("record_project_update", { project: projectId, note: "Decision: MCP writes stay draft-only.", source: "test-mcp" }) as { review_required: boolean }).review_required).toBe(true);

      const afterAgents = await api<{ pendingDrafts: unknown[]; decisions: unknown[] }>(baseUrl, `/api/projects/${projectId}/overview`);
      expect(afterAgents.pendingDrafts.length).toBeGreaterThanOrEqual(beforeAgents.pendingDrafts.length + 2);
      expect(afterAgents.decisions).toHaveLength(0);
      expect(fs.readFileSync(fixtureReadme, "utf8")).toBe(readmeBefore);
    } finally {
      if (previousApiUrl === undefined) delete process.env.CONTINUITY_API_URL;
      else process.env.CONTINUITY_API_URL = previousApiUrl;
    }
  });

  it("supports coding-agent CLI flows by path, offline fallback, handoff, and review status", async () => {
    const baseUrl = await startTestServer();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-astra-cli-"));
    tempRoots.push(root);
    fs.mkdirSync(path.join(root, "astra"));
    fs.mkdirSync(path.join(root, "outputs"));
    fs.mkdirSync(path.join(root, "__pycache__"));
    fs.writeFileSync(path.join(root, "README.md"), "# Astra\nA Python coding assistant workflow project.");
    fs.writeFileSync(path.join(root, "pyproject.toml"), "[project]\nname = \"astra\"\n");
    fs.writeFileSync(path.join(root, "requirements.txt"), "pytest\n");
    fs.writeFileSync(path.join(root, "astra", "main.py"), "def run():\n    return 'ok'\n");
    fs.writeFileSync(path.join(root, "outputs", "generated.md"), "generated");
    fs.writeFileSync(path.join(root, ".continuityignore"), "outputs/\n*.pyc\n");
    execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: root, stdio: "ignore" });
    fs.writeFileSync(path.join(root, "astra", "main.py"), "def run():\n    return 'ready'\n");

    const offline = await cli<{ offline_scan_derived: boolean; validation_command: string; relevant_files: string[]; changed_files: string[] }>(baseUrl, "packet", ["--path", root, "--offline", "--mode", "coding-agent", "--budget", "small"]);
    expect(offline.offline_scan_derived).toBe(true);
    expect(offline.validation_command).toBe("pytest");
    expect(offline.relevant_files.some((file) => file.includes("outputs"))).toBe(false);
    expect(offline.changed_files).toContain("astra/main.py");

    const started = await cli<{ project: { id: string }; packet: { mode: string; coding_agent_focus?: unknown } }>(baseUrl, "agent-start", ["--path", root, "--budget", "small"]);
    expect(started.packet.mode).toBe("coding-agent");
    expect(started.packet.coding_agent_focus).toBeDefined();

    const again = await cli<{ project: { id: string } }>(baseUrl, "agent-start", ["--path", root, "--budget", "small"]);
    expect(again.project.id).toBe(started.project.id);
    const projects = await cli<Array<unknown>>(baseUrl, "projects");
    expect(projects).toHaveLength(1);

    const update = await cli<{ review_required: boolean }>(baseUrl, "update", ["--path", root, "--note", "Decision: path updates remain draft-only.", "--source", "codex"]);
    expect(update.review_required).toBe(true);

    const review = await cli<{ pending_drafts: number; stale_health_report: boolean }>(baseUrl, "review-status", ["--path", root]);
    expect(review.pending_drafts).toBeGreaterThan(0);
    expect(typeof review.stale_health_report).toBe("boolean");

    const summary = await cli<{ source: string; detected_checks: unknown[]; changed_files: string[] }>(baseUrl, "session-summary", ["--path", root]);
    expect(summary.detected_checks.length).toBeGreaterThan(0);
    expect(summary.changed_files).toContain("astra/main.py");

    const out = path.join(root, "handoff.md");
    const handoff = await cli<{ wrote: string; source_files_modified: boolean }>(baseUrl, "handoff", ["--path", root, "--out", out, "--offline"]);
    expect(handoff.wrote).toBe(out);
    expect(handoff.source_files_modified).toBe(false);
    expect(fs.readFileSync(out, "utf8")).toContain("Continuity Handoff");
  });
});
