import { afterEach, describe, expect, it, vi } from "vitest";

import { LibraryTendrilClient, type LibraryTendrilConfig } from "../server/src/libraryTendrilClient.js";

function config(overrides: Partial<LibraryTendrilConfig> = {}): LibraryTendrilConfig {
  return {
    enabled: true,
    serviceUrl: "http://127.0.0.1:47832",
    token: "continuity-token",
    actorId: "continuity-agent",
    timeoutMs: 1_000,
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("LibraryTendrilClient", () => {
  it("is disabled without explicit enablement", async () => {
    const client = new LibraryTendrilClient(config({ enabled: false }));
    expect(client.available()).toBe(false);
    await expect(client.query("handoffs")).rejects.toThrow("disabled");
  });

  it("uses an authenticated observe envelope", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ protocolVersion: "gloa-tendril/1", taskId: "task", status: "ok", authorityStatus: "non_mutating_observation" }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new LibraryTendrilClient(config());
    await expect(client.query("handoff boundary")).resolves.toMatchObject({ status: "ok" });
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    const envelope = JSON.parse(String(options.body));
    expect(envelope.actor).toEqual({ id: "continuity-agent", kind: "agent" });
    expect(envelope.mode).toBe("observe");
    expect(envelope.action).toBe("query");
    expect((options.headers as Record<string, string>).Authorization).toBe("Bearer continuity-token");
    expect(options.redirect).toBe("error");
    expect("publish" in client).toBe(false);
  });

  it("rejects non-loopback endpoints", async () => {
    const client = new LibraryTendrilClient(config({ serviceUrl: "https://example.com" }));
    expect(client.available()).toBe(false);
    await expect(client.listRecords()).rejects.toThrow("loopback-only");
  });
});
