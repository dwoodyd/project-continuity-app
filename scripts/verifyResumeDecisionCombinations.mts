import { chromium, expect as baseExpect } from '@playwright/test';
import { SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile, deleteAllUserData, createThread, getThreadBySlug } from '../server/db';
import { users, continuityEvents, type Thread } from '../drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { COOKIE_NAME } from '../shared/const';

const expect = baseExpect.configure({ timeout: 30_000 });
const base = process.env.DECIDE_VERIFY_BASE || '';
const host = new URL(process.env.DATABASE_URL || 'http://missing').hostname;
if (process.env.DECIDE_TEST_ISOLATED !== '1' || !['127.0.0.1', 'localhost'].includes(host) || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error('This verifier requires an explicitly isolated loopback database and app. Never use managed Preview or production.');
}
const tag = `DECIDE-MATRIX-${Date.now()}`;
const out = '/home/ubuntu/continuary-decide-combination-verification';
await mkdir(out, { recursive: true });
const scenarios: { name: string; categories: Thread['category'][]; duplicateTitle?: boolean; nextActions?: string[] }[] = [
  { name: 'zero open threads', categories: [] },
  { name: 'one open thread', categories: ['work'] },
  { name: 'two same-category threads', categories: ['work', 'work'] },
  { name: 'two mixed-category threads', categories: ['work', 'home'] },
  { name: 'skewed category mix', categories: ['work', 'work', 'health'] },
  { name: 'four mixed categories', categories: ['money', 'creative', 'home', 'people'] },
  { name: 'all seven categories', categories: ['work', 'home', 'health', 'money', 'creative', 'people', 'other'] },
  { name: 'twelve same-category threads', categories: Array(12).fill('work') },
  { name: 'duplicate titles, distinct identities and actions', categories: ['work', 'home', 'work'], duplicateTitle: true },
  { name: 'all-empty pair', categories: ['work', 'work'], nextActions: ['', ''] },
  { name: 'empty plus named action', categories: ['work', 'home'], nextActions: ['', `${tag} named next action`] },
  { name: 'whitespace plus empty action', categories: ['home', 'work'], nextActions: ['   ', ''] },
  { name: 'larger actionless pool', categories: ['work', 'work', 'home', 'health', 'money', 'creative', 'people'], nextActions: ['', '   ', '', ' ', '', '  ', ''] },
];
const report: any = { tag, isolatedDatabase: true, scenarios: [], realPhoneVerified: false };
const members: number[] = [];
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const db = await getDb();
if (!db) throw new Error('Isolated database unavailable');
try {
  for (const [scenarioIndex, scenario] of scenarios.entries()) {
    const openId = `decide-matrix-${randomUUID()}`;
    await upsertUser({ openId, name: 'Matrix Verification', role: 'user' });
    const member = await getUserByOpenId(openId);
    if (!member) throw new Error('Isolated member unavailable');
    members.push(member.id);
    const now = new Date();
    await db.update(users).set({ createdAt: new Date(Date.now() - 15 * 86400000) }).where(eq(users.id, member.id));
    await upsertUserProfile({ userId: member.id, createdAt: new Date(Date.now() - 15 * 86400000), timezone: 'America/Los_Angeles', onboardingCompleted: true, aiConsentGiven: true, firstEngagementInviteSeen: true, seenAbout: true, hasSeenWrenIntro: true });
    const pool: Thread[] = [];
    const seed = async (index: number, category: Thread['category'], nextAction: string, parked = false) => createThread({
      id: randomUUID(), userId: member.id, slug: `matrix-${scenarioIndex}-${index}`,
      title: `${tag} ${scenarioIndex} ${scenario.duplicateTitle ? 'same name' : `thread ${index}`}`,
      state: `Tagged matrix fixture ${scenarioIndex}.`, nextAction, category, parked, order: index,
      hardDate: null, hardDateLabel: null, touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now,
    });
    for (const [index, category] of scenario.categories.entries()) {
      pool.push(await seed(index, category, scenario.nextActions?.[index] ?? `${tag} next action ${scenarioIndex}-${index}`));
    }
    // Only parked exclusions: empty and whitespace actions belong to the open pool above.
    await seed(100, 'other', 'Parked action must never be picked', true);
    await seed(101, 'other', '', true);
    await seed(102, 'other', '   ', true);
    const cookie = await new SignJWT({ openId, appId: process.env.VITE_APP_ID, name: 'Matrix Verification' }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setExpirationTime('1h').setJti(randomUUID()).sign(new TextEncoder().encode(process.env.JWT_SECRET));
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/Los_Angeles', colorScheme: 'dark', serviceWorkers: 'block' });
    await context.addCookies([{ name: COOKIE_NAME, value: cookie, url: base, httpOnly: true, secure: false, sameSite: 'Lax' }]);
    await context.addInitScript(() => { sessionStorage.setItem('trial_banner_dismissed', '1'); localStorage.setItem('continuary-splash-seen', '1'); });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const home = async (reload = false) => {
      // Register before navigation. Absence assertions for zero/one must not pass while loading.
      const settled = page.waitForResponse(response => response.url().includes('threads.getFocusContext') && response.status() === 200);
      if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
      else await page.goto(base, { waitUntil: 'domcontentloaded' });
      const card = page.getByRole('region', { name: 'Resume Point', exact: true });
      const gate = page.getByRole('button', { name: 'Show full dashboard', exact: true });
      await expect(card.or(gate).first()).toBeVisible();
      if (await gate.isVisible()) await gate.click();
      await (await settled).finished();
      await expect(card).toBeVisible();
      await expect(card.getByText('Opening your saved threads…', { exact: false })).toHaveCount(0);
      await expect(card.locator('[data-resume-thread]')).toHaveCount(pool.length ? 1 : 0);
      return card;
    };
    const events = () => db.select().from(continuityEvents).where(and(eq(continuityEvents.userId, member.id), eq(continuityEvents.eventType, 'decide_for_me_started')));
    const snapshot = (thread: Thread) => ({ id: thread.id, slug: thread.slug, title: thread.title, category: thread.category, nextAction: thread.nextAction });
    const assertSavedPool = (row: any) => {
      expect(row.offeredThreads).toEqual(pool.map(thread => ({ id: thread.id, slug: thread.slug })));
    };
    const assertDirectThread = async (thread: Thread) => {
      await expect(page).toHaveURL(`${base}/resume-point?thread=${thread.slug}`);
      const selected = page.locator(`[data-selected-thread="${thread.slug}"]`);
      await expect(selected).toBeVisible();
      await expect(selected.locator('article')).toHaveCount(1);
      await expect(selected).toContainText(thread.title);
      if (thread.nextAction.trim()) await expect(selected).toContainText(thread.nextAction);
      else await expect(selected.getByText('Not named yet', { exact: true })).toBeVisible();
      await expect(selected.getByPlaceholder('Exactly one next action', { exact: true })).toHaveCount(0);
      expect((await getThreadBySlug(member.id, thread.slug))?.nextAction).toBe(thread.nextAction);
    };
    let card = await home();
    const control = () => card.getByRole('button', { name: "Can't pick? Decide for me.", exact: true });
    await expect(control()).toHaveCount(pool.length >= 2 ? 1 : 0);
    let firstActionReadback: Record<string, unknown> | undefined;
    if (pool.length >= 2) {
      const ids = new Set<string>();
      const pick = async (index: number) => {
        const thread = pool[index];
        await page.evaluate(value => { Math.random = () => value; }, (index + 0.5) / pool.length);
        await control().click();
        const suggestion = card.locator('[data-resume-pick]');
        await expect(suggestion).toHaveAttribute('data-resume-pick', thread.slug);
        await expect(suggestion.getByText('Start here:', { exact: true })).toBeVisible();
        await expect(suggestion).toContainText(thread.title);
        const nameAction = card.getByRole('button', { name: 'Name the first action', exact: true });
        if (thread.nextAction.trim()) {
          await expect(suggestion).toContainText(thread.nextAction);
          await expect(nameAction).toHaveCount(0);
          await expect(card.getByText('Name a first action, or open this thread.', { exact: true })).toHaveCount(0);
        } else {
          await expect(card.getByText('Name a first action, or open this thread.', { exact: true })).toBeVisible();
          await expect(nameAction).toBeVisible();
          if (!await nameAction.evaluate(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height) >= 44)) throw new Error('First-action target below 44px');
        }
        const id = (await card.locator('[data-resume-decision]').getAttribute('data-decision-id'))!;
        if (ids.has(id)) throw new Error('Repeated suggestion identity');
        ids.add(id);
        return id;
      };
      // Deterministically cover every index, including every empty/whitespace row.
      for (const index of pool.keys()) await pick(index);
      if ((await events()).length) throw new Error('Picking alone saved evidence');
      const actionlessIndex = pool.findIndex(thread => !thread.nextAction.trim());
      const chosenIndex = actionlessIndex >= 0 ? actionlessIndex : pool.length - 1;
      const chosen = pool[chosenIndex];
      const randomDecisionId = await pick(chosenIndex);
      await card.getByRole('button', { name: 'Yes, start this', exact: true }).click();
      await assertDirectThread(chosen);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await assertDirectThread(chosen);
      card = await home();
      await expect(control()).toBeVisible();
      const alternativeRandomIndex = (chosenIndex + 1) % pool.length;
      const reachedDecisionId = await pick(alternativeRandomIndex);
      await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
      await expect(card.getByText('Which one did you reach for?', { exact: true })).toBeVisible();
      await expect(card.locator('[data-resume-alternative]')).toHaveCount(pool.length - 1);
      const actualSlugs = await card.locator('[data-resume-alternative]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-resume-alternative')));
      expect(actualSlugs).toEqual(pool.filter((_, index) => index !== alternativeRandomIndex).map(thread => thread.slug));
      await card.locator(`[data-resume-alternative="${chosen.slug}"]`).click();
      await assertDirectThread(chosen);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await assertDirectThread(chosen);
      const rows = await events();
      expect(rows).toHaveLength(2);
      const saved = rows.map(row => JSON.parse(row.metadata!));
      expect(saved.map(row => row.path).sort()).toEqual(['random_pick', 'reached_for']);
      for (const row of saved) {
        assertSavedPool(row);
        expect(row.selectedThread).toMatchObject(snapshot(chosen));
        const randomThread = row.path === 'random_pick' ? chosen : pool[alternativeRandomIndex];
        expect(row.randomThread).toEqual({ id: randomThread.id, slug: randomThread.slug });
        expect(row.decisionId).toBe(row.path === 'random_pick' ? randomDecisionId : reachedDecisionId);
      }
      const readEvidence = async (records: any[]) => {
        await page.goto(`${base}/evidence`, { waitUntil: 'domcontentloaded' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        const evidence = page.getByTestId('resume-decision-evidence');
        await expect(evidence).toBeVisible();
        await expect(evidence.locator('article')).toHaveCount(records.length);
        for (const row of records) {
          const event = evidence.locator(`[data-decision-event="${row.decisionId}"]`);
          await expect(event).toBeVisible();
          await expect(event).toContainText(chosen.title);
          await expect(event).toContainText(row.path === 'random_pick' ? 'Took the random pick' : 'Chose the thread you reached for');
          if (chosen.nextAction.trim()) {
            await expect(event).toContainText(chosen.nextAction);
            await expect(event.getByText('No next action named at the time.', { exact: true })).toHaveCount(0);
          } else {
            await expect(event.getByText('No next action named at the time.', { exact: true })).toBeVisible();
          }
        }
        return evidence;
      };
      let evidence = await readEvidence(saved);
      await evidence.screenshot({ path: `${out}/evidence-${scenarioIndex}.png` });
      await evidence.locator(`a[href="/resume-point?thread=${chosen.slug}"]`).first().click();
      await assertDirectThread(chosen);
      if (actionlessIndex >= 0) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        card = await home();
        const nameDecisionId = await pick(chosenIndex);
        const style = await card.locator('[data-resume-pick]').evaluate(node => ({ animation: getComputedStyle(node).animationName, transition: getComputedStyle(node).transitionDuration }));
        expect(style).toEqual({ animation: 'none', transition: '0s' });
        expect(await events()).toHaveLength(2);
        const nameAction = card.getByRole('button', { name: 'Name the first action', exact: true });
        await nameAction.focus();
        const startRequest = page.waitForRequest(request => request.method() === 'POST' && request.url().includes('threads.startFromDecision'));
        await page.keyboard.press('Enter');
        const startPayload = (await startRequest).postDataJSON();
        const findStartInput = (value: unknown): any => {
          if (!value || typeof value !== 'object') return undefined;
          expect(Object.keys(value)).not.toContain('nameFirstAction');
          expect(Object.keys(value)).not.toContain('nameAction');
          const object = value as Record<string, unknown>;
          let found = object.decisionId === nameDecisionId ? object : undefined;
          for (const nested of Object.values(object)) found = findStartInput(nested) ?? found;
          return found;
        };
        expect(findStartInput(startPayload)).toMatchObject({ decisionId: nameDecisionId, startedSlug: chosen.slug, randomSlug: chosen.slug, path: 'random_pick', startedSnapshot: { id: chosen.id, title: chosen.title, category: chosen.category, nextAction: chosen.nextAction } });
        await expect(page).toHaveURL(`${base}/resume-point?thread=${chosen.slug}&nameAction=1`);
        const selected = page.locator(`[data-selected-thread="${chosen.slug}"]`);
        await expect(selected).toBeVisible();
        await expect(selected.locator('article')).toHaveCount(1);
        const actionField = selected.getByPlaceholder('Exactly one next action', { exact: true });
        await expect(actionField).toBeVisible();
        await expect(actionField).toBeFocused();
        await expect(actionField).toHaveValue(chosen.nextAction);
        // Opening the editor records the factual start, but must not invent a next action.
        const beforeEdit = await getThreadBySlug(member.id, chosen.slug);
        expect(beforeEdit?.nextAction).toBe(chosen.nextAction);
        const beforeEditRows = await events();
        expect(beforeEditRows).toHaveLength(3);
        const nameStart = JSON.parse(beforeEditRows.find(row => JSON.parse(row.metadata!).decisionId === nameDecisionId)!.metadata!);
        expect(nameStart.path).toBe('random_pick');
        expect(nameStart.selectedThread).toMatchObject(snapshot(chosen));
        expect(nameStart.randomThread).toEqual({ id: chosen.id, slug: chosen.slug });
        assertSavedPool(nameStart);
        const firstAction = `Open the ${tag} first action ${scenarioIndex}`;
        await actionField.fill(firstAction);
        await selected.getByRole('button', { name: 'Save changes', exact: true }).click();
        await expect(page).toHaveURL(`${base}/resume-point?thread=${chosen.slug}`);
        await expect(selected.getByText(firstAction, { exact: true })).toBeVisible();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(selected).toBeVisible();
        await expect(page).toHaveURL(`${base}/resume-point?thread=${chosen.slug}`);
        await expect(selected.getByText(firstAction, { exact: true })).toBeVisible();
        await expect(actionField).toHaveCount(0);
        const updated = await getThreadBySlug(member.id, chosen.slug);
        expect(updated).toMatchObject({ id: chosen.id, slug: chosen.slug, title: chosen.title, state: chosen.state, category: chosen.category, nextAction: firstAction, parked: false });
        expect(updated!.version).toBe(beforeEdit!.version + 1);
        await selected.screenshot({ path: `${out}/first-action-readback-${scenarioIndex}.png` });
        if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('First-action editor mobile overflow');
        const afterEditRows = await events();
        expect(afterEditRows).toHaveLength(3);
        const afterEdit = afterEditRows.map(row => JSON.parse(row.metadata!));
        for (const record of afterEdit) {
          expect(record.selectedThread).toMatchObject(snapshot(chosen));
          assertSavedPool(record);
        }
        expect(afterEdit.find(row => row.decisionId === nameDecisionId)).toEqual(nameStart);
        evidence = await readEvidence(afterEdit);
        await expect(evidence.getByText(firstAction, { exact: false })).toHaveCount(0);
        await evidence.screenshot({ path: `${out}/blank-evidence-after-edit-${scenarioIndex}.png` });
        await evidence.locator(`a[href="/resume-point?thread=${chosen.slug}"]`).first().click();
        await assertDirectThread(updated!);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await assertDirectThread(updated!);
        firstActionReadback = { threadSlug: chosen.slug, originalNextAction: chosen.nextAction, memberEnteredNextAction: firstAction, durableRandomPickBeforeEditor: true, clientOnlyIntentStrippedFromStartRequest: true, keyboardAndFocusedEditor: true, phoneAndReducedMotion: true, saveConsumesNamingIntent: true, saveHardReloadAndServerReadback: true, originalRawBlankEvidenceUnchanged: true, evidenceLinkShowsUpdatedThread: true };
      }
    } else {
      // Recheck after a hard reload, with the query settled again.
      card = await home(true);
      await expect(control()).toHaveCount(0);
      expect(await events()).toHaveLength(0);
    }
    expect(pageErrors).toEqual([]);
    report.scenarios.push({ name: scenario.name, openThreads: pool.length, rawNextActions: pool.map(thread => thread.nextAction), eligibleIndicesVerified: pool.length >= 2 ? pool.map((_, index) => index) : [], parkedThreadsExcluded: true, eligibilityCheckedAfterQuerySettled: true, ...(pool.length >= 2 ? { freshRepickIdentities: true, noEarlyEvidence: true, bothStartPathsAndHardReloadReadback: true, exactSavedRawPoolAndIdentity: true, evidenceVisibleAfterHardReload: true, ...(firstActionReadback ? { firstActionReadback } : {}) } : { controlHidden: true }), passed: true });
    console.log(`PASS: ${scenario.name} (${pool.length} open threads)`);
    await context.close();
  }
  report.passed = true;
} catch (error) {
  report.error = String(error);
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (page) {
    await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
    await writeFile(`${out}/failure-text.txt`, await page.locator('body').innerText().catch(() => ''));
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  for (const id of members) await deleteAllUserData(id);
  report.disposableMembersDeleted = members.length;
  await writeFile(`${out}/result.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
process.exit(process.exitCode || 0);
