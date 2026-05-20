import { describe, expect, it } from "vitest";
import { normalizeStringList } from "../shared/listNormalization";

describe("health render safety", () => {
  it("normalizes Tauri stringified empty health blockers", () => {
    expect(normalizeStringList("[]")).toEqual([]);
  });

  it("normalizes Tauri stringified populated health blockers", () => {
    expect(normalizeStringList("[\"validation is not marked passing\"]")).toEqual(["validation is not marked passing"]);
  });

  it("keeps malformed persisted list text renderable instead of throwing", () => {
    expect(normalizeStringList("not-json")).toEqual(["not-json"]);
  });

  it("keeps normal API arrays unchanged for health recommendations", () => {
    expect(normalizeStringList(["Run npm test", "Review docs warnings"])).toEqual(["Run npm test", "Review docs warnings"]);
  });
});
