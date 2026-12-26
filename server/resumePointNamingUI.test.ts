import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const root = resolve(import.meta.dirname, "..");
let browser: Browser;
let bundle: string;

// Every server-owned field differs between snapshots, not just the action/version.
const cached = {
  id: "naming-thread-id",
  slug: "naming-thread",
  version: 1,
  title: "Cached v1 thread",
  state: "Cached v1 state",
  nextAction: "Cached v1 action",
  hardDate: "2026-12-28",
  hardDateLabel: "Cached v1 deadline",
  category: "work",
  parked: false,
  order: 1,
};
const fresh = {
  ...cached,
  version: 2,
  title: "Fresh v2 thread",
  state: "Fresh v2 state",
  nextAction: "",
  hardDate: "2027-01-12",
  hardDateLabel: "Fresh v2 deadline",
  category: "health",
  order: 2,
};
const newer = {
  ...cached,
  version: 3,
  title: "Newer v3 thread",
  state: "Newer v3 state",
  nextAction: "Another member's v3 action",
  hardDate: "2027-02-23",
  hardDateLabel: "Newer v3 deadline",
  category: "creative",
  order: 3,
};
type Row = typeof cached;
type Draft = Pick<
  Row,
  "title" | "state" | "nextAction" | "hardDate" | "hardDateLabel" | "category"
>;
const fields = (row: Draft): Draft => ({
  title: row.title,
  state: row.state,
  nextAction: row.nextAction,
  hardDate: row.hardDate,
  hardDateLabel: row.hardDateLabel,
  category: row.category,
});

beforeAll(async () => {
  const built = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
        import { getQueryKey } from '@trpc/react-query';
        import { TRPCClientError } from '@trpc/client';
        import { observable } from '@trpc/server/observable';
        import ResumePointPage from './client/src/pages/ResumePointPage';
        import { Toaster } from './client/src/components/ui/sonner';
        import { trpc } from '@/lib/trpc';

        // This is a transport link, not a fake useQuery/useMutation implementation.
        // No router, database, HTTP server, or external service is imported or called.
        const lists = [], mutations = [], starts = [], creates = [], unexpected = [];
        const listKey = getQueryKey(trpc.threads.list, undefined, 'query');
        const historyKey = getQueryKey(trpc.threads.getDecisionHistory, undefined, 'query');
        const queryClient = new QueryClient({ defaultOptions: {
          queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false },
          mutations: { retry: false },
        } });
        const client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
          const request = { path: op.path, input: op.input, settled: false,
            resolve: data => { request.settled = true; observer.next({ result: { data } }); observer.complete(); },
            reject: (message, code) => { request.settled = true; const error = new TRPCClientError(message); if (code) error.data = { code }; observer.error(error); },
          };
          if (op.type === 'query' && op.path === 'threads.list') lists.push(request);
          else if (op.type === 'mutation' && op.path === 'threads.update') mutations.push(request);
          else if (op.type === 'mutation' && op.path === 'threads.startFromDecision') starts.push(request);
          else if (op.type === 'mutation' && op.path === 'threads.create') creates.push(request);
          else { unexpected.push({ type: op.type, path: op.path }); request.reject('Unexpected test transport operation: ' + op.path); }
          return () => {};
        })] });
        const reactRoot = createRoot(document.getElementById('root'));
        window.resumeNaming = {
          mount: rows => {
            // v1 is stale relative to the server, but query-fresh locally. A page
            // using default refetchOnMount:true must not bypass the fresh v2 list.
            queryClient.setQueryData(listKey, rows, { updatedAt: Date.now() });
            queryClient.setQueryData(historyKey, []);
            reactRoot.render(<QueryClientProvider client={queryClient}>
              <trpc.Provider client={client} queryClient={queryClient}>
                <ResumePointPage /><Toaster />
              </trpc.Provider>
            </QueryClientProvider>);
          },
          resolveList: (index, rows) => lists[index].resolve(rows),
          rejectList: (index, message) => lists[index].reject(message),
          rejectUpdate: (index, message) => mutations[index].reject(message),
          resolveUpdate: (index, data) => mutations[index].resolve(data),
          resolveStart: index => starts[index].resolve({ startedSlug: starts[index].input.startedSlug }),
          rejectStart: (index, message, code) => starts[index].reject(message, code),
          refetch: () => { void queryClient.invalidateQueries({ queryKey: listKey, exact: true }); },
          snapshot: () => {
            const state = queryClient.getQueryState(listKey);
            return {
              lists: lists.map(({ path, settled }) => ({ path, settled })),
              mutations: mutations.map(({ path, input, settled }) => ({ path, input, settled })),
              starts: starts.map(({ path, input, settled }) => ({ path, input, settled })),
              creates: creates.map(({ path, input, settled }) => ({ path, input, settled })),
              historyInvalidated: queryClient.getQueryState(historyKey)?.isInvalidated,
              unexpected, data: state?.data, status: state?.status, fetchStatus: state?.fetchStatus,
            };
          },
        };
      `,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    alias: { "@": resolve(root, "client/src") },
    define: { "process.env.NODE_ENV": '"test"' },
    plugins: [
      {
        name: "test-only-trpc-module",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/trpc$/ }, () => ({
            path: "trpc",
            namespace: "resume-naming-test",
          }));
          build.onLoad(
            { filter: /.*/, namespace: "resume-naming-test" },
            () => ({
              // Keep the actual tRPC React hooks/provider; strip only the app router
              // type boundary so this bundle never includes the server application.
              contents:
                "import { createTRPCReact } from '@trpc/react-query'; export const trpc = createTRPCReact();",
              loader: "js",
              resolveDir: root,
            })
          );
        },
      },
    ],
  });
  bundle = built.outputFiles[0].text;
  browser = await chromium.launch({
    executablePath: existsSync("/usr/bin/chromium")
      ? "/usr/bin/chromium"
      : undefined,
    args: ["--no-sandbox"],
  });
}, 30_000);

afterAll(async () => {
  await browser?.close();
});

const action = (page: Page) =>
  page.getByPlaceholder("Exactly one next action", { exact: true });
const save = (page: Page) =>
  page.getByRole("button", { name: "Save changes", exact: true });
const snapshot = (page: Page) =>
  page.evaluate(() => (window as any).resumeNaming.snapshot());

// Query notifications use timers and the naming effect runs after React commits.
// Flush both before negative assertions; don't equate an unresolved request with
// a missing editor without giving the actual effect a chance to run.
async function flushUI(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>(resolve => {
        setTimeout(
          () =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          0
        );
      })
  );
}

async function mount(options: { naming?: boolean; cached?: Row; rows?: Row[]; allThreads?: boolean; reducedMotion?: "reduce" | "no-preference" } = {}) {
  // browser.newPage creates an independent context for every case. This is our
  // own Chromium process, never the shared browser or an application backend.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: options.reducedMotion });
  page.setDefaultTimeout(5_000);
  const network: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (
      route.request().isNavigationRequest() &&
      new URL(route.request().url()).origin === "https://resume-naming.test"
    ) {
      return route.fulfill({
        contentType: "text/html",
        body: '<html><body><div id="root"></div></body></html>',
      });
    }
    network.push(route.request().url());
    return route.abort();
  });
  await page.goto(
    `https://resume-naming.test/resume-point${options.allThreads ? "" : `?thread=${cached.slug}${options.naming === false ? "" : "&nameAction=1"}`}`
  );
  await page.addStyleTag({
    content: readFileSync(
      resolve(root, "client/src/index.css"),
      "utf8"
    ).replace(/^@import .*;$/gm, ""),
  });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    rows => (window as any).resumeNaming.mount(rows),
    options.rows ?? [options.cached ?? cached]
  );
  await page
    .getByRole("heading", { name: "Resume Point", exact: true })
    .waitFor();
  try {
    await page.waitForFunction(
      () => (window as any).resumeNaming.snapshot().lists.length === 1
    );
    await flushUI(page);
  } catch (error) {
    await page.close();
    throw error;
  }
  return { page, network, errors };
}

async function resolveList(page: Page, index: number, row: Row | Row[]) {
  const rows = Array.isArray(row) ? row : [row];
  await page.evaluate(
    ({ index, rows }) => (window as any).resumeNaming.resolveList(index, rows),
    { index, rows }
  );
  await page.waitForFunction(rows => {
    const state = (window as any).resumeNaming.snapshot();
    return state.fetchStatus === "idle" && JSON.stringify(state.data) === JSON.stringify(rows);
  }, rows);
  await flushUI(page);
}

async function refreshTo(page: Page, row: Row) {
  const index = (await snapshot(page)).lists.length;
  await page.evaluate(() => (window as any).resumeNaming.refetch());
  await page.waitForFunction(
    count => (window as any).resumeNaming.snapshot().lists.length === count,
    index + 1
  );
  await flushUI(page);
  await resolveList(page, index, row);
}

async function assertDraft(page: Page, draft: Draft) {
  expect(
    await page.getByPlaceholder("Thread title", { exact: true }).inputValue()
  ).toBe(draft.title);
  expect(
    await page
      .getByPlaceholder("Where this stands — one or two sentences", {
        exact: true,
      })
      .inputValue()
  ).toBe(draft.state);
  expect(await action(page).inputValue()).toBe(draft.nextAction);
  expect(await page.getByLabel("Hard date", { exact: true }).inputValue()).toBe(
    draft.hardDate
  );
  expect(
    await page
      .getByPlaceholder("Optional label for the date", { exact: true })
      .inputValue()
  ).toBe(draft.hardDateLabel);
  expect(await page.getByRole("combobox").inputValue()).toBe(draft.category);
  expect(await save(page).count()).toBe(1);
}

async function fillDraft(page: Page, draft: Draft) {
  await page
    .getByPlaceholder("Thread title", { exact: true })
    .fill(draft.title);
  await page
    .getByPlaceholder("Where this stands — one or two sentences", {
      exact: true,
    })
    .fill(draft.state);
  await page.getByLabel("Hard date", { exact: true }).fill(draft.hardDate);
  await page
    .getByPlaceholder("Optional label for the date", { exact: true })
    .fill(draft.hardDateLabel);
  await page.getByRole("combobox").selectOption(draft.category);
  await action(page).fill(draft.nextAction);
}

async function submitAndReject(
  page: Page,
  expectedVersion: number,
  draft: Draft,
  message: string
) {
  const index = (await snapshot(page)).mutations.length;
  await save(page).click();
  await page.waitForFunction(
    count => (window as any).resumeNaming.snapshot().mutations.length === count,
    index + 1
  );
  expect((await snapshot(page)).mutations[index].input).toEqual({
    slug: cached.slug,
    expectedVersion,
    changes: fields(draft),
  });
  const pending = page.getByRole("button", { name: "Saving…", exact: true });
  await pending.waitFor();
  expect(await pending.isDisabled()).toBe(true);
  await assertDraftWhilePending(page, draft);
  await page.evaluate(
    ({ index, message }) =>
      (window as any).resumeNaming.rejectUpdate(index, message),
    { index, message }
  );
  const visibleMessage = message || "Couldn’t update that Resume Point.";
  await page
    .locator('[data-sonner-toast][data-type="error"]')
    .filter({ hasText: visibleMessage })
    .waitFor();
  await save(page).waitFor();
  expect(await save(page).isEnabled()).toBe(true);
  await assertDraft(page, draft);
}

async function assertDraftWhilePending(page: Page, draft: Draft) {
  expect(await action(page).inputValue()).toBe(draft.nextAction);
  expect(
    await page.getByPlaceholder("Thread title", { exact: true }).inputValue()
  ).toBe(draft.title);
}

async function assertIsolated(harness: Awaited<ReturnType<typeof mount>>) {
  expect(harness.network).toEqual([]);
  expect(harness.errors).toEqual([]);
  expect((await snapshot(harness.page)).unexpected).toEqual([]);
}

describe("Resume Point naming with a real Chromium page and cached TanStack queries", () => {
  it.each(["named", "blank"] as const)(
    "waits for the fresh list before auto-opening over a %s cached v1 action",
    async cachedAction => {
      const harness = await mount({
        cached: {
          ...cached,
          nextAction: cachedAction === "blank" ? "" : cached.nextAction,
        },
      });
      const { page } = harness;
      try {
        expect(new URL(page.url()).searchParams.get("nameAction")).toBe("1");
        expect((await snapshot(page)).fetchStatus).toBe("fetching");
        expect(
          await page
            .getByRole("heading", { name: cached.title, exact: true })
            .isVisible()
        ).toBe(true);
        expect(
          await page
            .getByRole("button", { name: "Edit", exact: true })
            .isVisible()
        ).toBe(true);
        expect(await action(page).count()).toBe(0);
        expect(await save(page).count()).toBe(0);
        expect((await snapshot(page)).mutations).toEqual([]);
        await resolveList(page, 0, fresh);
        await action(page).waitFor();
        await assertDraft(page, fresh);
        expect(
          await action(page).evaluate(
            element => element === document.activeElement
          )
        ).toBe(true);
        expect((await snapshot(page)).mutations).toEqual([]);
        await assertIsolated(harness);
      } finally {
        await page.close();
      }
    }
  );

  it("preserves the fresh v2 naming draft across v3 refreshes and sends pinned v2 on conflict and retry", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      await resolveList(page, 0, fresh);
      await action(page).waitFor();
      await assertDraft(page, fresh);
      const draft = {
        ...fields(fresh),
        nextAction: "Open the fresh note and name the first section",
      };
      await action(page).fill(draft.nextAction);
      await refreshTo(page, newer);
      expect((await snapshot(page)).data[0]).toEqual(newer);
      await assertDraft(page, draft);
      expect(
        await action(page).evaluate(
          element => element === document.activeElement
        )
      ).toBe(true);
      await submitAndReject(
        page,
        2,
        draft,
        "This thread changed elsewhere. Review it before trying again."
      );
      expect(new URL(page.url()).searchParams.get("nameAction")).toBe("1");
      // An error and an intervening query render must not rebase or erase a draft.
      await submitAndReject(page, 2, draft, "");
      expect((await snapshot(page)).data[0].version).toBe(3);
      expect((await snapshot(page)).lists).toHaveLength(2);
      await assertIsolated(harness);
    } finally {
      await page.close();
    }
  });

  it("never auto-opens the cached row after the initial mount refetch fails", async () => {
    const harness = await mount({ cached: { ...cached, nextAction: "" } });
    const { page } = harness;
    try {
      expect(await action(page).count()).toBe(0);
      await page.evaluate(() =>
        (window as any).resumeNaming.rejectList(
          0,
          "The latest threads could not be loaded."
        )
      );
      await page.waitForFunction(() => {
        const state = (window as any).resumeNaming.snapshot();
        return state.status === "error" && state.fetchStatus === "idle";
      });
      await flushUI(page);
      expect((await snapshot(page)).data[0].version).toBe(1);
      expect(
        await page
          .getByRole("heading", { name: cached.title, exact: true })
          .isVisible()
      ).toBe(true);
      expect(
        await page
          .getByRole("button", { name: "Edit", exact: true })
          .isVisible()
      ).toBe(true);
      expect(await action(page).count()).toBe(0);
      expect(await save(page).count()).toBe(0);
      expect((await snapshot(page)).mutations).toEqual([]);
      expect(new URL(page.url()).searchParams.get("nameAction")).toBe("1");
      await assertIsolated(harness);
    } finally {
      await page.close();
    }
  });

  it.each([
    { name: "cached v1 while the mount refetch is pending", row: cached },
    { name: "fresh v2 after the mount refetch resolves", row: fresh },
  ])(
    "pins ordinary manual editing to $name and keeps all member fields after an error",
    async ({ row }) => {
      const harness = await mount({ naming: false });
      const { page } = harness;
      try {
        if (row.version === 2) await resolveList(page, 0, fresh);
        expect(await action(page).count()).toBe(0);
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        await action(page).waitFor();
        await assertDraft(page, row);
        const draft = {
          title: "Member's unsaved title",
          state: "Member's unsaved state",
          nextAction: "Member's unsaved next action",
          hardDate: "2027-03-04",
          hardDateLabel: "Member's unsaved deadline",
          category: "people",
        };
        await fillDraft(page, draft);
        if (row.version === 1) await resolveList(page, 0, fresh);
        await refreshTo(page, newer);
        expect((await snapshot(page)).data[0]).toEqual(newer);
        await assertDraft(page, draft);
        await submitAndReject(
          page,
          row.version,
          draft,
          "Could not save. Your connection was interrupted; try again."
        );
        expect(new URL(page.url()).searchParams.has("nameAction")).toBe(false);
        await submitAndReject(
          page,
          row.version,
          draft,
          "This thread changed elsewhere. Review it before trying again."
        );
        await assertIsolated(harness);
      } finally {
        await page.close();
      }
    }
  );
});

// Validate the wire contract locally; importing the server router would pull in
// the app/database and defeat this deliberately transport-only UI harness.
const strictStartInput = z.object({
  decisionId: z.string().uuid(),
  offeredSlugs: z.array(z.string()).min(2),
  randomSlug: z.string(),
  startedSlug: z.string(),
  path: z.enum(["random_pick", "reached_for"]),
  startedSnapshot: z.object({
    id: z.string().uuid(),
    title: z.string(),
    category: z.string(),
    nextAction: z.string(),
  }).strict(),
}).strict();
const decisionRows: Row[] = [
  { ...cached, id: "10000000-0000-4000-8000-000000000001", slug: "first-thread", title: "First open thread", category: "work", nextAction: "", hardDate: "", hardDateLabel: "" },
  { ...cached, id: "10000000-0000-4000-8000-000000000002", slug: "second-thread", title: "Second open thread", category: "work", nextAction: "   ", hardDate: "", hardDateLabel: "", order: 2 },
  { ...cached, id: "10000000-0000-4000-8000-000000000003", slug: "third-thread", title: "Third open thread", category: "home", nextAction: "Open the document", hardDate: "", hardDateLabel: "", order: 3 },
  { ...cached, id: "10000000-0000-4000-8000-000000000004", slug: "parked-thread", title: "Parked thread", nextAction: "Must not be offered", parked: true, order: 4 },
];
const decide = (page: Page) => page.getByRole("button", { name: "Can't pick? Decide for me.", exact: true });
const chooser = (page: Page) => page.getByRole("region", { name: "Resume Point", exact: true });

async function pickThread(page: Page, random = 0) {
  await page.evaluate(value => { Math.random = () => value; }, random);
  await decide(page).click();
  await page.locator("[data-resume-pick]").waitFor();
}

async function refreshRows(page: Page, rows: Row[]) {
  const index = (await snapshot(page)).lists.length;
  await page.evaluate(() => (window as any).resumeNaming.refetch());
  await page.waitForFunction(count => (window as any).resumeNaming.snapshot().lists.length === count, index + 1);
  await flushUI(page);
  expect(await decide(page).count()).toBe(0);
  await resolveList(page, index, rows);
}

async function assertStartPending(page: Page, row: Row, path: "random_pick" | "reached_for", offered: Row[], randomSlug: string) {
  await page.waitForFunction(() => (window as any).resumeNaming.snapshot().starts.length === 1);
  const state = await snapshot(page);
  expect(state.starts[0].path).toBe("threads.startFromDecision");
  expect(state.starts[0].settled).toBe(false);
  expect(strictStartInput.parse(state.starts[0].input)).toEqual(state.starts[0].input);
  expect(state.starts[0].input).toEqual({
    decisionId: await page.locator("[data-resume-decision]").getAttribute("data-decision-id"),
    offeredSlugs: offered.map(thread => thread.slug),
    randomSlug,
    startedSlug: row.slug,
    path,
    startedSnapshot: { id: row.id, title: row.title, category: row.category, nextAction: row.nextAction },
  });
  expect(state.starts[0].input).not.toHaveProperty("nameFirstAction");
  expect(new URL(page.url()).pathname).toBe("/resume-point");
  expect(new URL(page.url()).search).toBe("");
  expect(state.historyInvalidated).toBe(false);
  await chooser(page).getByText("Opening your thread…", { exact: true }).waitFor();
  const buttons = chooser(page).getByRole("button");
  for (const button of await buttons.all()) expect(await button.isDisabled()).toBe(true);
  expect(state.mutations).toEqual([]);
  expect(state.creates).toEqual([]);
  return state.starts[0].input;
}

async function resolveStart(page: Page, index = 0) {
  await page.evaluate(index => (window as any).resumeNaming.resolveStart(index), index);
  await page.waitForFunction(() => new URL(location.href).searchParams.has("thread"));
  await flushUI(page);
  expect((await snapshot(page)).historyInvalidated).toBe(true);
  expect(await decide(page).count()).toBe(0);
}

describe("All-thread Resume Point chooser with the real page and tRPC transport", () => {
  it.each([0, 1])("hides for %i fresh open threads even when the cache offered two", async count => {
    const harness = await mount({ allThreads: true, rows: decisionRows.slice(0, 2) });
    const { page } = harness;
    try {
      expect((await snapshot(page)).fetchStatus).toBe("fetching");
      expect(await decide(page).count()).toBe(0);
      await resolveList(page, 0, decisionRows.slice(0, count));
      expect(await decide(page).count()).toBe(0);
      expect(await chooser(page).count()).toBe(0);
      expect((await snapshot(page)).starts).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("offers two blank same-category threads only after the successful after-mount list read", async () => {
    const harness = await mount({ allThreads: true, rows: decisionRows.slice(0, 2) });
    const { page } = harness;
    try {
      expect(await decide(page).count()).toBe(0);
      await resolveList(page, 0, decisionRows.slice(0, 2));
      await decide(page).waitFor();
      expect(await chooser(page).locator("[data-resume-thread]").count()).toBe(1);
      expect(await chooser(page).locator("[data-resume-thread]").getAttribute("data-resume-thread")).toBe(decisionRows[0].slug);
      expect(await chooser(page).innerText()).toContain("No next action named yet.");
      await pickThread(page, 0.99);
      expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe(decisionRows[1].slug);
      expect(await page.getByRole("button", { name: "Name the first action", exact: true }).isVisible()).toBe(true);
      expect((await snapshot(page)).starts).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("never exposes cached choices when the mount list read fails", async () => {
    const harness = await mount({ allThreads: true, rows: decisionRows.slice(0, 2) });
    const { page } = harness;
    try {
      await page.evaluate(() => (window as any).resumeNaming.rejectList(0, "Cannot read current threads."));
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().status === "error");
      await flushUI(page);
      expect(await decide(page).count()).toBe(0);
      expect(await chooser(page).count()).toBe(0);
      expect((await snapshot(page)).starts).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("keeps compact named choices but independently offers all mixed open threads and excludes parked rows", async () => {
    const rows = [decisionRows[0], { ...decisionRows[1], nextAction: "Read the note" }, { ...decisionRows[2], category: "work" }, decisionRows[3]];
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await decide(page).waitFor();
      expect(await chooser(page).locator("[data-resume-thread]").count()).toBe(1);
      expect(await chooser(page).locator("[data-resume-thread]").getAttribute("data-resume-thread")).toBe(rows[1].slug);
      for (let index = 0; index < 3; index++) {
        await pickThread(page, (index + 0.5) / 3);
        expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe(rows[index].slug);
        expect(await page.locator("[data-resume-pick]").innerText()).toContain(rows[index].title);
        expect(await decide(page).isVisible()).toBe(true);
      }
      await page.getByRole("button", { name: "Actually, I'd rather choose another open thread", exact: true }).click();
      expect(await page.locator("[data-resume-alternative]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-resume-alternative")))).toEqual(rows.slice(0, 2).map(row => row.slug));
      expect(await chooser(page).innerText()).not.toContain(rows[3].title);
      expect(await decide(page).isVisible()).toBe(true);
      expect((await snapshot(page)).starts).toEqual([]);
      await refreshRows(page, [rows[0], { ...rows[1], parked: true }, { ...rows[2], parked: true }, rows[3]]);
      expect(await decide(page).count()).toBe(0);
      await refreshRows(page, rows);
      await decide(page).waitFor();
      expect(await page.locator("[data-resume-decision]").count()).toBe(0);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each(["reduce", "no-preference"] as const)("reveals immediately with %s motion, keyboard activation, and independent same-thread re-picks", async reducedMotion => {
    const rows = decisionRows.slice(0, 2);
    const harness = await mount({ allThreads: true, rows, reducedMotion });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await decide(page).waitFor();
      await page.evaluate(() => { Math.random = () => 0.25; });
      await decide(page).focus();
      await page.keyboard.press("Enter");
      expect(await page.locator("[data-resume-pick]").isVisible()).toBe(true);
      const firstId = await page.locator("[data-resume-decision]").getAttribute("data-decision-id");
      await decide(page).focus();
      await page.keyboard.press("Space");
      expect(await page.locator("[data-resume-pick]").isVisible()).toBe(true);
      expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe(rows[0].slug);
      expect(await page.locator("[data-resume-decision]").getAttribute("data-decision-id")).not.toBe(firstId);
      expect(await chooser(page).locator("[role=alert]").count()).toBe(0);
      expect(await chooser(page).innerText()).not.toMatch(/spinning|rolling|choosing/i);
      expect((await snapshot(page)).starts).toEqual([]);
      expect(new URL(page.url()).search).toBe("");
      const naming = page.getByRole("button", { name: "Name the first action", exact: true });
      const bounds = await naming.boundingBox();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([
    { name: "name a truly blank first action", index: 0, naming: true },
    { name: "name a whitespace-only first action", index: 1, naming: true },
    { name: "directly open an unnamed thread", index: 1, naming: false },
    { name: "directly open a named thread", index: 2, naming: false },
  ])("uses strict factual starts and waits for mutation resolution to $name", async ({ index, naming }) => {
    const rows = decisionRows.slice(0, 3);
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await pickThread(page, (index + 0.5) / rows.length);
      await page.getByRole("button", { name: naming ? "Name the first action" : "Yes, start this", exact: true }).click();
      await assertStartPending(page, rows[index], "random_pick", rows, rows[index].slug);
      expect(await action(page).count()).toBe(0);
      await resolveStart(page);
      expect(new URL(page.url()).searchParams.get("thread")).toBe(rows[index].slug);
      expect(new URL(page.url()).searchParams.get("nameAction")).toBe(naming ? "1" : null);
      if (naming) {
        await action(page).waitFor();
        await assertDraft(page, rows[index]);
        expect(await action(page).evaluate(element => element === document.activeElement)).toBe(true);
      } else {
        expect(await action(page).count()).toBe(0);
        expect(await page.getByRole("heading", { name: rows[index].title, exact: true }).isVisible()).toBe(true);
      }
      expect(await page.getByRole("region", { name: "Selected Resume Point", exact: true }).count()).toBe(1);
      expect(await chooser(page).count()).toBe(0);
      expect((await snapshot(page)).mutations).toEqual([]);
      expect((await snapshot(page)).creates).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([0, 2])("records reached-for override index %i then opens only that thread without naming", async index => {
    const rows = decisionRows.slice(0, 3);
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await pickThread(page, 0.5);
      await page.getByRole("button", { name: "Actually, I'd rather choose another open thread", exact: true }).click();
      expect(await chooser(page).innerText()).toContain("Which one did you reach for?");
      expect(await decide(page).isVisible()).toBe(true);
      await page.locator(`[data-resume-alternative="${rows[index].slug}"]`).click();
      await assertStartPending(page, rows[index], "reached_for", rows, rows[1].slug);
      await resolveStart(page);
      expect(new URL(page.url()).searchParams.get("thread")).toBe(rows[index].slug);
      expect(new URL(page.url()).searchParams.has("nameAction")).toBe(false);
      expect(await page.getByRole("heading", { name: rows[index].title, exact: true }).isVisible()).toBe(true);
      expect(await page.getByRole("heading", { name: rows[1].title, exact: true }).count()).toBe(0);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("preserves a failed pick for an idempotent retry and does not navigate on failure", async () => {
    const rows = decisionRows.slice(0, 2);
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await pickThread(page);
      await page.getByRole("button", { name: "Yes, start this", exact: true }).click();
      const input = await assertStartPending(page, rows[0], "random_pick", rows, rows[0].slug);
      await page.evaluate(() => (window as any).resumeNaming.rejectStart(0, "Could not record. Try again."));
      await chooser(page).getByRole("alert").waitFor();
      expect(await chooser(page).getByRole("alert").innerText()).toBe("Could not record. Try again.");
      expect(await decide(page).isEnabled()).toBe(true);
      expect(new URL(page.url()).search).toBe("");
      expect(await page.locator("[data-resume-decision]").getAttribute("data-decision-id")).toBe(input.decisionId);
      await page.getByRole("button", { name: "Yes, start this", exact: true }).click();
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().starts.length === 2);
      expect((await snapshot(page)).starts[1].input).toEqual(input);
      expect(new URL(page.url()).search).toBe("");
      await resolveStart(page, 1);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("refreshes conflicting starts and discards stale suggestions before offering current rows", async () => {
    const rows = decisionRows.slice(0, 2);
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await pickThread(page);
      const oldId = await page.locator("[data-resume-decision]").getAttribute("data-decision-id");
      await page.getByRole("button", { name: "Yes, start this", exact: true }).click();
      await assertStartPending(page, rows[0], "random_pick", rows, rows[0].slug);
      await page.evaluate(() => (window as any).resumeNaming.rejectStart(0, "This thread changed. Choose again.", "CONFLICT"));
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().lists.length === 2);
      await flushUI(page);
      expect(await decide(page).count()).toBe(0);
      expect(new URL(page.url()).search).toBe("");
      const current = [{ ...rows[0], version: 2, title: "Current thread title", nextAction: "Current named action" }, rows[1]];
      await resolveList(page, 1, current);
      await pickThread(page);
      expect(await page.locator("[data-resume-pick]").innerText()).toContain(current[0].title);
      expect(await page.locator("[data-resume-pick]").innerText()).toContain(current[0].nextAction);
      expect(await page.locator("[data-resume-decision]").getAttribute("data-decision-id")).not.toBe(oldId);
      expect((await snapshot(page)).starts).toHaveLength(1);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([false, true])("keeps focused single-thread views free of the chooser (naming=%s)", async naming => {
    const rows = [{ ...fresh }, decisionRows[0], decisionRows[1]];
    const harness = await mount({ naming, rows });
    const { page } = harness;
    try {
      expect(await decide(page).count()).toBe(0);
      await resolveList(page, 0, rows);
      if (naming) await action(page).waitFor();
      else await page.getByRole("button", { name: "Edit", exact: true }).click();
      await action(page).waitFor();
      expect(await decide(page).count()).toBe(0);
      expect(await chooser(page).count()).toBe(0);
      expect(await page.getByRole("region", { name: "Selected Resume Point", exact: true }).count()).toBe(1);
      expect((await snapshot(page)).starts).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("keeps add/edit forms distraction-free and retains existing park/order mutation versions", async () => {
    const rows = decisionRows.slice(0, 2);
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await decide(page).waitFor();
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await page.getByRole("button", { name: "Save Resume Point", exact: true }).waitFor();
      expect(await chooser(page).count()).toBe(0);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await decide(page).waitFor();
      const first = page.getByRole("region", { name: "Open Resume Points", exact: true }).locator("article").first();
      await first.getByRole("button", { name: "Edit", exact: true }).click();
      await action(page).waitFor();
      expect(await chooser(page).count()).toBe(0);
      await assertDraft(page, rows[0]);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await decide(page).waitFor();
      await first.getByRole("button", { name: "Move later", exact: true }).click();
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().mutations.length === 1);
      expect((await snapshot(page)).mutations[0].input).toEqual({ slug: rows[0].slug, expectedVersion: rows[0].version, changes: { order: rows[0].order + 1 } });
      await page.evaluate(() => (window as any).resumeNaming.rejectUpdate(0, "Order could not save."));
      await page.locator('[data-sonner-toast][data-type="error"]').filter({ hasText: "Order could not save." }).waitFor();
      await first.getByRole("button", { name: "Park", exact: true }).click();
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().mutations.length === 2);
      expect((await snapshot(page)).mutations[1].input).toEqual({ slug: rows[0].slug, expectedVersion: rows[0].version, changes: { parked: true } });
      await page.evaluate(() => (window as any).resumeNaming.resolveUpdate(1, { ...((window as any).resumeNaming.snapshot().data[0]), parked: true, version: 2 }));
      await page.waitForFunction(() => (window as any).resumeNaming.snapshot().lists.length === 2);
      await resolveList(page, 1, [{ ...rows[0], parked: true, version: 2 }, rows[1]]);
      expect(await decide(page).count()).toBe(0);
      expect(await page.getByRole("button", { name: "Unpark", exact: true }).isVisible()).toBe(true);
      expect((await snapshot(page)).starts).toEqual([]);
      expect((await snapshot(page)).creates).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("uses the existing tab-only Capture handoff with compact named choices", async () => {
    const rows = [{ ...decisionRows[0], nextAction: "Open the note" }, { ...decisionRows[1], nextAction: "Call the office" }, decisionRows[2], decisionRows[3]];
    const harness = await mount({ allThreads: true, rows });
    const { page } = harness;
    try {
      await resolveList(page, 0, rows);
      await chooser(page).getByRole("button", { name: "Take these to Capture", exact: true }).click();
      await page.waitForFunction(() => location.pathname === "/capture");
      const transferred = await page.evaluate(() => JSON.parse(sessionStorage.getItem("continuary-resume-capture")!));
      expect(transferred).toEqual([rows[0], rows[2]].map(({ id, slug, category, title, nextAction }) => ({ id, slug, category, title, nextAction })));
      expect((await snapshot(page)).starts).toEqual([]);
      expect((await snapshot(page)).mutations).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });
});
