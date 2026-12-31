import type { User } from "../../drizzle/schema";
import type { Request } from "express";
import { continuaryAuthService } from "./service";
export type AuthEligibility = { linkPending?: boolean; authSource?: "continuary" | "manus"; canonicalResolved?: boolean };
export function canClaimWithAuth(context?: AuthEligibility): boolean {
  return !context?.linkPending && !(context?.authSource === "continuary" && !context.canonicalResolved);
}
export async function foundingEligibility(user: User, req: Request): Promise<AuthEligibility> {
  const privateUser = user as User & { _authSource?: "continuary" | "manus"; _authLinkPending?: boolean };
  return { authSource: privateUser._authSource, canonicalResolved: user.id > 0, linkPending: privateUser._authLinkPending === true || await continuaryAuthService.isLinkPending(req) };
}
