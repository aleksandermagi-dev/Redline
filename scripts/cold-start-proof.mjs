#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pca-cold-start-"));
const dbPath = path.join(tempRoot, "cold-start.sqlite");
const port = String(process.env.PCA_COLD_START_PORT ?? 8797);
const apiUrl = `http://127.0.0.1:${port}`;
const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");

function log(message) {
  console.log(`[cold-start-proof] ${message}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForApi() {
  const deadline = Date.now() + 30000;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${apiUrl}/api/projects`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = `${response.status} ${response.statusText}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`API did not become ready at ${apiUrl}: ${lastError}`);
}

async function main() {
  log(`Starting API with temporary DB ${dbPath}`);
  const child = spawn(process.execPath, [tsxCli, "server/src/index.ts"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PCA_DB_PATH: dbPath,
      PORT: port,
      CONTINUITY_API_URL: apiUrl
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });

  try {
    await waitForApi();
    const before = await fetch(`${apiUrl}/api/projects`).then((response) => response.json());
    assert(Array.isArray(before) && before.length === 0, "Temporary cold-start DB must begin with no projects.");

    log("Running launch proof against temporary API");
    execFileSync(process.execPath, [path.join(repoRoot, "scripts", "launch-proof.mjs")], {
      cwd: repoRoot,
      env: { ...process.env, CONTINUITY_API_URL: apiUrl, PCA_DB_PATH: dbPath },
      stdio: "inherit"
    });

    const after = await fetch(`${apiUrl}/api/projects`).then((response) => response.json());
    assert(Array.isArray(after) && after.length === 1, "Cold-start proof should track exactly one demo project.");
    log("Cold-start proof passed");
  } catch (error) {
    if (output.trim()) console.error(output.trim());
    throw error;
  } finally {
    child.kill();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
