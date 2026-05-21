import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const builtInIgnoredDirs = new Set([
  "node_modules", ".git", "dist", "build", "outputs", ".next", ".vite", "coverage", ".cache",
  ".pytest_cache", "__pycache__", ".venv", "venv", "target", "data"
]);

const textExtensions = new Set([".md", ".txt", ".json", ".ts", ".tsx", ".js", ".jsx", ".css", ".html", ".py", ".rs", ".go", ".java", ".cs", ".yaml", ".yml", ".toml", ".sql"]);
const maxFiles = 80;
const maxExcerpt = 1600;

export function scanOfflineProject(rootPath) {
  const root = path.resolve(rootPath);
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) throw new Error("Path must point to a project directory.");
  const ignorePatterns = readContinuityIgnore(root);
  const ignored = { folders: 0, files: 0, custom_patterns: ignorePatterns.length };
  const files = [];
  walk(root, root, files, ignored, ignorePatterns, 0);
  const sorted = files.sort((a, b) => filePriority(a.path) - filePriority(b.path)).slice(0, maxFiles);
  const checks = detectChecks(sorted);
  const stack = detectStack(sorted);
  const warnings = [];
  if (ignored.folders > 0) warnings.push(`Skipped ${ignored.folders} generated/cache/ignored folder${ignored.folders === 1 ? "" : "s"}.`);
  if (ignorePatterns.length > 0) warnings.push(`Applied .continuityignore with ${ignorePatterns.length} pattern${ignorePatterns.length === 1 ? "" : "s"}.`);
  if (!checks.some((check) => ["test", "validation"].includes(check.check_type))) warnings.push("No clear test or validation command was detected.");
  return {
    root_path: root,
    project_name: projectName(root, sorted),
    summary: summaryFromFiles(root, sorted),
    detected_stack: stack,
    detected_checks: checks,
    changed_files: gitChangedFiles(root),
    relevant_files: sorted.map((file) => file.path).slice(0, 16),
    docs_found: sorted.filter((file) => /(^|\/)(readme\.md|docs?\/)/i.test(file.path)).map((file) => file.path).slice(0, 8),
    warnings,
    ignored,
    files: sorted
  };
}

export function createOfflinePacket(rootPath, { budget = "medium", mode = "default" } = {}) {
  const scan = scanOfflineProject(rootPath);
  const limit = budget === "small" ? 6 : budget === "large" ? 20 : 12;
  const validation = scan.detected_checks.find((check) => ["test", "validation"].includes(check.check_type)) ?? scan.detected_checks[0];
  const packet = {
    offline_scan_derived: true,
    mode,
    budget,
    generated_at: new Date().toISOString(),
    project_name: scan.project_name,
    project_path: scan.root_path,
    summary: scan.summary,
    project_purpose: scan.summary,
    detected_stack: scan.detected_stack,
    detected_checks: scan.detected_checks.slice(0, limit),
    changed_files: scan.changed_files.slice(0, limit),
    validation_command: validation?.command ?? "No validation command detected.",
    docs_found: scan.docs_found,
    relevant_files: scan.relevant_files.slice(0, limit),
    warnings: scan.warnings,
    memory_quality_notes: memoryQualityNotes(scan),
    recommended_next_review: validation ? `Run ${validation.command} before major changes.` : "Identify a reliable validation command before relying on this project state."
  };
  if (mode === "coding-agent") {
    packet.coding_agent_focus = {
      current_architecture: architectureSummary(scan),
      next_files_to_inspect: scan.relevant_files.slice(0, Math.min(8, limit)),
      constraints_and_safety: [
        "Offline packet is scan-derived and does not include durable Continuity SQLite memory.",
        "Do not mutate project files unless explicitly asked.",
        "Record updates through Continuity Layer when the API is available."
      ],
      do_not_touch_or_assume: [
        "Do not treat generated/cache folders as source truth.",
        "Do not assume validation passed; run the detected command.",
        "Do not auto-accept durable memory."
      ]
    };
  }
  return packet;
}

export function packetToMarkdown(packet) {
  const checks = (packet.detected_checks ?? []).map((check) => `- [${check.check_type}] ${check.command} (${check.source})`).join("\n") || "- None detected.";
  const files = (packet.relevant_files ?? []).map((file) => `- ${file}`).join("\n") || "- None detected.";
  const warnings = (packet.warnings ?? []).map((item) => `- ${item}`).join("\n") || "- None.";
  const changed = (packet.changed_files ?? []).map((file) => `- ${file}`).join("\n") || "- None detected.";
  const focus = packet.coding_agent_focus ? [
    "## Coding Agent Focus",
    `Architecture: ${packet.coding_agent_focus.current_architecture}`,
    "",
    "Next files to inspect:",
    packet.coding_agent_focus.next_files_to_inspect.map((file) => `- ${file}`).join("\n") || "- None.",
    "",
    "Do not touch or assume:",
    packet.coding_agent_focus.do_not_touch_or_assume.map((item) => `- ${item}`).join("\n") || "- None."
  ].join("\n") : "";
  return [
    `# Continuity Handoff: ${packet.project_name}`,
    "",
    `Generated: ${packet.generated_at}`,
    packet.offline_scan_derived ? "Source: offline scan-derived packet" : "Source: Continuity Layer memory",
    "",
    "## Summary",
    packet.summary,
    "",
    "## Validation",
    packet.validation_command ?? packet.validation_summary?.primary_command ?? "No validation command detected.",
    "",
    "## Detected Checks",
    checks,
    "",
    "## Relevant Files",
    files,
    "",
    "## Changed Files",
    changed,
    "",
    "## Warnings",
    warnings,
    "",
    focus,
    "",
    "## Next Review",
    packet.recommended_next_review ?? "Review project state before continuing."
  ].filter(Boolean).join("\n");
}

function walk(root, dir, files, ignored, patterns, depth) {
  if (files.length >= maxFiles || depth > 5) return;
  for (const entry of safeDirents(dir)) {
    if (files.length >= maxFiles) return;
    const fullPath = path.join(dir, entry.name);
    const relative = normalize(path.relative(root, fullPath));
    if (entry.isDirectory()) {
      if (isIgnored(relative, true, patterns)) {
        ignored.folders += 1;
      } else {
        walk(root, fullPath, files, ignored, patterns, depth + 1);
      }
      continue;
    }
    if (!entry.isFile()) continue;
    if (isIgnored(relative, false, patterns)) {
      ignored.files += 1;
      continue;
    }
    const stat = safeStat(fullPath);
    if (!stat) continue;
    const kind = textExtensions.has(path.extname(relative).toLowerCase()) ? "text" : "binary";
    files.push({ path: relative, size: stat.size, kind, excerpt: kind === "text" ? safeRead(fullPath) : undefined });
  }
}

function readContinuityIgnore(root) {
  const filePath = path.join(root, ".continuityignore");
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

function isIgnored(filePath, isDirectory, patterns) {
  const parts = normalize(filePath).split("/");
  if (parts.some((part) => builtInIgnoredDirs.has(part.toLowerCase()))) return true;
  return patterns.some((pattern) => matchesPattern(filePath, pattern, isDirectory));
}

function matchesPattern(filePath, pattern, isDirectory) {
  const normalized = normalize(pattern).replace(/^\/+/, "");
  if (normalized.endsWith("/")) {
    const folder = normalized.replace(/\/+$/, "");
    return isDirectory ? filePath === folder || filePath.endsWith(`/${folder}`) || filePath.startsWith(`${folder}/`) : filePath.startsWith(`${folder}/`) || filePath.includes(`/${folder}/`);
  }
  if (normalized.includes("*")) {
    const escaped = normalized.split("*").map(escapeRegex).join(".*");
    return new RegExp(`^${escaped}$`).test(filePath) || new RegExp(`(^|/)${escaped}$`).test(filePath);
  }
  return filePath === normalized || filePath.endsWith(`/${normalized}`);
}

function detectChecks(files) {
  const checks = [];
  const packageFile = files.find((file) => file.path.toLowerCase().endsWith("package.json") && file.excerpt);
  if (packageFile) {
    try {
      const scripts = JSON.parse(packageFile.excerpt).scripts ?? {};
      for (const [name, command] of Object.entries(scripts)) checks.push({ command: `npm run ${name}`, check_type: typeFromCommand(`${name} ${command}`), source: packageFile.path, confidence: /test|build|lint|typecheck|check|validate/i.test(name) ? 0.95 : 0.65 });
    } catch {
      checks.push(...commandLines(packageFile.excerpt, packageFile.path));
    }
  }
  if (files.some((file) => file.path.toLowerCase().endsWith("pyproject.toml"))) checks.push({ command: "pytest", check_type: "test", source: "pyproject.toml", confidence: 0.8 });
  if (files.some((file) => file.path.toLowerCase().endsWith("requirements.txt"))) checks.push({ command: "pytest", check_type: "test", source: "requirements.txt", confidence: 0.6 });
  for (const file of files.filter((item) => /readme|\.md$|\.txt$/i.test(item.path) && item.excerpt)) checks.push(...commandLines(file.excerpt, file.path));
  return dedupe(checks).slice(0, 16);
}

function commandLines(text, source) {
  return (text.match(/(?:npm (?:run [\w:-]+|test|build)|pytest(?: [\w.\\/-]+)?|python -m pytest|vitest(?: run)?|cargo test|go test \.\/\.\.\.|system_sweep|validate|health check)/gi) ?? []).map((command) => ({ command: command.trim(), check_type: typeFromCommand(command), source, confidence: 0.85 }));
}

function typeFromCommand(command) {
  if (/system_sweep|validate|validation|health|check/i.test(command)) return "validation";
  if (/test|pytest|vitest/i.test(command)) return "test";
  if (/build/i.test(command)) return "build";
  if (/lint/i.test(command)) return "lint";
  if (/typecheck|tsc/i.test(command)) return "typecheck";
  if (/run|start|dev/i.test(command)) return "run";
  return "unknown";
}

function detectStack(files) {
  const paths = files.map((file) => file.path.toLowerCase());
  return [
    paths.some((file) => file.endsWith("package.json")) ? "Node/TypeScript" : "",
    paths.some((file) => file.endsWith("pyproject.toml") || file.endsWith("requirements.txt")) ? "Python" : "",
    paths.some((file) => file.endsWith("cargo.toml")) ? "Rust" : "",
    paths.some((file) => file.endsWith(".tsx")) ? "React" : ""
  ].filter(Boolean);
}

function projectName(root, files) {
  const packageFile = files.find((file) => file.path === "package.json" && file.excerpt);
  if (packageFile) {
    try { return JSON.parse(packageFile.excerpt).name || path.basename(root); } catch {}
  }
  const pyproject = files.find((file) => file.path === "pyproject.toml" && file.excerpt);
  const pyName = pyproject?.excerpt?.match(/^name\s*=\s*["']([^"']+)["']/m)?.[1];
  return pyName || path.basename(root);
}

function summaryFromFiles(root, files) {
  const readme = files.find((file) => /(^|\/)readme\.md$/i.test(file.path) && file.excerpt);
  const basis = readme?.excerpt ?? `${projectName(root, files)} project with ${files.length} scanned evidence file(s).`;
  return compact(basis, 700);
}

function architectureSummary(scan) {
  return [
    scan.detected_stack.length ? `Stack: ${scan.detected_stack.join(", ")}.` : "",
    scan.relevant_files.length ? `Key files: ${scan.relevant_files.slice(0, 8).join(", ")}.` : ""
  ].filter(Boolean).join(" ") || "Architecture needs source review.";
}

function memoryQualityNotes(scan) {
  return [
    scan.ignored.folders ? `${scan.ignored.folders} generated/cache/ignored folder(s) skipped or downranked.` : "",
    scan.ignored.custom_patterns ? ".continuityignore affected this scan." : "",
    scan.warnings.find((item) => item.includes("No clear")) ?? ""
  ].filter(Boolean);
}

function gitChangedFiles(root) {
  try {
    const output = execFileSync("git", ["-C", root, "status", "--short"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => line.replace(/^.. ?/, "")).slice(0, 20);
  } catch {
    return [];
  }
}

function filePriority(filePath) {
  const lower = filePath.toLowerCase();
  if (/^(readme\.md|package\.json|pyproject\.toml|requirements\.txt|cargo\.toml)$/.test(lower)) return 0;
  if (/^(src|app|client|server|shared|scripts)\//.test(lower) || /(^|\/)(main|app)\.py$/.test(lower)) return 2;
  if (/^tests?\//.test(lower)) return 3;
  if (/^docs?\//.test(lower)) return 4;
  return 9;
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.command}|${item.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function safeDirents(dir) { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } }
function safeStat(filePath) { try { return fs.statSync(filePath); } catch { return undefined; } }
function safeRead(filePath) { try { return fs.readFileSync(filePath, "utf8").slice(0, maxExcerpt); } catch { return undefined; } }
function normalize(value) { return value.replace(/\\/g, "/"); }
function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function compact(value, max) { const text = value.replace(/\s+/g, " ").trim(); return text.length > max ? `${text.slice(0, max - 3)}...` : text; }
