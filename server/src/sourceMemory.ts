import path from "node:path";
import type { FolderSnapshot, FolderSnapshotFile, SourceMemoryRecord } from "../../shared/types";
import { id, now } from "./db";

export interface SourceMemoryDraft {
  source_kind: SourceMemoryRecord["source_kind"];
  title: string;
  summary: string;
  source_paths: string[];
}

export function buildSourceMemoryDrafts(snapshot: FolderSnapshot): SourceMemoryDraft[] {
  const drafts = [
    ...markdownSummaries(snapshot.files),
    ...jsonGroupSummaries(snapshot.files)
  ]
    .filter((draft) => shouldKeepDraft(snapshot, draft))
    .sort((a, b) => sourceDraftPriority(a) - sourceDraftPriority(b));
  return dedupeDrafts(drafts).slice(0, 12);
}

export function sourceRecordFromDraft(projectId: string, snapshotId: string, draft: SourceMemoryDraft): SourceMemoryRecord {
  const timestamp = now();
  return {
    id: id(),
    project_id: projectId,
    source_kind: draft.source_kind,
    title: draft.title,
    summary: draft.summary,
    source_paths: draft.source_paths,
    status: "pending",
    provenance_snapshot_id: snapshotId,
    created_at: timestamp,
    updated_at: timestamp
  };
}

function markdownSummaries(files: FolderSnapshotFile[]): SourceMemoryDraft[] {
  return files
    .filter((file) => file.kind === "text" && /\.md$/i.test(file.path) && file.excerpt?.trim())
    .sort((a, b) => markdownPriority(a.path) - markdownPriority(b.path))
    .slice(0, 10)
    .map((file) => ({
      source_kind: "markdown" as const,
      title: markdownTitle(file),
      summary: summarizeMarkdown(file.excerpt ?? "", file.path),
      source_paths: [file.path]
    }));
}

function jsonGroupSummaries(files: FolderSnapshotFile[]): SourceMemoryDraft[] {
  const jsonFiles = files
    .filter((file) => file.kind === "text" && /\.json$/i.test(file.path) && file.excerpt?.trim())
    .map((file) => ({ file, signature: jsonSignature(file.excerpt ?? "") }))
    .filter((item) => item.signature.keys.length > 0);
  const groups: Array<typeof jsonFiles> = [];
  for (const item of jsonFiles) {
    const existing = groups.find((group) => similarity(group[0].signature.keys, item.signature.keys) >= 0.72);
    if (existing) existing.push(item);
    else groups.push([item]);
  }
  return groups
    .filter((group) => group.length > 1)
    .sort((a, b) => b.length - a.length)
    .slice(0, 5)
    .map((group) => {
      const keys = commonKeys(group.map((item) => item.signature.keys));
      const paths = group.map((item) => item.file.path);
      const label = jsonGroupLabel(paths);
      return {
        source_kind: "json-group" as const,
        title: `${label} JSON group (${group.length} files)`,
        summary: [
          `${group.length} JSON files appear to share a similar structure.`,
          keys.length ? `Shared keys include ${keys.slice(0, 10).join(", ")}.` : "The files have overlapping schema shape.",
          `Representative files: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ", ..." : ""}.`
        ].join(" "),
        source_paths: paths
      };
    });
}

function summarizeMarkdown(text: string, filePath: string) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headings = lines.filter((line) => /^#{1,4}\s+/.test(line)).map((line) => line.replace(/^#+\s+/, "")).slice(0, 6);
  const commands = Array.from(new Set((text.match(/(?:npm (?:run [\w:-]+|test|build)|pnpm [\w:-]+|yarn [\w:-]+|pytest(?: [\w.\\/-]+)?|python -m pytest|vitest(?: run)?|tsc(?: -p [\w.\\/-]+)?|cargo test|go test \.\/\.\.\.|system_sweep|validate|health check)/gi) ?? []).map((item) => item.trim()))).slice(0, 5);
  const plain = lines
    .filter((line) => !/^#{1,6}\s+/.test(line) && !/^[-*]\s*$/.test(line))
    .slice(0, 8)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return [
    `Summary of ${filePath}.`,
    headings.length ? `Headings: ${headings.join(" / ")}.` : "",
    plain ? trim(plain, 520) : "No prose excerpt was available.",
    commands.length ? `Commands mentioned: ${commands.join(", ")}.` : ""
  ].filter(Boolean).join(" ");
}

function markdownTitle(file: FolderSnapshotFile) {
  const heading = (file.excerpt ?? "").split(/\r?\n/).find((line) => /^#\s+/.test(line.trim()));
  return heading ? heading.replace(/^#\s+/, "").trim() : path.basename(file.path);
}

function markdownPriority(filePath: string) {
  const lower = filePath.toLowerCase();
  const depth = lower.split("/").length;
  if (/(^|\/)readme\.md$/.test(lower)) return depth;
  if (/docs?\//.test(lower)) return 10 + depth;
  if (/architecture|decision|adr|why|continuity|setup/.test(lower)) return 20 + depth;
  if (/fixtures?\//.test(lower)) return 80 + depth;
  return 50 + depth;
}

function sourceDraftPriority(draft: SourceMemoryDraft) {
  const paths = draft.source_paths.join(" ").toLowerCase();
  const depth = Math.min(...draft.source_paths.map((sourcePath) => sourcePath.split("/").length));
  if (draft.source_kind === "markdown" && /(^|\/)readme\.md(\s|$)/.test(paths)) return depth;
  if (/package\.json|pyproject\.toml|cargo\.toml|requirements\.txt/.test(paths)) return 10 + depth;
  if (/docs?\//.test(paths) || /architecture|decision|adr|why|continuity|setup/.test(paths)) return 20 + depth;
  if (draft.source_kind === "json-group") return 40 + depth;
  if (/fixtures?\//.test(paths)) return 90 + depth;
  return 60 + depth;
}

function shouldKeepDraft(snapshot: FolderSnapshot, draft: SourceMemoryDraft) {
  const rootLooksLikeFixture = /(^|[\\/])fixtures?([\\/]|$)/i.test(snapshot.folder_path);
  if (rootLooksLikeFixture) return true;
  const paths = draft.source_paths.join(" ").toLowerCase();
  const nestedFixtureOnly = draft.source_paths.length > 0 && draft.source_paths.every((sourcePath) => /^fixtures?\//i.test(sourcePath));
  if (nestedFixtureOnly) return false;
  if (/(^|\/)(debug logs?|logs?|tmp|temp|cache|caches|backups?)\//i.test(paths)) return false;
  return true;
}

function dedupeDrafts(drafts: SourceMemoryDraft[]) {
  const seen = new Set<string>();
  return drafts.filter((draft) => {
    const key = `${draft.source_kind}:${draft.title.toLowerCase()}:${draft.source_paths.map((item) => item.toLowerCase()).sort().join("|")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function jsonSignature(text: string) {
  try {
    const parsed = JSON.parse(text);
    const keys = Array.from(new Set(collectKeys(parsed).map((key) => key.toLowerCase()))).sort();
    return { keys };
  } catch {
    return { keys: [] as string[] };
  }
}

function collectKeys(value: unknown, prefix = "", depth = 0): string[] {
  if (depth > 2 || value == null) return [];
  if (Array.isArray(value)) return value.slice(0, 3).flatMap((item) => collectKeys(item, `${prefix}[]`, depth + 1));
  if (typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
    const full = prefix ? `${prefix}.${key}` : key;
    return [full, ...collectKeys(child, full, depth + 1)];
  });
}

function similarity(a: string[], b: string[]) {
  const left = new Set(a);
  const right = new Set(b);
  const intersection = [...left].filter((key) => right.has(key)).length;
  const union = new Set([...a, ...b]).size || 1;
  return intersection / union;
}

function commonKeys(groups: string[][]) {
  const [first, ...rest] = groups.map((keys) => new Set(keys));
  if (!first) return [];
  return [...first].filter((key) => rest.every((set) => set.has(key)));
}

function jsonGroupLabel(paths: string[]) {
  const folders = paths.map((filePath) => filePath.split("/").slice(0, -1).join("/")).filter(Boolean);
  const common = folders[0] && folders.every((folder) => folder === folders[0]) ? folders[0] : "";
  return common || "Similar";
}

function trim(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}
