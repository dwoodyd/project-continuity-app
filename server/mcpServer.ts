import { createHash, createHmac, randomBytes, randomUUID } from "crypto";
import type { Request, Response, NextFunction } from "express";
import express from "express";
import { SignJWT, jwtVerify } from "jose";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { completeThread, createThread, getThreadBySlug, listThreads, updateThreadBySlug } from "./db";
import { THREAD_CATEGORIES, THREAD_SLUG_PATTERN, validateOneNextAction, validateThreadWrite } from "./threads";
import { ENV } from "./_core/env";
import { sdk, type AuthenticatedUser } from "./_core/sdk";
import {
  MCP_RESOURCE,
  MCP_SCOPE,
  bindMcpAuthorizationRequest,
  completeMcpAuthorizationRequest,
  consumeMcpAuthorizationCode,
  createMcpAuthorizationRequest,
  getActiveMcpGrant,
  getMcpAuthorizationRequest,
  getMcpAuthorizationRequestById,
  getMcpClient,
  getOrCreateMcpGrant,
  getUnconsumedMcpAuthorizationCode,
  hashMcpSecret,
  issueMcpAuthorizationCode,
  issueMcpRefreshToken,
  listMcpGrants,
  registerMcpClient,
  revokeMcpGrant,
  rotateMcpRefreshToken,
  touchMcpClient,
  touchMcpGrant,
} from "./mcpOAuthStore";
import { getSessionCookieOptions } from "./_core/cookies";
import { requestOrigin } from "./continuaryAuth/security";
import { mcpConsentPolicy } from "./mcpConsentPolicy";

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const MCP_RATE_LIMIT = 60;
const MCP_RATE_WINDOW_MS = 60 * 1000;
const AUTH_REQUEST_COOKIE = "continuary_mcp_authorization";
const INSTRUCTIONS = "You maintain the user's Resume Point in Continuary. One next action per thread, never a list. Never use the words overdue, late, behind, or streak. Never count open threads. Never choose for the user; when they ask what to do, call get_summary and offer one option per category as equals. At the end of a working conversation, or when the user asks, call list_threads, then upsert only what changed and complete finished actions. Reply in five lines or fewer.";

type McpAccessClaims = { sub: string; client_id: string; grant_id: string; scope: string; aud: string | string[]; iss: string; typ?: string };
type McpAuth = { userId: number; clientId: string; grantId: string; scope: string; resource: string };
type McpConsentDecision = { requestId: string; userId: number; clientId: string; resource: string };
type McpSession = { transport: StreamableHTTPServerTransport; userId: number; clientId: string; grantId: string; lastActive: number };
type RateBucket = { count: number; resetsAt: number };
const sessions = new Map<string, McpSession>();
const rateBuckets = new Map<string, RateBucket>();

function publicBase(req?: Request): string {
  // Isolated staging must never send its native consent form to production.
  // This changes only URL construction, not identity or authorization checks.
  if (req && process.env.CONTINUARY_AUTH_ISOLATED === "1") {
    const databaseHost = new URL(process.env.DATABASE_URL || "http://missing").hostname;
    if (["127.0.0.1", "localhost"].includes(databaseHost)) return requestOrigin(req);
  }
  if (ENV.isProduction) return "https://app.continuary.app";
  if (req) return `${req.protocol}://${req.get("host")}`;
  return "http://localhost:3000";
}
function mcpResource(req?: Request) { return `${publicBase(req)}/mcp`; }
function issuer(req?: Request) { return publicBase(req); }
function jsonError(res: Response, status: number, code: string, message: string) {
  res.status(status).set("Cache-Control", "no-store").json({ error: code, error_description: message });
}
type McpConsentRejectionReason =
  | "invalid_decision"
  | "not_found"
  | "user_mismatch"
  | "client_mismatch"
  | "resource_mismatch"
  | "already_consumed"
  | "expired_time"
  | "claim_conflict";
function rejectMcpConsent(
  res: Response,
  reason: McpConsentRejectionReason,
  details: Record<string, string | number | null | undefined> = {},
) {
  // Do not log raw decision tokens, authorization codes, or refresh tokens.
  // These stable IDs are enough to correlate a real consent failure with its
  // durable request record without exposing reusable credentials.
  console.warn("[MCP OAuth] Consent decision rejected", JSON.stringify({ reason, ...details }));
  const message: Record<McpConsentRejectionReason, string> = {
    invalid_decision: "This approval form could not be verified. Return to your assistant and try again.",
    not_found: "This connection request could not be found. Return to your assistant and try again.",
    user_mismatch: "This connection belongs to a different Continuary account.",
    client_mismatch: "This connection request no longer matches that assistant. Return to your assistant and try again.",
    resource_mismatch: "This connection request no longer matches Continuary. Return to your assistant and try again.",
    already_consumed: "This connection was already approved. Return to your assistant to finish connecting.",
    expired_time: "This connection request expired. Return to your assistant and try again.",
    claim_conflict: "This connection is being finalized. Return to your assistant and try again.",
  };
  return jsonError(res, reason === "user_mismatch" ? 403 : 400, reason === "user_mismatch" ? "access_denied" : "invalid_request", message[reason]);
}
function b64(bytes = 32) { return randomBytes(bytes).toString("base64url"); }
function mcpSigningSecret() {
  if (ENV.mcpOauthSigningSecret.length >= 32) return ENV.mcpOauthSigningSecret;
  if (ENV.isProduction) {
    throw new Error("MCP_OAUTH_SIGNING_SECRET must be set to a 32+ character shared production secret.");
  }
  // Local development remains convenient without weakening production. This
  // value is only used where NODE_ENV is not production.
  return ENV.cookieSecret || "continuary-local-mcp-oauth-development-secret";
}
function mcpKey() {
  // MCP artifacts use a dedicated deployment-shared key and therefore cannot
  // be signed or verified with the app-session JWT secret.
  return new TextEncoder().encode(createHash("sha256").update(`${mcpSigningSecret()}:continuary:mcp:access:v1`).digest("hex"));
}
function mcpConsentDecisionKey() {
  // A consent submission has a different purpose from an MCP access token. A
  // distinct key prevents either artifact from being accepted in the other flow.
  return new TextEncoder().encode(createHash("sha256").update(`${mcpSigningSecret()}:continuary:mcp:consent:v1`).digest("hex"));
}
function sameOrigin(req: Request, origin: string) {
  const supplied = req.header("origin");
  return !supplied || supplied === origin;
}
function isSafeRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch { return false; }
}
function redirectMatches(requested: string, registered: string): boolean {
  if (requested === registered) return true;
  try {
    const a = new URL(requested); const b = new URL(registered);
    const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return loopback.has(a.hostname) && loopback.has(b.hostname) && a.protocol === b.protocol && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch { return false; }
}
function serializeThread(thread: NonNullable<Awaited<ReturnType<typeof getThreadBySlug>>>) {
  return {
    slug: thread.slug, title: thread.title, state: thread.state, nextAction: thread.nextAction,
    hardDate: thread.hardDate, hardDateLabel: thread.hardDateLabel, category: thread.category,
    parked: thread.parked, order: thread.order, touchedAt: thread.touchedAt.toISOString(), version: thread.version,
  };
}
function mcpResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> };
}
function mcpToolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}
function isMcpRateLimited(userId: number) {
  const now = Date.now(); const key = String(userId); const existing = rateBuckets.get(key);
  if (!existing || existing.resetsAt <= now) { rateBuckets.set(key, { count: 1, resetsAt: now + MCP_RATE_WINDOW_MS }); return false; }
  existing.count += 1;
  return existing.count > MCP_RATE_LIMIT;
}
async function issueAccessToken(input: McpAuth, request?: Request) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ client_id: input.clientId, grant_id: input.grantId, scope: input.scope, typ: "at+jwt" })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setIssuer(issuer(request)).setAudience(input.resource).setSubject(String(input.userId))
    .setIssuedAt(now).setNotBefore(now).setExpirationTime(now + ACCESS_TOKEN_TTL_SECONDS).setJti(randomUUID()).sign(mcpKey());
}
async function verifyMcpAccessToken(value: string, req: Request): Promise<McpAuth | null> {
  try {
    const expectedIssuer = issuer(req); const expectedResource = mcpResource(req);
    const { payload, protectedHeader } = await jwtVerify(value, mcpKey(), { algorithms: ["HS256"], issuer: expectedIssuer, audience: expectedResource, typ: "at+jwt" });
    if (protectedHeader.typ !== "at+jwt" || typeof payload.sub !== "string" || typeof payload.client_id !== "string" || typeof payload.grant_id !== "string" || payload.scope !== MCP_SCOPE) return null;
    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || userId < 1) return null;
    const grant = await getActiveMcpGrant(payload.grant_id, userId, payload.client_id);
    if (!grant || grant.scope !== MCP_SCOPE || grant.resource !== expectedResource) return null;
    await Promise.all([touchMcpGrant(grant.id), touchMcpClient(grant.clientId)]).catch(() => undefined);
    return { userId, clientId: grant.clientId, grantId: grant.id, scope: grant.scope, resource: grant.resource };
  } catch { return null; }
}
async function issueMcpConsentDecision(
  request: NonNullable<Awaited<ReturnType<typeof getMcpAuthorizationRequest>>>,
  userId: number,
  req: Request,
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ request_id: request.id, client_id: request.clientId, resource: request.resource, typ: "mcp-consent+jwt" })
    .setProtectedHeader({ alg: "HS256", typ: "mcp-consent+jwt" })
    .setIssuer(issuer(req)).setAudience("mcp-consent").setSubject(String(userId))
    .setIssuedAt(now).setNotBefore(now).setExpirationTime(now + 5 * 60).setJti(randomUUID())
    .sign(mcpConsentDecisionKey());
}
async function verifyMcpConsentDecision(value: string, req: Request): Promise<McpConsentDecision | null> {
  try {
    const { payload, protectedHeader } = await jwtVerify(value, mcpConsentDecisionKey(), {
      algorithms: ["HS256"], issuer: issuer(req), audience: "mcp-consent", typ: "mcp-consent+jwt",
    });
    const userId = Number(payload.sub);
    if (
      protectedHeader.typ !== "mcp-consent+jwt" ||
      !Number.isSafeInteger(userId) || userId < 1 ||
      typeof payload.request_id !== "string" || typeof payload.client_id !== "string" ||
      typeof payload.resource !== "string" || payload.typ !== "mcp-consent+jwt"
    ) return null;
    return { requestId: payload.request_id, userId, clientId: payload.client_id, resource: payload.resource };
  } catch { return null; }
}
function mcpUnauthorized(res: Response, req: Request) {
  res.set("WWW-Authenticate", `Bearer resource_metadata="${publicBase(req)}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPE}"`);
  return jsonError(res, 401, "invalid_token", "A valid Continuary MCP access token is required.");
}
function renderConsent(request: NonNullable<Awaited<ReturnType<typeof getMcpAuthorizationRequest>>>, clientName: string, base: string, decisionToken: string, cspNonce: string) {
  const safe = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Connect assistant · Continuary</title><style nonce="${safe(cspNonce)}">body{margin:0;min-height:100vh;background:#080F26;color:#FDF4E0;font-family:Archivo,ui-sans-serif,system-ui;display:grid;place-items:center;padding:24px;box-sizing:border-box}.card{width:min(100%,480px);border:1px solid #273A5B;border-radius:20px;background:#0D1730;box-shadow:0 24px 70px rgb(0 0 0 / .36);overflow:hidden}.head{padding:22px 24px 18px;border-bottom:1px solid #273A5B;display:flex;gap:12px;align-items:center}.mark{display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:#D8921822;color:#EFA201;font-weight:700}.eyebrow{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#B8C2D3}.title{margin:3px 0 0;font-family:Georgia,serif;font-size:25px}.body{padding:24px}.body p{line-height:1.55;color:#DCE5F3}.detail{background:#101D3B;border:1px solid #273A5B;border-radius:12px;padding:14px;margin:18px 0}.detail b{color:#FDF4E0}.detail span{display:block;color:#B8C2D3;font-size:13px;word-break:break-word;margin-top:5px}.actions{display:grid;gap:10px;margin-top:22px}.allow,.deny{border-radius:11px;padding:12px 14px;font:600 14px Archivo,system-ui;cursor:pointer}.allow{border:0;background:#EFA201;color:#080F26}.deny{border:1px solid #273A5B;background:transparent;color:#DCE5F3}</style></head><body><main class="card"><header class="head"><div class="mark">C</div><div><div class="eyebrow">Connected assistant</div><h1 class="title">Connect to Resume Point</h1></div></header><div class="body"><p><b>${safe(clientName)}</b> wants permission to read and update your Resume Point in Continuary.</p><div class="detail"><b>It can access</b><span>Resume Point threads only: their status, one next action, dates, and whether they are parked.</span></div><p>It cannot access Focus Sessions, Capture, Today, Wren, billing, or anything else in Continuary. You can revoke this connection at any time in Settings.</p><form class="actions" method="post" action="${base}/oauth/authorize/approve" target="_top"><input type="hidden" name="decision_token" value="${safe(decisionToken)}"><button class="allow" type="submit">Allow Resume Point access</button></form><form method="post" action="${base}/oauth/authorize/deny" target="_top"><input type="hidden" name="decision_token" value="${safe(decisionToken)}"><button class="deny" type="submit">Cancel</button></form></div></main></body></html>`;
}
function safeRedirectError(redirectUri: string, code: string, state?: string) {
  const url = new URL(redirectUri); url.searchParams.set("error", code); if (state) url.searchParams.set("state", state); return url.toString();
}
type McpAuthorizationRequest = NonNullable<Awaited<ReturnType<typeof getMcpAuthorizationRequestById>>>;
function deriveMcpAuthorizationCode(request: McpAuthorizationRequest, userId: number) {
  // The value is deterministic only for one high-entropy authorization request,
  // and derives from the deployment-shared MCP secret. We persist its hash only.
  return createHmac("sha256", `${mcpSigningSecret()}:continuary:mcp:authorization-code:v1`)
    .update([request.id, userId, request.clientId, request.redirectUri, request.resource, request.codeChallenge].join("\u0000"))
    .digest("base64url");
}
function approvedMcpRedirect(redirectUri: string, code: string, state?: string) {
  const url = new URL(redirectUri); url.searchParams.set("code", code); if (state) url.searchParams.set("state", state); return url.toString();
}
async function redirectExistingMcpApproval(req: Request, res: Response, request: McpAuthorizationRequest, userId: number, audit: Record<string, string | number | null | undefined>) {
  const code = deriveMcpAuthorizationCode(request, userId);
  const existing = await getUnconsumedMcpAuthorizationCode({
    codeHash: hashMcpSecret(code), userId, clientId: request.clientId,
    redirectUri: request.redirectUri, scope: request.scope, resource: request.resource, codeChallenge: request.codeChallenge,
  });
  if (!existing) return false;
  console.info("[MCP OAuth] Replaying approved redirect", JSON.stringify({ ...audit, authorizationCodeId: existing.id }));
  return res.clearCookie(AUTH_REQUEST_COOKIE, getSessionCookieOptions(req)).redirect(302, approvedMcpRedirect(request.redirectUri, code, request.state ?? undefined));
}
async function requestUser(req: Request): Promise<AuthenticatedUser | null> { return sdk.authenticateRequest(req).catch(() => null); }

function createResumePointMcpServer(auth: McpAuth) {
  const server = new McpServer({ name: "Continuary Resume Point", version: "1.0.0" }, { capabilities: {}, instructions: INSTRUCTIONS, maxToolInputElements: 30 });
  server.registerTool("list_threads", { description: "List the user's Resume Point threads: slug, title, state, nextAction, hardDate, hardDateLabel, category, parked, order, touchedAt, version. Read this before any write.", inputSchema: { include_parked: z.boolean().optional().default(true) }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }, async ({ include_parked }) => {
    if (isMcpRateLimited(auth.userId)) return mcpToolError("Rate limit reached. Try again in one minute.");
    const threads = await listThreads(auth.userId); return mcpResult({ threads: (include_parked ? threads : threads.filter((thread) => !thread.parked)).map(serializeThread) });
  });
  server.registerTool("upsert_thread", { description: "Create or update one thread. Send only the fields that changed. nextAction holds exactly one action; lists are rejected. Pass if_version from the last list to avoid overwriting the user's own edits.", inputSchema: { slug: z.string().regex(THREAD_SLUG_PATTERN), title: z.string().max(80).optional(), state: z.string().max(600).optional(), nextAction: z.string().max(200).optional(), hardDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), hardDateLabel: z.string().max(80).nullable().optional(), category: z.enum(THREAD_CATEGORIES).optional(), parked: z.boolean().optional(), order: z.number().int().min(-1_000_000).max(1_000_000).optional(), if_version: z.number().int().positive().optional() }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }, async ({ slug, if_version, ...raw }) => {
    if (isMcpRateLimited(auth.userId)) return mcpToolError("Rate limit reached. Try again in one minute.");
    const validation = validateThreadWrite(raw, { creating: !(await getThreadBySlug(auth.userId, slug)) });
    if (Object.keys(validation.fields).length) return mcpToolError(Object.values(validation.fields).join(" "));
    const existing = await getThreadBySlug(auth.userId, slug);
    if (!existing) {
      const now = new Date(); const created = await createThread({ id: randomUUID(), userId: auth.userId, slug, title: validation.data.title!, state: validation.data.state ?? "", nextAction: validation.data.nextAction ?? "", hardDate: validation.data.hardDate ?? null, hardDateLabel: validation.data.hardDateLabel ?? null, category: validation.data.category ?? "other", parked: validation.data.parked ?? false, order: validation.data.order ?? 0, touchedAt: now, source: `mcp:${auth.clientId}`, version: 1, createdAt: now, updatedAt: now });
      return mcpResult(serializeThread(created));
    }
    const outcome = await updateThreadBySlug(auth.userId, slug, validation.data, { expectedVersion: if_version, source: `mcp:${auth.clientId}` });
    if (outcome.kind === "not_found") return mcpToolError("That Resume Point was not found.");
    if (outcome.kind === "conflict") return mcpToolError("This Resume Point changed before your write was applied.");
    return mcpResult(serializeThread(outcome.thread));
  });
  server.registerTool("complete_next_action", { description: "Mark the thread's current next action done. The app writes it into state so the win stays visible, then sets the new nextAction (or leaves it empty).", inputSchema: { slug: z.string().regex(THREAD_SLUG_PATTERN), nextAction: z.string().max(200).optional().default("") }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }, async ({ slug, nextAction }) => {
    if (isMcpRateLimited(auth.userId)) return mcpToolError("Rate limit reached. Try again in one minute.");
    const problem = validateOneNextAction(nextAction); if (problem) return mcpToolError(problem);
    const thread = await completeThread(auth.userId, slug, nextAction, `mcp:${auth.clientId}`); return thread ? mcpResult(serializeThread(thread)) : mcpToolError("That Resume Point was not found.");
  });
  server.registerTool("park_thread", { description: "Park or unpark a thread. Parked is a normal state, not a failure.", inputSchema: { slug: z.string().regex(THREAD_SLUG_PATTERN), parked: z.boolean() }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }, async ({ slug, parked }) => {
    if (isMcpRateLimited(auth.userId)) return mcpToolError("Rate limit reached. Try again in one minute.");
    const existing = await getThreadBySlug(auth.userId, slug); if (!existing) return mcpToolError("That Resume Point was not found.");
    const result = await updateThreadBySlug(auth.userId, slug, { parked }, { expectedVersion: existing.version, source: `mcp:${auth.clientId}` });
    return result.kind === "updated" ? mcpResult(serializeThread(result.thread)) : mcpToolError(result.kind === "conflict" ? "This Resume Point changed before your write was applied." : "That Resume Point was not found.");
  });
  server.registerTool("get_summary", { description: "The nearest hard date and one next action per category, chosen by the app's own rule (lowest order, not parked, non-empty next action). No ranking.", annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }, async () => {
    if (isMcpRateLimited(auth.userId)) return mcpToolError("Rate limit reached. Try again in one minute.");
    const open = (await listThreads(auth.userId)).filter((thread) => !thread.parked);
    const dated = open.filter((thread) => thread.hardDate).sort((a, b) => a.hardDate!.localeCompare(b.hardDate!))[0];
    const selected = new Map<string, typeof open[number]>();
    for (const thread of open) if (thread.nextAction && !selected.has(thread.category)) selected.set(thread.category, thread);
    const daysToIt = dated?.hardDate ? Math.ceil((Date.parse(`${dated.hardDate}T00:00:00Z`) - Date.now()) / 86_400_000) : null;
    return mcpResult({ nearestHardDate: dated ? { slug: dated.slug, title: dated.title, hardDate: dated.hardDate, hardDateLabel: dated.hardDateLabel } : null, daysToIt, perCategory: Array.from(selected.values()).map((thread) => ({ category: thread.category, slug: thread.slug, title: thread.title, nextAction: thread.nextAction })) });
  });
  return server;
}

export function registerMcpServer(app: express.Express) {
  const router = express.Router();
  router.use((req, res, next) => { res.set("Cache-Control", "no-store"); res.set("Referrer-Policy", "no-referrer"); next(); });
  router.get("/.well-known/oauth-protected-resource", (req, res) => res.json({ resource: mcpResource(req), authorization_servers: [issuer(req)], scopes_supported: [MCP_SCOPE], bearer_methods_supported: ["header"] }));
  router.get("/.well-known/oauth-protected-resource/mcp", (req, res) => res.json({ resource: mcpResource(req), authorization_servers: [issuer(req)], scopes_supported: [MCP_SCOPE], bearer_methods_supported: ["header"] }));
  router.get("/.well-known/oauth-authorization-server", (req, res) => {
    const base = issuer(req); res.json({ issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`, revocation_endpoint: `${base}/oauth/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], scopes_supported: [MCP_SCOPE], token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"] });
  });
  router.post("/oauth/register", async (req, res) => {
    const body = req.body as Record<string, unknown>; const uris = body?.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every((uri) => typeof uri === "string" && uri.length <= 1024 && isSafeRedirectUri(uri))) return jsonError(res, 400, "invalid_client_metadata", "Provide one to ten secure redirect_uris.");
    const method = body.token_endpoint_auth_method === "client_secret_post" || body.token_endpoint_auth_method === "client_secret_basic" ? body.token_endpoint_auth_method : "none";
    if (body.token_endpoint_auth_method && method === "none" && body.token_endpoint_auth_method !== "none") return jsonError(res, 400, "invalid_client_metadata", "Unsupported token endpoint authentication method.");
    const name = typeof body.client_name === "string" ? body.client_name.trim().slice(0, 160) : "Connected assistant"; if (!name) return jsonError(res, 400, "invalid_client_metadata", "A client_name is required.");
    const secret = method === "none" ? undefined : b64(32); const client = await registerMcpClient({ id: randomUUID(), name, redirectUris: uris, tokenEndpointAuthMethod: method, clientSecretHash: secret ? hashMcpSecret(secret) : null, clientSecretExpiresAt: null });
    if (!client) return jsonError(res, 503, "server_error", "Registration is temporarily unavailable.");
    return res.status(201).json({ client_id: client.id, client_name: client.name, redirect_uris: uris, token_endpoint_auth_method: method, ...(secret ? { client_secret: secret } : {}), grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: MCP_SCOPE });
  });
  router.get("/oauth/authorize", async (req, res) => {
    const query = req.query; const clientId = typeof query.client_id === "string" ? query.client_id : ""; const redirectUri = typeof query.redirect_uri === "string" ? query.redirect_uri : ""; const state = typeof query.state === "string" ? query.state : undefined; const scope = typeof query.scope === "string" ? query.scope : ""; const resource = typeof query.resource === "string" ? query.resource : mcpResource(req); const challenge = typeof query.code_challenge === "string" ? query.code_challenge : "";
    const client = await getMcpClient(clientId);
    if (!client || query.response_type !== "code" || query.code_challenge_method !== "S256" || !challenge || challenge.length < 43 || challenge.length > 128 || scope !== MCP_SCOPE || resource !== mcpResource(req) || !redirectUri || !client || !JSON.parse(client.redirectUris).some((uri: string) => redirectMatches(redirectUri, uri))) return jsonError(res, 400, "invalid_request", "This authorization request is not valid.");
    const id = b64(32); await createMcpAuthorizationRequest({ id, clientId, redirectUri, state, scope, resource, codeChallenge: challenge });
    const user = await requestUser(req); res.cookie(AUTH_REQUEST_COOKIE, id, { ...getSessionCookieOptions(req), maxAge: 10 * 60 * 1000 });
    if (user) { await bindMcpAuthorizationRequest(id, user.id); return res.redirect(302, "/oauth/authorize/continue"); }
    return res.redirect(302, "/sign-in?returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  });
  router.get("/oauth/authorize/continue", async (req, res) => {
    const id = (req.headers.cookie?.match(new RegExp(`${AUTH_REQUEST_COOKIE}=([^;]+)`))?.[1]) ?? ""; const request = await getMcpAuthorizationRequest(id); const user = await requestUser(req); if (!request || !user) return jsonError(res, 400, "invalid_request", "This connection request expired. Return to your assistant and try again.");
    if (request.userId === null) await bindMcpAuthorizationRequest(request.id, user.id); else if (request.userId !== user.id) return jsonError(res, 403, "access_denied", "This connection belongs to a different signed-in account.");
    const client = await getMcpClient(request.clientId); if (!client) return jsonError(res, 400, "invalid_client", "That assistant is no longer available.");
    let registeredRedirect = false;
    try {
      registeredRedirect = isSafeRedirectUri(request.redirectUri)
        && JSON.parse(client.redirectUris).some((uri: string) => redirectMatches(request.redirectUri, uri));
    } catch { /* Invalid client metadata cannot widen the consent response policy. */ }
    if (!registeredRedirect) return jsonError(res, 400, "invalid_request", "This authorization request is not valid.");
    const decisionToken = await issueMcpConsentDecision(request, user.id, req);
    const cspNonce = String((res.locals as { cspNonce?: string }).cspNonce ?? "");
    const policy = res.getHeader("Content-Security-Policy");
    if (typeof policy === "string") {
      const origin = new URL(publicBase(req));
      const isolatedHttp = process.env.CONTINUARY_AUTH_ISOLATED === "1" && origin.protocol === "http:"
        && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
      try {
        res.setHeader("Content-Security-Policy", mcpConsentPolicy(policy, request.redirectUri, isolatedHttp));
      } catch {
        return jsonError(res, 400, "invalid_request", "This authorization request is not valid.");
      }
    }
    return res.type("html").send(renderConsent(request, client.name, publicBase(req), decisionToken, cspNonce));
  });
  const decide = async (req: Request, res: Response, allowed: boolean) => {
    // Claude can submit this top-level form from a cross-site popup without
    // carrying the app session cookie. The signed, short-lived decision state
    // below is minted only after the authenticated consent page is rendered,
    // is bound to this request and member, and replaces cookie/origin CSRF
    // coupling for this narrow approval step.
    const rawDecision = typeof req.body?.decision_token === "string" ? req.body.decision_token : "";
    const decision = rawDecision ? await verifyMcpConsentDecision(rawDecision, req) : null;
    if (!decision) {
      return rejectMcpConsent(res, "invalid_decision");
    }
    const request = await getMcpAuthorizationRequestById(decision.requestId);
    const audit = { requestId: decision.requestId, decisionUserId: decision.userId, decisionClientId: decision.clientId };
    if (!request) return rejectMcpConsent(res, "not_found", audit);
    if (request.userId !== decision.userId) return rejectMcpConsent(res, "user_mismatch", { ...audit, requestUserId: request.userId });
    if (request.clientId !== decision.clientId) return rejectMcpConsent(res, "client_mismatch", { ...audit, requestClientId: request.clientId });
    if (request.resource !== decision.resource) return rejectMcpConsent(res, "resource_mismatch", { ...audit, requestResource: request.resource });
    if (request.completedAt) {
      if (allowed && await redirectExistingMcpApproval(req, res, request, decision.userId, audit)) return;
      return rejectMcpConsent(res, "already_consumed", audit);
    }
    if (request.expiresAt <= new Date()) return rejectMcpConsent(res, "expired_time", audit);
    const claimed = await completeMcpAuthorizationRequest(request.id, decision.userId);
    if (claimed !== "claimed") {
      if (allowed && claimed === "already_consumed" && await redirectExistingMcpApproval(req, res, request, decision.userId, audit)) return;
      return rejectMcpConsent(res, claimed, audit);
    }
    if (!allowed) return res.redirect(302, safeRedirectError(request.redirectUri, "access_denied", request.state ?? undefined));
    const grant = await getOrCreateMcpGrant(decision.userId, request.clientId, request.scope, request.resource);
    const code = deriveMcpAuthorizationCode(request, decision.userId);
    await issueMcpAuthorizationCode({ codeHash: hashMcpSecret(code), userId: decision.userId, clientId: request.clientId, grantId: grant.id, redirectUri: request.redirectUri, scope: request.scope, resource: request.resource, codeChallenge: request.codeChallenge });
    return res.clearCookie(AUTH_REQUEST_COOKIE, getSessionCookieOptions(req)).redirect(302, approvedMcpRedirect(request.redirectUri, code, request.state ?? undefined));
  };
  router.post("/oauth/authorize/approve", (req, res) => void decide(req, res, true));
  router.post("/oauth/authorize/deny", (req, res) => void decide(req, res, false));
  router.post("/oauth/token", async (req, res) => {
    const basic = /^Basic\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1]; let basicId: string | undefined; let basicSecret: string | undefined;
    if (basic) { try { [basicId, basicSecret] = Buffer.from(basic, "base64").toString("utf8").split(":", 2); } catch { return jsonError(res, 401, "invalid_client", "Invalid client credentials."); } }
    const clientId = basicId ?? (typeof req.body?.client_id === "string" ? req.body.client_id : ""); const clientSecret = basicSecret ?? (typeof req.body?.client_secret === "string" ? req.body.client_secret : undefined); const client = await getMcpClient(clientId);
    if (!client || (client.clientSecretHash && (!clientSecret || hashMcpSecret(clientSecret) !== client.clientSecretHash))) return jsonError(res, 401, "invalid_client", "Invalid client credentials.");
    const grantType = req.body?.grant_type;
    if (grantType === "authorization_code") {
      const code = typeof req.body?.code === "string" ? req.body.code : ""; const verifier = typeof req.body?.code_verifier === "string" ? req.body.code_verifier : ""; const redirectUri = typeof req.body?.redirect_uri === "string" ? req.body.redirect_uri : undefined; const resource = typeof req.body?.resource === "string" ? req.body.resource : mcpResource(req); if (!code || !verifier) return jsonError(res, 400, "invalid_request", "Authorization code and PKCE verifier are required.");
      const record = await consumeMcpAuthorizationCode(hashMcpSecret(code), clientId, redirectUri); if (!record || resource !== record.resource || createHash("sha256").update(verifier).digest("base64url") !== record.codeChallenge) return jsonError(res, 400, "invalid_grant", "Authorization code or PKCE verifier is invalid.");
      const auth: McpAuth = { userId: record.userId, clientId, grantId: record.grantId, scope: record.scope, resource: record.resource }; const refresh = b64(32); await issueMcpRefreshToken({ tokenHash: hashMcpSecret(refresh), ...auth });
      return res.json({ access_token: await issueAccessToken(auth, req), token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_SECONDS, refresh_token: refresh, scope: record.scope });
    }
    if (grantType === "refresh_token") {
      const raw = typeof req.body?.refresh_token === "string" ? req.body.refresh_token : ""; const resource = typeof req.body?.resource === "string" ? req.body.resource : mcpResource(req); if (!raw) return jsonError(res, 400, "invalid_request", "Refresh token is required."); const refresh = b64(32); const rotation = await rotateMcpRefreshToken(hashMcpSecret(raw), clientId, hashMcpSecret(refresh));
      if (rotation.kind !== "rotated" || resource !== rotation.record.resource) return jsonError(res, 400, "invalid_grant", "Refresh token is invalid or was already used."); const auth: McpAuth = { userId: rotation.record.userId, clientId, grantId: rotation.record.grantId, scope: rotation.record.scope, resource: rotation.record.resource };
      return res.json({ access_token: await issueAccessToken(auth, req), token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_SECONDS, refresh_token: refresh, scope: rotation.record.scope });
    }
    return jsonError(res, 400, "unsupported_grant_type", "Only authorization_code and refresh_token grants are supported.");
  });
  router.post("/oauth/revoke", async (req, res) => {
    const token = typeof req.body?.token === "string" ? req.body.token : ""; const clientId = typeof req.body?.client_id === "string" ? req.body.client_id : ""; if (token && clientId) { const rotation = await rotateMcpRefreshToken(hashMcpSecret(token), clientId, hashMcpSecret(b64(32))); if (rotation.kind === "rotated") await revokeMcpGrant(rotation.record.userId, clientId); } return res.status(200).json({});
  });
  const authenticate = async (req: Request, res: Response, next: NextFunction) => { if (!sameOrigin(req, publicBase(req))) return res.sendStatus(403); const match = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? ""); const auth = match ? await verifyMcpAccessToken(match[1]!, req) : null; if (!auth) return mcpUnauthorized(res, req); (res.locals as { mcpAuth?: McpAuth }).mcpAuth = auth; return next(); };
  const mcpPost = async (req: Request, res: Response) => {
    const auth = (res.locals as { mcpAuth: McpAuth }).mcpAuth; const sessionId = req.header("mcp-session-id"); let entry = sessionId ? sessions.get(sessionId) : undefined;
    if (entry && (entry.userId !== auth.userId || entry.clientId !== auth.clientId || entry.grantId !== auth.grantId)) return res.status(404).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } });
    if (!entry && sessionId) return res.status(404).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } });
    if (!entry && !isInitializeRequest(req.body)) return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Initialize a session first" } });
    if (!entry) {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => b64(24), enableJsonResponse: true, allowedOrigins: [publicBase(req)], enableDnsRebindingProtection: true });
      transport.onclose = () => { const id = transport.sessionId; if (id) sessions.delete(id); };
      const server = createResumePointMcpServer(auth); await server.connect(transport); await transport.handleRequest(req, res, req.body); const id = transport.sessionId; if (id) sessions.set(id, { transport, userId: auth.userId, clientId: auth.clientId, grantId: auth.grantId, lastActive: Date.now() }); return;
    }
    entry.lastActive = Date.now(); return entry.transport.handleRequest(req, res, req.body);
  };
  const mcpGet = async (req: Request, res: Response) => { const auth = (res.locals as { mcpAuth: McpAuth }).mcpAuth; const id = req.header("mcp-session-id"); const entry = id ? sessions.get(id) : undefined; if (!entry || entry.userId !== auth.userId || entry.clientId !== auth.clientId || entry.grantId !== auth.grantId) return res.status(404).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } }); entry.lastActive = Date.now(); return entry.transport.handleRequest(req, res); };
  const mcpDelete = async (req: Request, res: Response) => { const auth = (res.locals as { mcpAuth: McpAuth }).mcpAuth; const id = req.header("mcp-session-id"); const entry = id ? sessions.get(id) : undefined; if (!entry || entry.userId !== auth.userId || entry.clientId !== auth.clientId || entry.grantId !== auth.grantId) return res.status(404).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } }); sessions.delete(id!); await entry.transport.close(); return res.status(204).end(); };
  router.post("/mcp", authenticate, mcpPost); router.get("/mcp", authenticate, mcpGet); router.delete("/mcp", authenticate, mcpDelete);
  app.use(router);
}

export async function listMcpConnectionsForUser(userId: number) { return listMcpGrants(userId); }
export async function revokeMcpConnectionForUser(userId: number, clientId: string) { return revokeMcpGrant(userId, clientId); }
