import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import type { Request, Response } from "express";
import { sdk } from "../_core/sdk";
import { AUTH_PREFIX, authCookieOptions, cookies, GOOGLE_FLOW_COOKIE, nonce, readSignedCookie, requestOrigin, safeReturnTo, signedCookie } from "./security";

// Launch policy: no endpoint or owner toggle can enable Google in this build.
export const GOOGLE_ENABLED = false;
export const GOOGLE_SCOPES = ["openid", "email", "profile"] as const;
type Flow = { state: string; redirectUri: string; returnTo: string; exp: number };
export type VerifiedGoogleBridge = (req: Request, res: Response, identity: { email: string; openId: string; returnTo: string }) => Promise<{ status: string; returnTo?: string }>;
export async function startGoogle(req: Request, res: Response) {
  if (!GOOGLE_ENABLED) return res.status(403).json({ status: "blocked", message: "Google sign-in is not enabled. Continue with Manus." });
  const projectId = process.env.MANUS_PROJECT_ID ?? process.env.VITE_APP_ID;
  const api = process.env.MANUS_OAUTH_API_URL ?? process.env.OAUTH_SERVER_URL;
  const secret = process.env.MANUS_JWT_SECRET;
  if (!projectId || !api || !secret || secret.length < 32) return res.status(503).json({ status: "blocked", message: "Google sign-in is unavailable." });
  const redirectUri = `${requestOrigin(req)}${AUTH_PREFIX}/google/callback`;
  const state = nonce();
  res.cookie(GOOGLE_FLOW_COOKIE, signedCookie("google-flow", { state, redirectUri, returnTo: safeReturnTo(req.query.returnTo), exp: Date.now() + 600_000 }), { ...authCookieOptions(req), maxAge: 600_000 });
  // Platform owns PKCE, nonce, OIDC validation and provider tokens. The app
  // requests only the platform's Google email/profile/openid sign-in contract.
  const assertion = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setIssuer(projectId).setSubject(projectId).setAudience(api).setIssuedAt().setExpirationTime("5m").setJti(randomUUID()).sign(new TextEncoder().encode(secret));
  const response = await fetch(`${api.replace(/\/$/, "")}/webdev.v1.WebDevAuthPublicService/StartProviderLogin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId, provider: "WEBDEV_LOGIN_PROVIDER_GOOGLE", redirectUri, state, clientAssertionType: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", clientAssertion: assertion }), signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("GOOGLE_PLATFORM_UNAVAILABLE");
  const result = await response.json() as { redirectUrl?: string };
  if (!result.redirectUrl || new URL(result.redirectUrl).protocol !== "https:") throw new Error("GOOGLE_PLATFORM_UNAVAILABLE");
  return res.redirect(302, result.redirectUrl);
}
export async function callbackGoogle(req: Request, res: Response, bridge: VerifiedGoogleBridge) {
  if (!GOOGLE_ENABLED) return res.status(403).json({ status: "blocked", message: "Google sign-in is not enabled. Continue with Manus." });
  const flow = readSignedCookie<Flow>("google-flow", cookies(req)[GOOGLE_FLOW_COOKIE]);
  res.clearCookie(GOOGLE_FLOW_COOKIE, authCookieOptions(req));
  if (!flow || flow.exp <= Date.now() || flow.state !== req.query.state || flow.redirectUri !== `${requestOrigin(req)}${AUTH_PREFIX}/google/callback` || typeof req.query.code !== "string" || req.query.error) return res.redirect(302, "/sign-in?auth_error=google");
  const token = await sdk.exchangeCodeForToken(req.query.code, Buffer.from(flow.redirectUri).toString("base64"));
  const provider = await sdk.getUserInfo(token.accessToken) as Awaited<ReturnType<typeof sdk.getUserInfo>> & { emailVerified?: boolean; loginProvider?: string };
  if (!provider.openId || !provider.email || provider.emailVerified !== true || !/google/i.test(provider.loginProvider ?? provider.loginMethod ?? provider.platform ?? "")) return res.redirect(302, "/sign-in?auth_error=google");
  // No db.upsertUser(provider), provider-name overwrite or Google default user
  // creation. Only a proven-email canonical bridge may admit this identity.
  const result = await bridge(req, res, { email: provider.email.trim().toLowerCase(), openId: provider.openId, returnTo: safeReturnTo(flow.returnTo) });
  return res.redirect(302, result.status === "signed_in" ? safeReturnTo(result.returnTo) : `/sign-in?link=required&returnTo=${encodeURIComponent(flow.returnTo)}`);
}
