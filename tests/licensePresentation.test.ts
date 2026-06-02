import { describe, expect, it } from "vitest";
import { canUsePremiumActions, licenseHeadline, shouldShowActivation } from "../client/src/licensePresentation";
import type { LicenseState } from "../client/src/dataClient";

function state(overrides: Partial<LicenseState>): LicenseState {
  return {
    mode: "active",
    premium_unlocked: true,
    read_only: false,
    message: "",
    buy_url: "https://example.com",
    ...overrides
  };
}

describe("desktop subscription presentation", () => {
  it("shows activation before a fresh public install can enter the workspace", () => {
    expect(shouldShowActivation(state({ mode: "activation-required", premium_unlocked: false, read_only: true }))).toBe(true);
  });

  it("keeps offline grace premium actions available with a clear headline", () => {
    const grace = state({ mode: "offline-grace", premium_unlocked: true });
    expect(canUsePremiumActions(grace)).toBe(true);
    expect(licenseHeadline(grace)).toBe("Offline grace period");
  });

  it("marks expired subscriptions read-only without hiding the workspace", () => {
    const expired = state({ mode: "expired", premium_unlocked: false, read_only: true });
    expect(shouldShowActivation(expired)).toBe(false);
    expect(canUsePremiumActions(expired)).toBe(false);
    expect(licenseHeadline(expired)).toBe("Subscription refresh required");
  });
});
