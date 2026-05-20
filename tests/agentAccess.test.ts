import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("agent access scripts", () => {
  it("documents read-only memory and health access in CLI and MCP tools", () => {
    const cli = fs.readFileSync("scripts/continuity-cli.mjs", "utf8");
    const mcp = fs.readFileSync("scripts/continuity-mcp.mjs", "utf8");
    const apiDocs = fs.readFileSync("docs/API.md", "utf8");

    expect(cli).toContain("continuity memory --project");
    expect(cli).toContain('command === "memory"');
    expect(mcp).toContain('name: "get_health_report"');
    expect(mcp).toContain('name: "get_project_memory"');
    expect(apiDocs).toContain("`source`");
  });
});
