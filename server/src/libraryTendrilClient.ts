import { randomUUID } from "node:crypto";

export const LIBRARY_TENDRIL_PROTOCOL = "gloa-tendril/1";

export type LibraryPurpose = "research" | "architecture" | "implementation" | "continuity-reference" | "library-governance";

export interface LibraryTendrilConfig {
  enabled: boolean;
  serviceUrl: string;
  token: string;
  actorId: "continuity-agent";
  timeoutMs: number;
}

export interface LibraryTendrilResponse {
  protocolVersion: string;
  requestId: string;
  taskId: string;
  status: "ok" | "denied" | "error";
  authorityStatus: string;
  result?: unknown;
  error?: string;
  completedAt: string;
}

export function libraryTendrilConfigFromEnv(): LibraryTendrilConfig {
  return {
    enabled: process.env.CONTINUITY_LIBRARY_TENDRIL_ENABLED?.toLowerCase() === "true",
    serviceUrl: (process.env.GLOA_TENDRIL_URL ?? "http://127.0.0.1:47832").replace(/\/$/, ""),
    token: process.env.GLOA_TENDRIL_TOKEN ?? "",
    actorId: "continuity-agent",
    timeoutMs: 5_000,
  };
}

export class LibraryTendrilClient {
  readonly config: LibraryTendrilConfig;

  constructor(config: LibraryTendrilConfig = libraryTendrilConfigFromEnv()) {
    this.config = config;
  }

  available(): boolean {
    return this.config.enabled && this.config.token.length > 0 && isLoopback(this.config.serviceUrl);
  }

  query(query: string, purpose: LibraryPurpose = "continuity-reference") {
    return this.send({
      action: "query",
      mode: "observe",
      purpose,
      riskLevel: "low",
      expectedOutput: "Attributed shared Library records permitted for the Continuity Agent",
      payload: { query },
      reversalConditions: [],
    });
  }

  listRecords(purpose: LibraryPurpose = "continuity-reference") {
    return this.send({
      action: "list_records",
      mode: "observe",
      purpose,
      riskLevel: "low",
      expectedOutput: "Permitted shared Library record summaries for continuity work",
      payload: {},
      reversalConditions: [],
    });
  }

  createProposal(input: {
    title: string;
    summary: string;
    sourceIds: string[];
    proposalType?: string;
    purpose?: LibraryPurpose;
  }) {
    return this.send({
      action: "create_proposal",
      mode: "propose",
      purpose: input.purpose ?? "continuity-reference",
      riskLevel: "medium",
      expectedOutput: "A shared proposal awaiting Aleks review",
      payload: {
        title: input.title,
        summary: input.summary,
        sourceIds: input.sourceIds,
        proposalType: input.proposalType ?? "admission",
      },
      reversalConditions: ["Aleks may reject or archive the proposal"],
    });
  }

  private async send(input: {
    action: "query" | "list_records" | "create_proposal";
    mode: "observe" | "propose";
    purpose: LibraryPurpose;
    riskLevel: "low" | "medium";
    expectedOutput: string;
    payload: Record<string, unknown>;
    reversalConditions: string[];
  }): Promise<LibraryTendrilResponse> {
    if (!this.config.enabled) throw new Error("Continuity Library Tendril adapter is disabled");
    if (!this.config.token) throw new Error("Continuity Library Tendril credential is not configured");
    if (!isLoopback(this.config.serviceUrl)) throw new Error("Continuity Library Tendril requires a loopback-only service URL");

    const requestId = `continuity-lib-${randomUUID()}`;
    const envelope = {
      protocolVersion: LIBRARY_TENDRIL_PROTOCOL,
      requestId,
      taskId: `continuity-library-task-${randomUUID()}`,
      planId: `continuity-library-plan-${randomUUID()}`,
      stepId: `continuity-library-step-${randomUUID()}`,
      actor: { id: this.config.actorId, kind: "agent" },
      purpose: input.purpose,
      mode: input.mode,
      action: input.action,
      riskLevel: input.riskLevel,
      expectedOutput: input.expectedOutput,
      fallbackBehavior: "pause_and_report",
      reversalConditions: input.reversalConditions,
      approval: null,
      payload: input.payload,
      requestedAt: new Date().toISOString(),
    };
    const response = await fetch(`${this.config.serviceUrl}/v1/tendril/requests`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(envelope),
      signal: AbortSignal.timeout(this.config.timeoutMs),
      redirect: "error",
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Library Tendril request was rejected (${response.status}): ${text}`);
    const result = JSON.parse(text) as LibraryTendrilResponse;
    if (result.protocolVersion !== LIBRARY_TENDRIL_PROTOCOL) {
      throw new Error("Library Tendril response used an unexpected protocol");
    }
    return result;
  }
}

function isLoopback(value: string): boolean {
  try {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}
