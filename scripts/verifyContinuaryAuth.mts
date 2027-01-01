import { chromium, expect as baseExpect, type BrowserContext, type Page } from '@playwright/test';
import express from 'express';
import type { Server } from 'node:http';
import superjson from 'superjson';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { and, eq, getTableColumns, is, sql } from 'drizzle-orm';
import { getTableConfig, MySqlTable, type AnyMySqlTable } from 'drizzle-orm/mysql-core';

/** Preparation is not execution. Parent must explicitly authorize this invocation.
 * No app startup/build, managed DB, mail delivery, payment, AI, push, Git or DDL.
 * Only external provider exchange is doubled in an auxiliary real callback server.
 * The external Resend preload is owned by the isolated staging launcher.
 */
const base = process.env.AUTH_VERIFY_BASE || '';
const dsn = new URL(process.env.DATABASE_URL || 'http://missing');
if (process.env.AUTH_STAGE_READY !== '1' || process.env.CONTINUARY_AUTH_ISOLATED !== '1'
  || dsn.protocol !== 'mysql:' || dsn.hostname !== '127.0.0.1' || dsn.port !== '13383'
  || dsn.pathname !== '/continuary_auth_stage' || process.env.NODE_ENV !== 'production'
  || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) {
  throw new Error('Requires parent STAGE READY, AUTH_STAGE_READY=1, production compiled loopback app, and exact isolated continuary_auth_stage DSN. No writes executed.');
}
const runtime = JSON.parse(await readFile('/home/ubuntu/continuary-auth-staging/runtime-private.json', 'utf8'));
for (const key of ['jwt', 'mcp', 'auth']) if (typeof runtime[key] !== 'string' || runtime[key].length < 32) throw new Error('Invalid private staging fixture key.');
process.env.JWT_SECRET = runtime.jwt;
process.env.MANUS_JWT_SECRET = runtime.jwt;
process.env.MCP_OAUTH_SIGNING_SECRET = runtime.mcp;
process.env.CONTINUARY_AUTH_SECRET = runtime.auth;
process.env.BUILT_IN_FORGE_API_KEY = '';
process.env.RESEND_API_KEY = ''; // This process never sends mail or uses the auth service send default.
if (!process.env.VITE_APP_ID) throw new Error('Parent must inject the genuine project app ID.');
// Dynamic imports are essential: SDK ENV is evaluated only after private keys.
const [{ getDb, upsertUser, getUserByOpenId, upsertUserProfile }, schema, { sdk }, { registerOAuthRoutes }, security] = await Promise.all([
  import('../server/db'), import('../drizzle/schema'), import('../server/_core/sdk'), import('../server/_core/oauth'), import('../server/continuaryAuth/security'),
]);
const { users, continuaryAuthChallenge: challenges, continuaryAuthIdentity: identities,
  continuaryAuthLimit: limits, continuaryAuthUser: authUsers, continuaryAuthSession: sessions,
  continuaryAuthAccount: accounts, continuaryAuthVerification: verifications, foundingSeatCapacity } = schema;
const { COOKIE_NAME } = await import('../shared/const');
const expect = baseExpect.configure({ timeout: 30_000 });
const out = '/home/ubuntu/continuary-auth-verification';
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
const prefix = `AUTH-E2E-${tag}`;
const privateOut = `/home/ubuntu/continuary-auth-staging/verifier-${tag}`;
const mailFile = '/home/ubuntu/continuary-auth-staging/synthetic-mails.jsonl';
const fixtures: { label: string; openId: string; id?: number; email?: string; newEmail?: boolean }[] = [];
const emails = new Set<string>();
const ipKeys = new Set<string>();
const clientIds = new Set<string>();
const contexts: BrowserContext[] = [];
const cases: Record<string, { status: 'passed' | 'failed' | 'blocked'; details?: unknown; error?: string }> = {};
class BlockedCase extends Error {}
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const report: Record<string, any> = {
  status: 'running', tag: prefix, base, isolatedDatabase: true, managedWrites: 0,
  realPhone: false, realphone: false, liveEmail: false, liveemail: false, livePayments: false,
  realCompiledUI: false, realHandlers: true, realDurableOTP: true, realBetterAuthSessions: true,
  externalSubstitutions: ['isolated Resend transport for .invalid only', 'SDK exchangeCodeForToken/getUserInfo in auxiliary actual callback only'],
  authBypasses: false, globalCounterArtificiallyChanged: false, cases, screenshots: [], taggedReadbacks: [],
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let callbackServer: Server | undefined;
let callbackBase = '';
let lastPage: Page | undefined;
let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
let provider: { openId: string; name: string; email?: string | null } | undefined;
let expectedExchangeState = '';
const originalExchange = sdk.exchangeCodeForToken;
const originalGetInfo = sdk.getUserInfo;
let serial = 0;
let newMember: typeof fixtures[number] | undefined;
let newContext: BrowserContext | undefined;
let newProjectId: number | undefined;
const chosenName = `River ${prefix} Woods`;
const projectTitle = `${prefix} saved project`;
const taskTitle = `${prefix} saved task`;
const redact = (value: unknown): string => String(value)
  .replace(/[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi, '[email-redacted]')
  .replace(/\b\d{6}\b/g, '[six-digits-redacted]')
  .replace(/(decision_token|session_token|code|token|jwt|secret)([=:]\s*)[^\s&;]+/gi, '$1$2[redacted]');
async function saveReport() { await writeFile(`${out}/auth-result.json`, JSON.stringify(report, null, 2) + '\n'); }
async function run(name: string, test: () => Promise<unknown>) {
  try { const details = await test(); cases[name] = { status: 'passed', ...(details !== undefined ? { details } : {}) }; }
  catch (error) {
    cases[name] = { status: error instanceof BlockedCase ? 'blocked' : 'failed', error: redact(error instanceof Error ? error.message : error) };
    if (lastPage && !lastPage.isClosed()) await photo(lastPage, `failure-${name}`).catch(() => {});
  }
  await saveReport();
  console.log(`[Auth verifier] ${name}: ${cases[name].status}`);
}
function block(name: string, reason: string) { cases[name] = { status: 'blocked', error: reason }; }
function email(label: string) { const value = `${prefix.toLowerCase()}-${label}@example.invalid`; emails.add(value); return value; }
function fixture(label: string, address?: string, newEmail = false) {
  const item = { label, openId: `${prefix}-${label}`.slice(0, 64), email: address, newEmail, id: undefined as number | undefined };
  fixtures.push(item); return item;
}
async function context(width = 1280) {
  const ctx = await browser!.newContext({ viewport: { width, height: 900 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', serviceWorkers: 'block' });
  // Each API-only browser uses a uniquely scoped synthetic IP, exercising the
  // real trusted-proxy request path. UI contexts use the actual loopback IP.
  const ip = `198.18.${parseInt(tag.slice(-2), 16) || 1}.${++serial}`;
  await ctx.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
  ipKeys.add(`ip:${security.keyedHash('ip-limit', ip)}`);
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base || url.origin === callbackBase || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    // External media/fonts may be unavailable during this auth-only suite.
    // Most importantly no native form/navigation can write to production.
    return route.abort('blockedbyclient');
  });
  await ctx.addInitScript('globalThis.__name = callback => callback;');
  await ctx.addInitScript(() => { localStorage.setItem('continuary-splash-seen', '1'); sessionStorage.setItem('trial_banner_dismissed', '1'); });
  contexts.push(ctx); return ctx;
}
async function photo(page: Page, name: string) {
  const path = `${out}/auth-${tag}-${name}.png`;
  // Screenshots never expose fictional email addresses or OTPs either. They
  // preserve compiled layout and exact tagged name/project/task content.
  const sensitive = page.locator('#sign-in-email, #sign-in-code');
  const emailText = page.locator('p,span,a,dd,dt,td,label').filter({ hasText: /@[^\s]+\.invalid/i });
  await page.screenshot({ path, fullPage: true, mask: [sensitive, emailText] });
  report.screenshots.push(path);
}
async function manualMode(page: Page) {
  // Use the existing product choice; never grant AI consent or invoke AI.
  await page.waitForLoadState('networkidle');
  const skip = page.getByRole('button', { name: /^Skip for now.*use manual mode$/i });
  if (await skip.isVisible()) await skip.click();
}
async function rpc(ctx: BrowserContext, name: string, input?: unknown, mutation = false) {
  const encoded = JSON.stringify(superjson.serialize(input ?? null));
  const response = mutation ? await ctx.request.post(`${base}/api/trpc/${name}`, { data: superjson.serialize(input ?? {}), maxRedirects: 0 })
    : await ctx.request.get(`${base}/api/trpc/${name}${input === undefined ? '' : `?input=${encodeURIComponent(encoded)}`}`, { maxRedirects: 0 });
  expect(response.status(), `${name} HTTP`).toBe(200);
  const body = await response.json();
  if (body.error || !body.result) throw new Error(`${name} returned an error, not success`);
  return body.result.data && 'json' in body.result.data ? superjson.deserialize(body.result.data) : body.result.data;
}
async function post(ctx: BrowserContext, action: string, data: unknown) {
  const response = await ctx.request.post(`${base}/api/continuary-auth/${action}`, { data, headers: { Origin: base }, maxRedirects: 0 });
  return { http: response.status(), body: await response.json() };
}
async function uiReply(page: Page, action: string, click: () => Promise<unknown>) {
  // Capture the actual UI request's real server response before location.assign
  // destroys Chromium's response-body resource. No input or response is altered.
  let resolve!: (value: any) => void;
  let reject!: (error: unknown) => void;
  const reply = new Promise<any>((yes, no) => { resolve = yes; reject = no; });
  await page.route(`${base}/api/continuary-auth/${action}`, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      const body = await response.json();
      await route.fulfill({ response });
      resolve(body);
    } catch (error) { reject(error); await route.abort().catch(() => {}); }
  }, { times: 1 });
  await click();
  return reply;
}
async function send(ctx: BrowserContext, address: string, options: Record<string, unknown> = {}) {
  expect(address.endsWith('.invalid') && emails.has(address)).toBe(true);
  return post(ctx, 'send-code', { email: address, intent: 'sign-in', alreadyMember: false, returnTo: '/today', ...options });
}
async function captured(address: string) {
  // A sent response awaits external transport; no application readiness poll.
  const rows = (await readFile(mailFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const mails = rows.filter(row => (Array.isArray(row.to) ? row.to : [row.to]).includes(address));
  const last = mails.at(-1);
  if (!last) throw new Error('Synthetic transport did not capture the expected tagged message');
  // A six-digit CSS hex color is not an OTP. Match visible mail content only.
  const visible = `${last.text || ''} ${String(last.html || '').replace(/<[^>]*>/g, ' ')}`;
  const codes = visible.match(/\b\d{6}\b/g) ?? [];
  if (new Set(codes).size !== 1) throw new Error('Synthetic visible message does not contain one unambiguous six-digit OTP');
  const code = codes[0];
  if (!code) throw new Error('Synthetic message has no six-digit OTP');
  return { code, count: mails.length };
}
async function verify(ctx: BrowserContext, address: string, code?: string) {
  return post(ctx, 'verify-code', { email: address, code: code ?? (await captured(address)).code });
}
async function counts(address: string) {
  const [members, ba, mapped, seats] = await Promise.all([
    db.select({ id: users.id, openId: users.openId }).from(users).where(eq(users.email, address)),
    db.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, address)),
    db.select().from(identities).where(eq(identities.email, address)),
    db.select({ claimed: foundingSeatCapacity.claimed }).from(foundingSeatCapacity).where(eq(foundingSeatCapacity.id, 1)),
  ]);
  let sessionCount = 0;
  for (const user of ba) sessionCount += (await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.id))).length;
  return { canonical: members.length, betterAuthUsers: ba.length, sessions: sessionCount, mappings: mapped.length, seats: seats[0]?.claimed ?? 0 };
}
async function registerCreated(item: typeof fixtures[number]) {
  const rows = await db.select().from(users).where(eq(users.email, item.email!));
  expect(rows).toHaveLength(1);
  // Canonical email signup generates its own immutable openId. Register that
  // actual ID before cleanup; never replace it with a test identity string.
  expect(item.newEmail && emails.has(item.email!)).toBe(true);
  item.id = rows[0].id; item.openId = rows[0].openId;
  return rows[0];
}
async function seed(label: string, address?: string | null, founding = false, explicitOpenId?: string) {
  const item = fixture(label, address || undefined);
  if (explicitOpenId) {
    if (!explicitOpenId.startsWith('AUTH-E2E-') || await getUserByOpenId(explicitOpenId)) throw new Error('Owner fixture must be a fresh AUTH-E2E-prefixed identity; existing stage identities are never modified');
    item.openId = explicitOpenId;
  }
  await upsertUser({ openId: item.openId, name: `${prefix} ${label} chosen name`, email: address ?? null, loginMethod: 'synthetic-manus' });
  const member = await getUserByOpenId(item.openId);
  if (!member) throw new Error('Tagged member fixture not created');
  item.id = member.id;
  await db.update(users).set({ welcomeNotified: true, needsIntro: false,
    ...(founding ? { isFoundingMember: true, foundingMemberCohort: 1, foundingRateLocked: true, foundingTier: 'keeper' as const, isPro: true,
      inviteCode: 'AUTH-E2E-OLD', tier: 'keeper' as const, planKey: 'keeper_founding_monthly', rateType: 'founding' as const,
      billingStatus: 'active' as const, paypalSubscriptionId: `${prefix}-fake-paypal`.slice(0, 64), trialEndsAt: new Date(Date.now() + 30 * 86400000) } : {}) }).where(and(eq(users.id, item.id), eq(users.openId, item.openId)));
  await profileFlags(item.id);
  return item;
}
async function profileFlags(id: number) {
  await upsertUserProfile({ userId: id, timezone: 'America/Los_Angeles', onboardingCompleted: true,
    aiConsentGiven: false, firstEngagementInviteSeen: true, seenAbout: true, hasSeenWrenIntro: true, readingBridgeDismissed: true });
  await db.update(users).set({ needsIntro: false, welcomeNotified: true }).where(eq(users.id, id));
}
async function legacySession(ctx: BrowserContext, item: typeof fixtures[number]) {
  const token = await sdk.createSessionToken(item.openId, { name: 'Synthetic provider name differs', expiresInMs: 3600000 });
  expect((await sdk.verifySession(token))?.openId).toBe(item.openId);
  await ctx.addCookies([{ name: COOKIE_NAME, value: token, url: base, httpOnly: true, secure: false, sameSite: 'Lax' }]);
}
async function freshManus(ctx: BrowserContext, item: typeof fixtures[number], returnTo = '/sign-in?link=1&returnTo=%2Ftoday', badState = false) {
  const start = await ctx.request.get(`${base}/api/continuary-auth/manus/start?returnTo=${encodeURIComponent(returnTo)}`, { maxRedirects: 0 });
  expect(start.status()).toBe(302);
  const destination = new URL(start.headers().location);
  expect(destination.searchParams.get('provider')).toBe('manus');
  const state = destination.searchParams.get('state');
  if (!state) throw new Error('Real Manus start returned no browser-bound state');
  expectedExchangeState = Buffer.from(`${base}/api/oauth/callback`).toString('base64');
  provider = { openId: item.openId, name: 'Different Manus provider name', email: item.email ?? null };
  // The auxiliary server uses the app's browser-visible origin to validate the
  // genuine state. This header changes origin routing, not auth or proof logic.
  const response = await ctx.request.get(`${callbackBase}/api/oauth/callback?${new URLSearchParams({ code: `${prefix}-external-provider-code`, state: badState ? `${state}bad` : state })}`, {
    headers: { 'x-forwarded-host': new URL(base).host }, maxRedirects: 0,
  });
  expect(response.status()).toBe(302);
  const jar = await ctx.cookies(base);
  if (!badState) expect(jar.some(c => c.name === security.MANUS_PROOF_COOKIE && c.httpOnly)).toBe(true);
  return response.headers().location;
}
function retained(member: any) {
  return Object.fromEntries(['id', 'openId', 'name', 'email', 'isFoundingMember', 'foundingMemberCohort', 'foundingRateLocked', 'foundingTier', 'isPro', 'tier', 'planKey', 'rateType', 'billingStatus', 'paypalSubscriptionId', 'inviteCode', 'trialEndsAt'].map(key => [key, member[key]]));
}
async function assertRetained(ctx: BrowserContext, item: typeof fixtures[number], before: ReturnType<typeof retained>) {
  const me = await rpc(ctx, 'auth.me');
  expect(me).not.toBeNull();
  for (const key of ['id', 'name', 'isFoundingMember', 'foundingMemberCohort', 'foundingRateLocked', 'isPro', 'billingStatus', 'trialEndsAt']) {
    expect(me[key], `auth.me public ${key} unchanged`).toEqual(before[key]);
  }
  expect(me.hasRedeemedInvite).toBe(before.inviteCode !== null);
  // Sensitive openId/plan/raw-code fields are deliberately not public auth.me
  // fields. Assert every one against the durable canonical member, not undefined.
  expect(retained(await getUserByOpenId(item.openId))).toEqual(before);
}
async function ageEmailSend(address: string, seconds = 61) {
  const key = `email:${security.keyedHash('email-limit', address)}`;
  const row = (await db.select().from(limits).where(eq(limits.key, key)))[0];
  if (!row || !emails.has(address)) throw new Error('Only an existing tagged email limit may be advanced');
  const raw: unknown = row.sends;
  const sends: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(sends) || sends.some(n => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('Tagged limiter has invalid timestamp JSON');
  await db.update(limits).set({ sends: (sends as number[]).map(n => n - seconds * 1000) }).where(eq(limits.key, key));
}
async function noNewIdentity(address: string, before: Awaited<ReturnType<typeof counts>>) {
  const after = await counts(address);
  expect(after).toEqual(before);
  return { canonicalAccounts: after.canonical, betterAuthUsers: after.betterAuthUsers, sessions: after.sessions, seatDelta: 0 };
}

await mkdir(out, { recursive: true });
await mkdir(privateOut, { recursive: true, mode: 0o700 });
await chmod(privateOut, 0o700);
try {
  const available = await getDb(); if (!available) throw new Error('Isolated staging database unavailable'); db = available;
  const databaseName = await db.execute(sql`SELECT DATABASE() AS name`);
  expect((databaseName[0] as any)[0]?.name).toBe('continuary_auth_stage');
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  sdk.exchangeCodeForToken = async (code, state) => {
    expect(code).toBe(`${prefix}-external-provider-code`); expect(state).toBe(expectedExchangeState);
    return { accessToken: `${prefix}-external-provider-token` } as any;
  };
  sdk.getUserInfo = async token => {
    expect(token).toBe(`${prefix}-external-provider-token`); if (!provider) throw new Error('No registered provider fixture');
    return { ...provider, loginMethod: 'synthetic-manus', platform: 'synthetic-manus' } as any;
  };
  const app = express(); app.set('trust proxy', 1); registerOAuthRoutes(app);
  app.get('/auth-e2e-callback', (_req, res) => res.type('html').send('<!doctype html><title>Synthetic callback received</title><h1>Synthetic callback received</h1>'));
  callbackServer = await new Promise<Server>(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  const address = callbackServer.address(); if (!address || typeof address === 'string') throw new Error('Auxiliary callback address unavailable');
  callbackBase = `http://127.0.0.1:${address.port}`;

  await run('compiled-branded-entry-desktop-390-320-google-off', async () => {
    const ctx = await context(); const page = await ctx.newPage(); lastPage = page;
    const config = await (await ctx.request.get(`${base}/api/continuary-auth/config`)).json();
    expect(config).toMatchObject({ emailEnabled: true, googleEnabled: false, authenticated: false });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${base}/sign-in`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: 'Keep your thread' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Already a member?' })).toBeVisible();
      await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Start free', exact: true })).toBeDisabled();
      await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText(/Manus|Google/);
      await expect(page.getByRole('link', { name: 'Continue with Google', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: 'No', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Start free', exact: true })).toBeVisible();
      const geometry = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
      for (const control of [page.getByRole('button', { name: 'Yes', exact: true }), page.getByRole('button', { name: 'No', exact: true }), page.getByRole('button', { name: 'Start free', exact: true })]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await photo(page, `branded-entry-${width}`);
    }
    const scripts = await page.evaluate(() => Array.from(document.scripts).map(s => s.src).filter(Boolean));
    expect(scripts.some(s => new URL(s).pathname.startsWith('/assets/'))).toBe(true);
    expect(scripts.some(s => s.includes('/@vite/client'))).toBe(false); report.realCompiledUI = true;
    const google = await ctx.request.get(`${base}/api/continuary-auth/google/start`, { maxRedirects: 0 });
    expect([403, 404]).toContain(google.status());
    return { widths: [1280, 390, 320], googleVisible: false, googleStartDenied: true };
  });

  await run('new-email-explicit-no-real-otp-session-auto-seat-ui-save-reload', async () => {
    const ctx = await context(390); newContext = ctx; const page = await ctx.newPage(); lastPage = page;
    const address = email('new'); const item = fixture('new', address, true); newMember = item;
    const before = await counts(address);
    await page.goto(`${base}/sign-in?returnTo=%2Fsettings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'No', exact: true }).click();
    await page.getByLabel('Email address', { exact: true }).fill(address);
    const sent = page.waitForResponse(r => r.url().includes('/api/continuary-auth/send-code') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Start free', exact: true }).click();
    expect((await (await sent).json()).status).toBe('sent');
    const mail = await captured(address); expect(mail.count).toBe(1);
    await expect(page.getByLabel('Six-digit email code', { exact: true })).toHaveAttribute('autocomplete', 'one-time-code');
    await photo(page, 'new-six-digit-code-step');
    await page.getByLabel('Six-digit email code', { exact: true }).fill(mail.code);
    const verified = await uiReply(page, 'verify-code', () => page.getByRole('button', { name: 'Verify code', exact: true }).click());
    expect(verified.status).toBe('signed_in');
    await page.waitForURL(`${base}/settings`, { waitUntil: 'domcontentloaded' });
    const member = await registerCreated(item); await profileFlags(member.id);
    // App admission may finish while onboarding is shown. Read the genuine
    // claim mutation if emitted, then enter Settings with completed fixture profile.
    await page.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toBeVisible();
    await page.getByLabel('Name Wren calls you', { exact: true }).fill(chosenName);
    await page.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(chosenName);
    await expect(page.getByText(chosenName, { exact: true }).first()).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(chosenName);
    const me = await rpc(ctx, 'auth.me'); expect(me.id).toBe(member.id); expect(me.name).toBe(chosenName);
    const jar = await ctx.cookies(base);
    expect(jar.find(c => /^(?:__Secure-)?continuary\.session_token$/.test(c.name))?.httpOnly).toBe(true);
    expect(jar.some(c => c.name === COOKIE_NAME)).toBe(false);
    expect((await getUserByOpenId(item.openId))?.isFoundingMember, 'automatic compiled UI admission completed before any explicit claim retry').toBe(true);
    const after = await counts(address); expect(after).toMatchObject({ canonical: 1, betterAuthUsers: 1, mappings: 1, sessions: 1 });
    expect(after.seats - before.seats).toBe(1);
    newProjectId = (await rpc(ctx, 'projects.create', { title: projectTitle, status: 'active', nextStep: `${prefix} next physical action` }, true)).id;
    const task = await rpc(ctx, 'checkIns.addTask', { title: taskTitle, localDate }, true); expect(task.success).toBe(true);
    await page.goto(`${base}/projects/${newProjectId}`, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByRole('heading', { name: projectTitle, exact: true })).toBeVisible(); await photo(page, 'tagged-project-hard-reload');
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' });
    await manualMode(page);
    // The compact dashboard can require its member-controlled expansion.
    const expand = page.getByRole('button', { name: /show full dashboard/i }); if (await expand.count()) await expand.click();
    await expect(page.getByText(taskTitle, { exact: true }).first()).toBeVisible(); await photo(page, 'tagged-task-hard-reload');
    report.taggedReadbacks.push({ name: chosenName, project: projectTitle, task: taskTitle, canonicalIdStable: true, hardReload: true });
    return { seatDelta: 1, canonicalAccounts: 1, betterAuthUsers: 1, ownSessionCookie: true, explicitAlreadyMember: false };
  });

  await run('compiled-phone-today-pricing-about-settings-changelog-no-em-dashes', async () => {
    if (!newMember?.id || !newContext) throw new Error('Existing signed-in signup fixture is required for copy surfaces');
    const page = await newContext.newPage(); lastPage = page;
    await page.setViewportSize({ width: 390, height: 844 });
    const checked: string[] = [];
    // /welcome is the canonical About screen. /about-app redirects there;
    // AboutAppPage is retained source but has no mounted route in App.tsx.
    for (const [label, route] of [['today', '/'], ['pricing', '/pricing'], ['about', '/welcome'], ['settings', '/settings'], ['changelog', '/changelog']]) {
      await page.goto(`${base}${route}`, { waitUntil: 'domcontentloaded' });
      await manualMode(page);
      await expect(page.locator('main').first()).toBeVisible();
      if (route === '/') {
        const expand = page.getByRole('button', { name: /show full dashboard/i });
        if (await expand.count()) await expand.click();
        await expect(page.getByText(taskTitle, { exact: true }).first()).toBeVisible();
      }
      if (route === '/welcome') {
        const heading = page.getByRole('heading', { name: /The place that remembers/ });
        await heading.scrollIntoViewIfNeeded();
        await expect(heading).toBeInViewport();
      }
      if (route === '/pricing') await expect(page.getByText('Start free', { exact: true }).first()).toBeVisible();
      if (route === '/changelog') await expect(page.getByRole('heading', { name: 'Changelog', exact: true })).toBeVisible();
      if (route === '/settings') await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(chosenName);
      await expect(page.locator('body')).not.toContainText('\u2014');
      await photo(page, `copy-${label}-390`);
      checked.push(route);
    }
    expect((await rpc(newContext, 'auth.me')).id).toBe(newMember.id);
    return { width: 390, checkedRoutes: checked, emDashFree: true, existingFixtureOnly: true, screenshotsMasked: true };
  });

  await run('logout-email-relogin-original-id-old-data-name-billing', async () => {
    if (!newMember?.id || !newContext || !newProjectId) throw new Error('New signup prerequisite did not complete');
    const before = retained(await getUserByOpenId(newMember.openId)); const oldCookies = await newContext.cookies(base);
    await rpc(newContext, 'auth.logout', {}, true); expect(await rpc(newContext, 'auth.me')).toBeNull();
    const replay = await context(); await replay.addCookies(oldCookies); expect(await rpc(replay, 'auth.me')).toBeNull();
    await ageEmailSend(newMember.email!);
    const ctx = await context(320); const page = await ctx.newPage(); lastPage = page;
    await page.goto(`${base}/signin?returnTo=%2Fsettings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/Manus|Google/);
    await page.getByLabel('Email address', { exact: true }).fill(newMember.email!);
    await page.getByRole('button', { name: 'Send sign-in code', exact: true }).click();
    await expect(page.getByLabel('Six-digit email code', { exact: true })).toBeVisible();
    await page.getByLabel('Six-digit email code', { exact: true }).fill((await captured(newMember.email!)).code);
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    await page.waitForURL(`${base}/settings`, { waitUntil: 'domcontentloaded' }); await manualMode(page);
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(chosenName); await page.reload({ waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(chosenName);
    await assertRetained(ctx, newMember, before);
    expect((await rpc(ctx, 'projects.getById', { id: newProjectId })).title).toBe(projectTitle);
    const plan = await rpc(ctx, 'dailyPlan.getToday', { localDate }); expect(JSON.parse(plan.criticalTasks).some((t: any) => t.title === taskTitle)).toBe(true);
    await photo(page, 'email-relogin-name-320'); return { canonicalIdUnchanged: true, chosenName, savedProject: projectTitle, savedTask: taskTitle, billingFlagsUnchanged: true, revokedSessionReplayDenied: true };
  });

  await run('unique-existing-unlinked-email-no-user-session-seat-ui-manus', async () => {
    const address = email('unlinked'); const item = await seed('unlinked', address, true); const before = await counts(address);
    const ctx = await context(); expect((await send(ctx, address)).body.status).toBe('sent');
    expect((await verify(ctx, address)).body.status).toBe('link_required'); await noNewIdentity(address, before);
    const ui = await context(); const page = await ui.newPage(); lastPage = page; await page.goto(`${base}/sign-in`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'No', exact: true }).click(); await page.getByLabel('Email address', { exact: true }).fill(address);
    await ageEmailSend(address); await page.getByRole('button', { name: 'Start free', exact: true }).click();
    await expect(page.getByLabel('Six-digit email code', { exact: true })).toBeVisible(); await page.getByLabel('Six-digit email code', { exact: true }).fill((await captured(address)).code);
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    await expect(page.getByText(/No new account or founding seat has been created/)).toBeVisible(); await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toBeVisible();
    await photo(page, 'unlinked-original-account-manus-required'); expect((await getUserByOpenId(item.openId))?.id).toBe(item.id); return noNewIdentity(address, before);
  });

  await run('duplicate-email-two-canonical-no-merging-new-user-session-seat', async () => {
    const address = email('duplicate'); await seed('duplicate-a', address, true); await seed('duplicate-b', address, true);
    const before = await counts(address); expect(before.canonical).toBe(2); const ctx = await context();
    expect((await send(ctx, address)).body.status).toBe('sent'); expect((await verify(ctx, address)).body.status).toBe('link_required'); return noNewIdentity(address, before);
  });

  await run('missing-email-already-member-yes-creates-no-account', async () => {
    const address = email('yes-missing'); const before = await counts(address); const ctx = await context(); const page = await ctx.newPage(); lastPage = page;
    await page.goto(`${base}/sign-in`, { waitUntil: 'domcontentloaded' }); await page.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toHaveCount(0);
    await page.getByLabel('Email address', { exact: true }).fill(address);
    const sent = await uiReply(page, 'send-code', () => page.getByRole('button', { name: 'Send sign-in code', exact: true }).click());
    expect(sent.status).toBe('sent');
    await page.getByLabel('Six-digit email code', { exact: true }).fill((await captured(address)).code);
    const verified = await uiReply(page, 'verify-code', () => page.getByRole('button', { name: 'Verify code', exact: true }).click());
    expect(verified.status).toBe('link_required');
    await expect(page.getByText('Confirm your account once. Nothing is lost.', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toBeVisible();
    await photo(page, 'already-member-yes-no-signup'); return noNewIdentity(address, before);
  });

  await run('legacy-session-alone-cannot-link-missing-email', async () => {
    const item = await seed('legacy-only', null); const address = email('legacy-only'); const before = await counts(address); const ctx = await context(); await legacySession(ctx, item);
    expect((await send(ctx, address, { intent: 'link' })).body.status).toBe('sent'); expect((await verify(ctx, address)).body.status).toBe('link_required');
    expect((await post(ctx, 'complete-link', {})).body.status).not.toBe('signed_in'); return noNewIdentity(address, before);
  });

  await run('fresh-original-manus-plus-email-links-old-data-preserves-billing', async () => {
    const address = email('proper-link'); const item = await seed('proper-link', address, true); const ctx = await context(); await legacySession(ctx, item);
    const oldProject = await rpc(ctx, 'projects.create', { title: `${prefix} original legacy project`, status: 'active' }, true);
    const before = retained(await getUserByOpenId(item.openId)); const seatBefore = (await counts(address)).seats;
    await rpc(ctx, 'auth.logout', {}, true); await freshManus(ctx, item);
    expect((await send(ctx, address, { intent: 'link' })).body.status).toBe('sent'); const ownership = await verify(ctx, address);
    if (ownership.body.status !== 'signed_in') expect((await post(ctx, 'complete-link', {})).body.status).toBe('signed_in');
    await assertRetained(ctx, item, before); expect((await rpc(ctx, 'projects.getById', { id: oldProject.id })).title).toBe(`${prefix} original legacy project`);
    const snapshot = await counts(address); expect(snapshot).toMatchObject({ canonical: 1, betterAuthUsers: 1, sessions: 1, mappings: 1 }); expect(snapshot.seats).toBe(seatBefore);
    const page = await ctx.newPage(); lastPage = page; await page.goto(`${base}/projects/${oldProject.id}`, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByRole('heading', { name: `${prefix} original legacy project`, exact: true })).toBeVisible(); await photo(page, 'linked-original-project-hard-reload');
    await rpc(ctx, 'auth.logout', {}, true); await ageEmailSend(address); expect((await send(ctx, address, { alreadyMember: true })).body.status).toBe('sent'); expect((await verify(ctx, address)).body.status).toBe('signed_in');
    await assertRetained(ctx, item, before); return { originalCanonicalIdUnchanged: true, oldProjectReadback: `${prefix} original legacy project`, chosenNameUnchanged: true, lockedRateAndBillingUnchanged: true, seatDelta: 0 };
  });

  await run('email-first-fresh-manus-explicit-complete-link-ui-hard-reload', async () => {
    const address = email('email-first'); const item = await seed('email-first', address, true); const ctx = await context(390);
    const before = retained(await getUserByOpenId(item.openId)); const seatBefore = (await counts(address)).seats;
    expect((await send(ctx, address)).body.status).toBe('sent'); expect((await verify(ctx, address)).body.status).toBe('link_required');
    expect((await counts(address)).betterAuthUsers).toBe(0);
    await freshManus(ctx, item);
    const config = await (await ctx.request.get(`${base}/api/continuary-auth/config`)).json();
    expect(config).toMatchObject({ hasManusProof: true, emailVerifiedPending: true, linkReady: true });
    const page = await ctx.newPage(); lastPage = page;
    await page.goto(`${base}/sign-in?link=1&returnTo=%2Fsettings`, { waitUntil: 'domcontentloaded' });
    const complete = page.getByRole('button', { name: 'Complete email link', exact: true });
    await expect(complete).toBeVisible(); await photo(page, 'explicit-complete-link-ready');
    const pending = await uiReply(page, 'complete-link', () => complete.click()); expect(pending.status).toBe('signed_in');
    await page.waitForURL(url => url.pathname !== '/sign-in', { waitUntil: 'domcontentloaded' });
    await page.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' });
    await manualMode(page);
    await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(before.name);
    await page.reload({ waitUntil: 'domcontentloaded' }); await manualMode(page); await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(before.name);
    await assertRetained(ctx, item, before); expect((await counts(address)).seats).toBe(seatBefore);
    await photo(page, 'explicit-link-original-name-hard-reload');
    return { explicitCompleteLinkUI: true, freshOriginalProof: true, emailOwnershipFirst: true, originalName: before.name, canonicalIdAndBillingUnchanged: true, seatDelta: 0 };
  });

  await run('fresh-manus-missing-email-unique-email-maps-original-id', async () => {
    const item = await seed('missing-original', null, true); const address = email('missing-original'); const ctx = await context(); const before = retained(await getUserByOpenId(item.openId));
    await freshManus(ctx, item); expect((await send(ctx, address, { intent: 'link' })).body.status).toBe('sent'); const result = await verify(ctx, address);
    if (result.body.status !== 'signed_in') expect((await post(ctx, 'complete-link', {})).body.status).toBe('signed_in');
    await assertRetained(ctx, item, before); const mapping = (await db.select().from(identities).where(eq(identities.email, address)))[0]; expect(mapping.canonicalUserId).toBe(item.id); return { originalIdMapped: true, originalOpenIdAndNameAndBillingUnchanged: true };
  });

  await run('fresh-state-mismatch-and-proof-other-browser-rejected', async () => {
    const item = await seed('bad-state', null); const ctx = await context(); const location = await freshManus(ctx, item, '/sign-in?link=1', true);
    expect(location).toContain('auth_error'); expect((await ctx.cookies(base)).some(c => c.name === security.MANUS_PROOF_COOKIE)).toBe(false);
    const valid = await context(); await freshManus(valid, item); const other = await context();
    const proofOnly = (await valid.cookies(base)).filter(c => c.name === security.MANUS_PROOF_COOKIE); await other.addCookies(proofOnly);
    const address = email('copied-proof'); expect((await send(other, address, { intent: 'link' })).body.status).toBe('sent'); expect((await verify(other, address)).body.status).toBe('link_required'); expect((await counts(address)).betterAuthUsers).toBe(0); return { mismatchedStateRejected: true, proofWithoutInitiatingBrowserRejected: true };
  });

  await run('mismatch-original-duplicate-and-relink-wrong-user-reject', async () => {
    const address = email('wrong-owner'); const original = await seed('wrong-owner', address, true); const wrong = await seed('wrong-proof', null, true); const ctx = await context();
    await freshManus(ctx, wrong); const before = await counts(address); expect((await send(ctx, address, { intent: 'link' })).body.status).toBe('sent'); expect((await verify(ctx, address)).body.status).toBe('link_required'); await noNewIdentity(address, before);
    const duplicate = email('dup-link'); await seed('dup-link-a', duplicate, true); const dupOriginal = await seed('dup-link-b', duplicate, true); const dup = await context(); await freshManus(dup, dupOriginal);
    const dupBefore = await counts(duplicate); expect((await send(dup, duplicate, { intent: 'link' })).body.status).toBe('sent'); expect((await verify(dup, duplicate)).body.status).toBe('link_required'); await noNewIdentity(duplicate, dupBefore);
    const linked = await context(); await freshManus(linked, original); await ageEmailSend(address); expect((await send(linked, address, { intent: 'link' })).body.status).toBe('sent');
    const result = await verify(linked, address); if (result.body.status !== 'signed_in') expect((await post(linked, 'complete-link', {})).body.status).toBe('signed_in');
    const relink = await context(); await freshManus(relink, wrong); await ageEmailSend(address); const mappingBefore = await counts(address); expect((await send(relink, address, { intent: 'link' })).body.status).toBe('sent'); expect((await verify(relink, address)).body.status).toBe('link_required'); await noNewIdentity(address, mappingBefore);
    return { mismatchedOriginal: true, duplicateLink: true, linkedEmailCannotMoveToWrongUser: true };
  });

  await run('otp-expiry-five-attempts-once-use-cross-browser', async () => {
    const expired = email('expired'); const a = await context(); expect((await send(a, expired)).body.status).toBe('sent');
    await db.update(challenges).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(challenges.email, expired)); expect((await verify(a, expired)).body.status).toBe('blocked'); expect((await counts(expired)).canonical).toBe(0);
    const attempts = email('attempts'); const b = await context(); expect((await send(b, attempts)).body.status).toBe('sent'); const correct = (await captured(attempts)).code; const wrong = correct === '000000' ? '111111' : '000000';
    for (let n = 0; n < 5; n++) expect((await verify(b, attempts, wrong)).body.status).toBe('blocked'); expect((await verify(b, attempts, correct)).body.status).toBe('blocked');
    expect((await db.select().from(challenges).where(eq(challenges.email, attempts)))[0].attempts).toBe(5);
    const single = email('once'); const c = await context(); const stranger = await context(); expect((await send(c, single)).body.status).toBe('sent'); const otp = (await captured(single)).code;
    expect((await verify(stranger, single, otp)).body.status).toBe('blocked'); const item = fixture('once', single, true); expect((await verify(c, single, otp)).body.status).toBe('signed_in'); await registerCreated(item);
    const before = await counts(single); expect((await verify(c, single, otp)).body.status).toBe('blocked'); expect(await counts(single)).toEqual(before);
    return { expiredBlocked: true, fiveAttemptsEnforced: true, crossBrowserBlocked: true, onceOnly: true };
  });

  await run('otp-hash-resend-old-invalid-sixty-seconds-five-rolling-hour', async () => {
    const address = email('resend'); const ctx = await context(); expect((await send(ctx, address)).body.status).toBe('sent'); const old = (await captured(address)).code;
    const protectedRow = (await db.select().from(verifications).where(eq(verifications.identifier, `email-verification-otp-${address}`)))[0]; expect(protectedRow).toBeDefined(); expect(protectedRow.value).not.toContain(old);
    const throttled = await send(ctx, address); expect(throttled.body.status).toBe('blocked'); expect(throttled.body.retryAfter).toBeGreaterThanOrEqual(1); expect((await captured(address)).count).toBe(1);
    await ageEmailSend(address); expect((await send(ctx, address)).body.status).toBe('sent'); expect((await verify(ctx, address, old)).body.status).toBe('blocked');
    for (let n = 0; n < 3; n++) { await ageEmailSend(address); expect((await send(ctx, address)).body.status).toBe('sent'); }
    await ageEmailSend(address); expect((await send(ctx, address)).body.status).toBe('blocked'); expect((await captured(address)).count).toBe(5);
    await ageEmailSend(address, 3601); expect((await send(ctx, address)).body.status).toBe('sent'); expect((await captured(address)).count).toBe(6);
    return { hashProtected: true, resend60Seconds: true, oldCodeInvalid: true, fiveSendsWithinHour: true, rollingHourRecovery: true, syntheticMailCount: 6 };
  });

  await run('resend-from-another-browser-invalidates-prior-browser-challenge', async () => {
    const address = email('cross-resend'); const first = await context(); const second = await context();
    expect((await send(first, address)).body.status).toBe('sent'); const old = (await captured(address)).code;
    await ageEmailSend(address); expect((await send(second, address)).body.status).toBe('sent'); const fresh = (await captured(address)).code;
    expect((await verify(first, address, old)).body.status).toBe('blocked'); expect((await verify(first, address, fresh)).body.status).toBe('blocked');
    const item = fixture('cross-resend', address, true); expect((await verify(second, address, fresh)).body.status).toBe('signed_in'); await registerCreated(item);
    expect(await counts(address)).toMatchObject({ canonical: 1, betterAuthUsers: 1, sessions: 1, mappings: 1 });
    return { oldBrowserAndCodeInvalid: true, newCodeStillBrowserBound: true, secondBrowserOnlyAdmitted: true };
  });

  await run('send-shared-ip-cap-real-durable-limiter', async () => {
    const ctx = await context(); let accepted = 0;
    for (let n = 0; n < 31; n++) {
      const address = email(`ip-${n}`); const result = await send(ctx, address);
      if (n < 30) { expect(result.body.status).toBe('sent'); accepted++; } else expect(result.body.status).toBe('blocked');
    }
    return { accepted, cap: 30, nextSendBlocked: true, realDurableRows: true };
  });

  await run('concurrent-verify-exactly-one-canonical-user-session-seat-claim-retry-race', async () => {
    const address = email('race'); const ctx = await context(); expect((await send(ctx, address)).body.status).toBe('sent'); const otp = (await captured(address)).code; const before = await counts(address); const item = fixture('race', address, true);
    const responses = await Promise.all(Array.from({ length: 6 }, () => verify(ctx, address, otp)));
    expect(responses.filter(r => r.body.status === 'signed_in')).toHaveLength(1); await registerCreated(item);
    const admitted = await counts(address); expect(admitted).toMatchObject({ canonical: 1, betterAuthUsers: 1, sessions: 1, mappings: 1 });
    const claims = await Promise.all(Array.from({ length: 6 }, () => rpc(ctx, 'beta.claimFoundingSeat', {}, true)));
    expect(claims.every(r => r.granted)).toBe(true); expect((await counts(address)).seats - before.seats).toBe(1);
    expect((await rpc(ctx, 'beta.claimFoundingSeat', {}, true)).alreadyClaimed).toBe(true); expect((await counts(address)).seats - before.seats).toBe(1);
    return { concurrentVerifications: 6, successfulVerification: 1, canonicalAccounts: 1, betterAuthUsers: 1, sessions: 1, seatDelta: 1, claimRaceAndRetryExactlyOnce: true };
  });

  await run('cross-origin-json-and-unsafe-return-no-external-redirect', async () => {
    const ctx = await context(); const address = email('origin');
    const cross = await ctx.request.post(`${base}/api/continuary-auth/send-code`, { data: { email: address, intent: 'sign-in', alreadyMember: false }, headers: { Origin: 'https://evil.example.invalid' } }); expect(cross.status()).toBe(403);
    const text = await ctx.request.post(`${base}/api/continuary-auth/send-code`, { data: JSON.stringify({ email: address, intent: 'sign-in', alreadyMember: false }), headers: { Origin: base, 'content-type': 'text/plain' } }); expect(text.status()).toBe(403);
    const missing = await post(ctx, 'send-code', { email: address, intent: 'sign-in' }); expect(missing.body.status).toBe('blocked'); expect((await counts(address)).canonical).toBe(0);
    for (const [n, returnTo] of ['https://evil.example.invalid', '//evil.example.invalid', '/%2f%2fevil.example.invalid', '/\\evil.example.invalid'].entries()) {
      const result = await send(ctx, email(`unsafe-${n}`), { returnTo }); expect(result.body.status).toBe('sent'); expect(result.body.returnTo).toBe('/today');
    }
    const raw = await ctx.request.post(`${base}/api/continuary-auth/private/sign-up/email`, { data: { email: address }, headers: { Origin: base } }); expect(raw.status()).toBe(404);
    return { crossOriginRejected: true, nonJSONRejected: true, explicitMemberAnswerRequired: true, unsafeReturnsNeutralized: 4, rawLibraryRoutesAbsent: true };
  });

  await run('mcp-real-registered-client-durable-cookie-branded-login-native-allow-pkce-replay', async () => {
    if (!newMember?.id) throw new Error('New member prerequisite unavailable');
    const ctx = await context(); const redirectUri = `${callbackBase}/auth-e2e-callback`; const clientName = `${prefix} synthetic MCP client`;
    const registration = await ctx.request.post(`${base}/oauth/register`, { data: { client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }, maxRedirects: 0 }); expect(registration.status()).toBe(201);
    const client = await registration.json(); clientIds.add(client.client_id);
    const verifier = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''); const challenge = createHash('sha256').update(verifier).digest('base64url');
    const metadata = await (await ctx.request.get(`${base}/.well-known/oauth-authorization-server`)).json(); const resource = `${new URL(metadata.issuer).origin}/mcp`;
    expect(new URL(metadata.issuer).origin, 'isolated MCP issuer cannot target live production').toBe(base);
    const authorization = await ctx.request.get(`${base}/oauth/authorize?${new URLSearchParams({ client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code', scope: 'resume_point', resource, code_challenge: challenge, code_challenge_method: 'S256', state: `${prefix}-mcp-state` })}`, { maxRedirects: 0 });
    expect(authorization.status()).toBe(302); expect(authorization.headers().location).toBe('/sign-in?returnTo=%2Foauth%2Fauthorize%2Fcontinue');
    const jar = await ctx.cookies(base); expect(jar.find(c => c.name === 'continuary_mcp_authorization')?.httpOnly).toBe(true);
    const requestId = jar.find(c => c.name === 'continuary_mcp_authorization')!.value;
    expect((await db.select().from(schema.mcpAuthorizationRequests).where(eq(schema.mcpAuthorizationRequests.id, requestId)))).toHaveLength(1);
    await freshManus(ctx, newMember); // MCP cookie must win over ordinary return.
    const page = await ctx.newPage(); lastPage = page; await page.goto(`${base}/oauth/authorize/continue`, { waitUntil: 'domcontentloaded' });
    const nativeDiagnostics: string[] = [];
    page.on('console', msg => { if (msg.type() === 'error') nativeDiagnostics.push(redact(msg.text())); });
    page.on('requestfailed', request => nativeDiagnostics.push(redact(`${new URL(request.url()).origin}${new URL(request.url()).pathname}: ${request.failure()?.errorText}`)));
    report.nativeMCPDiagnostics = nativeDiagnostics;
    await expect(page.getByText(clientName, { exact: false }).first()).toBeVisible(); const allow = page.getByRole('button', { name: /^Allow/i }); await expect(allow).toBeVisible();
    expect(await allow.evaluate(node => node.closest('form')?.method)).toBe('post');
    expect(new URL((await allow.evaluate(node => node.closest('form')?.action))!).origin, 'native MCP approval must stay isolated').toBe(base);
    await photo(page, 'mcp-native-allow');
    const responsePromise = page.waitForResponse(r => r.url().includes('/oauth/authorize/approve') && r.request().method() === 'POST');
    await allow.click({ noWaitAfter: true }); const approval = await responsePromise; expect(approval.status()).toBe(302);
    await page.waitForURL(url => url.origin === callbackBase && url.pathname === '/auth-e2e-callback', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Synthetic callback received', exact: true })).toBeVisible();
    const callback = new URL(approval.headers().location); expect(callback.origin).toBe(new URL(redirectUri).origin); expect(callback.searchParams.get('state')).toBe(`${prefix}-mcp-state`); const code = callback.searchParams.get('code'); expect(code).toBeTruthy();
    const tokenRequest = { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: redirectUri, code: code!, code_verifier: verifier, resource };
    const token = await ctx.request.post(`${base}/oauth/token`, { form: tokenRequest, maxRedirects: 0 }); expect(token.status()).toBe(200); expect((await token.json()).access_token).toBeTruthy();
    const replay = await ctx.request.post(`${base}/oauth/token`, { form: tokenRequest, maxRedirects: 0 }); expect(replay.status()).toBe(400); expect((await replay.json()).error).toBe('invalid_grant');
    return { syntheticRegisteredClient: true, brandedLogin302: true, durableCookie: true, nativeAllowPOST: true, pkce: true, codeReplayDenied: true, productionClaudeVerified: false };
  });

  await run('owner-email-off-rollback-authenticated-proof-restore', async () => {
    const ownerId = process.env.OWNER_OPEN_ID || '';
    if (!ownerId.startsWith('AUTH-E2E-')) {
      throw new BlockedCase('Stage owner identity is not a fresh AUTH-E2E fixture. Parent must provide an AUTH-E2E-prefixed owner in the staging plan; no other identity may be inserted or modified.');
    }
    const owner = await seed('owner', null, false, ownerId); const ctx = await context(); await freshManus(ctx, owner);
    // Baseline genuine SDK session alone is deliberately insufficient.
    const weak = await context(); await legacySession(weak, owner); expect((await post(weak, 'settings/email-enabled', { emailEnabled: false })).http).toBe(403);
    const enabledBefore = await (await ctx.request.get(`${base}/api/continuary-auth/config`)).json(); expect(enabledBefore.emailEnabled).toBe(true);
    try {
      expect((await post(ctx, 'settings/email-enabled', { emailEnabled: false })).body.emailEnabled).toBe(false);
      const visitor = await context(); const address = email('off'); const before = await counts(address);
      expect((await send(visitor, address)).body.status).toBe('blocked'); expect((await post(visitor, 'verify-code', { email: address, code: '000000' })).body.status).toBe('blocked'); await noNewIdentity(address, before);
      const page = await visitor.newPage(); lastPage = page; await page.goto(`${base}/sign-in`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByText(/Email codes are unavailable right now/)).toBeVisible();
      await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: 'Yes', exact: true }).click();
      await page.getByRole('button', { name: 'Confirm original account', exact: true }).click();
      await expect(page.getByText('Confirm your account once. Nothing is lost.', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Continue with Manus', exact: true })).toBeVisible();
      const start = await visitor.request.get(`${base}/api/continuary-auth/manus/start`, { maxRedirects: 0 }); expect(start.status()).toBe(302); await photo(page, 'email-off-manus-rollback');
      const recovered = await context(); await freshManus(recovered, owner, '/settings');
      expect((await rpc(recovered, 'auth.me')).id).toBe(owner.id);
      expect((await rpc(ctx, 'auth.me')).id).toBe(owner.id);
      const memberPage = await recovered.newPage(); lastPage = memberPage;
      await memberPage.setViewportSize({ width: 390, height: 844 });
      await memberPage.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' }); await manualMode(memberPage);
      await expect(memberPage.getByRole('status', { name: 'Sign-in update', exact: true })).toHaveText('Sign-in is getting simpler. Soon you will sign in with a code sent to your email. The first time, you will confirm your account once. Everything stays: your threads, your plan, your founding rate.');
      await photo(memberPage, 'member-sign-in-notice-email-off-390');
      const enabled = await post(ctx, 'settings/email-enabled', { emailEnabled: true }); expect(enabled.body.emailEnabled).toBe(true);
      await memberPage.reload({ waitUntil: 'domcontentloaded' }); await manualMode(memberPage);
      await expect(memberPage.getByRole('status', { name: 'Sign-in update', exact: true })).toHaveCount(0);
    } finally {
      const restored = await post(ctx, 'settings/email-enabled', { emailEnabled: true }); expect(restored.body.emailEnabled).toBe(true);
    }
    return { exactOwnerProof: true, legacySessionAloneRejected: true, emailOffNoOTPNoAccountNoSeat: true, brandedGETManusAvailable: true, exactMemberNoticeWhenOff: true, noticeAbsentAfterEnable: true, restoredEnabled: true };
  });
  block('founding-cap-full-free-entry-secondary-stage', 'Not executed: capacity-full requires a separately approved finite secondary database or existing backend regression evidence. Shared stage counter is never artificially changed.');
  block('invite-referral-paypal-contract-regressions', 'No live payment or unrelated fixture mutations. Parent should attach the existing isolated invite/referral/PayPal regression results.');
} catch (error) {
  report.fatalError = redact(error instanceof Error ? error.message : error);
} finally {
  sdk.exchangeCodeForToken = originalExchange; sdk.getUserInfo = originalGetInfo;
  await browser?.close().catch(() => {});
  if (callbackServer) await new Promise<void>(resolve => callbackServer!.close(() => resolve()));
  const cleanup: { tag: string; passed: boolean; error?: string }[] = [];
  try {
    const available = await getDb();
    if (available) {
      db = available;
      // Register any admission that committed before a later assertion failed.
      for (const item of fixtures.filter(item => item.newEmail && !item.id)) {
        const rows = await db.select().from(users).where(eq(users.email, item.email!));
        if (rows.length === 1 && emails.has(item.email!)) { item.id = rows[0].id; item.openId = rows[0].openId; }
      }
      const tableNames = await db.execute(sql`SELECT TABLE_NAME AS tableName FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`);
      const present = new Set((tableNames[0] as unknown as { tableName: string }[]).map(row => row.tableName));
      // Canonical child tables only. Better Auth userId is a string, not users.id.
      const owned = (Object.values(schema) as unknown[]).filter((value): value is AnyMySqlTable => is(value, MySqlTable))
        .filter(table => present.has(getTableConfig(table).name) && 'userId' in getTableColumns(table) && !getTableConfig(table).name.startsWith('continuary_auth_'));
      const ordered: AnyMySqlTable[] = []; const visited = new Set<AnyMySqlTable>();
      const visit = (table: AnyMySqlTable) => { if (visited.has(table)) return; visited.add(table); for (const child of owned) if (child !== table && getTableConfig(child).foreignKeys.some(key => key.reference().foreignTable === table)) visit(child); ordered.push(table); }; owned.forEach(visit);
      for (const item of fixtures) {
        const result: typeof cleanup[number] = { tag: `${prefix}-${item.label}`, passed: false }; cleanup.push(result);
        try {
          const member = await getUserByOpenId(item.openId);
          if (member && item.id === member.id) {
            const ownedEmail = member.email?.toLowerCase();
            if (!item.openId.startsWith('AUTH-E2E-') && !(item.newEmail && ownedEmail && ownedEmail === item.email && emails.has(ownedEmail))) throw new Error('Fixture ownership guard rejected cleanup');
            const mappings = await db.select().from(identities).where(eq(identities.canonicalUserId, member.id));
            for (const map of mappings) {
              if (!emails.has(map.email)) throw new Error('Unregistered identity mapping blocks cleanup');
              await db.delete(sessions).where(eq(sessions.userId, map.authUserId)); await db.delete(accounts).where(eq(accounts.userId, map.authUserId));
              await db.delete(identities).where(and(eq(identities.canonicalUserId, member.id), eq(identities.email, map.email))); await db.delete(authUsers).where(eq(authUsers.id, map.authUserId));
            }
            for (const table of ordered) await db.delete(table).where(eq(getTableColumns(table).userId!, member.id));
            // betaCodes uses usedBy, rather than userId. Clear only this fixture's synthetic reference.
            await db.delete(schema.betaCodes).where(eq(schema.betaCodes.usedBy, member.id));
            await db.delete(users).where(and(eq(users.id, member.id), eq(users.openId, item.openId)));
          }
          expect(await getUserByOpenId(item.openId)).toBeUndefined(); result.passed = true;
        } catch (error) { result.error = redact(error); }
      }
      for (const address of emails) {
        await db.delete(challenges).where(eq(challenges.email, address));
        await db.delete(verifications).where(eq(verifications.identifier, `email-verification-otp-${address}`));
        await db.delete(limits).where(eq(limits.key, `email:${security.keyedHash('email-limit', address)}`));
      }
      for (const key of ipKeys) await db.delete(limits).where(eq(limits.key, key));
      for (const id of clientIds) {
        const client = (await db.select().from(schema.mcpOAuthClients).where(eq(schema.mcpOAuthClients.id, id)))[0];
        if (!client?.name.startsWith(prefix)) throw new Error('MCP client cleanup ownership rejected');
        await db.delete(schema.mcpRefreshTokens).where(eq(schema.mcpRefreshTokens.clientId, id)); await db.delete(schema.mcpAuthorizationCodes).where(eq(schema.mcpAuthorizationCodes.clientId, id));
        await db.delete(schema.mcpAuthorizationRequests).where(eq(schema.mcpAuthorizationRequests.clientId, id)); await db.delete(schema.mcpOAuthGrants).where(eq(schema.mcpOAuthGrants.clientId, id)); await db.delete(schema.mcpOAuthClients).where(eq(schema.mcpOAuthClients.id, id));
      }
      // Public claims are lifetime capacity allocations. Do not reset/decrement
      // the shared stage global counter. Report the finite run's claims clearly.
      report.cleanupCounterPolicy = 'Only tagged rows removed; genuine allocated founding-seat counter retained. Parent owns finite stage disposal.';
    }
  } catch (error) { report.cleanupError = redact(error); }
  report.cleanup = cleanup; report.fixtureCount = fixtures.length; report.syntheticEmailCount = emails.size;
  report.caseCounts = { passed: Object.values(cases).filter(c => c.status === 'passed').length, failed: Object.values(cases).filter(c => c.status === 'failed').length, blocked: Object.values(cases).filter(c => c.status === 'blocked').length };
  report.status = report.fatalError || report.cleanupError || cleanup.some(c => !c.passed) || report.caseCounts.failed ? 'failed' : report.caseCounts.blocked ? 'partial' : 'passed';
  report.allPassed = report.status === 'passed'; await saveReport();
  await writeFile(`${privateOut}/fixture-registry.json`, JSON.stringify({ tag: prefix, fixtures, emails: [...emails] }, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ status: report.status, tag: prefix, caseCounts: report.caseCounts, fixtures: report.fixtureCount, cleanupPassed: cleanup.filter(c => c.passed).length, realphone: false, liveemail: false, result: `${out}/auth-result.json` }));
}
process.exit(report.status === 'failed' ? 1 : report.status === 'partial' ? 2 : 0);
