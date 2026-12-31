import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import { parse } from "cookie";

export const AUTH_PREFIX = "/api/continuary-auth";
export const CHALLENGE_COOKIE = "continuary_auth_challenge";
export const MANUS_FLOW_COOKIE = "continuary_manus_flow";
export const MANUS_PROOF_COOKIE = "continuary_manus_link_proof";
export const GOOGLE_FLOW_COOKIE = "continuary_google_flow";
export const PUBLIC_HOSTS = [
  "app.continuary.app",
  "8328-ijvendancjgl6cfb8g2eu-d7f1861a.us5.manus.computer",
  "3000-ijvendancjgl6cfb8g2eu-d7f1861a.us5.manus.computer",
];
export const APP_SCOPE = "january5";
export function authSecret(): string | null {
  const own = process.env.CONTINUARY_AUTH_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (own) return own.length >= 32 ? own : null;
  const existing = process.env.MCP_OAUTH_SIGNING_SECRET;
  return existing && existing.length >= 32
    ? createHmac("sha256", existing).update("continuary:app-auth:january5:v1").digest("base64url")
    : null;
}
export function keyedHash(purpose: string, value: string): string {
  const key = authSecret();
  if (!key) throw new Error("APP_AUTH_DISABLED");
  return createHmac("sha256", key).update(`${purpose}\0${value}`).digest("hex");
}
export function nonce() { return randomBytes(32).toString("base64url"); }
export function cookies(req: Request) { return parse(req.headers.cookie ?? ""); }
export function safeReturnTo(value: unknown, fallback = "/today"): string {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(value)) return fallback;
  try {
    // Reject encoded slash/backslash/control tricks and external re-interpretation.
    const decoded = decodeURIComponent(value);
    if (decoded.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(decoded)) return fallback;
    const parsed = new URL(value, "https://app.continuary.app");
    return parsed.origin === "https://app.continuary.app" ? `${parsed.pathname}${parsed.search}${parsed.hash}` : fallback;
  } catch { return fallback; }
}
export function requestOrigin(req: Request): string {
  const forwarded = req.headers["x-forwarded-host"];
  const host = typeof forwarded === "string" ? forwarded : req.headers.host;
  if (!host || host.includes(",")) throw new Error("AUTH_ORIGIN_REJECTED");
  const url = new URL(`https://${host}`);
  if (PUBLIC_HOSTS.includes(url.host)) return url.origin;
  if ((process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" || process.env.CONTINUARY_AUTH_ISOLATED === "1") && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    return `http://${url.host}`;
  }
  throw new Error("AUTH_ORIGIN_REJECTED");
}
export function authCookieOptions(req: Request): CookieOptions {
  const local = requestOrigin(req).startsWith("http:");
  return { httpOnly: true, path: "/", secure: !local, sameSite: local ? "lax" : "none" };
}
export function validateMutation(req: Request) {
  const origin = requestOrigin(req);
  if (req.headers.origin !== origin || req.headers["sec-fetch-site"] === "cross-site") throw new Error("AUTH_CSRF_REJECTED");
  if (!req.is("application/json")) throw new Error("AUTH_JSON_REQUIRED");
}
export function signedCookie<T extends object>(purpose: string, data: T): string {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${body}.${keyedHash(purpose, body)}`;
}
export function readSignedCookie<T>(purpose: string, value: string | undefined): T | null {
  if (!value || !authSecret()) return null;
  try {
    const [body, signature, extra] = value.split(".");
    if (!body || !signature || extra) return null;
    const expected = Buffer.from(keyedHash(purpose, body));
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch { return null; }
}
export type ManusProof = { userId: number; browserHash: string; exp: number };
export function originalManusProof(req: Request): ManusProof | null {
  const jar = cookies(req);
  const proof = readSignedCookie<ManusProof>("manus-proof", jar[MANUS_PROOF_COOKIE]);
  if (!proof || proof.exp <= Date.now() || !Number.isSafeInteger(proof.userId) || !jar[CHALLENGE_COOKIE]) return null;
  return proof.browserHash === keyedHash("browser", jar[CHALLENGE_COOKIE]!) ? proof : null;
}
export function setManusProof(req: Request, res: Response, userId: number) {
  if (!authSecret()) return;
  const browser = cookies(req)[CHALLENGE_COOKIE] ?? nonce();
  res.cookie(CHALLENGE_COOKIE, browser, { ...authCookieOptions(req), maxAge: 10 * 60_000 });
  res.cookie(MANUS_PROOF_COOKIE, signedCookie("manus-proof", { userId, browserHash: keyedHash("browser", browser), exp: Date.now() + 10 * 60_000 }), { ...authCookieOptions(req), maxAge: 10 * 60_000 });
}
