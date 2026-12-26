import { chromium, expect as baseExpect, type BrowserContext, type Page } from '@playwright/test';
import express from 'express';
import type { Server } from 'node:http';
import superjson from 'superjson';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { and, eq, getTableColumns, is, sql } from 'drizzle-orm';
import { getTableConfig, MySqlTable, type AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile } from '../server/db';
import * as schema from '../drizzle/schema';
import { users } from '../drizzle/schema';
import { registerOAuthRoutes } from '../server/_core/oauth';
import { sdk } from '../server/_core/sdk';
import { COOKIE_NAME } from '../shared/const';

// This verifier is permitted only by the explicitly isolated local runner.
// Only the external provider exchange is substituted. Product handlers, database
// writes, cookie creation, logout/revocation and compiled app reads remain real.
const base = process.env.DECIDE_VERIFY_BASE || '';
const databaseHost = new URL(process.env.DATABASE_URL || 'http://missing').hostname;
if (process.env.DECIDE_TEST_ISOLATED !== '1'
  || !['127.0.0.1', 'localhost'].includes(databaseHost)
  || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error('Member-name writes require the explicitly isolated loopback database and app. Never run against managed Preview or production.');
}
if (!process.env.JWT_SECRET || !process.env.VITE_APP_ID) throw new Error('Missing isolated session configuration.');
const expect = baseExpect.configure({ timeout: 30_000 });
const out = '/home/ubuntu/continuary-member-name-verification';
const tag = `MEMBER-NAME-${Date.now()}`;
const onboardingName = `Élan ${tag} 初`;
const changedName = `River ${tag} Woods`;
const fixtures: { openId: string; id?: number }[] = [];
const report: Record<string, any> = {
  tag, base, isolatedDatabase: true, externalProviderOnlySubstituted: true,
  responsiveChromium: true, realPhoneVerified: false, passed: false,
  checks: {}, screenshots: [], phase: 'initialization',
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let callbackServer: Server | undefined;
let lastPage: Page | undefined;
let verified = false;
let failed = false;
let callbackBase = '';
let providerIdentity = { openId: '', name: 'Provider account name', email: 'provider@example.invalid' };
const originalExchange = sdk.exchangeCodeForToken;
const originalGetInfo = sdk.getUserInfo;

const procedures = (url: string) => decodeURIComponent(new URL(url).pathname.split('/api/trpc/')[1] || '').split(',');
const hasProcedure = (url: string, procedure: string) => procedures(url).includes(procedure);
const decodeRpc = async (response: { url(): string; status(): number; json(): Promise<any> }, procedure: string) => {
  expect(response.status(), `${procedure} status`).toBe(200);
  const body = await response.json();
  const index = procedures(response.url()).indexOf(procedure);
  expect(index).toBeGreaterThanOrEqual(0);
  const envelope = Array.isArray(body) ? body[index] : body;
  if (envelope.error || !envelope.result) throw new Error(`${procedure}: ${JSON.stringify(envelope)}`);
  const data = envelope.result.data;
  return data && typeof data === 'object' && 'json' in data ? superjson.deserialize(data) : data;
};
const api = async (context: BrowserContext, procedure: string, input?: unknown) => {
  const response = input === undefined
    ? await context.request.get(`${base}/api/trpc/${procedure}?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: superjson.serialize(null) }))}`)
    : await context.request.post(`${base}/api/trpc/${procedure}?batch=1`, { data: { 0: superjson.serialize(input) } });
  return decodeRpc(response, procedure);
};
const photo = async (page: Page, name: string, fieldOnly = false) => {
  const path = `${out}/${name}.png`;
  if (fieldOnly) {
    const field = page.getByLabel('Name Wren calls you', { exact: true });
    await field.scrollIntoViewIfNeeded();
    await page.screenshot({ path });
  } else await page.screenshot({ path, fullPage: true });
  report.screenshots.push(path);
};
const assertName = async (context: BrowserContext, name: string, id: number) => {
  const member = await api(context, 'auth.me');
  expect(member?.id).toBe(id);
  expect(member?.name).toBe(name);
  return member;
};
const profile = async (page: Page, name: string) => {
  await page.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'You & Wren', exact: true })).toBeVisible();
  await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(name);
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
};
const loginThroughActualCallback = async (page: Page, expectedName: string, id: number) => {
  await page.goto(`${callbackBase}/api/oauth/callback?code=isolated-provider-code&state=isolated-provider-state`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(`${base}/`);
  const cookies = await page.context().cookies(base);
  expect(cookies.find(cookie => cookie.name === COOKIE_NAME)?.httpOnly).toBe(true);
  await assertName(page.context(), expectedName, id);
  await profile(page, expectedName);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(expectedName);
};

await mkdir(out, { recursive: true });
try {
  const db = await getDb();
  if (!db) throw new Error('Isolated database unavailable.');
  const seed = async (name: string | null) => {
    const handle = { openId: `member-name-${randomUUID()}`, id: undefined as number | undefined };
    fixtures.push(handle);
    await upsertUser({ openId: handle.openId, name, email: `${handle.openId}@example.invalid`, loginMethod: 'fixture-provider' });
    const member = await getUserByOpenId(handle.openId);
    if (!member) throw new Error('Isolated member was not inserted.');
    handle.id = member.id;
    await db.update(users).set({ inviteCode: 'isolated-name-fixture', needsIntro: false, welcomeNotified: true }).where(eq(users.id, member.id));
    await upsertUserProfile({ userId: member.id, timezone: 'America/Los_Angeles', aiConsentGiven: true, firstEngagementInviteSeen: true, seenAbout: true, hasSeenWrenIntro: true });
    return member;
  };
  report.phase = 'new and genuinely unnamed provider-name fallback';
  const member = await seed('Provider Initial Name');
  const other = await seed(null);
  expect(member.name).toBe('Provider Initial Name');
  await upsertUser({ openId: other.openId, name: 'Fallback Provider', email: `${other.openId}@example.invalid` });
  expect((await getUserByOpenId(other.openId))?.name).toBe('Fallback Provider');
  await db.update(users).set({ name: '   ' }).where(eq(users.id, other.id));
  await upsertUser({ openId: other.openId, name: 'Whitespace Fallback' });
  expect((await getUserByOpenId(other.openId))?.name).toBe('Whitespace Fallback');
  await upsertUser({ openId: other.openId, name: null });
  expect((await getUserByOpenId(other.openId))?.name).toBe('Whitespace Fallback');
  report.checks.newAndNullWhitespaceNamesSeededWithoutNullOverwrite = true;

  // This temporary server registers the unchanged real OAuth callback. Its only
  // additions are a root redirect back to the compiled app and provider doubles.
  providerIdentity = { openId: member.openId, name: 'Provider Name After Onboarding', email: `${member.openId}@example.invalid` };
  sdk.exchangeCodeForToken = async (code, state) => {
    expect(code).toBe('isolated-provider-code');
    expect(state).toBe('isolated-provider-state');
    return { accessToken: 'opaque-isolated-provider-token' } as any;
  };
  sdk.getUserInfo = async (token) => {
    expect(token).toBe('opaque-isolated-provider-token');
    return { ...providerIdentity, loginMethod: 'fixture-provider', platform: 'fixture-provider' } as any;
  };
  const callbackApp = express();
  registerOAuthRoutes(callbackApp);
  callbackApp.get('/', (_req, res) => res.redirect(302, `${base}/`));
  callbackServer = await new Promise<Server>(resolve => {
    const server = callbackApp.listen(0, '127.0.0.1', () => resolve(server));
  });
  const address = callbackServer.address();
  if (!address || typeof address === 'string') throw new Error('No isolated callback address.');
  callbackBase = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });
  const token = await sdk.createSessionToken(member.openId, { name: 'Provider Initial Name', expiresInMs: 3_600_000 });
  await context.addCookies([{ name: COOKIE_NAME, value: token, url: base, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  lastPage = page;

  report.phase = 'real onboarding UI name write and hard-reload readback';
  await page.goto(`${base}/onboarding`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'SKIP', exact: true }).click();
  await expect(page.getByPlaceholder('Your first name', { exact: true })).toHaveValue('Provider Initial Name');
  await page.getByPlaceholder('Your first name', { exact: true }).fill(`  ${onboardingName}  `);
  await photo(page, 'onboarding-tagged-name');
  const onboardingResponse = page.waitForResponse(response => hasProcedure(response.url(), 'settings.completeOnboarding'));
  await page.getByRole('button', { name: 'SKIP', exact: true }).click();
  expect((await decodeRpc(await onboardingResponse, 'settings.completeOnboarding')).success).toBe(true);
  expect((await getUserByOpenId(member.openId))?.name).toBe(onboardingName);
  await profile(page, onboardingName);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Name Wren calls you', { exact: true })).toHaveValue(onboardingName);
  await assertName(context, onboardingName, member.id);
  await photo(page, 'onboarding-name-hard-reload', true);
  report.checks.realOnboardingNameEntrySaveTrimUnicodeHardReloadAndServerReadback = true;

  report.phase = 'real logout and actual callback with differing provider name';
  await api(context, 'auth.logout', {});
  expect(await api(context, 'auth.me')).toBeNull();
  const revokedRead = await context.request.get(`${base}/api/trpc/auth.me?batch=1`, { headers: { Cookie: `${COOKIE_NAME}=${token}` } });
  expect(await decodeRpc(revokedRead, 'auth.me')).toBeNull();
  await loginThroughActualCallback(page, onboardingName, member.id);
  expect((await getUserByOpenId(member.openId))?.name).toBe(onboardingName);
  await photo(page, 'onboarding-name-after-real-callback', true);
  report.checks.realLogoutRevokesSessionAndProviderCallbackPreservesOnboardingName = true;

  report.phase = 'real Settings explicit name save and hard-reload';
  const field = page.getByLabel('Name Wren calls you', { exact: true });
  await field.fill(`  ${changedName}  `);
  const save = page.getByRole('button', { name: 'Save name', exact: true });
  expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const savedResponse = page.waitForResponse(response => hasProcedure(response.url(), 'settings.updateName'));
  await save.click();
  expect((await decodeRpc(await savedResponse, 'settings.updateName')).name).toBe(changedName);
  await expect(page.getByText(changedName, { exact: true }).first()).toBeVisible();
  await expect(field).toHaveValue(changedName);
  await assertName(context, changedName, member.id);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(field).toHaveValue(changedName);
  expect((await getUserByOpenId(member.openId))?.name).toBe(changedName);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await photo(page, 'settings-renamed-hard-reload', true);
  report.checks.settingsTypedSaveImmediateAccountCacheAndHardReloadReadback = true;

  report.phase = 'full-name greeting and subsequent sign-in';
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(changedName, { exact: true }).first()).toBeVisible();
  await expect(page.locator('h1').filter({ hasText: changedName })).toBeVisible();
  // A real splash briefly covers otherwise-visible DOM. Wait for its normal
  // dismissal so the saved-name proof is actually visible to the member.
  await expect(page.getByText('Tap to continue', { exact: true })).toHaveCount(0);
  await photo(page, 'today-full-chosen-name');
  await api(context, 'auth.logout', {});
  expect(await api(context, 'auth.me')).toBeNull();
  providerIdentity.name = 'Another Provider Account Name';
  await loginThroughActualCallback(page, changedName, member.id);
  await photo(page, 'settings-name-after-second-sign-in', true);
  report.checks.fullChosenNameOnTodayAndAfterSecondLogoutProviderLogin = true;

  report.phase = 'second browser session and member isolation';
  const otherContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Los_Angeles' });
  const otherPage = await otherContext.newPage();
  await loginThroughActualCallback(otherPage, changedName, member.id);
  await photo(otherPage, 'second-session-name-readback', true);
  await otherPage.goto(`${base}/onboarding`, { waitUntil: 'domcontentloaded' });
  await otherPage.getByRole('button', { name: 'SKIP', exact: true }).click();
  await expect(otherPage.getByPlaceholder('Your first name', { exact: true })).toHaveValue(changedName);
  const forged = await context.request.post(`${base}/api/trpc/settings.updateName?batch=1`, {
    data: { 0: superjson.serialize({ name: 'Forged name', userId: other.id }) },
  });
  expect(forged.status()).toBe(400);
  expect((await getUserByOpenId(other.openId))?.name).toBe('Whitespace Fallback');
  expect((await getUserByOpenId(member.openId))?.name).toBe(changedName);
  report.checks.secondSessionAndOnboardingReplayUseFullNameAndForgedMemberIdRejected = true;
  await otherContext.close();
  await context.close();
  verified = true;
} catch (error) {
  failed = true;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  if (lastPage && !lastPage.isClosed()) {
    await lastPage.screenshot({ path: `${out}/failure.png`, fullPage: true }).catch(() => {});
    await writeFile(`${out}/failure-text.txt`, `Phase: ${report.phase}\n${report.error}\n\nURL: ${lastPage.url()}\n\n${await lastPage.locator('body').innerText().catch(() => '')}\n`);
  }
  console.error(report.error);
} finally {
  sdk.exchangeCodeForToken = originalExchange;
  sdk.getUserInfo = originalGetInfo;
  await browser?.close().catch(() => { failed = true; });
  if (callbackServer) await new Promise<void>(resolve => callbackServer!.close(() => resolve()));
  const cleanup: { openId: string; userId?: number; passed: boolean; error?: string }[] = [];
  try {
    const db = await getDb();
    if (!db && fixtures.length) throw new Error('Isolated cleanup database unavailable.');
    if (db) {
      const tables = await db.execute(sql`SELECT TABLE_NAME AS tableName FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`);
      const names = new Set((tables[0] as unknown as { tableName: string }[]).map(row => row.tableName));
      const owned = (Object.values(schema) as unknown[]).filter((value): value is AnyMySqlTable => is(value, MySqlTable))
        .filter(table => names.has(getTableConfig(table).name) && 'userId' in getTableColumns(table));
      const ordered: AnyMySqlTable[] = [];
      const visited = new Set<AnyMySqlTable>();
      const childrenFirst = (table: AnyMySqlTable) => {
        if (visited.has(table)) return;
        visited.add(table);
        for (const child of owned) if (child !== table && getTableConfig(child).foreignKeys.some(key => key.reference().foreignTable === table)) childrenFirst(child);
        ordered.push(table);
      };
      owned.forEach(childrenFirst);
      for (const handle of fixtures) {
        const item = { openId: handle.openId, userId: handle.id, passed: false } as typeof cleanup[number];
        cleanup.push(item);
        try {
          const member = handle.id ? { id: handle.id } : await getUserByOpenId(handle.openId);
          if (member) {
            for (const table of ordered) {
              const column = getTableColumns(table).userId!;
              await db.delete(table).where(eq(column, member.id));
              expect(await db.select().from(table).where(eq(column, member.id)).limit(1)).toHaveLength(0);
            }
            await db.delete(users).where(and(eq(users.id, member.id), eq(users.openId, handle.openId)));
          }
          expect(await getUserByOpenId(handle.openId)).toBeUndefined();
          item.passed = true;
        } catch (error) { failed = true; item.error = String(error); }
      }
    }
  } catch (error) { failed = true; report.cleanupError = String(error); }
  report.cleanup = cleanup;
  report.passed = verified && !failed && cleanup.length === fixtures.length && cleanup.every(item => item.passed);
  report.phase = report.passed ? 'completed' : 'failed';
  await writeFile(`${out}/result.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
process.exit(report.passed ? 0 : 1);
