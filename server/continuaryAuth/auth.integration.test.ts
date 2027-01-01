import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql, { type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, sql } from "drizzle-orm";
import express, { type Request, type Response } from "express";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { users } from "../../drizzle/schema";
import { continuaryAuthChallenge as challenges, continuaryAuthIdentity as identities, continuaryAuthLimit as limits, continuaryAuthSettings as settings, continuaryAuthUser as authUsers, continuaryAuthSession as sessions, continuaryAuthVerification as verifications } from "../../drizzle/continuaryAuthSchema";
import { createContinuaryAuthService } from "./service";
import { registerContinuaryAuthRoutes } from "./routes";
import { registerOAuthRoutes } from "../_core/oauth";
import { sdk } from "../_core/sdk";
import { authSecret, CHALLENGE_COOKIE, keyedHash, MANUS_PROOF_COOKIE, signedCookie } from "./security";
import { claimPublicFoundingSeat } from "../foundingCap";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { deleteContinuaryAuthMetadata } from "./deletion";
import { continuaryAuthAccount as accounts } from "../../drizzle/continuaryAuthSchema";

// Never connect to DATABASE_URL. The explicitly local empty auth-test database
// is supplied by the dedicated isolated test runner or parent's synthetic stage.
const url = process.env.CONTINUARY_AUTH_TEST_DATABASE_URL;
const enabled = !!url && /^mysql:\/\/root@127\.0\.0\.1:\d+\/continuary_auth_(backend_test|stage)$/.test(url);
describe.runIf(enabled)("Continuary real service/routes on empty isolated MySQL", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle>;
  let service: ReturnType<typeof createContinuaryAuthService>;
  let at: number;
  let server: Server;
  let base: string;
  let delivered: { email: string; code: string }[];
  const req = (cookie = "", ip = "192.0.2.1") => ({ headers: { host: "127.0.0.1:3000", cookie, origin: "http://127.0.0.1:3000" }, ip, socket: { remoteAddress: ip } }) as Request;
  const response = () => {
    const jar: Record<string, string> = {};
    const headers: string[] = [];
    const res = { cookie: (name: string, value: string) => { jar[name] = value; }, clearCookie: (name: string) => { delete jar[name]; }, append: (_: string, value: string | string[]) => { headers.push(...(Array.isArray(value) ? value : [value])); } } as unknown as Response;
    return { res, jar, headers, cookie: () => [...Object.entries(jar).map(([k, v]) => `${k}=${v}`), ...headers.map(h => h.split(";")[0])].join("; ") };
  };
  const proofCookie = (browser: string, userId: number) => `${CHALLENGE_COOKIE}=${browser}; ${MANUS_PROOF_COOKIE}=${signedCookie("manus-proof", { userId, browserHash: keyedHash("browser", browser), exp: Date.now() + 600_000 })}`;
  async function send(email: string, alreadyMember = false, cookie = "", intent: "sign-in" | "link" = "sign-in", ip?: string) {
    const r = response();
    const result = await service.send(req(cookie, ip), r.res, { email, alreadyMember, intent, returnTo: "/resume-point?thread=tagged" });
    expect(result.status).toBe("sent");
    return { cookie: r.cookie(), code: delivered.at(-1)!.code, email, r };
  }
  async function verify(flow: Awaited<ReturnType<typeof send>>, cookie = flow.cookie, code = flow.code) {
    const r = response();
    const result = await service.verify(req(cookie), r.res, { email: flow.email, code });
    return { result, cookie: r.cookie(), r };
  }
  async function member(openId: string, email: string | null, name = "Original chosen name") {
    await db.insert(users).values({ openId, email, name });
    return (await db.select().from(users).where(eq(users.openId, openId)))[0];
  }
  beforeAll(async () => {
    process.env.CONTINUARY_AUTH_ISOLATED = "1";
    process.env.CONTINUARY_AUTH_SECRET = "isolated-auth-test-purpose-key-32-characters-only";
    process.env.OWNER_OPEN_ID = "AUTH-TEST-OWNER";
    pool = mysql.createPool(url!);
    db = drizzle(pool);
    // Auth tables may already exist in parent's synthetic stage; this runner's
    // own empty test schema is initialized by its private local runner.
    at = Date.now();
    delivered = [];
    service = createContinuaryAuthService({ database: async () => db, now: () => at, sendCode: async (email, code) => { delivered.push({ email, code }); } });
    const app = express();
    app.use(express.json());
    registerContinuaryAuthRoutes(app, service);
    registerOAuthRoutes(app);
    server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  beforeEach(async () => {
    for (const table of ["continuary_auth_session", "continuary_auth_account", "continuary_auth_identity", "continuary_auth_user", "continuary_auth_verification", "continuary_auth_challenge", "continuary_auth_limit", "continuary_auth_settings", "founding_seat_capacity", "users"]) await pool.query(`DELETE FROM \`${table}\``);
    delivered = [];
    at = Date.now();
    await service.setEmailEnabled(true);
  });
  afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await pool.end(); });
  it("creates one canonical account, library user, immutable mapping and own resolvable session after OTP only", async () => {
    const flow = await send(" NEW@EXAMPLE.INVALID ");
    expect(await db.select().from(users)).toHaveLength(0);
    expect(await db.select().from(authUsers)).toHaveLength(0);
    const stored = (await db.select().from(verifications))[0];
    expect(stored.value).not.toContain(flow.code);
    expect(stored.value).toMatch(/^[a-f0-9]{64}:0$/);
    // Verification uses normalized exact email, not aliases.
    flow.email = "new@example.invalid";
    const done = await verify(flow);
    expect(done.result.status).toBe("signed_in");
    const canonical = (await db.select().from(users))[0];
    expect(await db.select().from(authUsers)).toHaveLength(1);
    expect((await db.select().from(identities))[0].canonicalUserId).toBe(canonical.id);
    expect(done.cookie).toContain("continuary.session_token=");
    expect(done.cookie).not.toContain("app_session_id=");
    expect((await service.resolveSession(req(done.cookie)))?.id).toBe(canonical.id);
    expect((await verify(flow)).result.status).toBe("blocked");
    expect(await db.select().from(sessions)).toHaveLength(1);
  });
  it("Already a member Yes never creates; linked Yes reopens exact original ID", async () => {
    const fresh = await send("known@example.invalid", true);
    expect((await verify(fresh)).result.status).toBe("link_required");
    expect(await db.select().from(users)).toHaveLength(0);
    const original = await member("original-known", "known@example.invalid");
    const r = response();
    expect((await service.completeLink(req(proofCookie(fresh.r.jar[CHALLENGE_COOKIE], original.id)), r.res)).status).toBe("signed_in");
    at += 61_000;
    const linked = await send("known@example.invalid", true);
    expect((await verify(linked)).result.status).toBe("signed_in");
    expect(await db.select().from(users)).toHaveLength(1);
    expect((await db.select().from(users))[0].openId).toBe("original-known");
  });
  it("unlinked and duplicate existing emails create no canonical/library users or sessions", async () => {
    await member("existing-one", "duplicate@example.invalid");
    await member("deliberate-second", " DUPLICATE@example.invalid ");
    const flow = await send("duplicate@example.invalid");
    expect((await verify(flow)).result.status).toBe("link_required");
    expect(await db.select().from(authUsers)).toHaveLength(0);
    expect(await db.select().from(sessions)).toHaveLength(0);
    const first = (await db.select().from(users))[0];
    expect((await service.completeLink(req(proofCookie(flow.r.jar[CHALLENGE_COOKIE], first.id)), response().res)).status).toBe("link_required");
    expect(await db.select().from(identities)).toHaveLength(0);
  });
  it("no-email original member links only with fresh strong browser proof and preserves ID/name/openId/billing", async () => {
    const original = await member("original-no-email", null);
    await db.update(users).set({ paypalSubscriptionId: "SYNTHETIC-BILLING", foundingRateLocked: true }).where(eq(users.id, original.id));
    const flow = await send("verified@example.invalid", true, proofCookie("browser-noemail", original.id), "link");
    const done = await verify(flow, proofCookie(flow.r.jar[CHALLENGE_COOKIE], original.id));
    expect(done.result.status).toBe("signed_in");
    const after = (await db.select().from(users))[0];
    expect(after).toMatchObject({ id: original.id, openId: original.openId, name: original.name, email: null, paypalSubscriptionId: "SYNTHETIC-BILLING", foundingRateLocked: true });
    expect(await db.select().from(users)).toHaveLength(1);
  });
  it("wrong original proof cannot relink someone else's identity; legacy cookie alone is insufficient", async () => {
    const original = await member("original", "original@example.invalid");
    const other = await member("other", null);
    const flow = await send("original@example.invalid", true);
    expect((await verify(flow)).result.status).toBe("link_required");
    expect((await service.completeLink(req(flow.cookie + "; app_session_id=forged"), response().res)).status).toBe("link_required");
    expect((await service.completeLink(req(proofCookie(flow.r.jar[CHALLENGE_COOKIE], other.id)), response().res)).status).toBe("link_required");
    expect(await db.select().from(identities)).toHaveLength(0);
    expect((await db.select().from(users).where(eq(users.id, original.id)))[0].name).toBe(original.name);
  });
  it("wrong browser, five attempts, expiry, rolling resend and rotate invalidate old code", async () => {
    const flow = await send("limits@example.invalid");
    expect((await verify(flow, `${CHALLENGE_COOKIE}=other-browser`)).result.status).toBe("blocked");
    for (let i = 0; i < 5; i++) expect((await verify(flow, flow.cookie, flow.code === "000000" ? "111111" : "000000")).result.status).toBe("blocked");
    expect((await verify(flow)).result.status).toBe("blocked");
    expect((await service.send(req(flow.cookie), response().res, { email: flow.email, intent: "sign-in", alreadyMember: false })).retryAfter).toBe(60);
    at += 61_000;
    const rotated = await send(flow.email, false, flow.cookie);
    expect((await verify(rotated, rotated.cookie, flow.code)).result.status).toBe("blocked");
    await db.update(challenges).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await verify(rotated)).result.status).toBe("blocked");
    for (let i = 0; i < 3; i++) { at += 61_000; await send(flow.email, false, flow.cookie); }
    at += 61_000;
    expect((await service.send(req(flow.cookie), response().res, { email: flow.email, intent: "sign-in", alreadyMember: false })).status).toBe("blocked");
  });
  it("concurrent verification creates one member, mapping and session; different email aliases remain separate", async () => {
    const flow = await send("race@example.invalid");
    const results = await Promise.all([verify(flow), verify(flow)]);
    expect(results.map(r => r.result.status).sort()).toEqual(["blocked", "signed_in"]);
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(identities)).toHaveLength(1);
    expect(await db.select().from(sessions)).toHaveLength(1);
    const alias = await send("race+second@example.invalid");
    expect((await verify(alias)).result.status).toBe("signed_in");
    expect(await db.select().from(users)).toHaveLength(2);
  });
  it("failure rolls back library user and member creation so OTP retry cannot leave an orphan", async () => {
    const flow = await send("rollback@example.invalid");
    await pool.query("CREATE TRIGGER synthetic_session_failure BEFORE INSERT ON continuary_auth_session FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic session failure'");
    await expect(verify(flow)).rejects.toThrow();
    expect(await db.select().from(users)).toHaveLength(0);
    expect(await db.select().from(authUsers)).toHaveLength(0);
    expect(await db.select().from(identities)).toHaveLength(0);
    await pool.query("DROP TRIGGER synthetic_session_failure");
    expect((await verify(flow)).result.status).toBe("signed_in");
  });
  it("shared IP limit is durable across independent service instances", async () => {
    await db.insert(limits).values({ key: `ip:${keyedHash("ip-limit", "192.0.2.1")}`, sends: Array.from({ length: 30 }, () => at - 10_000) });
    const second = createContinuaryAuthService({ database: async () => db, now: () => at, sendCode: async () => { throw new Error("must not send"); } });
    expect((await second.send(req(), response().res, { email: "ip@example.invalid", intent: "sign-in", alreadyMember: false })).status).toBe("blocked");
  });
  it("kill switch blocks send and verify immediately but existing mapped sessions remain valid", async () => {
    const flow = await send("off@example.invalid");
    const done = await verify(flow);
    await service.setEmailEnabled(false);
    expect(await service.emailEnabled()).toBe(false);
    expect((await service.send(req(), response().res, { email: "off2@example.invalid", intent: "sign-in", alreadyMember: false })).status).toBe("blocked");
    expect((await service.resolveSession(req(done.cookie)))?.email).toBe(flow.email);
    await service.logout(req(done.cookie), response().res);
    expect(await service.resolveSession(req(done.cookie))).toBeNull();
  });
  it("real HTTP facade enforces exact same-origin JSON, Google off, raw-route denial, owner toggle proof", async () => {
    const call = (path: string, body: unknown, origin = base) => fetch(`${base}/api/continuary-auth/${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
    expect((await call("send-code", { email: "http@example.invalid", intent: "sign-in", alreadyMember: false }, "https://evil.invalid")).status).toBe(403);
    expect((await call("send-code", { email: "http@example.invalid", intent: "sign-in" })).status).toBe(200);
    expect((await (await call("send-code", { email: "http@example.invalid", intent: "sign-in" })).json()).status).toBe("blocked");
    expect((await fetch(`${base}/api/continuary-auth/google/start`)).status).toBe(403);
    expect((await call("private/sign-up/email", {})).status).toBe(404);
    expect((await call("settings/email-enabled", { emailEnabled: false })).status).toBe(403);
    const owner = await member("AUTH-TEST-OWNER", null);
    const result = await fetch(`${base}/api/continuary-auth/settings/email-enabled`, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie: proofCookie("owner-browser", owner.id) }, body: JSON.stringify({ emailEnabled: false }) });
    expect(result.status).toBe(200);
    expect(await service.emailEnabled()).toBe(false);
  });
  it("pending link guards router auto-claim and capacity service without a seat mutation", async () => {
    const original = await member("pending", "pending@example.invalid");
    const flow = await send("pending@example.invalid", true);
    await verify(flow);
    expect(await claimPublicFoundingSeat(original.id, { linkPending: true })).toEqual({ granted: false, linkPending: true });
    const ctx = { req: req(flow.cookie), res: response().res, user: { ...original, _authLinkPending: true }, sessionJti: null, sessionExp: null } as TrpcContext;
    expect(await appRouter.createCaller(ctx).beta.claimFoundingSeat()).toEqual({ granted: false, linkPending: true });
    expect((await db.select().from(users))[0].isFoundingMember).toBe(false);
  });
  it("real fresh Manus start/callback proves original account, preserves chosen name/email and safe return", async () => {
    const original = await member("fresh-original", null, "Tagged original chosen name");
    const token = vi.spyOn(sdk, "exchangeCodeForToken").mockResolvedValue({ accessToken: "external-provider-test", tokenType: "Bearer", expiresIn: 600, refreshToken: "", scope: "", idToken: "" });
    const identity = vi.spyOn(sdk, "getUserInfo").mockResolvedValue({ openId: original.openId, projectId: "synthetic-project", name: "Different provider name", email: "different-provider@example.invalid", loginMethod: "manus" });
    try {
      const start = await fetch(`${base}/api/continuary-auth/manus/start?returnTo=${encodeURIComponent("/sign-in?returnTo=%2Fresume-point")}`, { redirect: "manual" });
      expect(start.status).toBe(302);
      const location = new URL(start.headers.get("location")!);
      expect(location.searchParams.get("provider")).toBe("manus");
      const jar = start.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      const state = location.searchParams.get("state")!;
      const invalid = await fetch(`${base}/api/oauth/callback?code=external-test&state=wrong`, { headers: { cookie: jar }, redirect: "manual" });
      expect(invalid.headers.get("location")).toContain("auth_error");
      expect(token).not.toHaveBeenCalled();
      const callback = await fetch(`${base}/api/oauth/callback?code=external-test&state=${encodeURIComponent(state)}`, { headers: { cookie: jar }, redirect: "manual" });
      expect(callback.headers.get("location")).toBe("/sign-in?returnTo=%2Fresume-point");
      const proofCookies = callback.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      expect(proofCookies).toContain(MANUS_PROOF_COOKIE);
      const after = (await db.select().from(users).where(eq(users.id, original.id)))[0];
      expect(after.name).toBe(original.name);
      expect(after.email).toBeNull();
      expect(after.openId).toBe(original.openId);
      const flow = await send("fresh-linked@example.invalid", true, proofCookies, "link");
      const cookiesCombined = [...proofCookies.split("; ").filter(v => !v.startsWith(`${CHALLENGE_COOKIE}=`)), flow.cookie].join("; ");
      expect((await verify(flow, cookiesCombined)).result.status).toBe("signed_in");
      expect((await db.select().from(identities))[0].canonicalUserId).toBe(original.id);
    } finally { token.mockRestore(); identity.mockRestore(); }
  });
  it.each([true, false])("unknown Manus identity cannot create through fresh linking or direct callback (email enabled=%s)", async emailEnabled => {
    await service.setEmailEnabled(emailEnabled);
    const original = await member("unknown-guard-original", "shared@example.invalid");
    const before = await db.select().from(users);
    const token = vi.spyOn(sdk, "exchangeCodeForToken").mockResolvedValue({ accessToken: "external-provider-test" } as any);
    const identity = vi.spyOn(sdk, "getUserInfo").mockResolvedValue({ openId: "unknown-provider-identity", name: "Unknown", email: original.email, loginMethod: "manus" } as any);
    try {
      const start = await fetch(`${base}/api/continuary-auth/manus/start?returnTo=${encodeURIComponent("/sign-in?link=1&returnTo=%2Fsettings")}`, { redirect: "manual" });
      const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
      const cookie = start.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      for (const headers of [{ cookie }, {}]) {
        const callback = await fetch(`${base}/api/oauth/callback?code=external-test&state=${encodeURIComponent(state)}`, { headers, redirect: "manual" });
        expect(callback.headers.get("location")).toBe("/sign-in?auth_error=original_account");
        expect(callback.headers.getSetCookie().join(";")).not.toMatch(/app_session_id=|continuary_manus_link_proof=/);
        expect(await db.select().from(users)).toEqual(before);
        expect(await db.select().from(authUsers)).toHaveLength(0);
        expect(await db.select().from(identities)).toHaveLength(0);
        expect(await db.select().from(sessions)).toHaveLength(0);
        expect(await pool.query("SELECT * FROM founding_seat_capacity").then(([rows]) => rows)).toHaveLength(0);
      }
    } finally { token.mockRestore(); identity.mockRestore(); }
  });
  it("fresh and legacy existing-member callbacks preserve all six canonical fields, blank names, email-off sessions and native MCP return", async () => {
    const original = await member("exact-original", " original@example.invalid ", "");
    await db.update(users).set({ paypalSubscriptionId: "SYNTHETIC-LOCKED", foundingRateLocked: true }).where(eq(users.id, original.id));
    const protectedFields = (row: typeof users.$inferSelect) => Object.fromEntries(["id", "openId", "name", "email", "paypalSubscriptionId", "foundingRateLocked"].map(key => [key, row[key as keyof typeof row]]));
    const before = protectedFields((await db.select().from(users))[0]);
    const token = vi.spyOn(sdk, "exchangeCodeForToken").mockResolvedValue({ accessToken: "external-provider-test" } as any);
    const identity = vi.spyOn(sdk, "getUserInfo").mockResolvedValue({ openId: original.openId, name: "Different provider name", email: "different@example.invalid", loginMethod: "manus" } as any);
    try {
      for (const emailEnabled of [true, false]) {
        await service.setEmailEnabled(emailEnabled);
        const start = await fetch(`${base}/api/continuary-auth/manus/start?returnTo=${encodeURIComponent("/sign-in?link=1&returnTo=%2Fsettings")}`, { redirect: "manual" });
        const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
        const cookie = start.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
        const fresh = await fetch(`${base}/api/oauth/callback?code=external-test&state=${encodeURIComponent(state)}`, { headers: { cookie }, redirect: "manual" });
        expect(fresh.headers.get("location")).toBe("/sign-in?link=1&returnTo=%2Fsettings");
        expect(fresh.headers.getSetCookie().join(";")).toContain(MANUS_PROOF_COOKIE);
        expect(protectedFields((await db.select().from(users))[0])).toEqual(before);
        const freshCookies = fresh.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
        const authenticated = await sdk.authenticateRequest({ ...req(freshCookies), path: "/api/trpc/auth.me" } as Request);
        expect(authenticated.id).toBe(original.id);
        const native = await fetch(`${base}/api/oauth/callback?code=external-test&state=${encodeURIComponent(Buffer.from(`${base}/api/oauth/callback`).toString("base64"))}`, { headers: { cookie: "continuary_mcp_authorization=synthetic-native-request" }, redirect: "manual" });
        expect(native.headers.get("location")).toBe("/oauth/authorize/continue");
        expect(native.headers.getSetCookie().join(";")).toContain("app_session_id=");
        expect(native.headers.getSetCookie().join(";")).not.toContain(MANUS_PROOF_COOKIE);
        expect(protectedFields((await db.select().from(users))[0])).toEqual(before);
      }
    } finally { token.mockRestore(); identity.mockRestore(); }
  });
  it("generic validation, transport and unexpected route errors mention no outside provider", async () => {
    const bad = await service.send(req(), response().res, { email: "bad@example.invalid", intent: "sign-in" });
    expect(bad.status).toBe("blocked");
    expect(bad.message).not.toMatch(/manus|google/i);
    const failingTransport = createContinuaryAuthService({ database: async () => db, sendCode: async () => { throw new Error("external-only synthetic failure"); } });
    const failed = await failingTransport.send(req(), response().res, { email: "transport@example.invalid", intent: "sign-in", alreadyMember: false });
    expect(failed.status).toBe("blocked");
    expect(failed.message).not.toMatch(/manus|google/i);
    const sendFailure = vi.spyOn(service, "send").mockRejectedValue(new Error("synthetic route failure"));
    try {
      const route = await fetch(`${base}/api/continuary-auth/send-code`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: "route@example.invalid", intent: "sign-in", alreadyMember: false }) });
      expect(route.status).toBe(503);
      expect((await route.json()).message).not.toMatch(/manus|google/i);
      for (const path of ["google/start", "google/callback"]) {
        const google = await fetch(`${base}/api/continuary-auth/${path}`);
        expect(google.status).toBe(403);
        expect((await google.json()).message).not.toMatch(/manus|google/i);
      }
    } finally { sendFailure.mockRestore(); }
    expect(await db.select().from(users)).toHaveLength(0);
  });
  it("SDK resolves new canonical session before missing Manus cookie, and logout revokes library session", async () => {
    const flow = await send("sdk@example.invalid");
    const done = await verify(flow);
    const authenticated = await sdk.authenticateRequest({ ...req(done.cookie), path: "/api/trpc/auth.me" } as Request);
    expect(authenticated.id).toBe((await db.select().from(users))[0].id);
    expect(authenticated._authSource).toBe("continuary");
    const ctx = { req: req(done.cookie), res: response().res, user: authenticated, sessionJti: authenticated._sessionJti, sessionExp: authenticated._sessionExp } as TrpcContext;
    expect((await appRouter.createCaller(ctx).auth.me())?.id).toBe(authenticated.id);
    expect(await appRouter.createCaller(ctx).auth.logout()).toEqual({ success: true });
    expect(await service.resolveSession(req(done.cookie))).toBeNull();
  });
  it("founding claims remain exactly once and full seats preserve Free without denial", async () => {
    const original = await member("founding-once", null);
    const results = await Promise.all([claimPublicFoundingSeat(original.id), claimPublicFoundingSeat(original.id)]);
    expect(results.every(result => result.granted)).toBe(true);
    const [capacity] = await pool.query("SELECT claimed FROM founding_seat_capacity WHERE id=1");
    expect((capacity as { claimed: number }[])[0].claimed).toBe(1);
    await pool.query("UPDATE founding_seat_capacity SET claimed=100 WHERE id=1");
    const free = await member("ordinary-free", null);
    expect(await claimPublicFoundingSeat(free.id)).toEqual({ granted: false, full: true });
    expect((await db.select().from(users).where(eq(users.id, free.id)))[0].isPro).toBe(false);
    expect(await db.select().from(users)).toHaveLength(2);
  });
  it("deletes only mapped verified auth metadata atomically with its canonical fixture, permits re-signup and preserves another identity/session", async () => {
    // A no-email canonical member proves cleanup uses the immutable verified
    // mapping, not users.email. Invoke only the new helper against this fixture.
    const target = await member("cleanup-original", null);
    const flow = await send("cleanup_target@example.invalid", true, proofCookie("cleanup-browser", target.id), "link");
    const done = await verify(flow, proofCookie(flow.r.jar[CHALLENGE_COOKIE], target.id));
    expect(done.result.status).toBe("signed_in");
    const otherFlow = await send("cleanup_target+alias@example.invalid");
    const otherDone = await verify(otherFlow);
    expect(otherDone.result.status).toBe("signed_in");
    const targetIdentity = (await db.select().from(identities).where(eq(identities.canonicalUserId, target.id)))[0];
    const otherIdentity = (await db.select().from(identities).where(eq(identities.email, otherFlow.email)))[0];
    const date = new Date(at);
    await db.insert(accounts).values([targetIdentity, otherIdentity].map((identity, i) => ({ id: `cleanup-account-${i}`, accountId: `synthetic-${i}`, providerId: "synthetic", userId: identity.authUserId, createdAt: date, updatedAt: date })));
    const targetKeys = ["email-verification", "sign-in", "forget-password"].map(type => `${type}-otp-${flow.email}`);
    targetKeys.push(`change-email-otp-${targetIdentity.authUserId}:${flow.email}`);
    const survivorKeys = [`email-verification-otp-${otherFlow.email}`, `email-verification-otp-prefix-${flow.email}`, `email-verification-otp-${flow.email}.suffix`];
    await db.insert(verifications).values([...targetKeys, ...survivorKeys].map((identifier, i) => ({ id: `cleanup-verification-${i}`, identifier, value: "synthetic-hash", expiresAt: new Date(at + 600_000), createdAt: date, updatedAt: date })));
    await db.insert(challenges).values({ browserHash: "cleanup-canonical-challenge", email: "unlinked-request@example.invalid", intent: "link", alreadyMember: true, returnTo: "/today", originalManusUserId: target.id, expiresAt: new Date(at + 600_000) });
    await expect(deleteContinuaryAuthMetadata(db, target.id, async tx => {
      await tx.delete(users).where(eq(users.id, target.id));
      throw new Error("synthetic canonical deletion failure");
    })).rejects.toThrow("synthetic canonical deletion failure");
    expect(await db.select().from(identities)).toHaveLength(2);
    expect(await db.select().from(accounts)).toHaveLength(2);
    expect(await db.select().from(verifications)).toHaveLength(7);
    expect((await service.resolveSession(req(done.cookie)))?.id).toBe(target.id);
    await db.update(authUsers).set({ emailVerified: false }).where(eq(authUsers.id, targetIdentity.authUserId));
    await expect(deleteContinuaryAuthMetadata(db, target.id, tx => tx.delete(users).where(eq(users.id, target.id)))).rejects.toThrow("AUTH_DELETION_IDENTITY_CONFLICT");
    expect(await db.select().from(sessions)).toHaveLength(2);
    await db.update(authUsers).set({ emailVerified: true }).where(eq(authUsers.id, targetIdentity.authUserId));
    // Fault-inject just the schema probe; all actual fixtures/transactions remain
    // local. Only the driver's recognized missing auth table may be tolerated.
    const missingTable = { cause: { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlMessage: "Table 'continuary_auth_backend_test.continuary_auth_identity' doesn't exist" } };
    const runProbeFailure = (error: unknown, deleted = vi.fn()) => {
      const connection = { transaction: (operation: (tx: typeof db) => Promise<void>) => db.transaction(tx => operation(new Proxy(tx, { get: (target, key, receiver) => key === "execute" ? async () => { throw error; } : Reflect.get(target, key, receiver) }))) } as unknown as typeof db;
      return { deleted, result: deleteContinuaryAuthMetadata(connection, target.id, deleted) };
    };
    const absent = runProbeFailure(missingTable);
    await absent.result;
    expect(absent.deleted).toHaveBeenCalledOnce();
    for (const error of [new Error("synthetic database failure"), { cause: { code: "ER_BAD_FIELD_ERROR", errno: 1054 } }, { cause: { ...missingTable.cause, sqlMessage: "Table 'continuary_auth_backend_test.users' doesn't exist" } }]) {
      const failed = runProbeFailure(error);
      await expect(failed.result).rejects.toBe(error);
      expect(failed.deleted).not.toHaveBeenCalled();
    }
    await deleteContinuaryAuthMetadata(db, target.id, tx => tx.delete(users).where(eq(users.id, target.id)));
    expect(await db.select().from(authUsers)).toHaveLength(1);
    expect(await db.select().from(identities)).toEqual([otherIdentity]);
    expect((await db.select().from(accounts)).map(row => row.userId)).toEqual([otherIdentity.authUserId]);
    expect((await db.select().from(sessions)).map(row => row.userId)).toEqual([otherIdentity.authUserId]);
    expect((await db.select().from(verifications)).map(row => row.identifier).sort()).toEqual(survivorKeys.sort());
    expect((await db.select().from(challenges)).map(row => row.email)).toEqual([otherFlow.email]);
    expect(await service.resolveSession(req(done.cookie))).toBeNull();
    expect((await service.resolveSession(req(otherDone.cookie)))?.id).toBe(otherIdentity.canonicalUserId);
    at += 61_000;
    const fresh = await send(flow.email);
    expect((await verify(fresh)).result.status).toBe("signed_in");
    const replacement = (await db.select().from(identities).where(eq(identities.email, flow.email)))[0];
    expect(replacement.canonicalUserId).not.toBe(target.id);
    // An unlinked duplicate email must not steal/delete the surviving mapping.
    const duplicate = await member("cleanup-unlinked-duplicate", otherFlow.email);
    at += 61_000;
    expect((await verify(await send(otherFlow.email))).result.status).toBe("link_required");
    expect(await db.select().from(authUsers)).toHaveLength(2);
    expect(await db.select().from(identities)).toHaveLength(2);
    expect(await db.select().from(sessions)).toHaveLength(2);
    await deleteContinuaryAuthMetadata(db, duplicate.id, tx => tx.delete(users).where(eq(users.id, duplicate.id)));
    expect((await service.resolveSession(req(otherDone.cookie)))?.id).toBe(otherIdentity.canonicalUserId);
    expect(await db.select().from(identities)).toHaveLength(2);
    expect(await db.select().from(sessions)).toHaveLength(2);
  });
  it("absent schema or missing strong secret fails closed without fake authenticated member", async () => {
    const disabled = createContinuaryAuthService({ database: async () => null, sendCode: async () => { throw new Error("never send"); } });
    expect(await disabled.emailEnabled()).toBe(false);
    expect(await disabled.resolveSession(req())).toBeNull();
    expect((await disabled.send(req(), response().res, { email: "absent@example.invalid", intent: "sign-in", alreadyMember: false })).status).toBe("blocked");
    const old = process.env.CONTINUARY_AUTH_SECRET;
    process.env.CONTINUARY_AUTH_SECRET = "too-short";
    try { expect(await service.emailEnabled()).toBe(false); } finally { process.env.CONTINUARY_AUTH_SECRET = old; }
  });
});
