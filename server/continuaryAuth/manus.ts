import type { Request, Response } from "express";
import { AUTH_PREFIX, authCookieOptions, authSecret, CHALLENGE_COOKIE, cookies, MANUS_FLOW_COOKIE, nonce, readSignedCookie, requestOrigin, safeReturnTo, setManusProof, signedCookie } from "./security";

type Flow = { state: string; redirectUri: string; returnTo: string; exp: number };
export function startManus(req: Request, res: Response) {
  const origin = requestOrigin(req);
  const redirectUri = `${origin}/api/oauth/callback`;
  const returnTo = safeReturnTo(req.query.returnTo, "/today");
  const appId = process.env.MANUS_PROJECT_ID ?? process.env.VITE_APP_ID;
  const portal = process.env.MANUS_OAUTH_PORTAL_URL ?? process.env.VITE_OAUTH_PORTAL_URL ?? "https://manus.im";
  if (!appId) return res.redirect(302, "/sign-in?auth_error=unavailable");
  const state = authSecret() ? Buffer.from(JSON.stringify({ redirectUri, nonce: nonce() })).toString("base64") : Buffer.from(redirectUri).toString("base64");
  if (authSecret()) {
    res.cookie(MANUS_FLOW_COOKIE, signedCookie("manus-flow", { state, redirectUri, returnTo, exp: Date.now() + 600_000 }), { ...authCookieOptions(req), maxAge: 600_000 });
    if (!cookies(req)[CHALLENGE_COOKIE]) res.cookie(CHALLENGE_COOKIE, nonce(), { ...authCookieOptions(req), maxAge: 600_000 });
  }
  const url = new URL(`${portal.replace(/\/$/, "")}/app-auth`);
  url.searchParams.set("appId", appId);
  url.searchParams.set("redirectUri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("responseType", "code");
  url.searchParams.set("provider", "manus");
  res.redirect(302, url.toString());
}
/** Presence of an invalid fresh flow FAILS CLOSED, never downgrades to legacy. */
export function consumeManusFlow(req: Request, res: Response, state: string): { exchangeState: string; returnTo: string; fresh: boolean } {
  const value = cookies(req)[MANUS_FLOW_COOKIE];
  if (!value) return { exchangeState: state, returnTo: "/", fresh: false };
  const flow = readSignedCookie<Flow>("manus-flow", value);
  res.clearCookie(MANUS_FLOW_COOKIE, authCookieOptions(req));
  if (!flow || flow.state !== state || flow.exp <= Date.now() || flow.redirectUri !== `${requestOrigin(req)}/api/oauth/callback`) throw new Error("MANUS_FLOW_REJECTED");
  return { exchangeState: Buffer.from(flow.redirectUri).toString("base64"), returnTo: safeReturnTo(flow.returnTo), fresh: true };
}
export function finishManusProof(req: Request, res: Response, userId: number) { setManusProof(req, res, userId); }
export const MANUS_START_PATH = `${AUTH_PREFIX}/manus/start`;
