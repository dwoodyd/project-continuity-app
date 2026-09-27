import type { Request } from "express";

/**
 * Keep routine dashboard reads materially higher than mutations. The tighter
 * write limit still protects member data and expensive server work.
 */
export const TRPC_READ_REQUESTS_PER_MINUTE = 300;
export const TRPC_WRITE_REQUESTS_PER_MINUTE = 60;

export function isReadOnlyTrpcRequest(req: Pick<Request, "method">): boolean {
  return req.method === "GET" || req.method === "HEAD";
}

/** Maintenance-only timezone capture must never consume a member's write budget. */
export function isTimezoneCaptureRequest(req: Pick<Request, "path">): boolean {
  return req.path === "/settings.captureTimezone";
}

/**
 * The project owner is exempt only after their signed session resolves to the
 * configured owner OpenID. Anonymous visitors and a spoofed header never skip.
 */
export async function isSignedInOwnerRequest(
  req: Request,
  ownerOpenId: string,
  authenticateRequest: (request: Request) => Promise<{ openId: string }>,
): Promise<boolean> {
  if (!ownerOpenId) return false;
  try {
    const user = await authenticateRequest(req);
    return user.openId === ownerOpenId;
  } catch {
    return false;
  }
}
