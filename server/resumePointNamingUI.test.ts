import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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
        const lists = [], mutations = [], unexpected = [];
        const listKey = getQueryKey(trpc.threads.list, undefined, 'query');
        const queryClient = new QueryClient({ defaultOptions: {
          queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false },
          mutations: { retry: false },
        } });
        const client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
          const request = { path: op.path, input: op.input, settled: false,
            resolve: data => { request.settled = true; observer.next({ result: { data } }); observer.complete(); },
            reject: message => { request.settled = true; observer.error(new TRPCClientError(message)); },
          };
          if (op.type === 'query' && op.path === 'threads.list') lists.push(request);
          else if (op.type === 'mutation' && op.path === 'threads.update') mutations.push(request);
          else { unexpected.push({ type: op.type, path: op.path }); request.reject('Unexpected test transport operation: ' + op.path); }
          return () => {};
        })] });
        const reactRoot = createRoot(document.getElementById('root'));
        window.resumeNaming = {
          mount: rows => {
            // v1 is stale relative to the server, but query-fresh locally. A page
            // using default refetchOnMount:true must not bypass the fresh v2 list.
            queryClient.setQueryData(listKey, rows, { updatedAt: Date.now() });
            reactRoot.render(<QueryClientProvider client={queryClient}>
              <trpc.Provider client={client} queryClient={queryClient}>
                <ResumePointPage /><Toaster />
              </trpc.Provider>
            </QueryClientProvider>);
          },
          resolveList: (index, rows) => lists[index].resolve(rows),
          rejectList: (index, message) => lists[index].reject(message),
          rejectUpdate: (index, message) => mutations[index].reject(message),
          refetch: () => { void queryClient.invalidateQueries({ queryKey: listKey, exact: true }); },
          snapshot: () => {
            const state = queryClient.getQueryState(listKey);
            return {
              lists: lists.map(({ path, settled }) => ({ path, settled })),
              mutations: mutations.map(({ path, input, settled }) => ({ path, input, settled })),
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

async function mount(options: { naming?: boolean; cached?: Row } = {}) {
  // browser.newPage creates an independent context for every case. This is our
  // own Chromium process, never the shared browser or an application backend.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
    `https://resume-naming.test/resume-point?thread=${cached.slug}${options.naming === false ? "" : "&nameAction=1"}`
  );
  await page.addStyleTag({
    content: readFileSync(
      resolve(root, "client/src/index.css"),
      "utf8"
    ).replace(/^@import .*;$/gm, ""),
  });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    row => (window as any).resumeNaming.mount([row]),
    options.cached ?? cached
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

async function resolveList(page: Page, index: number, row: Row) {
  await page.evaluate(
    ({ index, row }) => (window as any).resumeNaming.resolveList(index, [row]),
    { index, row }
  );
  await page.waitForFunction(version => {
    const state = (window as any).resumeNaming.snapshot();
    return state.fetchStatus === "idle" && state.data?.[0]?.version === version;
  }, row.version);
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
