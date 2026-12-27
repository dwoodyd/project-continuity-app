import { chromium, expect as baseExpect, type Locator, type Page } from '@playwright/test';
import { SignJWT } from 'jose';
import superjson from 'superjson';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { and, eq, getTableColumns, is, sql } from 'drizzle-orm';
import { getTableConfig, MySqlTable, type AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile, createThread, getThreadBySlug, listThreads, addDurableTask } from '../server/db';
import * as schema from '../drizzle/schema';
import { users, checkIns, continuityEvents, type Thread } from '../drizzle/schema';
import { COOKIE_NAME } from '../shared/const';

// Run ONLY in the parent's explicitly isolated runner, after the production build.
// This script never starts a server, changes application code, or substitutes a response.
const expect = baseExpect.configure({ timeout: 30_000 });
const base = process.env.DECIDE_VERIFY_BASE || process.env.MANUS_WEBDEV_TEST_BASE_URL || '';
const databaseHost = new URL(process.env.DATABASE_URL || 'http://missing').hostname;
if (process.env.DECIDE_TEST_ISOLATED !== '1'
  || !['127.0.0.1', 'localhost'].includes(databaseHost)
  || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error('This write verifier requires DECIDE_TEST_ISOLATED=1 and an explicitly isolated loopback database and app. Never run against managed Preview or production.');
}
if (!process.env.JWT_SECRET || !process.env.VITE_APP_ID) throw new Error('The isolated runner must provide JWT_SECRET and VITE_APP_ID.');

const out = '/home/ubuntu/continuary-decide-return-verification';
const tag = `DECIDE-RETURN-${Date.now()}`;
const timezone = 'America/Los_Angeles';
const controlName = "Can't pick? Decide for me.";
const returnHeading = 'You came back. The work is still here.';
const fixtures: { openId: string; id?: number }[] = [];
const screenshots: string[] = [];
const report: {
  tag: string; base: string; isolatedDatabase: boolean; realPhoneVerified: boolean;
  responsiveChromium: boolean; reducedMotion: boolean; passed: boolean;
  scenarios: { name: string; passed: boolean; checks: Record<string, unknown> }[];
  screenshots: string[]; phase: string; error?: string; cleanup?: unknown;
} = {
  tag, base, isolatedDatabase: true, realPhoneVerified: false,
  responsiveChromium: true, reducedMotion: true, passed: false,
  scenarios: [], screenshots, phase: 'initialization',
};
const scenarios: { key: string; name: string; actions: string[]; categories: Thread['category'][] }[] = [
  { key: 'zero', name: 'zero open threads in real return mode', actions: [], categories: [] },
  { key: 'one', name: 'one unnamed open thread in real return mode', actions: [''], categories: ['work'] },
  { key: 'all-blank', name: 'two same-category empty/whitespace threads in real return mode', actions: ['', '   '], categories: ['work', 'work'] },
  { key: 'mixed', name: 'mixed named/empty/whitespace open threads in real return mode', actions: ['', '   ', `${tag} named action 2`, `${tag} named action 3`], categories: ['work', 'work', 'work', 'home'] },
];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let lastPage: Page | undefined;
let verificationPassed = false;
let failed = false;

// Handle tRPC's real batch envelope, rather than finding unrelated data in a batch.
const procedureNames = (url: string) => decodeURIComponent(new URL(url).pathname.split('/api/trpc/')[1] || '').split(',');
const hasProcedure = (url: string, procedure: string) => procedureNames(url).includes(procedure);
type RpcResponse = { url(): string; status(): number; json(): Promise<unknown> };
const rpcData = async (response: RpcResponse, procedure: string): Promise<any> => {
  expect(response.status(), `${procedure} HTTP status`).toBe(200);
  const body: any = await response.json();
  const index = procedureNames(response.url()).indexOf(procedure);
  const envelope = Array.isArray(body) ? body[index] : body;
  expect(index, `${procedure} present in response URL`).toBeGreaterThanOrEqual(0);
  if (!envelope?.result || envelope.error) throw new Error(`${procedure} did not return a successful real result: ${JSON.stringify(envelope)}`);
  const data = envelope.result.data;
  return data && typeof data === 'object' && 'json' in data ? superjson.deserialize(data) : data;
};
const identity = (thread: Thread) => ({ id: thread.id, slug: thread.slug });
const snapshot = (thread: Thread) => ({ ...identity(thread), title: thread.title, category: thread.category, nextAction: thread.nextAction });
const requestSnapshot = (thread: Thread) => ({ id: thread.id, title: thread.title, category: thread.category, nextAction: thread.nextAction });
const saveScreenshot = async (page: Page, filename: string, region?: Locator) => {
  const path = `${out}/${filename}`;
  if (region) { await region.scrollIntoViewIfNeeded(); await region.screenshot({ path }); }
  else await page.screenshot({ path, fullPage: true });
  screenshots.push(path);
};
const assertTouchTarget = async (locator: Locator) => {
  await expect(locator).toBeVisible();
  expect(await locator.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return Math.min(rect.width, rect.height);
  }), 'accessible touch target').toBeGreaterThanOrEqual(44);
};
const assertNoOverflow = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), '390px horizontal overflow').toBe(false);
};
const failureArtifacts = async (error: unknown) => {
  const detail = error instanceof Error ? error.stack || error.message : String(error);
  let body = '';
  if (lastPage && !lastPage.isClosed()) {
    await lastPage.screenshot({ path: `${out}/failure.png`, fullPage: true }).catch(() => {});
    body = await lastPage.locator('body').innerText().catch(() => 'Could not read the rendered page.');
  }
  await writeFile(`${out}/failure-text.txt`, `Phase: ${report.phase}\n${detail}\n\nURL: ${lastPage?.url() || '(no page)'}\n\n${body}\n`);
};

await mkdir(out, { recursive: true });
await Promise.all(['failure.png', 'failure-text.txt'].map(filename => rm(`${out}/${filename}`, { force: true })));
try {
  const db = await getDb();
  if (!db) throw new Error('Isolated database unavailable');
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  for (const [scenarioIndex, scenario] of scenarios.entries()) {
    report.phase = `${scenario.key}: fixtures`;
    const scenarioReport = { name: scenario.name, passed: false, checks: {} as Record<string, unknown> };
    report.scenarios.push(scenarioReport);
    const checks = scenarioReport.checks;
    const handle = { openId: `decide-return-${randomUUID()}`, id: undefined as number | undefined };
    fixtures.push(handle); // Register even before insertion, so a later failure cannot lose its cleanup identity.
    await upsertUser({ openId: handle.openId, name: 'Return Verification', email: `${handle.openId}@example.invalid`, role: 'user' });
    const member = await getUserByOpenId(handle.openId);
    if (!member) throw new Error('Disposable isolated member unavailable');
    handle.id = member.id;
    const old = new Date(Date.now() - 16 * 86_400_000);
    await db.update(users).set({
      createdAt: old, welcomeNotified: true, needsIntro: false,
      // This disposable member is already admitted: do not claim a founding seat.
      inviteCode: `return-fixture-${scenarioIndex}`,
    }).where(eq(users.id, member.id));
    await upsertUserProfile({
      userId: member.id, createdAt: old, timezone, timezoneDetectedAt: old,
      onboardingCompleted: true, aiConsentGiven: true, firstEngagementInviteSeen: true,
      seenAbout: true, hasSeenWrenIntro: true, readingBridgeDismissed: true,
    });
    const oldDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(old);
    // server/routers/ai.ts:370 uses recentCheckIns[0].createdAt BEFORE daily plans.
    // An old account alone is insufficient. Keep this factual old check-in unchanged;
    // a Today task projection or a new decision event must not reset return mode.
    await db.insert(checkIns).values({
      userId: member.id, date: oldDate, type: 'evening',
      userInput: JSON.stringify({ note: `${tag} old return fixture` }),
      completedAt: old, createdAt: old, updatedAt: old,
    });
    const oldCheckIns = await db.select().from(checkIns).where(eq(checkIns.userId, member.id));
    expect(oldCheckIns).toHaveLength(1);
    const now = new Date();
    const seed = async (index: number, nextAction: string, category: Thread['category'], parked = false) => createThread({
      id: randomUUID(), userId: member.id, slug: `return-${scenarioIndex}-${index}`,
      title: `${tag} ${scenarioIndex} thread ${index}`, state: `${tag} saved stopping point ${index}.`,
      nextAction, category, parked, order: index, hardDate: null, hardDateLabel: null,
      touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now,
    });
    for (const [index, action] of scenario.actions.entries()) await seed(index, action, scenario.categories[index]);
    const parked = [await seed(100, `${tag} PARKED named action`, 'other', true), await seed(101, '', 'work', true), await seed(102, '   ', 'home', true)];
    let pool = (await listThreads(member.id)).filter(thread => !thread.parked);
    expect(pool.map(thread => thread.nextAction)).toEqual(scenario.actions);
    if (scenario.key === 'mixed') {
      const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
      await addDurableTask({ userId: member.id, planDate: localDate, scheduledDate: localDate, projection: 'today', origin: 'decide.return_fixture', task: { id: randomUUID(), title: `${tag} TASK NOT A THREAD`, done: false, isUserAdded: true } });
    }
    const cookie = await new SignJWT({ openId: handle.openId, appId: process.env.VITE_APP_ID, name: 'Return Verification' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setExpirationTime('1h').setJti(randomUUID())
      .sign(new TextEncoder().encode(process.env.JWT_SECRET));
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, timezoneId: timezone,
      colorScheme: 'dark', reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    await context.addCookies([{ name: COOKIE_NAME, value: cookie, url: base, httpOnly: true, secure: false, sameSite: 'Lax' }]);
    await context.addInitScript(() => {
      sessionStorage.setItem('trial_banner_dismissed', '1');
      localStorage.setItem('continuary-splash-seen', '1');
      // Observe actual user clicks; never bypass the Today expansion gate.
      (window as any).__returnVerifierFullDashboardClicks = 0;
      document.addEventListener('click', event => {
        const button = (event.target as Element | null)?.closest?.('button');
        if (button?.textContent?.trim() === 'Show full dashboard') (window as any).__returnVerifierFullDashboardClicks += 1;
      }, true);
    });
    const page = await context.newPage();
    lastPage = page;
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Page.enable');
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const events = () => db.select().from(continuityEvents).where(and(eq(continuityEvents.userId, member.id), eq(continuityEvents.eventType, 'decide_for_me_started')));
    const amnestyReads: { source: string; needsAmnesty: boolean; hoursSince: number }[] = [];
    const assertAmnesty = async (source: string) => {
      const response = await context.request.get(`${base}/api/trpc/ai.checkAmnesty`, { maxRedirects: 0 });
      const data = await rpcData(response, 'ai.checkAmnesty');
      expect(data.needsAmnesty, `${source}: real checkAmnesty`).toBe(true);
      expect(data.hoursSince).toBeGreaterThanOrEqual(48);
      amnestyReads.push({ source, needsAmnesty: data.needsAmnesty, hoursSince: data.hoursSince });
      expect(await db.select().from(checkIns).where(eq(checkIns.userId, member.id))).toEqual(oldCheckIns);
    };
    const assertGateUntouched = async () => expect(await page.evaluate(() => (window as any).__returnVerifierFullDashboardClicks)).toBe(0);
    const waitQuery = (procedure: string) => page.waitForResponse(response => response.request().method() === 'GET' && hasProcedure(response.url(), procedure) && response.status() === 200);
    const home = async (reload = false) => {
      await assertAmnesty(reload ? 'before Today hard reload' : 'before new Today visit');
      const procedures = ['threads.getFocusContext', 'ai.checkAmnesty', 'dailyPlan.getToday', 'checkIns.getToday'];
      const pending = procedures.map(waitQuery);
      if (reload) await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      else await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const responses = await Promise.all(pending);
      await Promise.all(responses.map(response => response.finished()));
      const results = await Promise.all(responses.map((response, index) => rpcData(response, procedures[index])));
      expect(results[1].needsAmnesty, 'rendered Today received real return-mode data').toBe(true);
      expect(results[1].hoursSince).toBeGreaterThanOrEqual(48);
      expect(results[0].decisionChoices.map((thread: Thread) => snapshot(thread))).toEqual(pool.map(snapshot));
      expect(results[0].decisionChoices.some((thread: Thread) => parked.some(excluded => excluded.id === thread.id || excluded.slug === thread.slug))).toBe(false);
      // Dismiss only the real optional overlay. This does not save a check-in,
      // change amnesty data, or select Show full dashboard.
      const takeMeIn = page.getByRole('button', { name: 'I know where I am — take me in', exact: true });
      if (await takeMeIn.isVisible()) await takeMeIn.click();
      await expect(takeMeIn).toHaveCount(0);
      await expect(page.getByRole('heading', { name: returnHeading, exact: true })).toBeVisible();
      const scene = page.locator('[data-wren-scene]').filter({ has: page.getByRole('heading', { name: returnHeading, exact: true }) });
      const subtitle = scene.getByText('No catching up. Just pick it back up.', { exact: true });
      await expect(subtitle).toBeVisible();
      expect(await scene.locator('h2').evaluate(node => node.nextElementSibling?.textContent)).toBe('No catching up. Just pick it back up.');
      await expect(scene).toContainText('You do not need to rebuild context before you begin. One small next step is enough.');
      expect(await scene.innerText()).not.toContain('begin—one');
      await expect(page.getByRole('button', { name: 'Show full dashboard', exact: true })).toBeVisible();
      const card = page.getByRole('region', { name: 'Resume Point', exact: true });
      await expect(card).toBeVisible();
      await expect(card.getByText('No catching up. Just pick it back up.', { exact: true })).toBeVisible();
      await expect(card.getByText('Opening your saved threads…', { exact: false })).toHaveCount(0);
      await expect(card.locator('[data-resume-thread]')).toHaveCount(pool.length ? 1 : 0);
      await expect(card.getByRole('button', { name: controlName, exact: true })).toHaveCount(pool.length >= 2 ? 1 : 0);
      if (pool.length >= 2) await expect(card.getByRole('button', { name: controlName, exact: true })).toBeVisible();
      await assertGateUntouched();
      await assertNoOverflow(page);
      return card;
    };
    const allThreads = async (reload = false) => {
      await assertAmnesty(reload ? 'before all-threads hard reload' : 'before all-threads visit');
      const pending = waitQuery('threads.list');
      if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
      else await page.goto(`${base}/resume-point`, { waitUntil: 'domcontentloaded' });
      const response = await pending;
      await response.finished();
      const actual: Thread[] = await rpcData(response, 'threads.list');
      expect(actual.filter(thread => !thread.parked).map(snapshot)).toEqual(pool.map(snapshot));
      expect(actual.filter(thread => thread.parked).map(identity)).toEqual(parked.map(identity));
      await expect(page).toHaveURL(`${base}/resume-point`);
      await expect(page.getByRole('heading', { name: 'Resume Point', exact: true, level: 1 })).toBeVisible();
      await expect(page.getByText('Opening your Resume Point…', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: controlName, exact: true })).toHaveCount(pool.length >= 2 ? 1 : 0);
      if (pool.length) await expect(page.getByRole('region', { name: 'Open Resume Points', exact: true }).locator('article')).toHaveCount(pool.length);
      const card = page.getByRole('region', { name: 'Resume Point', exact: true });
      if (pool.length >= 2) { await expect(card).toBeVisible(); await expect(card.locator('[data-resume-thread]')).toHaveCount(1); }
      await assertNoOverflow(page);
      return card;
    };
    const assertDirect = async (thread: Thread, naming = false) => {
      await expect(page).toHaveURL(`${base}/resume-point?thread=${thread.slug}${naming ? '&nameAction=1' : ''}`);
      const selected = page.locator(`[data-selected-thread="${thread.slug}"]`);
      await expect(selected).toBeVisible();
      await expect(page.locator('[data-selected-thread]')).toHaveCount(1);
      await expect(selected.locator('article')).toHaveCount(1);
      await expect(page.getByRole('button', { name: controlName, exact: true })).toHaveCount(0);
      if (!naming) {
        await expect(selected).toContainText(thread.title);
        if (thread.nextAction.trim()) await expect(selected.getByText(thread.nextAction, { exact: true })).toBeVisible();
        else await expect(selected.getByText('Not named yet', { exact: true })).toBeVisible();
        await expect(selected.getByPlaceholder('Exactly one next action', { exact: true })).toHaveCount(0);
      }
      expect(await getThreadBySlug(member.id, thread.slug)).toMatchObject({ ...snapshot(thread), state: thread.state, parked: false });
      return selected;
    };
    const hardReloadDirect = async (thread: Thread) => {
      const pending = waitQuery('threads.list');
      await page.reload({ waitUntil: 'domcontentloaded' });
      const response = await pending;
      await response.finished();
      await rpcData(response, 'threads.list');
      return assertDirect(thread);
    };

    report.phase = `${scenario.key}: return eligibility after real queries`;
    let card = await home();
    card = await home(true);
    checks.returnHeadingAndExpansionGateVisibleWithoutExpansion = true;
    checks.realAmnestyAndFocusQueriesSettledBeforeEligibility = true;
    checks.hardReloadRetainsReturnMode = true;
    checks.openThreads = pool.map(snapshot);
    checks.exactParkedExclusions = parked.map(snapshot);
    checks.showFullDashboardNeverTapped = true;
    checks.returnSubtitleDirectlyBeneathTitleAndMirroredOnCard = true;
    checks.returnBodyUsesSentenceBreakWithoutEmDash = true;
    // Exercise native links in the actual compiled app, including the full
    // expanded compact projection. A plain open must not fabricate a decision.
    if (pool.length) {
      const more = card.getByRole('button', { name: /^More threads/ });
      if (await more.count()) await more.click();
      const slugs = await card.locator('[data-resume-thread]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-resume-thread')!));
      const beforeEvents = await events();
      for (const [index, slug] of slugs.entries()) {
        if (index) {
          card = await home();
          const expand = card.getByRole('button', { name: /^More threads/ });
          if (await expand.count()) await expand.click();
        }
        const row = card.locator(`[data-resume-thread="${slug}"]`);
        await expect(row).toHaveAttribute('href', `/resume-point?thread=${encodeURIComponent(slug)}`);
        await assertTouchTarget(row);
        const thread = pool.find(candidate => candidate.slug === slug)!;
        await row.scrollIntoViewIfNeeded();
        if (index % 2) await row.press('Enter'); else await row.click();
        await assertDirect(thread);
        await hardReloadDirect(thread);
        expect(await events(), 'direct row open wrote decision evidence').toEqual(beforeEvents);
      }
      checks.allVisibleRowsTapOrKeyboardOpenOwnTaggedThreadAndReload = slugs;
      checks.directThreadLinksDoNotWriteDecisionEvidence = true;
      card = await home();
      card = await home(true);
      await expect(page.getByRole('button', { name: 'Tap to continue', exact: true })).toHaveCount(0);
      await saveScreenshot(page, `${scenario.key}-copy-tap-return-card-390px.png`, card);
      if (scenario.key === 'one') await saveScreenshot(page, 'return-subtitle-and-body-390px.png', page.locator('[data-wren-scene]'));
    }
    if (pool.length < 2) {
      await allThreads();
      await allThreads(true);
      expect(await events()).toHaveLength(0);
      checks.zeroOrOneChooserHiddenOnTodayAndPageAfterSettledQueries = true;
      await assertAmnesty('final ineligible fixture check');
      expect(pageErrors).toEqual([]);
      checks.amnestyReads = amnestyReads;
      scenarioReport.passed = true;
      console.log(`PASS: ${scenario.name}`);
      await context.close();
      continue;
    }

    await assertTouchTarget(card.getByRole('button', { name: controlName, exact: true }));
    await card.scrollIntoViewIfNeeded();
    await saveScreenshot(page, `${scenario.key}-return-view-390px.png`);
    const decisionIds = new Set<string>();
    const pick = async (surface: Locator, thread: Thread, keyboard = false) => {
      const index = pool.findIndex(candidate => candidate.id === thread.id);
      expect(index).toBeGreaterThanOrEqual(0);
      // Control randomness only, as in the existing verifiers. The UI, queries,
      // mutation, commit/readback, and evidence all use their real implementations.
      await page.evaluate(value => { Math.random = () => value; }, (index + 0.5) / pool.length);
      const before = (await events()).length;
      const control = surface.getByRole('button', { name: controlName, exact: true });
      if (keyboard) { await control.focus(); await page.keyboard.press('Enter'); }
      else await control.click();
      const suggestion = surface.locator('[data-resume-pick]');
      await expect(suggestion).toHaveAttribute('data-resume-pick', thread.slug);
      await expect(suggestion.getByText('Start here:', { exact: true })).toBeVisible();
      await expect(suggestion).toContainText(thread.title);
      if (thread.nextAction.trim()) {
        await expect(suggestion).toContainText(thread.nextAction);
        await expect(surface.getByRole('button', { name: 'Name the first action', exact: true })).toHaveCount(0);
      } else {
        await expect(suggestion.getByText('Name a first action, or open this thread.', { exact: true })).toBeVisible();
        await assertTouchTarget(surface.getByRole('button', { name: 'Name the first action', exact: true }));
      }
      await assertTouchTarget(surface.getByRole('button', { name: 'Yes, start this', exact: true }));
      await assertTouchTarget(surface.getByRole('button', { name: /Actually, I'd rather/ }));
      await expect(control).toBeVisible();
      expect(await suggestion.evaluate(node => ({ animation: getComputedStyle(node).animationName, transition: getComputedStyle(node).transitionDuration }))).toEqual({ animation: 'none', transition: '0s' });
      const id = await surface.locator('[data-resume-decision]').getAttribute('data-decision-id');
      expect(id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(decisionIds.has(id!)).toBe(false);
      decisionIds.add(id!);
      expect(await events(), 'pick or re-pick must not save evidence').toHaveLength(before);
      await assertGateUntouched();
      return id!;
    };
    const reveal = async (surface: Locator, randomThread: Thread) => {
      const before = (await events()).length;
      await surface.getByRole('button', { name: /Actually, I'd rather/ }).click();
      await expect(surface.getByText('Which one did you reach for?', { exact: true })).toBeVisible();
      const alternatives = surface.locator('[data-resume-alternative]');
      await expect(alternatives).toHaveCount(pool.length - 1);
      const slugs = await alternatives.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-resume-alternative')));
      expect(slugs).toEqual(pool.filter(thread => thread.id !== randomThread.id).map(thread => thread.slug));
      expect([randomThread.slug, ...slugs].sort()).toEqual(pool.map(thread => thread.slug).sort());
      expect(slugs.some(slug => parked.some(thread => thread.slug === slug))).toBe(false);
      await expect(surface.getByRole('button', { name: controlName, exact: true })).toBeVisible();
      expect(await events()).toHaveLength(before);
      return slugs;
    };

    // Passive protocol observations prove that history navigation does not precede
    // the real successful mutation response. Query the durable row at the observed
    // navigation boundary too; there is no route interception or response delay.
    type Boundary = { url: string; acknowledgedBeforeNavigation: boolean; rows: ReturnType<typeof events> };
    let activeStart: { id: string; acknowledged: boolean; boundaries: Boundary[] } | undefined;
    const findStartInput = (value: unknown, decisionId: string): any => {
      if (!value || typeof value !== 'object') return undefined;
      const object = value as Record<string, unknown>;
      expect(Object.keys(object)).not.toContain('nameFirstAction');
      expect(Object.keys(object)).not.toContain('nameAction');
      if (object.decisionId === decisionId) return object;
      for (const nested of Object.values(object)) {
        const found = findStartInput(nested, decisionId);
        if (found) return found;
      }
      return undefined;
    };
    page.on('response', response => {
      if (!activeStart || response.request().method() !== 'POST' || !hasProcedure(response.url(), 'threads.startFromDecision')) return;
      if (response.request().postData()?.includes(activeStart.id) && response.status() === 200) activeStart.acknowledged = true;
    });
    cdp.on('Page.navigatedWithinDocument', event => {
      if (!activeStart) return;
      const rows = events();
      // Attach a handler immediately, even if another assertion fails before awaiting this boundary.
      void rows.catch(() => {});
      activeStart.boundaries.push({ url: event.url, acknowledgedBeforeNavigation: activeStart.acknowledged, rows });
    });
    const savedRecords: any[] = [];
    const starts: Record<string, unknown>[] = [];
    const start = async (surface: Locator, decisionId: string, randomThread: Thread, selectedThread: Thread, path: 'random_pick' | 'reached_for', naming = false) => {
      const before = (await events()).length;
      activeStart = { id: decisionId, acknowledged: false, boundaries: [] };
      const pendingRequest = page.waitForRequest(request => request.method() === 'POST' && hasProcedure(request.url(), 'threads.startFromDecision') && !!request.postData()?.includes(decisionId));
      const pendingResponse = page.waitForResponse(response => response.request().method() === 'POST' && hasProcedure(response.url(), 'threads.startFromDecision') && !!response.request().postData()?.includes(decisionId));
      const freshNamingThreads = naming ? waitQuery('threads.list') : undefined;
      const button = naming ? surface.getByRole('button', { name: 'Name the first action', exact: true })
        : path === 'random_pick' ? surface.getByRole('button', { name: 'Yes, start this', exact: true })
          : surface.locator(`[data-resume-alternative="${selectedThread.slug}"]`);
      await assertTouchTarget(button);
      if (naming) { await button.focus(); await page.keyboard.press('Enter'); }
      else await button.click();
      const request = await pendingRequest;
      const input = findStartInput(request.postDataJSON(), decisionId);
      expect(input, 'strict mutation contains only durable server fields').toEqual({
        decisionId, offeredSlugs: pool.map(thread => thread.slug), randomSlug: randomThread.slug,
        startedSlug: selectedThread.slug, path, startedSnapshot: requestSnapshot(selectedThread),
      });
      const response = await pendingResponse;
      await response.finished();
      const result = await rpcData(response, 'threads.startFromDecision');
      expect(result.startedSlug).toBe(selectedThread.slug);
      if (freshNamingThreads) {
        const freshResponse = await freshNamingThreads;
        await freshResponse.finished();
        const freshThreads: Thread[] = await rpcData(freshResponse, 'threads.list');
        expect(freshThreads.find(thread => thread.id === selectedThread.id)).toMatchObject(snapshot(selectedThread));
      }
      await assertDirect(selectedThread, naming);
      await expect.poll(() => activeStart!.boundaries.length, { message: 'real SPA start navigation observed' }).toBeGreaterThan(0);
      for (const boundary of activeStart.boundaries) {
        expect(boundary.acknowledgedBeforeNavigation, 'navigation preceded successful server acknowledgement').toBe(true);
        expect(boundary.url).toBe(`${base}/resume-point?thread=${selectedThread.slug}${naming ? '&nameAction=1' : ''}`);
        const atNavigation = (await boundary.rows).filter(row => JSON.parse(row.metadata || '{}').decisionId === decisionId);
        expect(atNavigation, 'start record durable at navigation boundary').toHaveLength(1);
        expect(atNavigation[0].id).toBe(result.eventId);
      }
      activeStart = undefined;
      const rows = await events();
      expect(rows).toHaveLength(before + 1);
      const row = rows.find(event => event.id === result.eventId);
      expect(row).toBeDefined();
      const metadata = JSON.parse(row!.metadata!);
      expect(metadata).toMatchObject({ schemaVersion: 1, decisionId, selectedThread: snapshot(selectedThread), randomThread: identity(randomThread), offeredThreads: pool.map(identity), path });
      expect(metadata.selectedThread).toEqual(snapshot(selectedThread));
      expect(metadata.randomThread).toEqual(identity(randomThread));
      expect(metadata.offeredThreads).toEqual(pool.map(identity));
      expect(metadata.startedAt).toBeGreaterThan(0);
      savedRecords.push(metadata);
      starts.push({ decisionId, path, selectedThread: snapshot(selectedThread), input, eventId: result.eventId, acknowledgedBeforeNavigation: true, durableReadAtNavigation: true });
      await assertAmnesty(`after durable ${naming ? 'naming' : path} start`);
      return metadata;
    };
    const readEvidence = async (records: any[], filename: string, forbiddenAction?: string) => {
      const pending = waitQuery('threads.getDecisionHistory');
      await page.goto(`${base}/evidence`, { waitUntil: 'domcontentloaded' });
      const first = await pending;
      await first.finished();
      await rpcData(first, 'threads.getDecisionHistory');
      const refreshed = waitQuery('threads.getDecisionHistory');
      await page.reload({ waitUntil: 'domcontentloaded' });
      const response = await refreshed;
      await response.finished();
      const actual: any[] = await rpcData(response, 'threads.getDecisionHistory');
      expect(actual).toHaveLength(records.length);
      const evidence = page.getByTestId('resume-decision-evidence');
      await expect(evidence).toBeVisible();
      if (records.length > 5) await evidence.getByRole('button', { name: /Show recent starts/ }).click();
      await expect(evidence.locator('article')).toHaveCount(records.length);
      for (const record of records) {
        const row = evidence.locator(`[data-decision-event="${record.decisionId}"]`);
        await row.scrollIntoViewIfNeeded();
        await expect(row).toBeVisible();
        await expect(row).toContainText(record.selectedThread.title);
        await expect(row).toContainText(tag);
        await expect(row).toContainText(record.path === 'random_pick' ? 'Took the random pick' : 'Chose the thread you reached for');
        await expect(row.locator('time')).toHaveAttribute('datetime', new Date(record.startedAt).toISOString());
        expect((await row.locator('time').innerText()).trim()).not.toBe('');
        if (record.selectedThread.nextAction.trim()) await expect(row).toContainText(record.selectedThread.nextAction);
        else await expect(row.getByText('No next action named at the time.', { exact: true })).toBeVisible();
        if (forbiddenAction) await expect(row).not.toContainText(forbiddenAction);
      }
      await saveScreenshot(page, filename, evidence);
      await assertAmnesty('after Evidence Log hard reload');
      return evidence;
    };

    report.phase = `${scenario.key}: return picks and both durable paths`;
    for (const thread of pool) await pick(card, thread);
    const blank = pool.find(thread => thread.nextAction === '')!;
    const whitespace = pool.find(thread => thread.nextAction === '   ')!;
    await pick(card, whitespace, true);
    await reveal(card, whitespace);
    const returnYesId = await pick(card, whitespace); // Available after alternatives; a same-thread re-pick has a fresh ID.
    expect(await events()).toHaveLength(0);
    await saveScreenshot(page, `${scenario.key}-actionless-pick-390px.png`, card);
    checks.everyOpenIndexIncludingRawBlanksPickable = true;
    checks.freshRepickIdentityAfterAlternativesAndNoEarlyEvidence = true;
    checks.keyboardAndReducedMotionImmediatePick = true;
    await start(card, returnYesId, whitespace, whitespace, 'random_pick');
    await hardReloadDirect(whitespace);
    card = await home();
    card = await home(true);
    const returnReachedId = await pick(card, whitespace);
    const returnPool = await reveal(card, whitespace);
    await start(card, returnReachedId, whitespace, blank, 'reached_for');
    await hardReloadDirect(blank);
    checks.returnBothPathsRawIdentityDurableDirectOpenAndHardReload = true;
    let evidence = await readEvidence(savedRecords, `${scenario.key}-return-evidence-both-paths-390px.png`);
    await evidence.locator(`[data-decision-event="${returnReachedId}"] a`).click();
    await assertDirect(blank);
    await hardReloadDirect(blank);
    checks.returnEvidenceBothPathsTaggedDatedAndVisiblyReadBack = true;
    checks.evidenceLinkOpensOnlyChosenThread = true;

    report.phase = `${scenario.key}: all-thread chooser and both paths`;
    card = await allThreads();
    card = await allThreads(true);
    await assertTouchTarget(card.getByRole('button', { name: controlName, exact: true }));
    await saveScreenshot(page, `${scenario.key}-page-chooser-390px.png`, card);
    // The page's create/editor surfaces must remain chooser-free.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('button', { name: controlName, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(card.getByRole('button', { name: controlName, exact: true })).toBeVisible();
    const firstArticle = page.getByRole('region', { name: 'Open Resume Points', exact: true }).locator('article').first();
    await firstArticle.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(firstArticle.getByPlaceholder('Exactly one next action', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: controlName, exact: true })).toHaveCount(0);
    await firstArticle.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(card.getByRole('button', { name: controlName, exact: true })).toBeVisible();
    const pageNamed = pool.find(thread => thread.nextAction.trim()) || whitespace;
    const pageYesId = await pick(card, pageNamed);
    await start(card, pageYesId, pageNamed, pageNamed, 'random_pick');
    const pageReadback = await hardReloadDirect(pageNamed);
    if (pageNamed.nextAction.trim()) await saveScreenshot(page, `${scenario.key}-original-named-action-readback-390px.png`, pageReadback);
    card = await allThreads();
    const pageReachedId = await pick(card, whitespace);
    const pagePool = await reveal(card, whitespace);
    expect(pagePool).toEqual(returnPool);
    await start(card, pageReachedId, whitespace, blank, 'reached_for');
    await hardReloadDirect(blank);
    checks.pageAllThreadChooserBothPathsSameExactOpenPoolAsReturn = true;
    checks.pageChooserAbsentOnSelectedCreateAndEditorViews = true;
    checks.pageBothPathsDurableDirectOpenAndHardReload = true;

    report.phase = `${scenario.key}: name-first-action from return card`;
    card = await home();
    card = await home(true);
    const namingId = await pick(card, blank, true);
    expect(await events()).toHaveLength(4);
    await start(card, namingId, blank, blank, 'random_pick', true);
    const selected = await assertDirect(blank, true);
    const actionInput = selected.getByPlaceholder('Exactly one next action', { exact: true });
    await expect(actionInput).toBeVisible();
    await expect(actionInput).toBeFocused();
    await expect(actionInput).toHaveValue('');
    const beforeEdit = await getThreadBySlug(member.id, blank.slug);
    expect(beforeEdit?.nextAction).toBe('');
    await saveScreenshot(page, `${scenario.key}-name-first-action-editor-390px.png`, selected);
    const historical = (await events()).map(row => ({ id: row.id, metadata: row.metadata }));
    const enteredAction = `Open the ${tag} first action ${scenarioIndex}`;
    await actionInput.fill(enteredAction);
    const updateRequest = page.waitForRequest(request => request.method() === 'POST' && hasProcedure(request.url(), 'threads.update'));
    await selected.getByRole('button', { name: 'Save changes', exact: true }).click();
    const updatePayload = (await updateRequest).postDataJSON();
    const findUpdate = (value: any): any => {
      if (!value || typeof value !== 'object') return undefined;
      if (value.slug === blank.slug && value.changes) return value;
      for (const nested of Object.values(value)) { const found = findUpdate(nested); if (found) return found; }
      return undefined;
    };
    expect(findUpdate(updatePayload)).toMatchObject({ slug: blank.slug, expectedVersion: beforeEdit!.version, changes: { nextAction: enteredAction } });
    await expect(page).toHaveURL(`${base}/resume-point?thread=${blank.slug}`);
    await expect(selected.getByText(enteredAction, { exact: true })).toBeVisible();
    const updated = await getThreadBySlug(member.id, blank.slug);
    expect(updated).toMatchObject({ ...snapshot(blank), nextAction: enteredAction, state: blank.state, parked: false });
    expect(updated!.version).toBe(beforeEdit!.version + 1);
    pool = pool.map(thread => thread.id === blank.id ? updated! : thread);
    const namedReadback = await hardReloadDirect(updated!);
    await expect(actionInput).toHaveCount(0);
    await saveScreenshot(page, `${scenario.key}-named-action-save-hard-reload-390px.png`, namedReadback);
    expect((await getThreadBySlug(member.id, whitespace.slug))?.nextAction).toBe('   ');
    const afterEdit = await events();
    expect(afterEdit).toHaveLength(5);
    for (const original of historical) expect(afterEdit.find(row => row.id === original.id)?.metadata).toBe(original.metadata);
    checks.nameFirstActionKeyboardFocusAndStrictClientIntentStripping = true;
    checks.firstActionExplicitSaveVersionAndDurableTaggedHardReloadReadback = { slug: blank.slug, enteredAction };
    checks.originalRawBlankAndWhitespaceEvidenceUnchangedAfterNaming = true;
    evidence = await readEvidence(savedRecords, `${scenario.key}-historical-evidence-after-naming-390px.png`, enteredAction);
    await evidence.locator(`[data-decision-event="${namingId}"] a`).click();
    await assertDirect(updated!);
    await hardReloadDirect(updated!);
    checks.allFiveStartsBothSurfacesVisiblyRetrievedWithHistoricalActions = true;
    checks.evidenceLinkShowsMemberNamedActionWithoutChangingHistory = true;
    card = await home();
    card = await home(true);
    await expect(card.getByRole('button', { name: controlName, exact: true })).toBeVisible();
    await assertAmnesty('final new return visits after all starts and naming');
    await assertGateUntouched();
    await assertNoOverflow(page);
    expect(pageErrors).toEqual([]);
    checks.fixtureStayedInReturnModeAcrossAllNewVisits = true;
    checks.allMutationPayloadsStrictAndNavigationAfterDurableRecord = starts;
    checks.amnestyReads = amnestyReads;
    checks.uniqueSuggestionIdentities = [...decisionIds];
    checks.compiledBundle = await page.evaluate(() => Array.from(document.scripts).map(script => script.src).filter(src => src.includes('/assets/index-')));
    checks.responsive390pxReducedMotionNoOverflowOrPageErrors = true;
    if (scenario.key === 'mixed') {
      // Only after proving all return-mode acceptance paths, separately inspect
      // the real normal-dashboard branch through its existing explicit control.
      const beforeEvents = await events();
      await page.getByRole('button', { name: 'Show full dashboard', exact: true }).click();
      await expect(page.getByRole('heading', { name: returnHeading, exact: true })).toHaveCount(0);
      const normalCard = page.getByRole('region', { name: 'Resume Point', exact: true });
      await expect(normalCard).toBeVisible();
      await expect(normalCard.getByText('No catching up. Just pick it back up.', { exact: true })).toBeVisible();
      await expect(normalCard.getByRole('button', { name: controlName, exact: true })).toBeVisible();
      await saveScreenshot(page, 'normal-dashboard-copy-tap-390px.png', normalCard);
      const row = normalCard.locator('[data-resume-thread]').first();
      const slug = await row.getAttribute('data-resume-thread');
      const thread = pool.find(candidate => candidate.slug === slug)!;
      await row.click();
      await assertDirect(thread);
      await hardReloadDirect(thread);
      expect(await events()).toEqual(beforeEvents);
      await assertNoOverflow(page);
      expect(pageErrors).toEqual([]);
      checks.normalDashboardMirroredCopyAndNativeThreadOpen = true;
    }
    scenarioReport.passed = true;
    console.log(`PASS: ${scenario.name}`);
    await context.close();
  }
  verificationPassed = true;
} catch (error) {
  failed = true;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  await failureArtifacts(error).catch(() => {});
  console.error(error);
} finally {
  await browser?.close().catch(error => { failed = true; report.error = `${report.error || ''}\nBrowser cleanup: ${String(error)}`; });
  report.phase = 'disposable-record cleanup';
  const cleanup: { openId: string; userId?: number; passed: boolean; tables?: string[]; error?: string }[] = [];
  // The older deleteAllUserData helper does not remove continuity_events and
  // several later ledgers. Delete every actual schema table with userId, child
  // tables first, then the user; verify absence. Never disable foreign keys or
  // truncate tables. Only this run's registered disposable identities are used.
  try {
    const db = await getDb();
      if (!db && fixtures.length) throw new Error('Database unavailable during cleanup');
    if (db) {
      const tableResult = await db.execute(sql`SELECT TABLE_NAME AS tableName FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`);
      const existingTables = new Set((tableResult[0] as unknown as { tableName: string }[]).map(row => row.tableName));
      const allTables = (Object.values(schema) as unknown[]).filter((value): value is AnyMySqlTable => is(value, MySqlTable));
      const owned = allTables.filter(table => existingTables.has(getTableConfig(table).name) && 'userId' in getTableColumns(table));
      const ordered: AnyMySqlTable[] = [];
      const visited = new Set<AnyMySqlTable>();
      const orderChildren = (parent: AnyMySqlTable) => {
        if (visited.has(parent)) return;
        visited.add(parent);
        for (const child of owned) {
          if (child !== parent && getTableConfig(child).foreignKeys.some(key => key.reference().foreignTable === parent)) orderChildren(child);
        }
        ordered.push(parent);
      };
      for (const table of owned) orderChildren(table);
      for (const handle of fixtures) {
        const result: typeof cleanup[number] = { openId: handle.openId, userId: handle.id, passed: false, tables: [] };
        cleanup.push(result);
        try {
          const member = handle.id ? { id: handle.id } : await getUserByOpenId(handle.openId);
          if (member) {
            result.userId = member.id;
            for (const table of ordered) {
              const column = getTableColumns(table).userId!;
              await db.delete(table).where(eq(column, member.id));
              const remaining = await db.select().from(table).where(eq(column, member.id)).limit(1);
              expect(remaining, `disposable rows remain in ${getTableConfig(table).name}`).toHaveLength(0);
              result.tables!.push(getTableConfig(table).name);
            }
            await db.delete(users).where(and(eq(users.id, member.id), eq(users.openId, handle.openId)));
          }
          expect(await getUserByOpenId(handle.openId), 'disposable member still exists').toBeUndefined();
          result.passed = true;
        } catch (error) { failed = true; result.error = String(error); }
      }
    }
  } catch (error) {
    failed = true;
    report.error = `${report.error || ''}\nCleanup: ${String(error)}`;
  }
  report.cleanup = cleanup;
  report.passed = verificationPassed && !failed && cleanup.length === fixtures.length && cleanup.every(item => item.passed);
  report.phase = report.passed ? 'completed' : 'failed';
  if (!report.passed && !report.error) report.error = `Verification or cleanup failed: ${JSON.stringify(cleanup.filter(item => !item.passed))}`;
  if (cleanup.some(item => !item.passed)) {
    await writeFile(`${out}/failure-text.txt`, `\nCleanup failure:\n${JSON.stringify(cleanup.filter(item => !item.passed), null, 2)}\n`, { flag: 'a' }).catch(() => {});
  }
  await writeFile(`${out}/result.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
process.exit(report.passed ? 0 : 1);
