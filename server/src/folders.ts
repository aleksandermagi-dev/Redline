import fs from "node:fs";
import path from "node:path";
import type { FolderSnapshot, FolderSnapshotFile } from "../../shared/types";
import { id, now } from "./db";

export const textExtensions = new Set([
  ".md",
  ".txt",
  ".json",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".css",
  ".html",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".cs",
  ".yaml",
  ".yml",
  ".toml",
  ".sql"
]);

export const ignoredDirs = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "outputs",
  ".next",
  ".vite",
  "coverage",
  ".cache",
  ".pytest_cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "data"
]);
export const maxFiles = 80;
export const maxExcerpt = 1600;

export interface IgnoreMatcher {
  ignored(filePath: string, isDirectory?: boolean): boolean;
  customPatternCount: number;
}

export function createIgnoreMatcher(root?: string): IgnoreMatcher {
  const patterns = root ? readContinuityIgnore(root) : [];
  return {
    customPatternCount: patterns.length,
    ignored(filePath: string, isDirectory = false) {
      const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalized.split("/").some((part) => isIgnoredPathPart(part))) return true;
      return patterns.some((pattern) => matchesIgnorePattern(normalized, pattern, isDirectory));
    }
  };
}

export interface BrowserFolderFileInput {
  path: string;
  size: number;
  text?: string;
}

export function createSnapshotFromBrowserSelection(projectId: string, folderName: string, files: BrowserFolderFileInput[]): FolderSnapshot {
  const matcher = createIgnoreMatcher();
  const normalized = files.filter((file) => !matcher.ignored(file.path)).slice(0, maxFiles).map((file) => ({
    path: file.path,
    size: file.size,
    kind: isTextPath(file.path) ? "text" as const : "binary" as const,
    excerpt: isTextPath(file.path) ? (file.text ?? "").slice(0, maxExcerpt) : undefined
  }));
  return buildSnapshot(projectId, folderName || "Browser selected folder", "browser-selection", normalized, files.length);
}

export function createSnapshotFromFiles(
  projectId: string,
  folderPath: string,
  source: FolderSnapshot["source"],
  files: FolderSnapshotFile[],
  actualCount = files.length
): FolderSnapshot {
  return buildSnapshot(projectId, folderPath, source, files.slice(0, maxFiles), actualCount);
}

export function createSnapshotFromLocalPath(projectId: string, folderPath: string): FolderSnapshot {
  const root = path.resolve(folderPath);
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) throw new Error("Folder path must point to a directory.");
  const files: FolderSnapshotFile[] = [];
  const matcher = createIgnoreMatcher(root);
  walk(root, root, files, matcher);
  return buildSnapshot(projectId, root, "local-path", files, files.length);
}

export function snapshotToUpdateNote(snapshot: FolderSnapshot) {
  const evidenceFiles = snapshot.files
    .filter((file) => file.kind === "text")
    .sort((a, b) => scanNotePriority(a.path) - scanNotePriority(b.path))
    .slice(0, 8)
    .map((file) => {
      const firstLines = (file.excerpt ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(" ");
      return `- ${file.path}${firstLines ? `: ${trim(firstLines, 220)}` : ""}`;
    });
  return [
    `Folder snapshot from ${snapshot.folder_path}`,
    `Source: ${snapshot.source}`,
    `Files visible: ${snapshot.file_count}`,
    `Tracked extensions: ${snapshot.tracked_extensions.join(", ") || "none"}`,
    snapshot.summary,
    evidenceFiles.length ? `Priority evidence files:\n${evidenceFiles.join("\n")}` : "No text evidence files were available.",
    "Full file excerpts are stored in the folder snapshot/source memory records, not this active timeline note."
  ].join("\n").trim();
}

function walk(root: string, dir: string, files: FolderSnapshotFile[], matcher: IgnoreMatcher) {
  if (files.length >= maxFiles) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    files.push({ path: path.relative(root, dir).replace(/\\/g, "/") || ".", size: 0, kind: "skipped" });
    return;
  }
  for (const entry of entries) {
    if (files.length >= maxFiles) return;
    const fullPath = path.join(dir, entry.name);
    const relative = path.relative(root, fullPath).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      if (!matcher.ignored(relative, true)) walk(root, fullPath, files, matcher);
      continue;
    }
    if (!entry.isFile()) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      files.push({ path: relative, size: 0, kind: "skipped" });
      continue;
    }
    if (!isTextPath(entry.name)) {
      files.push({ path: relative, size: stat.size, kind: "binary" });
      continue;
    }
    files.push({
      path: relative,
      size: stat.size,
      kind: "text",
      excerpt: safeReadText(fullPath)
    });
  }
}

function buildSnapshot(projectId: string, folderPath: string, source: FolderSnapshot["source"], files: FolderSnapshotFile[], actualCount: number): FolderSnapshot {
  const trackedExtensions = Array.from(new Set(files.map((file) => path.extname(file.path).toLowerCase()).filter(Boolean))).sort();
  const textCount = files.filter((file) => file.kind === "text").length;
  return {
    id: id(),
    project_id: projectId,
    folder_path: folderPath,
    source,
    file_count: actualCount,
    tracked_extensions: trackedExtensions,
    summary: `Indexed ${files.length} file(s), including ${textCount} text file(s), for project continuity review.`,
    files,
    timestamp: now()
  };
}

function isTextPath(filePath: string) {
  return textExtensions.has(path.extname(filePath).toLowerCase());
}

function isIgnoredPathPart(part: string) {
  const lower = part.toLowerCase();
  return ignoredDirs.has(lower) || (lower.startsWith(".") && lower !== ".github") || /^(debug logs?|logs?|tmp|temp|cache|caches)$/i.test(part.trim());
}

function readContinuityIgnore(root: string) {
  const filePath = path.join(root, ".continuityignore");
  if (!fs.existsSync(filePath)) return [];
  try {
    return fs.readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch {
    return [];
  }
}

function matchesIgnorePattern(filePath: string, pattern: string, isDirectory: boolean) {
  const normalizedPattern = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalizedPattern.endsWith("/")) {
    const folder = normalizedPattern.replace(/\/+$/, "");
    return isDirectory
      ? filePath === folder || filePath.endsWith(`/${folder}`) || filePath.startsWith(`${folder}/`)
      : filePath.startsWith(`${folder}/`) || filePath.includes(`/${folder}/`);
  }
  if (normalizedPattern.includes("*")) {
    const escaped = normalizedPattern.split("*").map(escapeRegex).join(".*");
    return new RegExp(`^${escaped}$`).test(filePath) || new RegExp(`(^|/)${escaped}$`).test(filePath);
  }
  return filePath === normalizedPattern || filePath.endsWith(`/${normalizedPattern}`);
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scanNotePriority(filePath: string) {
  const lower = filePath.toLowerCase();
  const depth = lower.split(/[\\/]/).length;
  if (/(^|\/)readme\.md$/.test(lower)) return depth;
  if (/(package\.json|pyproject\.toml|cargo\.toml|requirements\.txt|tsconfig\.json)$/.test(lower)) return 10 + depth;
  if (/docs?\//.test(lower) || /architecture|decision|adr|why|continuity|setup/.test(lower)) return 20 + depth;
  if (/src\/|server\/|client\/|app\./.test(lower)) return 30 + depth;
  return 80 + depth;
}

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function safeReadText(filePath: string) {
  try {
    return fs.readFileSync(filePath, "utf8").slice(0, maxExcerpt);
  } catch {
    return undefined;
  }
}
