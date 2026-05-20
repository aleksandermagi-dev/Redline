import { execFile } from "node:child_process";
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
});
