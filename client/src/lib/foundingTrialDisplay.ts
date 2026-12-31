type FoundingTrialDisplayStatus = {
  isFoundingMember?: boolean | null;
  isPro?: boolean | null;
  billingStatus?: string | null;
  betaEndDate?: Date | string | null;
  trialEndsAt?: Date | string | null;
};

/** Display-only: never grants membership, changes dates, or alters billing. */
export function hasActiveFoundingTrial(
  status: FoundingTrialDisplayStatus | null | undefined,
  now = Date.now()
): boolean {
  if (!status?.isFoundingMember || status.billingStatus === "active") return false;
  const expiry = status.trialEndsAt ?? status.betaEndDate;
  if (!expiry) return false;
  const expiresAt = new Date(expiry).getTime();
  return Number.isFinite(expiresAt) && expiresAt > now;
}
