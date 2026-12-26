import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { build as buildVite, type Rollup } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
let browser: Browser;
let bundle: string;
let styles: string;
const existing = {
  id: 918273,
  name: "María 林 Existing",
  email: "isolated-member@example.test",
  role: "user",
  hasRedeemedInvite: true,
  isPro: true,
  isFoundingMember: true,
  foundingMemberCohort: "isolated-cohort",
  referralCode: "isolated-referral",
};
type Member = typeof existing;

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
        import { ProfileNameEditor } from './client/src/components/ProfileNameEditor';
        import { useAuth } from './client/src/_core/hooks/useAuth';
        import { trpc } from '@/lib/trpc';

        // Use the actual React Query client, tRPC hooks, and shared useAuth.
        // Only the transport is controlled; no backend/database is touched.
        const reads = [], mutations = [], unexpected = [], cacheEvents = [];
        const meKey = getQueryKey(trpc.auth.me, undefined, 'query');
        const queryClient = new QueryClient({ defaultOptions: {
          queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false },
          mutations: { retry: false },
        } });
        queryClient.getQueryCache().subscribe(event => {
          if (JSON.stringify(event.query.queryKey) === JSON.stringify(meKey)) {
            cacheEvents.push({ name: event.query.state.data?.name, invalidated: event.query.state.isInvalidated, fetchStatus: event.query.state.fetchStatus });
          }
        });
        const client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
          const request = { path: op.path, input: op.input, settled: false, canceled: false,
            resolve: data => { request.settled = true; observer.next({ result: { data } }); observer.complete(); },
            reject: message => { request.settled = true; observer.error(new TRPCClientError(message)); },
          };
          if (op.type === 'query' && op.path === 'auth.me') reads.push(request);
          else if (op.type === 'mutation' && op.path === 'settings.updateName') mutations.push(request);
          else { unexpected.push({ type: op.type, path: op.path }); request.reject('Unexpected operation: ' + op.path); }
          return () => { if (!request.settled) request.canceled = true; };
        })] });
        function OtherAuthConsumer() {
          const { user } = useAuth();
          return <p data-testid="other-consumer" className="min-w-0 break-words">{user?.name ?? 'No member loaded'}</p>;
        }
        const reactRoot = createRoot(document.getElementById('root'));
        window.memberName = {
          mount: member => {
            if (member !== undefined) queryClient.setQueryData(meKey, member);
            reactRoot.render(<QueryClientProvider client={queryClient}>
              <trpc.Provider client={client} queryClient={queryClient}>
                <main className="mx-auto max-w-4xl px-5 py-7">
                  <section className="min-w-0 rounded-xl border border-border bg-card p-5">
                    <OtherAuthConsumer /><ProfileNameEditor />
                  </section>
                </main>
              </trpc.Provider>
            </QueryClientProvider>);
          },
          resolveRead: (index, member) => reads[index].resolve(member),
          rejectRead: (index, message) => reads[index].reject(message),
          resolveSave: (index, name) => mutations[index].resolve({ name }),
          rejectSave: (index, message) => mutations[index].reject(message),
          refetch: () => { void queryClient.invalidateQueries({ queryKey: meKey, exact: true }); },
          snapshot: () => {
            const state = queryClient.getQueryState(meKey);
            return {
              reads: reads.map(({ path, settled, canceled }) => ({ path, settled, canceled })),
              mutations: mutations.map(({ path, input, settled }) => ({ path, input, settled })),
              unexpected, cacheEvents, data: state?.data,
              invalidated: state?.isInvalidated, status: state?.status, fetchStatus: state?.fetchStatus,
              localStorage: { ...localStorage },
            };
          },
        };
      `,
      loader: "tsx",
      resolveDir: root,
    },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    alias: { "@": resolve(root, "client/src"), "@shared": resolve(root, "shared") },
    define: {
      "process.env.NODE_ENV": '"test"',
      "import.meta.env.VITE_OAUTH_PORTAL_URL": '"https://oauth-isolated.test"',
      "import.meta.env.VITE_APP_ID": '"isolated-member-name-ui"',
    },
    plugins: [{
      name: "member-name-test-trpc-type-boundary",
      setup(build) {
        build.onResolve({ filter: /^@\/lib\/trpc$/ }, () => ({ path: "trpc", namespace: "member-name-test" }));
        build.onLoad({ filter: /.*/, namespace: "member-name-test" }, () => ({
          // Keep actual createTRPCReact; erase only the server router type boundary.
          contents: "import { createTRPCReact } from '@trpc/react-query'; export const trpc = createTRPCReact();",
          loader: "js",
          resolveDir: root,
        }));
      },
    }],
  });
  bundle = built.outputFiles[0].text;
  // Compile the actual app CSS and Tailwind utilities. Injecting raw Tailwind
  // directives would not prove real 44px controls or responsive layout.
  const cssBuild = await buildVite({
    configFile: false,
    root,
    logLevel: "error",
    plugins: [tailwindcss()],
    build: {
      write: false,
      cssMinify: false,
      rollupOptions: { input: resolve(root, "client/src/index.css") },
    },
  }) as Rollup.RollupOutput;
  styles = cssBuild.output
    .filter((item): item is Rollup.OutputAsset => item.type === "asset" && item.fileName.endsWith(".css"))
    .map(item => String(item.source))
    .join("\n");
  expect(styles).toContain("min-height: 44px");
  browser = await chromium.launch({
    executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined,
    args: ["--no-sandbox"],
  });
}, 30_000);

afterAll(async () => { await browser?.close(); });

const field = (page: Page) => page.getByRole("textbox", { name: "Name Wren calls you", exact: true });
const save = (page: Page) => page.getByRole("button", { name: "Save name", exact: true });
const saved = (page: Page) => page.getByRole("status").filter({ hasText: "Name saved." });
const other = (page: Page) => page.getByTestId("other-consumer");
const snapshot = (page: Page) => page.evaluate(() => (window as any).memberName.snapshot());

async function flushUI(page: Page) {
  await page.evaluate(() => new Promise<void>(done => {
    setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done())), 0);
  }));
}

async function mount(options: { member?: Member | null; deferred?: boolean; width?: number } = {}) {
  const page = await browser.newPage({ viewport: { width: options.width ?? 390, height: 844 } });
  page.setDefaultTimeout(5_000);
  const network: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (route.request().isNavigationRequest() && new URL(route.request().url()).origin === "https://member-name.test") {
      return route.fulfill({ contentType: "text/html", body: '<html><body><div id="root"></div></body></html>' });
    }
    network.push(route.request().url());
    return route.abort();
  });
  await page.goto("https://member-name.test/settings");
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(member => (window as any).memberName.mount(member), options.deferred ? undefined : options.member === undefined ? existing : options.member);
  await field(page).waitFor();
  if (options.deferred) await page.waitForFunction(() => (window as any).memberName.snapshot().reads.length === 1);
  await flushUI(page);
  return { page, network, errors };
}

async function assertIsolated(harness: Awaited<ReturnType<typeof mount>>) {
  expect(harness.errors).toEqual([]);
  expect(harness.network).toEqual([]);
  const state = await snapshot(harness.page);
  expect(state.unexpected).toEqual([]);
  expect(state.localStorage).toEqual({});
}

async function resolveRead(page: Page, index: number, member: Member) {
  await page.evaluate(({ index, member }) => (window as any).memberName.resolveRead(index, member), { index, member });
  await page.waitForFunction(name => {
    const state = (window as any).memberName.snapshot();
    return state.data?.name === name && state.fetchStatus === "idle";
  }, member.name);
  await flushUI(page);
}

async function refetch(page: Page) {
  const index = (await snapshot(page)).reads.length;
  await page.evaluate(() => (window as any).memberName.refetch());
  await page.waitForFunction(count => (window as any).memberName.snapshot().reads.length === count, index + 1);
  await flushUI(page);
  return index;
}

async function submit(page: Page, expectedName: string, index = 0) {
  await save(page).click();
  await page.waitForFunction(count => (window as any).memberName.snapshot().mutations.length === count, index + 1);
  expect((await snapshot(page)).mutations[index]).toEqual({
    path: "settings.updateName", input: { name: expectedName }, settled: false,
  });
  const pending = page.getByRole("button", { name: "Saving…", exact: true });
  await pending.waitFor();
  expect(await pending.isDisabled()).toBe(true);
  expect(await field(page).isDisabled()).toBe(true);
  expect(await saved(page).count()).toBe(0);
}

async function acknowledge(page: Page, name: string, index = 0) {
  await page.evaluate(({ index, name }) => (window as any).memberName.resolveSave(index, name), { index, name });
  await saved(page).waitFor();
  await page.waitForFunction(name => (window as any).memberName.snapshot().data?.name === name, name);
  await flushUI(page);
}

describe("Settings member name with real React Query/tRPC hooks in Chromium", () => {
  it("initializes the complete existing canonical name, disables unchanged/blank values, and never autosaves", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      expect(await field(page).inputValue()).toBe(existing.name);
      expect(await other(page).innerText()).toBe(existing.name);
      expect(await save(page).isDisabled()).toBe(true);
      expect(await page.getByText("Wren uses this name throughout the app.", { exact: false }).isVisible()).toBe(true);
      await field(page).fill(`  ${existing.name}  `);
      expect(await save(page).isDisabled()).toBe(true);
      await field(page).fill("   ");
      expect(await save(page).isDisabled()).toBe(true);
      await field(page).press("Enter");
      await flushUI(page);
      expect((await snapshot(page)).mutations).toEqual([]);
      expect(await saved(page).count()).toBe(0);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("waits for deferred auth loading before enabling the field and initializes from its result", async () => {
    const harness = await mount({ deferred: true });
    const { page } = harness;
    try {
      expect(await field(page).inputValue()).toBe("");
      expect(await field(page).isDisabled()).toBe(true);
      expect(await save(page).isDisabled()).toBe(true);
      expect(await page.getByRole("status").innerText()).toBe("Loading your name…");
      expect((await snapshot(page)).mutations).toEqual([]);
      await resolveRead(page, 0, existing);
      expect(await field(page).inputValue()).toBe(existing.name);
      expect(await field(page).isEnabled()).toBe(true);
      expect(await save(page).isDisabled()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("allows retrying an initial auth load failure without inventing or saving a name", async () => {
    const harness = await mount({ deferred: true });
    const { page } = harness;
    try {
      await page.evaluate(() => (window as any).memberName.rejectRead(0, "Unavailable"));
      await page.getByRole("alert").waitFor();
      expect(await field(page).isDisabled()).toBe(true);
      expect(await save(page).isDisabled()).toBe(true);
      await page.getByRole("button", { name: "Retry loading name", exact: true }).click();
      await page.waitForFunction(() => (window as any).memberName.snapshot().reads.length === 2);
      await resolveRead(page, 1, existing);
      expect(await field(page).inputValue()).toBe(existing.name);
      expect((await snapshot(page)).mutations).toEqual([]);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("trims Unicode and spaces, blocks pending duplicate submits, then refreshes every auth consumer before fresh read resolves", async () => {
    const harness = await mount();
    const { page } = harness;
    const name = "Zoë 林 Wren Δ 42";
    try {
      await field(page).fill(`  ${name}  `);
      await submit(page, name);
      expect((await snapshot(page)).data).toEqual(existing);
      expect(await other(page).innerText()).toBe(existing.name);
      await page.evaluate(() => {
        const form = document.querySelector('form');
        for (let i = 0; i < 4; i++) form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await flushUI(page);
      expect((await snapshot(page)).mutations).toHaveLength(1);
      expect(await saved(page).count()).toBe(0);
      await acknowledge(page, name);
      await page.waitForFunction(() => (window as any).memberName.snapshot().reads.length === 1);
      const state = await snapshot(page);
      expect(state.data).toEqual({ ...existing, name });
      expect(state.invalidated).toBe(true);
      expect(state.fetchStatus).toBe("fetching");
      expect(state.reads[0].settled).toBe(false);
      expect(await other(page).innerText()).toBe(name);
      expect(await field(page).inputValue()).toBe(name);
      expect(await save(page).isDisabled()).toBe(true);
      const cacheUpdate = state.cacheEvents.findIndex((event: any) => event.name === name && !event.invalidated);
      const invalidation = state.cacheEvents.findIndex((event: any) => event.name === name && event.invalidated);
      expect(cacheUpdate).toBeGreaterThanOrEqual(0);
      expect(invalidation).toBeGreaterThan(cacheUpdate);
      await resolveRead(page, 0, { ...existing, name });
      expect((await snapshot(page)).invalidated).toBe(false);
      expect(await saved(page).isVisible()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("uses the acknowledged response name instead of assuming the draft was accepted unchanged", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      await field(page).fill("Requested Unicode Name");
      await submit(page, "Requested Unicode Name");
      await acknowledge(page, "Acknowledged Unicode 名");
      expect(await field(page).inputValue()).toBe("Acknowledged Unicode 名");
      expect(await other(page).innerText()).toBe("Acknowledged Unicode 名");
      expect(await save(page).isDisabled()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("preserves a dirty draft through background auth updates and retryable save failure without success or optimistic cache writes", async () => {
    const harness = await mount();
    const { page } = harness;
    const draft = "  Unsaved 林 Full Name  ";
    const external = { ...existing, name: "Updated elsewhere full name" };
    try {
      await field(page).fill(draft);
      const readIndex = await refetch(page);
      expect(await field(page).inputValue()).toBe(draft);
      expect(await field(page).isEnabled()).toBe(true);
      await resolveRead(page, readIndex, external);
      expect(await other(page).innerText()).toBe(external.name);
      expect(await field(page).inputValue()).toBe(draft);
      await submit(page, draft.trim());
      await page.evaluate(() => (window as any).memberName.rejectSave(0, "Database write failed"));
      await page.getByRole("alert").waitFor();
      expect(await page.getByRole("alert").innerText()).toContain("Try Save name again.");
      expect(await field(page).inputValue()).toBe(draft);
      expect(await field(page).isEnabled()).toBe(true);
      expect(await save(page).isEnabled()).toBe(true);
      expect(await saved(page).count()).toBe(0);
      expect((await snapshot(page)).data).toEqual(external);
      const nextRead = await refetch(page);
      await resolveRead(page, nextRead, { ...external, name: "Another background name" });
      expect(await field(page).inputValue()).toBe(draft);
      expect(await page.getByRole("alert").isVisible()).toBe(true);
      await submit(page, draft.trim(), 1);
      expect(await page.getByRole("alert").count()).toBe(0);
      await acknowledge(page, draft.trim(), 1);
      expect(await other(page).innerText()).toBe(draft.trim());
      expect(await field(page).inputValue()).toBe(draft.trim());
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("updates an untouched editor on auth refetch and preserves a new post-save draft through the acknowledgement refetch", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      const firstRead = await refetch(page);
      const external = { ...existing, name: "Latest complete name" };
      await resolveRead(page, firstRead, external);
      expect(await field(page).inputValue()).toBe(external.name);
      expect(await save(page).isDisabled()).toBe(true);
      await field(page).fill("First save name");
      await submit(page, "First save name");
      await acknowledge(page, "First save name");
      await field(page).fill("Second unsaved draft 林");
      expect(await saved(page).count()).toBe(0);
      await resolveRead(page, 1, { ...existing, name: "First save name" });
      expect(await field(page).inputValue()).toBe("Second unsaved draft 林");
      expect(await other(page).innerText()).toBe("First save name");
      expect(await save(page).isEnabled()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("cancels a stale in-flight auth read before publishing acknowledged cache data", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      const staleRead = await refetch(page);
      await field(page).fill("Durable latest name 林");
      await submit(page, "Durable latest name 林");
      await acknowledge(page, "Durable latest name 林");
      await page.waitForFunction(() => (window as any).memberName.snapshot().reads.length === 2);
      // Query cancellation detaches its result from the cache. tRPC need not
      // abort the transport unless abortOnUnmount is enabled on that query.
      expect((await snapshot(page)).reads[staleRead].settled).toBe(false);
      await page.evaluate(member => (window as any).memberName.resolveRead(0, member), existing);
      await flushUI(page);
      expect(await other(page).innerText()).toBe("Durable latest name 林");
      await resolveRead(page, 1, { ...existing, name: "Durable latest name 林" });
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("retains a successful acknowledged save if its follow-up auth read fails", async () => {
    const harness = await mount();
    const { page } = harness;
    try {
      await field(page).fill("Saved before refresh failure");
      await submit(page, "Saved before refresh failure");
      await acknowledge(page, "Saved before refresh failure");
      await page.waitForFunction(() => (window as any).memberName.snapshot().reads.length === 1);
      await page.evaluate(() => (window as any).memberName.rejectRead(0, "Refresh failed"));
      await page.waitForFunction(() => (window as any).memberName.snapshot().fetchStatus === "idle");
      await flushUI(page);
      expect(await saved(page).isVisible()).toBe(true);
      expect(await page.getByRole("alert").count()).toBe(0);
      expect(await other(page).innerText()).toBe("Saved before refresh failure");
      expect(await field(page).inputValue()).toBe("Saved before refresh failure");
      expect(await save(page).isDisabled()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([320, 390, 1280])("enforces max100 with Unicode, keyboard save, and 44px controls without overflow at %ipx", async width => {
    const harness = await mount({ width });
    const { page } = harness;
    const maxName = "林".repeat(100);
    try {
      expect(await field(page).getAttribute("maxlength")).toBe("100");
      await field(page).fill(maxName);
      await field(page).press("End");
      await field(page).pressSequentially("X");
      expect(await field(page).inputValue()).toBe(maxName);
      expect(await save(page).isEnabled()).toBe(true);
      for (const control of [field(page), save(page)]) {
        const bounds = await control.boundingBox();
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
        expect(bounds!.width).toBeGreaterThanOrEqual(44);
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      }
      await field(page).focus();
      await page.keyboard.press("Tab");
      expect(await save(page).evaluate(element => element === document.activeElement)).toBe(true);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => (window as any).memberName.snapshot().mutations.length === 1);
      expect((await snapshot(page)).mutations[0].input).toEqual({ name: maxName });
      await acknowledge(page, maxName);
      expect(await other(page).innerText()).toBe(maxName);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await field(page).inputValue()).toBe(maxName);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([320, 390])("keeps an unbroken 100-character Latin name inside the phone account card at %ipx", async width => {
    const longName = "W".repeat(100);
    const harness = await mount({ width, member: { ...existing, name: longName } });
    const { page } = harness;
    try {
      expect(await field(page).inputValue()).toBe(longName);
      expect(await other(page).innerText()).toBe(longName);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });
});
