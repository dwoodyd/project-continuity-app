import { chromium, expect as baseExpect, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import superjson from 'superjson';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { and, eq, getTableColumns, is, sql } from 'drizzle-orm';
import { getTableConfig, MySqlTable, type AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile } from '../server/db';
import { sdk } from '../server/_core/sdk';
import * as schema from '../drizzle/schema';
import { users, projects, projectFiles, projectNotes, projectMessages, projectMemoryEvents, type Project } from '../drizzle/schema';
import { COOKIE_NAME } from '../shared/const';

// Parent runs this ONLY after compiling dist/index.js, through its allowlisted
// isolated runner. Never start/build an app here, change authentication, replace
// a provider, use a managed database, or mutate a real member. All product flows
// are real, except the explicitly scoped browser-only failed projects.update.
const base = process.env.DECIDE_VERIFY_BASE || '';
const dbUrl = new URL(process.env.DATABASE_URL || 'http://missing');
if (process.env.DECIDE_TEST_ISOLATED !== '1'
  || !['mysql:', 'mysql2:'].includes(dbUrl.protocol)
  || !['127.0.0.1', 'localhost'].includes(dbUrl.hostname)
  || !dbUrl.port || !dbUrl.pathname || dbUrl.pathname === '/'
  || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)
  || process.env.NODE_ENV !== 'production') {
  throw new Error('Project-management writes require DECIDE_TEST_ISOLATED=1, an explicit loopback DATABASE_URL, and a production compiled app at DECIDE_VERIFY_BASE. Never run against managed Preview, production, or a shared database.');
}
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || !process.env.VITE_APP_ID) {
  throw new Error('The isolated runner must provide a genuine isolated SDK session secret and VITE_APP_ID.');
}

const expect = baseExpect.configure({ timeout: 30_000 });
const out = '/home/ubuntu/continuary-project-management-verification';
const tag = `PROJECT-MANAGE-${Date.now()}`;
const timezone = 'America/Los_Angeles';
const fixtures: { openId: string; id?: number }[] = [];
const report: Record<string, any> = {
  tag, base, isolatedDatabase: true, realCompiledApp: false,
  realSdkSession: true, providerSubstitutions: false, apiMutationMocks: false,
  onlyInterception: 'Scoped browser-only failed projects.update; removed before retry',
  responsiveChromium: true, realPhoneVerified: false, reducedMotion: true,
  passed: false, phase: 'initialization', checks: {}, screenshots: [],
  uiMutations: [], mobile: [],
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let lastPage: Page | undefined;
let verified = false;
let failed = false;
const pageErrors: string[] = [];
const forbiddenMutations: string[] = [];
const tabs = ['Overview', 'Files', 'Notes', 'AI Chat', 'Timeline', 'Clarity'] as const;
type Field = 'whyItMatters' | 'goodEnoughThreshold';
const labels: Record<Field, { heading: RegExp; action: string; input: RegExp }> = {
  whyItMatters: { heading: /^Why this matters$/i, action: 'why this matters', input: /^Why this matters$/i },
  goodEnoughThreshold: { heading: /^Definition of ["“]?good enough["”]?$/i, action: 'good-enough', input: /^(Definition of ["“]?good enough["”]?|Good[ -]enough)$/i },
};
const names = (url: string) => decodeURIComponent(new URL(url).pathname.split('/api/trpc/')[1] || '').split(',');
const hasProcedure = (url: string, procedure: string) => names(url).includes(procedure);
type RpcResponse = { url(): string; status(): number; json(): Promise<any> };
const envelope = async (response: RpcResponse, procedure: string) => {
  const index = names(response.url()).indexOf(procedure);
  expect(index, `${procedure} occurs in real response URL`).toBeGreaterThanOrEqual(0);
  const body = await response.json();
  return Array.isArray(body) ? body[index] : body;
};
const rpcData = async (response: RpcResponse, procedure: string): Promise<any> => {
  expect(response.status(), `${procedure} HTTP status`).toBe(200);
  const item = await envelope(response, procedure);
  if (item?.error || !item?.result) throw new Error(`${procedure} returned no successful result: ${JSON.stringify(item)}`);
  const data = item.result.data;
  return data && typeof data === 'object' && 'json' in data ? superjson.deserialize(data) : data;
};
// Explicit verb distinction: query input is GET even when it is an object.
// Plain (non-batched) tRPC uses the serialized input directly, never { 0: ... }.
const query = async (context: BrowserContext, procedure: string, input?: unknown) => {
  const suffix = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(superjson.serialize(input)))}`;
  return rpcData(await context.request.get(`${base}/api/trpc/${procedure}${suffix}`, { maxRedirects: 0 }), procedure);
};
const mutate = async (context: BrowserContext, procedure: string, input: unknown) => rpcData(
  await context.request.post(`${base}/api/trpc/${procedure}`, { data: superjson.serialize(input), maxRedirects: 0 }), procedure,
);
const waitQuery = (page: Page, procedure: string) => page.waitForResponse(response => response.request().method() === 'GET' && hasProcedure(response.url(), procedure) && response.status() === 200);
const waitMutation = (page: Page, procedure: string) => page.waitForResponse(response => response.request().method() === 'POST' && hasProcedure(response.url(), procedure));
const decodeInputs = (routeOrRequest: { url(): string; postDataJSON(): any }) => {
  const body = routeOrRequest.postDataJSON();
  return new URL(routeOrRequest.url()).searchParams.get('batch') === '1'
    ? names(routeOrRequest.url()).map((_, index) => superjson.deserialize(body[String(index)]))
    : [superjson.deserialize(body)];
};
const photo = async (page: Page, filename: string, region?: Locator) => {
  const path = `${out}/${filename}.png`;
  if (region) { await region.scrollIntoViewIfNeeded(); await region.screenshot({ path }); }
  else await page.screenshot({ path, fullPage: true });
  report.screenshots.push(path);
};
const noOverflow = async (page: Page) => {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth, document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth, x: scrollX,
  }));
  expect(sizes.document, 'whole document horizontal overflow').toBeLessThanOrEqual(sizes.viewport);
  expect(sizes.body, 'whole body horizontal overflow').toBeLessThanOrEqual(sizes.viewport);
  expect(sizes.x, 'page itself scrolled horizontally').toBe(0);
  return sizes;
};
const tabButton = (page: Page, label: string) => page.getByRole('tab', { name: label, exact: true }).or(page.getByRole('button', { name: label, exact: true }));
const selectTab = async (page: Page, label: typeof tabs[number]) => {
  const tab = tabButton(page, label);
  await expect(tab).toHaveCount(1);
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
  if (await tab.getAttribute('role') === 'tab') await expect(tab).toHaveAttribute('aria-selected', 'true');
};
const section = async (page: Page, field: Field, editing = false): Promise<Locator> => {
  const named = page.getByRole('region', { name: labels[field].heading });
  if (await named.count() === 1) return named;
  const heading = page.getByText(labels[field].heading, { exact: true });
  await expect(heading).toHaveCount(1);
  // Prefer the nearest semantic section; otherwise the enclosing context card.
  // While editing, skip a header-only div so Save/Cancel and textbox stay scoped.
  const ancestor = editing
    ? heading.locator('xpath=ancestor::*[(self::section or self::div) and (.//textarea or .//input)][1]')
    : heading.locator('xpath=ancestor::*[(self::section or self::div) and .//button][1]');
  await expect(ancestor).toHaveCount(1);
  return ancestor;
};
const openEditor = async (page: Page, field: Field, mode: 'Add' | 'Edit') => {
  const action = field === 'whyItMatters'
    ? new RegExp(`^${mode} why this matters$`, 'i')
    : new RegExp(`^${mode} (good[ -]enough|definition of ["“]?good enough["”]?)$`, 'i');
  const control = page.getByRole('button', { name: action });
  if (await control.count() === 1) await control.click();
  else {
    const card = await section(page, field);
    const fallback = card.getByRole('button', { name: new RegExp(`^${mode}$`, 'i') });
    await expect(fallback, `discoverable ${mode} ${labels[field].action}`).toHaveCount(1);
    await fallback.click();
  }
  const card = await section(page, field, true);
  const labeled = card.getByRole('textbox', { name: labels[field].input });
  const input = await labeled.count() === 1 ? labeled : card.getByRole('textbox');
  await expect(input).toHaveCount(1);
  await expect(input).toBeVisible();
  await expect(card.getByRole('button', { name: /^Save(?: why this matters| good[ -]enough)?$/i })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Cancel(?: why this matters| good[ -]enough)?$/i })).toBeVisible();
  return { card, input };
};
const visibleValue = async (page: Page, field: Field, value: string) => {
  await expect(page.getByText(labels[field].heading, { exact: true })).toBeVisible();
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Historical why rendering surrounds the actual value in typographic quotes.
  await expect(page.getByText(new RegExp(`^["“]?${escaped}["”]?$`), { exact: true })).toBeVisible();
};
const clickUpdate = async (page: Page, button: Locator) => {
  const pending = waitMutation(page, 'projects.update');
  await button.click();
  const response = await pending;
  await response.finished();
  const result = await rpcData(response, 'projects.update');
  report.uiMutations.push({ procedure: 'projects.update', status: response.status(), inputs: decodeInputs(response.request()), result });
  return response;
};

await mkdir(out, { recursive: true });
await Promise.all(['failure.png', 'failure-text.txt'].map(filename => rm(`${out}/${filename}`, { force: true })));
try {
  const db = await getDb();
  if (!db) throw new Error('Isolated database is unavailable.');
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const seed = async (index: number) => {
    const handle = { openId: `project-manage-${randomUUID()}`, id: undefined as number | undefined };
    fixtures.push(handle); // Register before insertion to make partial failures cleanable.
    const name = `Project Verification ${index}`;
    await upsertUser({ openId: handle.openId, name, email: `${handle.openId}@example.invalid` });
    const member = await getUserByOpenId(handle.openId);
    if (!member) throw new Error('Disposable isolated member was not inserted.');
    handle.id = member.id;
    expect(member.role, 'fixture is an ordinary nonowner member').toBe('user');
    await db.update(users).set({ inviteCode: `project-fixture-${index}`, needsIntro: false, welcomeNotified: true }).where(and(eq(users.id, member.id), eq(users.openId, handle.openId)));
    await upsertUserProfile({
      userId: member.id, timezone, timezoneDetectedAt: new Date(), onboardingCompleted: true,
      aiConsentGiven: true, firstEngagementInviteSeen: true, seenAbout: true,
      hasSeenWrenIntro: true, readingBridgeDismissed: true,
    });
    const context = await browser!.newContext({
      viewport: { width: 1280, height: 900 }, timezoneId: timezone,
      colorScheme: 'dark', reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    const token = await sdk.createSessionToken(handle.openId, { name, expiresInMs: 3_600_000 });
    expect((await sdk.verifySession(token))?.openId).toBe(handle.openId);
    await context.addCookies([{ name: COOKIE_NAME, value: token, url: base, httpOnly: true, secure: false, sameSite: 'Lax' }]);
    // tsx preserves nested callback names using a helper that must accompany
    // serialized Playwright evaluate functions in the browser test environment.
    await context.addInitScript('globalThis.__name = (callback) => callback;');
    await context.addInitScript(() => {
      sessionStorage.setItem('trial_banner_dismissed', '1');
      localStorage.setItem('continuary-splash-seen', '1');
    });
    expect(await query(context, 'auth.me')).toMatchObject({ id: member.id, name, role: 'user' });
    return { member, context };
  };
  report.phase = 'two real disposable nonowner identities and genuine SDK sessions';
  const owner = await seed(1);
  const other = await seed(2);
  expect(fixtures).toHaveLength(2);
  report.checks.twoOrdinaryDisposableMembersAuthenticatedByRealCompiledApp = fixtures;
  const page = await owner.context.newPage();
  lastPage = page;
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().includes('/api/trpc/')) return;
    for (const procedure of names(request.url())) {
      if (!['projects.update', 'projects.archive', 'projects.delete'].includes(procedure)) forbiddenMutations.push(procedure);
    }
  });
  const cdp = await owner.context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  report.phase = 'real API existing-project setup and durable workspace child fixtures';
  const title = `${tag} existing project`;
  const created = await mutate(owner.context, 'projects.create', { title, status: 'active', whyItMatters: '', goodEnoughThreshold: '', nextStep: `${tag} next physical action` });
  const projectId = created.id;
  expect(projectId).toBeGreaterThan(0);
  const foreign = await mutate(other.context, 'projects.create', {
    title: `${tag} foreign project untouched`, status: 'mapped',
    whyItMatters: `${tag} foreign why`, goodEnoughThreshold: `${tag} foreign good enough`,
  });
  const noteTitle = `${tag} retained note`;
  const noteContent = `${tag} real saved project note and context`;
  await mutate(owner.context, 'workspace.createNote', { projectId, title: noteTitle, content: noteContent });
  await mutate(other.context, 'workspace.createNote', { projectId: foreign.id, title: `${tag} foreign note`, content: `${tag} foreign note untouched` });
  // Seed real schema child rows, not mocked API responses. Never call paid AI,
  // storage upload, sendMessage, Timeline Sync/Build, or a provider endpoint.
  const chatContent = `${tag} retained factual chat fixture; no external LLM was called`;
  const fileName = `${tag}-retained-file.txt`;
  await db.insert(projectMessages).values({ projectId, userId: owner.member.id, role: 'user', content: chatContent });
  await db.insert(projectFiles).values({ projectId, userId: owner.member.id, name: fileName, fileKey: `verification/${tag}/retained-file.txt`, fileUrl: `${base}/verification-fixtures/${tag}/retained-file.txt`, mimeType: 'text/plain', sizeBytes: 42 });
  await db.insert(projectMessages).values({ projectId: foreign.id, userId: other.member.id, role: 'user', content: `${tag} foreign chat untouched` });
  const row = async (context = owner.context, id = projectId): Promise<Project> => query(context, 'projects.getById', { id });
  const children = async (userId: number, id: number) => ({
    notes: await db.select().from(projectNotes).where(and(eq(projectNotes.userId, userId), eq(projectNotes.projectId, id))),
    messages: await db.select().from(projectMessages).where(and(eq(projectMessages.userId, userId), eq(projectMessages.projectId, id))),
    files: await db.select().from(projectFiles).where(and(eq(projectFiles.userId, userId), eq(projectFiles.projectId, id))),
    history: await db.select().from(projectMemoryEvents).where(and(eq(projectMemoryEvents.userId, userId), eq(projectMemoryEvents.projectId, id))),
  });
  const originalChildren = await children(owner.member.id, projectId);
  expect(originalChildren.notes).toHaveLength(1);
  expect(originalChildren.messages).toHaveLength(1);
  expect(originalChildren.files).toHaveLength(1);
  expect(originalChildren.history.length, 'real creation history exists').toBeGreaterThan(0);
  const foreignBefore = await row(other.context, foreign.id);
  const foreignChildrenBefore = await children(other.member.id, foreign.id);
  const assertChildren = async () => {
    const actual = await children(owner.member.id, projectId);
    expect(actual.notes, 'saved notes are retained unchanged').toEqual(originalChildren.notes);
    expect(actual.messages, 'saved chat rows are retained unchanged').toEqual(originalChildren.messages);
    expect(actual.files, 'attachment metadata is retained unchanged').toEqual(originalChildren.files);
    for (const event of originalChildren.history) expect(actual.history.find(candidate => candidate.id === event.id), 'original history retained unchanged').toEqual(event);
    return actual;
  };
  const detail = async (reload = false) => {
    const detailUrl = `${base}/projects/${projectId}`;
    if (reload && page.url() !== detailUrl) await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (reload) await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
    else await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible();
    await selectTab(page, 'Overview');
    const saved = await row();
    expect(saved).toMatchObject({ id: projectId, userId: owner.member.id, title });
    return saved;
  };
  const readValues = async (why: string, good: string, reload = false) => {
    if (reload) await detail(true);
    await visibleValue(page, 'whyItMatters', why);
    await visibleValue(page, 'goodEnoughThreshold', good);
    expect(await row()).toMatchObject({ whyItMatters: why, goodEnoughThreshold: good });
  };
  await detail();
  const bundles = await page.evaluate(() => Array.from(document.scripts).map(script => script.src).filter(Boolean));
  expect(bundles.some(src => new URL(src).origin === locationOrigin(base) && new URL(src).pathname.startsWith('/assets/')), 'real compiled Vite assets loaded').toBe(true);
  expect(bundles.some(src => src.includes('/@vite/client')), 'must not test the Vite dev server').toBe(false);
  report.realCompiledApp = true;
  report.checks.compiledBundle = bundles;

  report.phase = 'discoverable Add and independent real UI Save for both Overview fields';
  await expect(page.getByText(labels.whyItMatters.heading, { exact: true })).toBeVisible();
  await expect(page.getByText(labels.goodEnoughThreshold.heading, { exact: true })).toBeVisible();
  const values = { why: `${tag} why version one`, good: `${tag} good enough version one` };
  const saveField = async (field: Field, value: string, mode: 'Add' | 'Edit') => {
    const before = await row();
    const editor = await openEditor(page, field, mode);
    await editor.input.fill(value);
    const response = await clickUpdate(page, editor.card.getByRole('button', { name: /^Save(?: why this matters| good[ -]enough)?$/i }));
    const input = decodeInputs(response.request())[names(response.url()).indexOf('projects.update')] as Record<string, unknown>;
    expect(input).toMatchObject({ id: projectId, [field]: value });
    const opposite: Field = field === 'whyItMatters' ? 'goodEnoughThreshold' : 'whyItMatters';
    expect(input, 'saving one context field must not submit the other draft').not.toHaveProperty(opposite);
    await visibleValue(page, field, value);
    const saved = await row();
    expect(saved[field]).toBe(value);
    expect(saved[opposite], 'independent save leaves the other persisted field untouched').toBe(before[opposite]);
  };
  await saveField('whyItMatters', values.why, 'Add');
  await saveField('goodEnoughThreshold', values.good, 'Add');
  await readValues(values.why, values.good, true);
  await photo(page, 'overview-add-save-hard-reload-desktop');
  report.checks.addBothIndependentSaveExactDurableAndVisibleHardReload = { ...values };

  report.phase = 'Edit both fields and hard reload; Cancel never persists a draft';
  values.why = `${tag} why version two edited`;
  values.good = `${tag} good enough version two edited`;
  await saveField('whyItMatters', values.why, 'Edit');
  await saveField('goodEnoughThreshold', values.good, 'Edit');
  await readValues(values.why, values.good, true);
  await photo(page, 'overview-edit-save-hard-reload-desktop');
  const cancelRequests: string[] = [];
  const observeCancel = (request: { method(): string; url(): string }) => {
    if (request.method() === 'POST' && hasProcedure(request.url(), 'projects.update')) cancelRequests.push(request.url());
  };
  page.on('request', observeCancel);
  for (const field of ['whyItMatters', 'goodEnoughThreshold'] as Field[]) {
    const editor = await openEditor(page, field, 'Edit');
    const draft = `${tag} CANCELLED ${field} must never persist`;
    await editor.input.fill(draft);
    await editor.card.getByRole('button', { name: /^Cancel(?: why this matters| good[ -]enough)?$/i }).click();
    await expect(page.getByText(draft, { exact: true })).toHaveCount(0);
    await readValues(values.why, values.good, true);
  }
  page.off('request', observeCancel);
  expect(cancelRequests, 'Cancel cannot emit a project mutation').toEqual([]);
  report.checks.editBothExactReloadAndCancelBothKeepPriorPersistence = { ...values };

  report.phase = 'browser-only isolated write failure retains draft, no false success, real retry';
  const editor = await openEditor(page, 'whyItMatters', 'Edit');
  const retryWhy = `${tag} why failure draft retained and retried`;
  await editor.input.fill(retryWhy);
  await expect(page.locator('[data-sonner-toast][data-type="success"]'), 'old successes expire before observing a failed write').toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__projectManagementFalseSuccess = [];
    const record = () => {
      for (const toast of document.querySelectorAll('[data-sonner-toast][data-type="success"]')) {
        (window as any).__projectManagementFalseSuccess.push(toast.textContent);
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    (window as any).__projectManagementFailureObserver = observer;
    record();
  });
  let intercepted = 0;
  const routePattern = '**/api/trpc/**';
  const failOnlyThisWrite = async (route: Route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== base || request.method() !== 'POST'
      || !names(request.url()).every(procedure => procedure === 'projects.update')) return route.continue();
    const inputs = decodeInputs(request) as Record<string, unknown>[];
    if (!inputs.length || !inputs.every(input => input.id === projectId && input.whyItMatters === retryWhy)) return route.continue();
    intercepted++;
    const error = { error: superjson.serialize({ message: 'Isolated project write failure. Please retry.', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path: 'projects.update' } }) };
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(new URL(request.url()).searchParams.get('batch') === '1' ? inputs.map(() => error) : error) });
  };
  await page.route(routePattern, failOnlyThisWrite);
  try {
    const pending = waitMutation(page, 'projects.update');
    await editor.card.getByRole('button', { name: /^Save(?: why this matters| good[ -]enough)?$/i }).click();
    const response = await pending;
    expect(response.status()).toBe(500);
    await response.finished();
    expect(intercepted, 'only this run\'s isolated fixture update intercepted').toBeGreaterThan(0);
    await expect(editor.input).toBeVisible();
    await expect(editor.input).toHaveValue(retryWhy);
    await expect(editor.card.getByRole('button', { name: /^Save(?: why this matters| good[ -]enough)?$/i })).toBeEnabled();
    await expect(page.getByText(/couldn.t save|try again|please retry|save failed|not saved/i).first()).toBeVisible();
    expect(await row()).toMatchObject({ whyItMatters: values.why, goodEnoughThreshold: values.good });
    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__projectManagementFalseSuccess)).toEqual([]);
    await photo(page, 'isolated-save-failure-retains-draft');
  } finally {
    await page.unroute(routePattern, failOnlyThisWrite);
    await page.evaluate(() => (window as any).__projectManagementFailureObserver?.disconnect()).catch(() => {});
  }
  await clickUpdate(page, editor.card.getByRole('button', { name: /^Save(?: why this matters| good[ -]enough)?$/i }));
  values.why = retryWhy;
  await readValues(values.why, values.good, true);
  await photo(page, 'retry-real-save-hard-reload');
  report.checks.isolatedFailureDraftVisibleNoFalseSuccessRetryDurable = { intercepted, retryWhy, otherFieldUnchanged: values.good };

  const defaultListsExclude = async () => {
    const [all, active] = await Promise.all([query(owner.context, 'projects.list'), query(owner.context, 'projects.listActive')]);
    expect(all.some((candidate: Project) => candidate.id === projectId), 'default projects.list excludes archived').toBe(false);
    expect(all.some((candidate: Project) => candidate.status === 'archived'), 'default list contract stays nonarchived').toBe(false);
    expect(active.some((candidate: Project) => candidate.id === projectId), 'active list excludes archived').toBe(false);
  };
  const list = async (archived: boolean, present: boolean) => {
    await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Projects', exact: true, level: 1 })).toBeVisible();
    const actual: Project[] = await query(owner.context, 'projects.list', { includeArchived: true });
    expect(actual.some(candidate => candidate.id === projectId), 'real includeArchived projection retains the whole project').toBe(true);
    const filter = page.getByRole('button', { name: archived ? /^Archived(?:\s*\d+)?$/ : /^All$/ });
    await filter.click();
    const card = page.getByRole('button').filter({ has: page.getByText(title, { exact: true }) });
    if (present) await expect(card).toBeVisible();
    else await expect(card).toHaveCount(0);
    if (!archived) {
      await page.getByRole('button', { name: /^Active(?:\s*\d+)?$/ }).click();
      await expect(card).toHaveCount(0);
      await filter.click();
    }
    return card;
  };
  const archiveUI = async () => {
    const pending = waitMutation(page, 'projects.archive');
    await page.getByRole('button', { name: /^(Archive|Archive project)$/i }).click();
    const response = await pending;
    await response.finished();
    const result = await rpcData(response, 'projects.archive');
    report.uiMutations.push({ procedure: 'projects.archive', status: response.status(), result });
    expect((await row()).status).toBe('archived');
  };
  const statusUI = async (status: Project['status']) => {
    const label = status.charAt(0).toUpperCase() + status.slice(1);
    await clickUpdate(page, page.getByRole('button', { name: label, exact: true }));
    expect((await row()).status).toBe(status);
    await detail(true);
    await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
  };
  report.phase = 'Archive UI, default/active exclusion and one-tap Undo restores exact active status';
  const beforeArchive = await row();
  expect(beforeArchive.status).toBe('active');
  await archiveUI();
  await defaultListsExclude();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  await clickUpdate(page, undo);
  expect((await row()).status, 'Undo restores the actual previous status').toBe(beforeArchive.status);
  expect((await query(owner.context, 'projects.listActive')).some((candidate: Project) => candidate.id === projectId)).toBe(true);
  await readValues(values.why, values.good, true);
  await assertChildren();
  await photo(page, 'archive-undo-exact-prior-status');
  report.checks.archiveDefaultAllAndActiveExcludedUndoExactPrior = { priorStatus: beforeArchive.status };

  report.phase = 'Archive again, retrieve through Archived UI, restore a nonactive prior status';
  await statusUI('paused');
  const restorationStatus = (await row()).status;
  await archiveUI();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await clickUpdate(page, page.getByRole('button', { name: 'Undo', exact: true }));
  expect((await row()).status, 'Undo must restore paused, not hard-code active').toBe(restorationStatus);
  await readValues(values.why, values.good, true);
  report.checks.archiveUndoAlsoRestoresNonactivePriorStatus = restorationStatus;
  await archiveUI();
  await defaultListsExclude();
  await list(false, false);
  await photo(page, 'archived-project-absent-default-all');
  const archivedCard = await list(true, true);
  await photo(page, 'archived-filter-retrieves-project');
  await archivedCard.click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await selectTab(page, 'Overview');
  expect((await row()).status).toBe('archived');
  await statusUI(restorationStatus);
  await readValues(values.why, values.good, true);
  await assertChildren();
  await photo(page, 'archived-project-reopened-as-paused');
  report.checks.secondArchiveRealArchivedFilterAndReopenExactChosenPriorStatus = restorationStatus;

  report.phase = 'named Delete confirmation Cancel leaves whole project and persisted children';
  const beforeDelete = await row();
  const dialog = () => page.getByRole('alertdialog').or(page.getByRole('dialog'));
  const openDelete = async () => {
    await page.getByRole('button', { name: /^(Delete|Delete project)$/i }).click();
    const confirmation = dialog();
    await expect(confirmation).toHaveCount(1);
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(title);
    await expect(confirmation).toContainText(/archived/i);
    await expect(confirmation).toContainText(/retain|keep|recover|restor|reopen|remain|preserv/i);
    expect(await confirmation.innerText(), 'confirmation must not claim irreversible erasure').not.toMatch(/permanently delet|cannot be undone|can.t be undone|irreversib/i);
    return confirmation;
  };
  let confirmation = await openDelete();
  await photo(page, 'delete-named-retention-confirmation');
  await confirmation.getByRole('button', { name: /^Cancel$/i }).click();
  await expect(dialog()).toHaveCount(0);
  expect(await row(), 'Delete cancel does not change persisted project').toEqual(beforeDelete);
  await assertChildren();
  await detail(true);
  expect((await query(owner.context, 'projects.list')).some((candidate: Project) => candidate.id === projectId)).toBe(true);
  report.checks.deleteNamedTruthfulRetentionDialogCancelUnchanged = true;

  report.phase = 'confirmed Delete soft archives, default removal, Archived retrieval, children retained';
  confirmation = await openDelete();
  const pendingDelete = waitMutation(page, 'projects.delete');
  await confirmation.getByRole('button', { name: /^(Delete project|Delete|Confirm delete|Move to Archived)$/i }).click();
  const deleteResponse = await pendingDelete;
  await deleteResponse.finished();
  const deleteResult = await rpcData(deleteResponse, 'projects.delete');
  report.uiMutations.push({ procedure: 'projects.delete', status: deleteResponse.status(), result: deleteResult });
  expect((await row()).status).toBe('archived');
  await defaultListsExclude();
  await list(false, false);
  const deletedCard = await list(true, true);
  await photo(page, 'soft-deleted-project-retrieved-archived');
  await deletedCard.click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await selectTab(page, 'Overview');
  await readValues(values.why, values.good, true);
  await assertChildren();
  await selectTab(page, 'Files');
  await expect(page.getByRole('link', { name: fileName, exact: true })).toBeVisible();
  await selectTab(page, 'Notes');
  await expect(page.getByText(noteTitle, { exact: true })).toBeVisible();
  await expect(page.getByText(noteContent, { exact: true })).toBeVisible();
  await selectTab(page, 'AI Chat');
  await expect(page.getByText(chatContent, { exact: true })).toBeVisible();
  await photo(page, 'soft-delete-retained-chat-retrieval');
  await selectTab(page, 'Timeline');
  await expect(page.getByText('Project Memory', { exact: true })).toBeVisible();
  for (const event of originalChildren.history) await expect(page.getByText(event.content, { exact: true })).toBeVisible();
  await photo(page, 'soft-delete-retained-history-retrieval');
  report.checks.softDeleteRetainsExactContextNoteChatFileAndOriginalHistory = { projectId, title, originalChildren };

  report.phase = 'forged foreign project IDs update/archive/delete reject with all other data untouched';
  const ownBeforeForgery = await row();
  const ownChildrenBeforeForgery = await children(owner.member.id, projectId);
  const rejections: Record<string, unknown>[] = [];
  for (const procedure of ['projects.update', 'projects.archive', 'projects.delete']) {
    const input = procedure === 'projects.update' ? { id: foreign.id, whyItMatters: `${tag} FORGED must reject`, status: 'archived' } : { id: foreign.id };
    const response = await owner.context.request.post(`${base}/api/trpc/${procedure}`, { data: superjson.serialize(input), maxRedirects: 0 });
    expect([403, 404], `${procedure} foreign ID must be explicitly rejected, never acknowledged`).toContain(response.status());
    const item = await envelope(response, procedure);
    expect(item?.result, 'foreign mutation cannot return success').toBeUndefined();
    expect(item?.error, 'foreign mutation returns actual tRPC error').toBeDefined();
    const error = item.error && 'json' in item.error ? superjson.deserialize(item.error) : item.error;
    rejections.push({ procedure, status: response.status(), error });
    expect(await row(other.context, foreign.id), `${procedure} left foreign project untouched`).toEqual(foreignBefore);
    expect(await children(other.member.id, foreign.id), `${procedure} wrote no foreign child/history rows`).toEqual(foreignChildrenBefore);
    expect(await row(), `${procedure} left own project untouched`).toEqual(ownBeforeForgery);
    expect(await children(owner.member.id, projectId)).toEqual(ownChildrenBeforeForgery);
  }
  expect((await query(owner.context, 'projects.list', { includeArchived: true })).some((candidate: Project) => candidate.id === foreign.id), 'another member never leaks into project list').toBe(false);
  report.checks.forgedForeignIdsRejectedAndBothMembersProjectChildrenUntouched = rejections;

  report.phase = '320px and 390px six full-label tabs, local scrolling, reachability and no page overflow';
  await detail();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await selectTab(page, 'Overview');
    const firstTab = tabButton(page, 'Overview');
    // Use the actual common tab strip, regardless of whether it is semantic
    // role=tablist or the historical div with six direct button children.
    const strip = firstTab.locator('xpath=parent::*');
    await expect(strip.locator(':scope > button')).toHaveCount(6);
    const geometry = await strip.evaluate(node => {
      const buttons = Array.from(node.querySelectorAll(':scope > button')) as HTMLElement[];
      return {
        overflowX: getComputedStyle(node).overflowX,
        scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
        labels: buttons.map(button => {
          const rect = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          const range = document.createRange();
          range.selectNodeContents(button);
          const textRects = Array.from(range.getClientRects()).filter(value => value.width > 0 && value.height > 0);
          return {
            label: button.textContent?.trim(), left: rect.left, right: rect.right,
            width: rect.width, clientWidth: button.clientWidth, scrollWidth: button.scrollWidth,
            shrink: style.flexShrink, whiteSpace: style.whiteSpace,
            textLeft: Math.min(...textRects.map(value => value.left)),
            textRight: Math.max(...textRects.map(value => value.right)),
          };
        }),
      };
    });
    expect(geometry.labels.map(item => item.label)).toEqual([...tabs]);
    expect(['auto', 'scroll'], 'tab strip owns horizontal scrolling').toContain(geometry.overflowX);
    expect(geometry.scrollWidth, 'narrow tab strip must overflow locally').toBeGreaterThan(geometry.clientWidth);
    for (const [index, item] of geometry.labels.entries()) {
      expect(item.shrink, `${width}px ${item.label} is nonshrinking`).toBe('0');
      expect(item.whiteSpace, `${width}px ${item.label} keeps a full single-line label`).toBe('nowrap');
      expect(item.scrollWidth, `${width}px ${item.label} cannot be clipped inside its own tab`).toBeLessThanOrEqual(item.clientWidth + 1);
      expect(item.textLeft, `${width}px ${item.label} text starts inside its tab`).toBeGreaterThanOrEqual(item.left - 1);
      expect(item.textRight, `${width}px ${item.label} text ends inside its tab`).toBeLessThanOrEqual(item.right + 1);
      if (index) expect(item.left, `${width}px adjacent tabs cannot overlap`).toBeGreaterThanOrEqual(geometry.labels[index - 1].right - 1);
    }
    const beforeX = await strip.evaluate(node => node.scrollLeft);
    await strip.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    const afterX = await strip.evaluate(node => node.scrollLeft);
    expect(afterX, 'local tab strip can actually scroll').toBeGreaterThan(0);
    await noOverflow(page);
    await photo(page, `six-tabs-local-scroll-end-${width}px`);
    const reached: string[] = [];
    for (const label of tabs) {
      await selectTab(page, label);
      if (label === 'Overview') await readValues(values.why, values.good);
      if (label === 'Files') await expect(page.getByRole('link', { name: fileName, exact: true })).toBeVisible();
      if (label === 'Notes') await expect(page.getByText(noteContent, { exact: true })).toBeVisible();
      if (label === 'AI Chat') {
        await expect(page.getByText('AI Project Assistant', { exact: true })).toBeVisible();
        await expect(page.getByText(chatContent, { exact: true })).toBeVisible();
      }
      if (label === 'Timeline') await expect(page.getByText('Project Memory', { exact: true })).toBeVisible();
      if (label === 'Clarity') await expect(page.getByText('Clarity Sessions', { exact: true })).toBeVisible();
      await noOverflow(page);
      reached.push(label);
      await photo(page, `${label.toLowerCase().replace(/ /g, '-')}-reachable-${width}px`);
    }
    report.mobile.push({ width, height: 844, geometry, localScroll: { beforeX, afterX }, reached, noWholePageOverflow: true });
  }
  await assertChildren();
  expect(await row(other.context, foreign.id)).toEqual(foreignBefore);
  expect(await children(other.member.id, foreign.id)).toEqual(foreignChildrenBefore);
  expect(forbiddenMutations, 'no paid AI, Build/Sync, auth/provider or other product mutations').toEqual([]);
  expect(pageErrors, 'compiled app emitted no uncaught page errors').toEqual([]);
  expect(await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.userId, owner.member.id)), 'verification must not invoke an external LLM').toHaveLength(0);
  expect(await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.userId, other.member.id))).toHaveLength(0);
  report.checks.noPaidAiBuildOrSyncCallsAndNoUncaughtPageErrors = true;
  report.checks.cacheDisabledHardReloadUsesFreshRealProjectQueries = true;
  verified = true;
} catch (error) {
  failed = true;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.failurePhase = report.phase;
  if (lastPage && !lastPage.isClosed()) {
    const path = `${out}/failure.png`;
    await lastPage.screenshot({ path, fullPage: true }).then(() => report.screenshots.push(path)).catch(() => {});
    await writeFile(`${out}/failure-text.txt`, `Phase: ${report.phase}\n${report.error}\n\nURL: ${lastPage.url()}\n\n${await lastPage.locator('body').innerText().catch(() => '')}\n`).catch(() => {});
  } else await writeFile(`${out}/failure-text.txt`, `Phase: ${report.phase}\n${report.error}\n`).catch(() => {});
  console.error(report.error);
} finally {
  await browser?.close().catch(error => { failed = true; report.browserCleanupError = String(error); });
  report.phase = 'explicit disposable identity child-first cleanup';
  const cleanup: { openId: string; userId?: number; passed: boolean; tables: string[]; error?: string }[] = [];
  try {
    const db = await getDb();
    if (!db && fixtures.length) throw new Error('Isolated cleanup database unavailable.');
    if (db) {
      const result = await db.execute(sql`SELECT TABLE_NAME AS tableName FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()`);
      const existing = new Set((result[0] as unknown as { tableName: string }[]).map(item => item.tableName));
      const owned = (Object.values(schema) as unknown[]).filter((value): value is AnyMySqlTable => is(value, MySqlTable))
        .filter(table => existing.has(getTableConfig(table).name) && 'userId' in getTableColumns(table));
      const ordered: AnyMySqlTable[] = [];
      const visited = new Set<AnyMySqlTable>();
      const childrenFirst = (parent: AnyMySqlTable) => {
        if (visited.has(parent)) return;
        visited.add(parent);
        for (const child of owned) {
          const declared = getTableConfig(child).foreignKeys.some(key => key.reference().foreignTable === parent);
          // Workspace and memory schema columns currently do not declare FKs;
          // their real projectId relationship still requires children first.
          const projectChild = getTableConfig(parent).name === 'projects' && 'projectId' in getTableColumns(child);
          if (child !== parent && (declared || projectChild)) childrenFirst(child);
        }
        ordered.push(parent);
      };
      owned.forEach(childrenFirst);
      for (const handle of fixtures) {
        const item: typeof cleanup[number] = { openId: handle.openId, userId: handle.id, passed: false, tables: [] };
        cleanup.push(item);
        try {
          const member = await getUserByOpenId(handle.openId);
          if (member) {
            if (handle.id !== undefined) expect(member.id, 'cleanup ID belongs to its registered disposable identity').toBe(handle.id);
            expect(member.openId).toBe(handle.openId);
            expect(handle.openId.startsWith('project-manage-'), 'cleanup only this verifier\'s registered identities').toBe(true);
            item.userId = member.id;
            for (const table of ordered) {
              const column = getTableColumns(table).userId!;
              await db.delete(table).where(eq(column, member.id));
              expect(await db.select().from(table).where(eq(column, member.id)).limit(1), `disposable rows remain in ${getTableConfig(table).name}`).toHaveLength(0);
              item.tables.push(getTableConfig(table).name);
            }
            await db.delete(users).where(and(eq(users.id, member.id), eq(users.openId, handle.openId)));
          }
          expect(await getUserByOpenId(handle.openId), 'disposable member still exists').toBeUndefined();
          item.passed = true;
        } catch (error) { failed = true; item.error = String(error); }
      }
    }
  } catch (error) { failed = true; report.cleanupError = String(error); }
  report.cleanup = cleanup;
  report.pageErrors = pageErrors;
  report.forbiddenMutations = forbiddenMutations;
  report.passed = verified && !failed && fixtures.length === 2 && cleanup.length === fixtures.length && cleanup.every(item => item.passed);
  report.phase = report.passed ? 'completed' : 'failed';
  if (!report.passed && !report.error) report.error = `Verification or cleanup failed: ${JSON.stringify(cleanup.filter(item => !item.passed))}`;
  if (cleanup.some(item => !item.passed)) await writeFile(`${out}/failure-text.txt`, `\nCleanup failure:\n${JSON.stringify(cleanup.filter(item => !item.passed), null, 2)}\n`, { flag: 'a' }).catch(() => {});
  await writeFile(`${out}/result.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
process.exit(report.passed ? 0 : 1);

function locationOrigin(url: string) { return new URL(url).origin; }
