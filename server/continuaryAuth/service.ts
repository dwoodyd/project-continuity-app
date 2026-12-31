import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Request, Response } from "express";
import { Resend } from "resend";
import { z } from "zod";
import { users } from "../../drizzle/schema";
import { continuaryAuthChallenge as challenges, continuaryAuthIdentity as identities, continuaryAuthLimit as limits, continuaryAuthSettings as settings, continuaryAuthUser as authUsers } from "../../drizzle/continuaryAuthSchema";
import { getDb } from "../db";
import { createLibrary, requestHeaders, type AuthDatabase } from "./library";
import { APP_SCOPE, authCookieOptions, authSecret, CHALLENGE_COOKIE, cookies, keyedHash, MANUS_PROOF_COOKIE, nonce, originalManusProof, requestOrigin, safeReturnTo } from "./security";

export type AuthReply = { status: "sent" | "signed_in" | "link_required" | "blocked"; message?: string; returnTo?: string; retryAfter?: number };
const blocked = (retryAfter?: number): AuthReply => ({ status: "blocked", message: "Please try again or continue with Manus.", ...(retryAfter ? { retryAfter } : {}) });
const linkRequired = (returnTo?: string): AuthReply => ({ status: "link_required", message: "Continue with Manus to reopen your original account and link this email.", returnTo });
const sendSchema = z.object({ email: z.string().trim().toLowerCase().max(320).email(), intent: z.enum(["sign-in", "link"]), alreadyMember: z.boolean().optional(), returnTo: z.string().max(2048).optional() }).strict().refine(v => v.intent !== "sign-in" || typeof v.alreadyMember === "boolean");
const verifySchema = z.object({ email: z.string().trim().toLowerCase().max(320).email(), code: z.string().regex(/^\d{6}$/) }).strict();
type Challenge = typeof challenges.$inferSelect;
const AUTH_TABLES = ["continuary_auth_user", "continuary_auth_session", "continuary_auth_account", "continuary_auth_verification", "continuary_auth_identity", "continuary_auth_settings", "continuary_auth_challenge", "continuary_auth_limit"];
const defaultSender = async (email: string, otp: string) => {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("AUTH_MAIL_UNAVAILABLE");
  const result = await new Resend(key).emails.send({ from: "Continuary <hello@continuary.app>", to: email, subject: "Your Continuary sign-in code", html: `<div style="background:#101826;color:#f6f3eb;padding:32px;font-family:Georgia,serif"><h1>Continuary</h1><p>Your sign-in code is</p><p style="font-size:32px;letter-spacing:8px">${otp}</p><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p><p>First 100 members get 90 days of Pro, no card, and a locked founding rate.</p><p>Your founding rate stays locked for as long as you stay subscribed.</p></div>` });
  if (result.error) throw new Error("AUTH_MAIL_UNAVAILABLE");
};
export type ServiceDependencies = { database?: () => Promise<AuthDatabase | null>; sendCode?: (email: string, code: string) => Promise<void>; now?: () => number };
export function createContinuaryAuthService(dependencies: ServiceDependencies = {}) {
  const database = dependencies.database ?? getDb;
  const sendCode = dependencies.sendCode ?? defaultSender;
  const now = dependencies.now ?? Date.now;
  const schemaCache = new WeakMap<object, { ready: boolean; until: number }>();
  async function schemaReady(db: AuthDatabase): Promise<boolean> {
    const cached = schemaCache.get(db);
    if (cached && cached.until > now()) return cached.ready;
    try {
      const result = await db.execute(sql`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`);
      const found = new Set((result[0] as unknown as { TABLE_NAME: string }[]).map(r => r.TABLE_NAME));
      const ready = AUTH_TABLES.every(name => found.has(name));
      schemaCache.set(db, { ready, until: ready ? Infinity : now() + 5_000 });
      return ready;
    } catch { return false; }
  }
  async function ready(): Promise<AuthDatabase | null> {
    if (!authSecret()) return null;
    const db = await database();
    return db && await schemaReady(db) ? db : null;
  }
  async function emailEnabled(): Promise<boolean> {
    try {
      const db = await ready();
      if (!db || (!dependencies.sendCode && !process.env.RESEND_API_KEY)) return false;
      const row = await db.select().from(settings).where(eq(settings.scope, APP_SCOPE)).limit(1);
      return row[0]?.emailEnabled === true;
    } catch { return false; }
  }
  // All bridge mutations lock the same durable row BEFORE the scoped switch.
  // This also serializes across processes without an in-memory lock or remote call.
  async function lock(tx: AuthDatabase) {
    await tx.insert(limits).values({ key: "canonical", sends: [] }).onDuplicateKeyUpdate({ set: { key: "canonical" } });
    await tx.select().from(limits).where(eq(limits.key, "canonical")).for("update");
  }
  async function enabledInTransaction(tx: AuthDatabase) {
    const row = await tx.select().from(settings).where(eq(settings.scope, APP_SCOPE)).for("update");
    return row[0]?.emailEnabled === true;
  }
  async function setEmailEnabled(email: boolean): Promise<boolean> {
    const db = await ready();
    if (!db || (email && !dependencies.sendCode && !process.env.RESEND_API_KEY)) throw new Error("APP_AUTH_DISABLED");
    await db.transaction(async tx => {
      await lock(tx);
      await tx.insert(settings).values({ scope: APP_SCOPE, emailEnabled: email, updatedAt: new Date(now()) }).onDuplicateKeyUpdate({ set: { emailEnabled: email, updatedAt: new Date(now()) } });
    });
    return email;
  }
  async function challenge(req: Request): Promise<Challenge | null> {
    const browser = cookies(req)[CHALLENGE_COOKIE];
    if (!browser) return null;
    const db = await ready();
    if (!db) return null;
    const rows = await db.select().from(challenges).where(eq(challenges.browserHash, keyedHash("browser", browser))).limit(1);
    return rows[0] ?? null;
  }
  async function isLinkPending(req: Request) {
    try {
      const row = await challenge(req);
      return !!row && (row.intent === "link" || !!row.verifiedAt) && !row.consumedAt && row.expiresAt.getTime() > now();
    } catch { return false; }
  }
  async function emailVerifiedPending(req: Request) {
    try {
      const row = await challenge(req);
      return !!row?.verifiedAt && !row.consumedAt && row.expiresAt.getTime() > now();
    } catch { return false; }
  }
  async function send(req: Request, res: Response, input: unknown): Promise<AuthReply> {
    const parsed = sendSchema.safeParse(input);
    if (!parsed.success) return blocked();
    const db = await ready();
    if (!db || !await emailEnabled()) return blocked();
    const data = parsed.data;
    const origin = requestOrigin(req);
    // A random browser value persists across resend and fresh Manus proof.
    const browser = cookies(req)[CHALLENGE_COOKIE] ?? nonce();
    const browserHash = keyedHash("browser", browser);
    const proof = originalManusProof(req);
    const at = now();
    const returnTo = safeReturnTo(data.returnTo);
    const result = await db.transaction(async tx => {
      await lock(tx);
      if (!await enabledInTransaction(tx)) return { reply: blocked() };
      const keys = [{ key: `email:${keyedHash("email-limit", data.email)}`, cap: 5 }, { key: `ip:${keyedHash("ip-limit", req.ip ?? req.socket?.remoteAddress ?? "unknown")}`, cap: 30 }];
      const updated: { key: string; sends: number[] }[] = [];
      for (const { key, cap } of keys) {
        const rows = await tx.select().from(limits).where(eq(limits.key, key)).for("update");
        const raw: unknown = rows[0]?.sends ?? [];
        const decoded: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (!Array.isArray(decoded) || decoded.some(v => typeof v !== "number" || !Number.isFinite(v))) throw new Error("AUTH_LIMIT_INVALID");
        const sends = (decoded as number[]).filter(v => v > at - 3_600_000);
        const last = sends.at(-1);
        if (key.startsWith("email:") && last !== undefined && at - last < 60_000) return { reply: blocked(Math.ceil((60_000 - (at - last)) / 1000)) };
        if (sends.length >= cap) return { reply: blocked(Math.max(1, Math.ceil((sends[0] + 3_600_000 - at) / 1000))) };
        updated.push({ key, sends: [...sends, at] });
      }
      for (const row of updated) await tx.insert(limits).values(row).onDuplicateKeyUpdate({ set: { sends: row.sends } });
      // Rotate globally for this exact email; other browsers' old challenges die.
      await tx.delete(challenges).where(eq(challenges.email, data.email));
      await tx.insert(challenges).values({ browserHash, email: data.email, intent: data.intent, alreadyMember: data.alreadyMember ?? true, returnTo, originalManusUserId: proof?.userId ?? null, attempts: 0, verifiedAt: null, consumedAt: null, expiresAt: new Date(at + 600_000), createdAt: new Date(at) }).onDuplicateKeyUpdate({ set: { email: data.email, intent: data.intent, alreadyMember: data.alreadyMember ?? true, returnTo, originalManusUserId: proof?.userId ?? null, attempts: 0, verifiedAt: null, consumedAt: null, expiresAt: new Date(at + 600_000), createdAt: new Date(at) } });
      // Private server-only generation stores the library keyed hash without
      // requiring or creating a user. Public library registration is disabled.
      const library = createLibrary(tx, origin);
      const otp = await library.api.createVerificationOTP({ body: { email: data.email, type: "email-verification" }, headers: requestHeaders(req) });
      return { reply: { status: "sent", message: "If you requested a code, check your email.", returnTo } as AuthReply, otp };
    });
    if (result.otp) {
      res.cookie(CHALLENGE_COOKIE, browser, { ...authCookieOptions(req), maxAge: 600_000 });
      try { await sendCode(data.email, result.otp); } catch {
        // No provider errors, OTP, email or SQL are logged or returned.
        // Retain durable rate debit and challenge; a new send can retry after 60s.
        return blocked(60);
      }
    }
    return result.reply;
  }
  async function canonicalMatches(tx: AuthDatabase, email: string) {
    // Binary comparison enforces trim/lower only, never DB accent/alias folding.
    return tx.select().from(users).where(sql`BINARY LOWER(TRIM(${users.email})) = BINARY ${email}`).for("update");
  }
  async function admit(tx: AuthDatabase, req: Request, row: Challenge, linking: boolean): Promise<{ reply: AuthReply; headers?: Headers }> {
    const matches = await canonicalMatches(tx, row.email);
    const mapping = (await tx.select().from(identities).where(eq(identities.email, row.email)).for("update"))[0];
    const ids = new Set(matches.map(u => u.id));
    if (mapping) ids.add(mapping.canonicalUserId);
    if (ids.size > 1) return { reply: linkRequired(row.returnTo) };
    const proof = originalManusProof(req);
    let canonicalId: number;
    let authUserId: string;
    if (linking) {
      if (!proof || (row.originalManusUserId !== null && row.originalManusUserId !== proof.userId)) return { reply: linkRequired(row.returnTo) };
      const original = (await tx.select().from(users).where(eq(users.id, proof.userId)).for("update"))[0];
      if (!original || (ids.size === 1 && !ids.has(original.id))) return { reply: linkRequired(row.returnTo) };
      const savedEmail = original.email?.trim().toLowerCase();
      if (savedEmail && savedEmail !== row.email) return { reply: linkRequired(row.returnTo) };
      const existingIdentity = (await tx.select().from(identities).where(eq(identities.canonicalUserId, original.id)).for("update"))[0];
      if (existingIdentity && existingIdentity.email !== row.email) return { reply: linkRequired(row.returnTo) };
      canonicalId = original.id;
      authUserId = mapping?.authUserId ?? randomUUID();
    } else if (mapping) {
      canonicalId = mapping.canonicalUserId;
      authUserId = mapping.authUserId;
    } else if (ids.size > 0 || row.alreadyMember || row.intent === "link") {
      return { reply: linkRequired(row.returnTo) };
    } else {
      // The global bridge lock prevents two verified browsers from admitting
      // two canonical users. Library user + mapping + member commit together.
      authUserId = randomUUID();
      await tx.insert(users).values({ openId: `email_${randomUUID().replaceAll("-", "")}`, email: row.email, loginMethod: "email-otp", name: null, lastSignedIn: new Date(now()) });
      const created = await canonicalMatches(tx, row.email);
      if (created.length !== 1) throw new Error("AUTH_CANONICAL_CONFLICT");
      canonicalId = created[0].id;
    }
    const canonical = (await tx.select().from(users).where(eq(users.id, canonicalId)).for("update"))[0];
    if (!canonical) throw new Error("AUTH_CANONICAL_MISSING");
    const library = createLibrary(tx, requestOrigin(req));
    if (!mapping) {
      // Use the maintained library's own internal adapter, only after proof and
      // canonical guard, on the very same MySQL transaction as the member.
      const context = await library.$context;
      await context.internalAdapter.createUser({ id: authUserId, email: row.email, emailVerified: true, name: canonical.name ?? "" }, { method: "continuary-verified-bridge" });
      const stored = (await tx.select().from(authUsers).where(eq(authUsers.email, row.email)))[0];
      if (!stored) throw new Error("AUTH_LIBRARY_USER_MISSING");
      authUserId = stored.id;
      await tx.insert(identities).values({ email: row.email, canonicalUserId: canonicalId, authUserId });
    }
    const session = await library.api.continuarySession({ body: { authUserId }, headers: requestHeaders(req), returnHeaders: true });
    await tx.update(challenges).set({ consumedAt: new Date(now()) }).where(eq(challenges.browserHash, row.browserHash));
    return { reply: { status: "signed_in", returnTo: safeReturnTo(row.returnTo) }, headers: session.headers };
  }
  function applySession(req: Request, res: Response, result: { reply: AuthReply; headers?: Headers }) {
    if (result.headers) {
      const setCookies = result.headers.getSetCookie();
      if (setCookies.length) res.append("Set-Cookie", setCookies);
    }
    if (result.reply.status === "signed_in") {
      res.clearCookie(CHALLENGE_COOKIE, authCookieOptions(req));
      res.clearCookie(MANUS_PROOF_COOKIE, authCookieOptions(req));
    }
    return result.reply;
  }
  async function verify(req: Request, res: Response, input: unknown): Promise<AuthReply> {
    const parsed = verifySchema.safeParse(input);
    if (!parsed.success) return blocked();
    const db = await ready();
    const browser = cookies(req)[CHALLENGE_COOKIE];
    if (!db || !browser || !await emailEnabled()) return blocked();
    const browserHash = keyedHash("browser", browser);
    const result = await db.transaction(async tx => {
      await lock(tx);
      if (!await enabledInTransaction(tx)) return { reply: blocked() };
      const row = (await tx.select().from(challenges).where(eq(challenges.browserHash, browserHash)).for("update"))[0];
      if (!row || row.email !== parsed.data.email || row.expiresAt.getTime() <= now() || row.consumedAt || row.verifiedAt || row.attempts >= 5) return { reply: blocked() };
      await tx.update(challenges).set({ attempts: row.attempts + 1 }).where(eq(challenges.browserHash, browserHash));
      let proven = false;
      try {
        await createLibrary(tx, requestOrigin(req)).api.verifyEmailOTP({ body: { email: row.email, otp: parsed.data.code }, headers: requestHeaders(req) });
        proven = true;
      } catch (error) {
        // verifyEmailOTP consumes a correct OTP BEFORE USER_NOT_FOUND. That
        // exact library error proves ownership without precreating a user.
        proven = (error as { body?: { code?: string } }).body?.code === "USER_NOT_FOUND";
      }
      if (!proven) return { reply: blocked() };
      await tx.update(challenges).set({ verifiedAt: new Date(now()) }).where(eq(challenges.browserHash, browserHash));
      return admit(tx, req, row, row.intent === "link");
    });
    return applySession(req, res, result);
  }
  async function completeLink(req: Request, res: Response): Promise<AuthReply> {
    const db = await ready();
    const browser = cookies(req)[CHALLENGE_COOKIE];
    if (!db || !browser || !await emailEnabled() || !originalManusProof(req)) return linkRequired();
    const result = await db.transaction(async tx => {
      await lock(tx);
      if (!await enabledInTransaction(tx)) return { reply: blocked() };
      const row = (await tx.select().from(challenges).where(eq(challenges.browserHash, keyedHash("browser", browser))).for("update"))[0];
      if (!row || !row.verifiedAt || row.consumedAt || row.expiresAt.getTime() <= now()) return { reply: blocked() };
      return admit(tx, req, row, true);
    });
    return applySession(req, res, result);
  }
  async function providerVerified(req: Request, res: Response, identity: { email: string; openId: string; returnTo: string }): Promise<AuthReply> {
    const db = await ready();
    if (!db) return blocked();
    const browser = cookies(req)[CHALLENGE_COOKIE] ?? nonce();
    res.cookie(CHALLENGE_COOKIE, browser, { ...authCookieOptions(req), maxAge: 600_000 });
    const result = await db.transaction(async tx => {
      await lock(tx);
      // Google never permits a default account upsert. Only an already-linked
      // canonical account may sign in; all others need original Manus proof.
      const row: Challenge = { browserHash: keyedHash("browser", browser), email: identity.email.trim().toLowerCase(), intent: "sign-in", alreadyMember: true, returnTo: safeReturnTo(identity.returnTo), originalManusUserId: null, attempts: 0, verifiedAt: new Date(now()), consumedAt: null, expiresAt: new Date(now() + 600_000), createdAt: new Date(now()) };
      await tx.delete(challenges).where(eq(challenges.email, row.email));
      await tx.insert(challenges).values(row).onDuplicateKeyUpdate({ set: row });
      return admit(tx, req, row, false);
    });
    return applySession(req, res, result);
  }
  async function resolveSession(req: Request) {
    if (!req.headers.cookie?.includes("continuary.session_token")) return null;
    const db = await ready();
    if (!db) return null;
    const library = createLibrary(db, requestOrigin(req));
    const session = await library.api.getSession({ headers: requestHeaders(req), query: { disableCookieCache: true } });
    if (!session || !session.user.emailVerified) return null;
    const identity = (await db.select().from(identities).where(and(eq(identities.authUserId, session.user.id), eq(identities.email, session.user.email.trim().toLowerCase()))).limit(1))[0];
    if (!identity) return null;
    const user = (await db.select().from(users).where(eq(users.id, identity.canonicalUserId)).limit(1))[0];
    if (!user) return null;
    return Object.assign(user, { _sessionJti: `continuary:${session.session.id}`, _sessionExp: Math.floor(new Date(session.session.expiresAt).getTime() / 1000), _authSource: "continuary" as const, _authLinkPending: await isLinkPending(req) });
  }
  async function logout(req: Request, res: Response) {
    const jar = cookies(req);
    let origin: string;
    try { origin = requestOrigin(req); } catch { origin = "https://app.continuary.app"; }
    const local = origin.startsWith("http:");
    const options = { httpOnly: true, path: "/", secure: !local, sameSite: local ? "lax" as const : "none" as const };
    try {
      const hasLibrarySession = !!req.headers.cookie?.includes("continuary.session_token");
      const db = authSecret() && (hasLibrarySession || jar[CHALLENGE_COOKIE]) ? await ready() : null;
      if (hasLibrarySession && authSecret() && !db) throw new Error("AUTH_REVOCATION_UNAVAILABLE");
      if (db && jar[CHALLENGE_COOKIE]) {
        await db.delete(challenges).where(eq(challenges.browserHash, keyedHash("browser", jar[CHALLENGE_COOKIE]!)));
      }
      if (db && hasLibrarySession) {
        const library = createLibrary(db, origin);
        const current = await library.api.getSession({ headers: requestHeaders(req), query: { disableCookieCache: true } });
        if (current) await (await library.$context).internalAdapter.deleteSession(current.session.token);
      }
    } finally {
      // Clear every library cookie, even if disabled/missing schema. Never put
      // the new session into the Manus cookie or rotate its signing key.
      for (const name of ["continuary.session_token", "__Secure-continuary.session_token", "continuary.session_data", "__Secure-continuary.session_data", "continuary.dont_remember", "__Secure-continuary.dont_remember", CHALLENGE_COOKIE, MANUS_PROOF_COOKIE, "continuary_manus_flow", "continuary_google_flow"]) res.clearCookie(name, options);
    }
  }
  return { emailEnabled, setEmailEnabled, send, verify, completeLink, providerVerified, resolveSession, isLinkPending, emailVerifiedPending, logout, ready };
}
export const continuaryAuthService = createContinuaryAuthService();
