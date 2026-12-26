import { chromium, expect as baseExpect } from '@playwright/test';
import { SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile, deleteAllUserData, createThread, addDurableTask, getThreadBySlug, listThreads } from '../server/db';
import { users, continuityEvents } from '../drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { COOKIE_NAME } from '../shared/const';

const expect = baseExpect.configure({ timeout: 30_000 });
const base = process.env.MANUS_WEBDEV_TEST_BASE_URL || process.env.DECIDE_VERIFY_BASE || '';
const isolatedHost = new URL(process.env.DATABASE_URL || 'http://missing').hostname;
if (process.env.DECIDE_TEST_ISOLATED !== '1' || !['127.0.0.1', 'localhost'].includes(isolatedHost) || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error('This write verifier requires an explicitly isolated loopback database and server. Never run it against managed Preview or production.');
}
const tag = `DECIDE-PERSISTENT-${Date.now()}`;
const openId = `decide-verification-${randomUUID()}`;
const out = process.env.DECIDE_VERIFY_OUT || '/home/ubuntu/continuary-decide-persistent-verification';
await mkdir(out, { recursive: true });
let memberId: number | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: Record<string, unknown> = { tag, base, isolatedDatabase: true, realPhoneVerified: false };
try {
  await upsertUser({ openId, name: 'Decision Verification', email: `${openId}@example.invalid`, role: 'user' });
  const member = await getUserByOpenId(openId);
  if (!member) throw new Error('Disposable verification member unavailable');
  memberId = member.id;
  const db = await getDb();
  if (!db) throw new Error('Database unavailable');
  await db.update(users).set({ createdAt: new Date(Date.now() - 15 * 86400000) }).where(eq(users.id, memberId));
  await upsertUserProfile({ userId: memberId, createdAt: new Date(Date.now() - 15 * 86400000), timezone: 'America/Los_Angeles', onboardingCompleted: true, aiConsentGiven: true, firstEngagementInviteSeen: true, seenAbout: true, hasSeenWrenIntro: true });
  const cookie = await new SignJWT({ openId, appId: process.env.VITE_APP_ID, name: 'Decision Verification' }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setExpirationTime('1h').setJti(randomUUID()).sign(new TextEncoder().encode(process.env.JWT_SECRET));
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/Los_Angeles', colorScheme: 'dark', serviceWorkers: 'block' });
  await context.addCookies([{ name: COOKIE_NAME, value: cookie, url: base, httpOnly: true, secure: false, sameSite: 'Lax' }]);
  await context.addInitScript(() => { sessionStorage.setItem('trial_banner_dismissed', '1'); localStorage.setItem('continuary-splash-seen', '1'); });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  page.on('pageerror', err => { checks.pageError = err.message; console.log('PAGE ERROR', err.message); });
  const controlName = "Can't pick? Decide for me.";
  const home = async (eligible: number, reload = false) => {
    const settled = page.waitForResponse(response => response.url().includes('threads.getFocusContext') && response.status() === 200);
    if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
    else await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const gate = page.getByRole('button', { name: 'Show full dashboard', exact: true });
    const card = page.getByRole('region', { name: 'Resume Point', exact: true });
    await expect(card.or(gate).first()).toBeVisible();
    if (await gate.isVisible()) await gate.click();
    await (await settled).finished();
    await expect(card).toBeVisible();
    await expect(card.getByText('Opening your saved threads…', { exact: false })).toHaveCount(0);
    await expect(card.getByRole('button', { name: controlName, exact: true })).toHaveCount(eligible >= 2 ? 1 : 0);
    await expect(card.locator('[data-resume-thread]')).toHaveCount(eligible ? 1 : 0);
    return card;
  };
  await home(0);
  await home(0, true);
  await page.goto(`${base}/resume-point`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Resume Point', exact: true })).toBeVisible();
  // Two actual saved threads in the same category exercise the new threshold.
  for (const index of [0, 1]) {
    const title = `${tag} thread ${index}`;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByPlaceholder('Thread title', { exact: true }).fill(title);
    await page.getByPlaceholder('Where this stands — one or two sentences', { exact: true }).fill(`A uniquely tagged saved thread ${index}.`);
    await page.getByPlaceholder('Exactly one next action', { exact: true }).fill(`Open the ${tag} note ${index}`);
    await page.locator('select').selectOption('work');
    await page.getByRole('button', { name: 'Save Resume Point', exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const returnedContext = page.waitForResponse(response => response.url().includes('threads.getFocusContext') && response.status() === 200);
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await (await returnedContext).finished();
    await expect(page.getByRole('region', { name: 'Resume Point', exact: true }).locator('[data-resume-thread]')).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Resume Point', exact: true }).getByRole('button', { name: controlName, exact: true })).toHaveCount(index === 1 ? 1 : 0);
    await page.goto(`${base}/resume-point`, { waitUntil: 'domcontentloaded' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await home(index + 1);
    await page.goto(`${base}/resume-point`, { waitUntil: 'domcontentloaded' });
  }
  checks.zeroOneHiddenTwoSameCategoryVisible = true;
  checks.immediateReturnAfterThreadSave = true;
  checks.threadCreateSaveHardReloadReadback = true;
  const now = new Date();
  for (const index of [2, 3, 4]) {
    await createThread({ id: randomUUID(), userId: memberId, slug: `extra-thread-${index}`, title: `${tag} thread ${index}`, state: 'Fixture only.', nextAction: `Open the ${tag} note ${index}`, category: 'work', parked: false, order: index, hardDate: null, hardDateLabel: null, touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now });
  }
  // Blank actions are eligible when open. Keep old exclusion fixtures parked.
  for (const [slug, parked, nextAction] of [['excluded-parked', true, 'Open the parked note'], ['excluded-blank', true, ''], ['excluded-whitespace', true, '   ']] as const) {
    await createThread({ id: randomUUID(), userId: memberId, slug, title: `${tag} excluded`, state: 'Fixture only.', nextAction, category: 'home', parked, order: 100, hardDate: null, hardDateLabel: null, touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now });
  }
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  await addDurableTask({ userId: memberId, planDate: localDate, scheduledDate: localDate, projection: 'today', origin: 'decide.temporary_fixture', task: { id: randomUUID(), title: `${tag} task NOT a thread`, done: false, isUserAdded: true } });
  const eventRows = () => db.select().from(continuityEvents).where(and(eq(continuityEvents.userId, memberId!), eq(continuityEvents.eventType, 'decide_for_me_started')));
  let card = await home(5);
  await card.getByRole('button', { name: controlName, exact: true }).click();
  const firstDecision = await card.locator('[data-resume-decision]').getAttribute('data-decision-id');
  await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
  await expect(card.locator('[data-resume-alternative]')).toHaveCount(4);
  const offered = [await card.locator('[data-resume-pick]').getAttribute('data-resume-pick'), ...await card.locator('[data-resume-alternative]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-resume-alternative')))];
  if (!offered.includes('extra-thread-4') || offered.some(slug => slug?.startsWith('excluded'))) throw new Error('Incorrect open-thread decision pool');
  checks.allFiveOpenSameCategoryThreadsEligible = true;
  await card.getByRole('button', { name: controlName, exact: true }).click();
  const secondDecision = await card.locator('[data-resume-decision]').getAttribute('data-decision-id');
  if (firstDecision === secondDecision) throw new Error('Re-pick reused its suggestion identity');
  checks.repeatPickAvailableAfterAlternatives = true;
  if ((await eventRows()).length) throw new Error('Suggestion/re-pick wrote an outcome before starting');
  checks.noEvidenceOnPickOrRepick = true;
  const randomSlug = await card.locator('[data-resume-pick]').getAttribute('data-resume-pick');
  await card.getByRole('button', { name: 'Yes, start this', exact: true }).click();
  await expect(page.locator(`[data-selected-thread="${randomSlug}"]`)).toBeVisible();
  await expect(page.locator('[data-selected-thread] article')).toHaveCount(1);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator(`[data-selected-thread="${randomSlug}"]`)).toBeVisible();
  checks.randomPickDirectThreadAndReload = true;
  card = await home(5);
  card = await home(5, true);
  await expect(card.getByRole('button', { name: controlName, exact: true })).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await card.getByRole('button', { name: controlName, exact: true }).focus();
  await page.keyboard.press('Enter');
  const style = await card.locator('[data-resume-pick]').evaluate(node => ({ animation: getComputedStyle(node).animationName, transition: getComputedStyle(node).transitionDuration }));
  if (style.animation !== 'none' || style.transition !== '0s') throw new Error('Reduced-motion reveal animated');
  checks.persistentAfterNavigationAndHardReload = true;
  checks.keyboardPickAndReducedMotionNoAnimation = true;
  await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
  await expect(card.getByText('Which one did you reach for?', { exact: true })).toBeVisible();
  await expect(card.locator('[data-resume-alternative]')).toHaveCount(4);
  const alternate = card.locator('[data-resume-alternative="extra-thread-4"]');
  const other = await alternate.count() ? alternate : card.locator('[data-resume-alternative]').first();
  const reachedSlug = await other.getAttribute('data-resume-alternative');
  await page.screenshot({ path: `${out}/gut-check-desktop.png` });
  await other.click();
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible();
  checks.reachedForDirectThreadAndReload = true;
  const events = await eventRows();
  if (events.length !== 2) throw new Error(`Expected 2 actual starts, got ${events.length}`);
  const metadata = events.map(event => JSON.parse(event.metadata!));
  if (!metadata.some(record => record.path === 'random_pick') || !metadata.some(record => record.path === 'reached_for')) throw new Error('Missing a durable start path');
  checks.durableBothPaths = true;
  await page.goto(`${base}/evidence`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const evidence = page.getByTestId('resume-decision-evidence');
  await expect(evidence).toBeVisible();
  await expect(evidence.locator('article')).toHaveCount(2);
  await expect(evidence.getByText('Took the random pick', { exact: false })).toBeVisible();
  await expect(evidence.getByText('Chose the thread you reached for', { exact: false })).toBeVisible();
  for (const event of events) {
    const row = evidence.locator(`[data-decision-event="${JSON.parse(event.metadata!).decisionId}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(tag);
  }
  await evidence.screenshot({ path: `${out}/evidence-readback.png` });
  checks.taggedEvidenceBothPathsVisibleAfterHardReload = true;
  await evidence.locator(`a[href="/resume-point?thread=${reachedSlug}"]`).first().click();
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible();
  checks.evidenceLinkReopensChosenThread = true;
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    card = await home(5);
    const control = card.getByRole('button', { name: controlName, exact: true });
    if (!await control.evaluate(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height) >= 44)) throw new Error('Chooser target below 44px');
    await control.click();
    for (const response of [card.getByRole('button', { name: 'Yes, start this', exact: true }), card.getByRole('button', { name: /Actually, I'd rather/ })]) {
      if (!await response.evaluate(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height) >= 44)) throw new Error('Response target below 44px');
    }
    await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: `${out}/gut-check-${width}px.png` });
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('Mobile overflow');
  }
  checks.phoneWidthsAndTouchTargets = true;
  await card.locator('[data-resume-alternative]').first().click();
  await expect(page.locator('[data-selected-thread]')).toBeVisible();
  checks.mobileReachedForDirectThread = true;

  // Keep the original five-thread regression intact, then add targeted open blanks.
  const startsBeforeActionless = (await eventRows()).length;
  const blank = await createThread({ id: randomUUID(), userId: memberId, slug: 'targeted-empty', title: `${tag} unnamed thread`, state: 'Member has not named a first action.', nextAction: '', category: 'work', parked: false, order: 10, hardDate: null, hardDateLabel: null, touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now });
  const whitespace = await createThread({ id: randomUUID(), userId: memberId, slug: 'targeted-whitespace', title: `${tag} whitespace thread`, state: 'The original action is whitespace only.', nextAction: '   ', category: 'home', parked: false, order: 11, hardDate: null, hardDateLabel: null, touchedAt: now, source: 'app', version: 1, createdAt: now, updatedAt: now });
  const openPool = (await listThreads(memberId)).filter(thread => !thread.parked);
  expect(openPool).toHaveLength(7);
  const identity = (thread: typeof blank) => ({ id: thread.id, slug: thread.slug });
  const snapshot = (thread: typeof blank) => ({ ...identity(thread), title: thread.title, category: thread.category, nextAction: thread.nextAction });
  const pickActionless = async (thread: typeof blank) => {
    const index = openPool.findIndex(candidate => candidate.id === thread.id);
    if (index < 0) throw new Error('Targeted blank missing from open pool');
    await page.evaluate(value => { Math.random = () => value; }, (index + 0.5) / openPool.length);
    await card.getByRole('button', { name: controlName, exact: true }).click();
    const suggestion = card.locator('[data-resume-pick]');
    await expect(suggestion).toHaveAttribute('data-resume-pick', thread.slug);
    await expect(suggestion.getByText('Start here:', { exact: true })).toBeVisible();
    await expect(suggestion).toContainText(thread.title);
    await expect(card.getByText('Name a first action, or open this thread.', { exact: true })).toBeVisible();
    const nameAction = card.getByRole('button', { name: 'Name the first action', exact: true });
    await expect(nameAction).toBeVisible();
    if (!await nameAction.evaluate(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height) >= 44)) throw new Error('First-action target below 44px');
    return (await card.locator('[data-resume-decision]').getAttribute('data-decision-id'))!;
  };
  const assertDirect = async (thread: typeof blank) => {
    await expect(page).toHaveURL(`${base}/resume-point?thread=${thread.slug}`);
    const selected = page.locator(`[data-selected-thread="${thread.slug}"]`);
    await expect(selected).toBeVisible();
    await expect(selected.locator('article')).toHaveCount(1);
    await expect(selected).toContainText(thread.title);
    if (thread.nextAction.trim()) await expect(selected.getByText(thread.nextAction, { exact: true })).toBeVisible();
    else await expect(selected.getByText('Not named yet', { exact: true })).toBeVisible();
    await expect(selected.getByPlaceholder('Exactly one next action', { exact: true })).toHaveCount(0);
    expect((await getThreadBySlug(memberId!, thread.slug))?.nextAction).toBe(thread.nextAction);
  };
  await page.setViewportSize({ width: 390, height: 844 });
  card = await home(7);
  const blankPick = await pickActionless(blank);
  await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
  await expect(card.locator('[data-resume-alternative]')).toHaveCount(6);
  const allOffered = [blank.slug, ...await card.locator('[data-resume-alternative]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-resume-alternative')))];
  expect([...allOffered].sort()).toEqual(openPool.map(thread => thread.slug).sort());
  const whitespacePick = await pickActionless(whitespace);
  expect(whitespacePick).not.toBe(blankPick);
  expect(await eventRows()).toHaveLength(startsBeforeActionless);
  await card.getByRole('button', { name: 'Yes, start this', exact: true }).click();
  await assertDirect(whitespace);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await assertDirect(whitespace);
  card = await home(7);
  card = await home(7, true);
  const reachedBlankId = await pickActionless(whitespace);
  await card.getByRole('button', { name: /Actually, I'd rather/ }).click();
  await expect(card.getByText('Which one did you reach for?', { exact: true })).toBeVisible();
  await expect(card.locator('[data-resume-alternative]')).toHaveCount(6);
  await card.locator(`[data-resume-alternative="${blank.slug}"]`).click();
  await assertDirect(blank);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await assertDirect(blank);
  checks.blankAndWhitespaceEligibleBothPathsDirectAndReload = true;

  card = await home(7);
  const nameBlankId = await pickActionless(blank);
  const revealStyle = await card.locator('[data-resume-pick]').evaluate(node => ({ animation: getComputedStyle(node).animationName, transition: getComputedStyle(node).transitionDuration }));
  expect(revealStyle).toEqual({ animation: 'none', transition: '0s' });
  await card.screenshot({ path: `${out}/actionless-pick-390px.png` });
  const startRequest = page.waitForRequest(request => request.method() === 'POST' && request.url().includes('threads.startFromDecision'));
  await card.getByRole('button', { name: 'Name the first action', exact: true }).focus();
  await page.keyboard.press('Enter');
  const findInput = (value: unknown): any => {
    if (!value || typeof value !== 'object') return undefined;
    expect(Object.keys(value)).not.toContain('nameFirstAction');
    expect(Object.keys(value)).not.toContain('nameAction');
    const object = value as Record<string, unknown>;
    let found = object.decisionId === nameBlankId ? object : undefined;
    for (const nested of Object.values(object)) found = findInput(nested) ?? found;
    return found;
  };
  expect(findInput((await startRequest).postDataJSON())).toMatchObject({ decisionId: nameBlankId, startedSlug: blank.slug, randomSlug: blank.slug, path: 'random_pick', startedSnapshot: { id: blank.id, title: blank.title, category: blank.category, nextAction: '' } });
  await expect(page).toHaveURL(`${base}/resume-point?thread=${blank.slug}&nameAction=1`);
  const selectedBlank = page.locator(`[data-selected-thread="${blank.slug}"]`);
  await expect(selectedBlank).toBeVisible();
  await expect(selectedBlank.locator('article')).toHaveCount(1);
  const firstActionInput = selectedBlank.getByPlaceholder('Exactly one next action', { exact: true });
  await expect(firstActionInput).toBeVisible();
  await expect(firstActionInput).toBeFocused();
  await expect(firstActionInput).toHaveValue('');
  const blankBeforeSave = await getThreadBySlug(memberId, blank.slug);
  expect(blankBeforeSave?.nextAction).toBe('');
  await selectedBlank.screenshot({ path: `${out}/first-action-editor-390px.png` });
  const actionlessIds = [whitespacePick, reachedBlankId, nameBlankId];
  const savedActionless = (await eventRows()).map(row => JSON.parse(row.metadata!)).filter(row => actionlessIds.includes(row.decisionId));
  expect(savedActionless).toHaveLength(3);
  for (const row of savedActionless) {
    const started = row.decisionId === whitespacePick ? whitespace : blank;
    expect(row.path).toBe(row.decisionId === reachedBlankId ? 'reached_for' : 'random_pick');
    expect(row.selectedThread).toEqual(snapshot(started));
    expect(row.randomThread).toEqual(identity(row.decisionId === nameBlankId ? blank : whitespace));
    expect(row.offeredThreads).toEqual(openPool.map(identity));
  }
  checks.namingIntentStrippedFocusedEditorAndNoInventedAction = true;
  const enteredAction = `Open the ${tag} member-entered first action`;
  await firstActionInput.fill(enteredAction);
  await selectedBlank.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page).toHaveURL(`${base}/resume-point?thread=${blank.slug}`);
  await expect(selectedBlank.getByText(enteredAction, { exact: true })).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(`${base}/resume-point?thread=${blank.slug}`);
  await expect(selectedBlank.getByText(enteredAction, { exact: true })).toBeVisible();
  await expect(firstActionInput).toHaveCount(0);
  const blankAfterSave = await getThreadBySlug(memberId, blank.slug);
  expect(blankAfterSave).toMatchObject({ id: blank.id, slug: blank.slug, title: blank.title, state: blank.state, category: blank.category, nextAction: enteredAction, parked: false });
  expect(blankAfterSave!.version).toBe(blankBeforeSave!.version + 1);
  expect((await getThreadBySlug(memberId, whitespace.slug))?.nextAction).toBe('   ');
  await selectedBlank.screenshot({ path: `${out}/first-action-save-hard-reload.png` });
  checks.firstActionSaveHardReloadVisibleAndServerReadback = { slug: blank.slug, enteredAction, namingIntentConsumed: true };
  const afterNaming = await eventRows();
  expect(afterNaming).toHaveLength(startsBeforeActionless + 3);
  for (const record of savedActionless) expect(JSON.parse(afterNaming.find(row => JSON.parse(row.metadata!).decisionId === record.decisionId)!.metadata!)).toEqual(record);
  await page.goto(`${base}/evidence`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const finalEvidence = page.getByTestId('resume-decision-evidence');
  await expect(finalEvidence).toBeVisible();
  if (startsBeforeActionless + 3 > 5) await finalEvidence.getByRole('button', { name: /Show recent starts/ }).click();
  await expect(finalEvidence.locator('article')).toHaveCount(startsBeforeActionless + 3);
  for (const record of savedActionless) {
    const row = finalEvidence.locator(`[data-decision-event="${record.decisionId}"]`);
    await expect(row).toContainText(record.selectedThread.title);
    await expect(row).toContainText(record.path === 'random_pick' ? 'Took the random pick' : 'Chose the thread you reached for');
    await expect(row.getByText('No next action named at the time.', { exact: true })).toBeVisible();
    await expect(row).not.toContainText(enteredAction);
  }
  await finalEvidence.screenshot({ path: `${out}/blank-evidence-after-naming.png` });
  checks.originalRawBlankEvidenceBothPathsPreservedAfterMemberEdit = true;
  await finalEvidence.locator(`[data-decision-event="${nameBlankId}"] a[href="/resume-point?thread=${blank.slug}"]`).click();
  await assertDirect(blankAfterSave!);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await assertDirect(blankAfterSave!);
  checks.blankEvidenceLinkShowsOnlyActualMemberEnteredAction = true;
  checks.bundle = await page.evaluate(() => Array.from(document.scripts).map(script => script.src).filter(src => src.includes('/assets/index-')));
  await writeFile(`${out}/result.json`, JSON.stringify(checks, null, 2));
  console.log(JSON.stringify(checks, null, 2));
} catch (error) {
  checks.error = String(error);
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) { await page.screenshot({ path: `${out}/failure.png` }).catch(() => {}); await writeFile(`${out}/failure-text.txt`, await page.locator('body').innerText().catch(() => '')); }
  await writeFile(`${out}/result.json`, JSON.stringify(checks, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (memberId) { await deleteAllUserData(memberId); console.log('Deleted disposable isolated verification member and all records'); }
}
process.exit(process.exitCode || 0);
