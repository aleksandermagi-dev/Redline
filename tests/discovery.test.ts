import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileSnapshotFromBrowserFile, detectChecks, detectSignals, scanBrowserProjectDiscovery, scanLocalProjectDiscovery, scanLocalProjects } from "../server/src/discovery";
import { buildSourceMemoryDrafts } from "../server/src/sourceMemory";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pca-discovery-"));
  tempRoots.push(root);
  return root;
}

describe("project discovery", () => {
  it("uses a parent folder name from browser relative paths", () => {
    const snapshot = createFileSnapshotFromBrowserFile({
      fileName: "README.md",
      path: "Azari/README.md",
      size: 28,
      text: "Goal: preserve continuity."
    });

    expect(snapshot.parent_folder_name).toBe("Azari");
    expect(snapshot.excerpt).toContain("preserve continuity");
  });

  it("detects package scripts and Azari-style validation commands", () => {
    const checks = detectChecks([
      { path: "package.json", size: 120, kind: "text", excerpt: JSON.stringify({ scripts: { test: "vitest run", build: "tsc -p tsconfig.json", validate: "node scripts/system_sweep.js" } }) },
      { path: "README.md", size: 40, kind: "text", excerpt: "Run system_sweep before handoff." }
    ]);

    expect(checks.map((check) => check.command)).toContain("npm run test");
    expect(checks.map((check) => check.command)).toContain("npm run validate");
    expect(checks.some((check) => check.check_type === "validation")).toBe(true);
  });

  it("detects candidate projects and skips heavy folders", () => {
    const root = tempProject();
    const app = path.join(root, "Example App");
    fs.mkdirSync(path.join(app, "node_modules"), { recursive: true });
    fs.mkdirSync(path.join(app, ".pytest_cache"), { recursive: true });
    fs.mkdirSync(path.join(app, "src"), { recursive: true });
    fs.writeFileSync(path.join(app, "README.md"), "Goal: example app.\nRun npm test.");
    fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    fs.writeFileSync(path.join(app, "node_modules", "ignored.txt"), "should be ignored");
    fs.writeFileSync(path.join(app, ".pytest_cache", "README.md"), "pytest cache should be ignored");

    const candidates = scanLocalProjects(root);
    expect(candidates[0].name).toBe("Example App");
    expect(candidates[0].evidence_files).toContain("README.md");
    expect(candidates[0].detection_reasons).toContain("README found");
    expect(candidates[0].detection_reasons).toContain("package.json scripts");
    expect(candidates[0].files.some((file) => file.path.includes("node_modules"))).toBe(false);
    expect(candidates[0].files.some((file) => file.path.includes(".pytest_cache"))).toBe(false);
  });

  it("treats a direct project path as one candidate instead of surfacing internal folders", () => {
    const root = tempProject();
    fs.mkdirSync(path.join(root, "docs"), { recursive: true });
    fs.mkdirSync(path.join(root, "tools"), { recursive: true });
    fs.mkdirSync(path.join(root, ".pytest_cache"), { recursive: true });
    fs.writeFileSync(path.join(root, "README.md"), "Goal: scan this project root.\nRun npm test.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    fs.writeFileSync(path.join(root, "docs", "README.md"), "Internal docs should stay inside the root candidate.");
    fs.writeFileSync(path.join(root, "tools", "README.md"), "Internal tools should stay inside the root candidate.");
    fs.writeFileSync(path.join(root, ".pytest_cache", "README.md"), "Cache should not become a candidate.");

    const candidates = scanLocalProjects(root);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].path).toBe(root);
    expect(candidates[0].name).toBe(path.basename(root));
  });

  it("prioritizes root project evidence over fixture docs when scanning a repo root", () => {
    const root = tempProject();
    fs.mkdirSync(path.join(root, "fixtures", "demo"), { recursive: true });
    fs.writeFileSync(path.join(root, "README.md"), "# Real Root\nContinuity Layer root docs.");
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", verify: "npm test" } }));
    fs.writeFileSync(path.join(root, "fixtures", "demo", "README.md"), "# Fixture Demo\nThis should not become the root summary.");
    fs.writeFileSync(path.join(root, "fixtures", "demo", "package.json"), JSON.stringify({ scripts: { system_sweep: "node fixture-sweep.js" } }));

    const candidate = scanLocalProjects(root)[0];

    expect(candidate.readme_preview).toContain("Real Root");
    expect(candidate.readme_preview).not.toContain("Fixture Demo");
    expect(candidate.detected_checks[0].source).toBe("package.json");
    expect(candidate.detected_checks.some((check) => check.source.startsWith("fixtures/"))).toBe(false);
  });

  it("returns scan warnings for ignored generated folders and no candidates", () => {
    const root = tempProject();
    fs.mkdirSync(path.join(root, ".pytest_cache"), { recursive: true });
    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "notes.tmp"), "temporary output");

    const result = scanLocalProjectDiscovery(root);
    expect(result.candidates).toHaveLength(0);
    expect(result.warnings.some((warning) => warning.code === "generated-folders-skipped")).toBe(true);
    expect(result.warnings.some((warning) => warning.code === "no-candidates")).toBe(true);
  });

  it("applies built-in generated ignores and .continuityignore during discovery", () => {
    const root = tempProject();
    fs.writeFileSync(path.join(root, "pyproject.toml"), "[project]\nname = \"astra\"\n");
    fs.writeFileSync(path.join(root, "README.md"), "Astra coding project.");
    fs.writeFileSync(path.join(root, ".continuityignore"), "outputs/\n*.pyc\n");
    fs.mkdirSync(path.join(root, "outputs"));
    fs.writeFileSync(path.join(root, "outputs", "result.md"), "generated output should not dominate");
    fs.mkdirSync(path.join(root, "__pycache__"));
    fs.writeFileSync(path.join(root, "__pycache__", "mod.pyc"), "binary");

    const result = scanLocalProjectDiscovery(root);
    const candidate = result.candidates[0];

    expect(result.ignored_folder_count).toBeGreaterThanOrEqual(2);
    expect(candidate.files.some((file) => file.path.includes("outputs"))).toBe(false);
    expect(candidate.files.some((file) => file.path.includes("__pycache__"))).toBe(false);
    expect(candidate.detected_checks.some((check) => check.command === "pytest")).toBe(true);
  });

  it("returns scan warnings and reason labels for browser-selected folders", () => {
    const result = scanBrowserProjectDiscovery("Selected", [
      { path: "App/README.md", size: 200, text: "Goal: browser scan.\nRun npm test and system_sweep." },
      { path: "App/package.json", size: 120, text: JSON.stringify({ scripts: { test: "vitest run", system_sweep: "node scripts/sweep.js" } }) },
      { path: ".pytest_cache/README.md", size: 20, text: "ignore me" }
    ]);

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].detection_reasons).toContain("validation command");
    expect(result.warnings.some((warning) => warning.code === "generated-folders-skipped")).toBe(true);
  });

  it("detects the synthetic stability fixture and suppresses generated folders", () => {
    const root = path.resolve("fixtures", "azari-style-stability-fixture");
    const result = scanLocalProjectDiscovery(root);

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].detection_reasons).toContain("why-layer docs");
    expect(result.candidates[0].detected_checks.some((check) => check.command === "npm run system_sweep")).toBe(true);
    expect(result.candidates[0].files.some((file) => file.path.includes(".pytest_cache"))).toBe(false);
    expect(result.candidates[0].readme_preview.length).toBeLessThanOrEqual(520);
    expect(result.warnings.some((warning) => warning.code === "generated-folders-skipped")).toBe(true);
  });

  it("emits stability risk signals when checks are missing", () => {
    const signals = detectSignals([{ path: "README.md", size: 20, kind: "text", excerpt: "A project without commands." }], []);
    expect(signals.some((signal) => signal.label === "No validation check detected")).toBe(true);
  });

  it("separates product-copy docs warnings from true drift evidence", () => {
    const signals = detectSignals([
      {
        path: "README.md",
        size: 200,
        kind: "text",
        excerpt: "Continuity Layer is shared project memory for AI builders. It tracks drift risks and compact continuity packets for long-running, evolving work."
      },
      { path: "server/src/index.ts", size: 40, kind: "text", excerpt: "export const stable = true;" }
    ], [{ command: "npm test", check_type: "test", source: "package.json", confidence: 0.9 }]);

    expect(signals.some((signal) => signal.signal_type === "docs-warning")).toBe(true);
    expect(signals.some((signal) => signal.signal_type === "stability-risk" && signal.label === "No validation check detected")).toBe(false);
  });

  it("detects the synthetic Azari Continuity Trial fixture", () => {
    const root = path.resolve("fixtures", "azari-continuity-trial");
    const candidates = scanLocalProjects(root);
    const candidate = candidates.find((item) => item.name === "azari-continuity-trial");

    expect(candidate).toBeDefined();
    expect(candidate?.evidence_files).toContain("README.md");
    expect(candidate?.signals.some((signal) => signal.signal_type === "why-layer")).toBe(true);
    expect(candidate?.detected_checks.some((check) => check.command === "npm run system_sweep")).toBe(true);
    expect(candidate?.detected_checks.some((check) => check.check_type === "validation")).toBe(true);
    expect(candidate?.files.some((file) => file.path.includes("node_modules"))).toBe(false);
  });

  it("summarizes markdown and groups similar JSON files as source memory", () => {
    const drafts = buildSourceMemoryDrafts({
      id: "s1",
      project_id: "p1",
      folder_path: "demo",
      source: "browser-selection",
      file_count: 3,
      tracked_extensions: [".md", ".json"],
      summary: "",
      timestamp: "",
      files: [
        { path: "README.md", size: 80, kind: "text", excerpt: "# Demo Project\nGoal: keep context stable.\nRun npm test." },
        { path: "data/a.json", size: 80, kind: "text", excerpt: JSON.stringify({ id: "a", messages: [{ role: "user", content: "one" }], created_at: "now" }) },
        { path: "data/b.json", size: 80, kind: "text", excerpt: JSON.stringify({ id: "b", messages: [{ role: "assistant", content: "two" }], created_at: "now" }) }
      ]
    });

    expect(drafts.some((draft) => draft.source_kind === "markdown" && draft.summary.includes("Goal: keep context stable"))).toBe(true);
    expect(drafts.some((draft) => draft.source_kind === "json-group" && draft.source_paths.length === 2)).toBe(true);
  });

  it("does not duplicate generic validation checks from repeated JSON backups", () => {
    const result = scanBrowserProjectDiscovery("Backup", [
      { path: "Backup/README.md", size: 40, text: "Run system_sweep before release." },
      { path: "Backup/data/a.json", size: 80, text: JSON.stringify({ text: "system_sweep mentioned in old export", id: "1" }) },
      { path: "Backup/data/b.json", size: 80, text: JSON.stringify({ text: "system_sweep mentioned in old export", id: "2" }) }
    ]);

    const validationChecks = result.candidates[0].detected_checks.filter((check) => check.check_type === "validation");
    expect(validationChecks).toHaveLength(1);
    expect(validationChecks[0].source).toBe("README.md");
  });
});
