import type { LicenseState } from "./dataClient";

export function shouldShowActivation(state?: LicenseState) {
  return Boolean(state && !state.premium_unlocked && state.mode === "activation-required");
}

export function licenseHeadline(state: LicenseState) {
  if (state.mode === "founder") return "Founder build";
  if (state.read_only) return "Subscription refresh required";
  if (state.mode === "offline-grace") return "Offline grace period";
  return "Subscription active";
}

export function canUsePremiumActions(state?: LicenseState) {
  return !state || state.premium_unlocked;
}
