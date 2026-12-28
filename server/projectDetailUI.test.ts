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
const project = {
  id: 24680, userId: 97531, title: "East wall mural — isolated UI", status: "paused",
  priorityLevel: "medium", whyItMatters: "", goodEnoughThreshold: "", nextStep: "Open the sketchbook",
  contextBreadcrumb: "Stopped at the palette", createdAt: "2026-12-28T00:00:00Z", lastTouchedAt: null,
};

beforeAll(async () => {
  const built = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import { getQueryKey } from '@trpc/react-query';
      import { TRPCClientError } from '@trpc/client';
      import { observable } from '@trpc/server/observable';
      import { Route, Switch } from 'wouter';
      import ProjectDetailPage from './client/src/pages/ProjectDetailPage';
      import ProjectsPage from './client/src/pages/ProjectsPage';
      import { Toaster } from './client/src/components/ui/sonner';
      import { trpc } from '@/lib/trpc';

      // Real application pages, tRPC hooks, React Query, routing, and Sonner.
      // Only the transport is controlled; no server app or database is imported.
      const reads = [], mutations = [], unexpected = [], invalidations = [];
      let durable, deferDetail = false;
      const queryClient = new QueryClient({ defaultOptions: {
        queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false },
        mutations: { retry: false },
      } });
      queryClient.getQueryCache().subscribe(event => {
        if (event.query.state.isInvalidated) invalidations.push(event.query.queryKey);
      });
      const detailKey = getQueryKey(trpc.projects.getById, { id: 24680 }, 'query');
      const client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
        const request = { path: op.path, input: op.input, settled: false,
          resolve: data => { request.settled = true; observer.next({ result: { data } }); observer.complete(); },
          reject: (message, code) => { request.settled = true; const error = new TRPCClientError(message); if (code) error.data = { code }; observer.error(error); },
        };
        if (op.type === 'mutation' && ['projects.update', 'projects.archive', 'projects.delete'].includes(op.path)) mutations.push(request);
        else if (op.type === 'query') {
          reads.push(request);
          if (op.path === 'projects.getById') { if (!deferDetail) request.resolve(durable); }
          else if (op.path === 'projects.list') request.resolve([durable]);
          else if (op.path === 'auth.me') request.resolve({ id: 97531, name: 'Isolated member', hasRedeemedInvite: true });
          else if (op.path === 'settings.getProfile') request.resolve(null);
          else if (['vault.listByState', 'intelligence.getDecisionsForProject', 'clarity.getByProject', 'insights.getHealthScores', 'projects.getCheckInNudges', 'workspace.listFiles', 'workspace.listNotes', 'workspace.listMessages'].includes(op.path)) request.resolve([]);
          else if (op.path === 'intelligence.getProjectTimeline') request.resolve({ events: [], insights: null });
          else { unexpected.push({ type: op.type, path: op.path }); request.reject('Unexpected operation: ' + op.path); }
        } else { unexpected.push({ type: op.type, path: op.path }); request.reject('Unexpected operation: ' + op.path); }
        return () => {};
      })] });
      const reactRoot = createRoot(document.getElementById('root'));
      window.projectUI = {
        mount: ({ row, deferred }) => {
          durable = row; deferDetail = !!deferred;
          if (!deferred) queryClient.setQueryData(detailKey, row);
          queryClient.setQueryData(getQueryKey(trpc.projects.list, { includeArchived: true }, 'query'), [row]);
          for (const procedure of [trpc.projects.list, trpc.projects.listActive, trpc.projects.listPaused, trpc.projects.listCold]) {
            queryClient.setQueryData(getQueryKey(procedure, undefined, 'query'), [row]);
          }
          reactRoot.render(<QueryClientProvider client={queryClient}><trpc.Provider client={client} queryClient={queryClient}>
            <Switch><Route path='/projects/:id'><ProjectDetailPage /></Route><Route path='/projects'><ProjectsPage /></Route></Switch><Toaster />
          </trpc.Provider></QueryClientProvider>);
        },
        holdReads: value => { deferDetail = value; },
        refresh: () => { void queryClient.invalidateQueries({ queryKey: detailKey, exact: true }); },
        resolveRead: (index, row) => { durable = row; reads[index].resolve(row); },
        rejectRead: (index, message, code) => reads[index].reject(message, code),
        resolveMutation: (index, success = true) => {
          const request = mutations[index];
          if (success) durable = { ...durable, ...(request.path === 'projects.update' ? request.input : { status: 'archived' }) };
          request.resolve({ success });
        },
        rejectMutation: (index, message) => mutations[index].reject(message),
        snapshot: () => ({
          reads: reads.map(({ path, input, settled }) => ({ path, input, settled })),
          mutations: mutations.map(({ path, input, settled }) => ({ path, input, settled })),
          unexpected, invalidations, durable, data: queryClient.getQueryData(detailKey), storage: { ...sessionStorage },
        }),
      };
    `, resolveDir: root, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic",
    alias: { "@": resolve(root, "client/src"), "@shared": resolve(root, "shared") },
    define: { "process.env.NODE_ENV": '"test"', "import.meta.env.VITE_OAUTH_PORTAL_URL": '"https://oauth-isolated.test"', "import.meta.env.VITE_APP_ID": '"isolated-project-ui"' },
    plugins: [{ name: "project-ui-trpc-type-boundary", setup(build) {
      build.onResolve({ filter: /^@\/lib\/trpc$/ }, () => ({ path: "trpc", namespace: "project-ui-test" }));
      build.onLoad({ filter: /.*/, namespace: "project-ui-test" }, () => ({
        contents: "import { createTRPCReact } from '@trpc/react-query'; export const trpc = createTRPCReact();",
        loader: "js", resolveDir: root,
      }));
    } }],
  });
  bundle = built.outputFiles[0].text;
  // Compile only the real app stylesheet, not a full production application build.
  const cssBuild = await buildVite({ configFile: false, root, logLevel: "error", plugins: [tailwindcss()],
    build: { write: false, cssMinify: false, rollupOptions: { input: resolve(root, "client/src/index.css") } },
  }) as Rollup.RollupOutput;
  styles = cssBuild.output.filter((item): item is Rollup.OutputAsset => item.type === "asset" && item.fileName.endsWith(".css")).map(item => String(item.source)).join("\n");
  browser = await chromium.launch({ executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined, args: ["--no-sandbox"] });
}, 30_000);
afterAll(async () => { await browser?.close(); });

const snapshot = (page: Page) => page.evaluate(() => (window as any).projectUI.snapshot());
const why = (page: Page) => page.getByRole("region", { name: "Why this matters", exact: true });
const enough = (page: Page) => page.getByRole("region", { name: 'Definition of "good enough"', exact: true });
async function mount(options: { width?: number; row?: typeof project; deferred?: boolean } = {}) {
  const page = await browser.newPage({ viewport: { width: options.width ?? 390, height: 844 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5_000);
  const network: string[] = [], errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (route.request().isNavigationRequest() && new URL(route.request().url()).origin === "https://project-ui.test") return route.fulfill({ contentType: "text/html", body: '<html><body><div id="root"></div></body></html>' });
    network.push(route.request().url()); return route.abort();
  });
  await page.goto("https://project-ui.test/projects/24680");
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(options => (window as any).projectUI.mount(options), { row: options.row ?? project, deferred: options.deferred });
  if (!options.deferred) await page.getByRole("heading", { name: (options.row ?? project).title, exact: true }).waitFor();
  return { page, network, errors };
}
async function mutation(page: Page, index: number, path: string, input: object) {
  await page.waitForFunction(count => (window as any).projectUI.snapshot().mutations.length === count, index + 1);
  expect((await snapshot(page)).mutations[index]).toEqual({ path, input, settled: false });
}
async function settle(page: Page, index: number, success = true) {
  await page.evaluate(({ index, success }) => (window as any).projectUI.resolveMutation(index, success), { index, success });
}
async function assertIsolated(harness: Awaited<ReturnType<typeof mount>>) {
  expect(harness.errors).toEqual([]); expect(harness.network).toEqual([]); expect((await snapshot(harness.page)).unexpected).toEqual([]);
}
async function assertProjectInvalidations(page: Page) {
  const paths = (await snapshot(page)).invalidations.map((key: any) => key[0].join("."));
  for (const path of ["projects.getById", "projects.list", "projects.listActive", "projects.listPaused", "projects.listCold"]) expect(paths).toContain(path);
}

describe("Project detail with real React pages and tRPC transport", () => {
  it("shows both empty context sections, saves independently, preserves unrelated Next action and failed/refreshed drafts", async () => {
    const harness = await mount(); const { page } = harness;
    try {
      await why(page).getByRole("button", { name: "Add why this matters", exact: true }).click();
      await why(page).getByRole("textbox").fill("WHY-UI-24680 preserve the mural story");
      await enough(page).getByRole("button", { name: "Add good-enough", exact: true }).click();
      await enough(page).getByRole("textbox").fill("ENOUGH-UI-24680 one finished panel");
      await page.getByRole("button", { name: "Edit next physical action", exact: true }).click();
      await page.getByRole("textbox", { name: "Next physical action", exact: true }).fill("Unsaved next action");
      await page.evaluate(() => (window as any).projectUI.holdReads(true));
      const readCount = (await snapshot(page)).reads.length;
      await page.evaluate(() => (window as any).projectUI.refresh());
      await page.waitForFunction(count => (window as any).projectUI.snapshot().reads.length > count, readCount);
      const readIndex = (await snapshot(page)).reads.findIndex((read: any, index: number) => index >= readCount && read.path === "projects.getById");
      await page.evaluate(({ readIndex, row }) => (window as any).projectUI.resolveRead(readIndex, row), { readIndex, row: { ...project, whyItMatters: "Changed elsewhere", goodEnoughThreshold: "Changed elsewhere too" } });
      expect(await why(page).getByRole("textbox").inputValue()).toBe("WHY-UI-24680 preserve the mural story");
      await why(page).getByRole("button", { name: "Save", exact: true }).click();
      await mutation(page, 0, "projects.update", { id: project.id, whyItMatters: "WHY-UI-24680 preserve the mural story" });
      expect(await why(page).getByRole("textbox").isDisabled()).toBe(true);
      expect(await why(page).getByRole("button", { name: "Cancel", exact: true }).isDisabled()).toBe(true);
      expect(await enough(page).getByRole("textbox").isEnabled()).toBe(true);
      await page.evaluate(() => (window as any).projectUI.rejectMutation(0, "Database write failed"));
      await why(page).getByRole("alert").waitFor();
      expect(await why(page).getByRole("textbox").inputValue()).toBe("WHY-UI-24680 preserve the mural story");
      expect(new URL(page.url()).pathname).toBe("/projects/24680");
      await page.evaluate(() => (window as any).projectUI.holdReads(false));
      await enough(page).getByRole("button", { name: "Save", exact: true }).click();
      await mutation(page, 1, "projects.update", { id: project.id, goodEnoughThreshold: "ENOUGH-UI-24680 one finished panel" });
      await settle(page, 1);
      await enough(page).getByRole("button", { name: "Edit good-enough", exact: true }).waitFor();
      expect(await enough(page).innerText()).toContain("ENOUGH-UI-24680 one finished panel");
      expect(await why(page).getByRole("textbox").inputValue()).toBe("WHY-UI-24680 preserve the mural story");
      expect(await page.getByRole("textbox", { name: "Next physical action", exact: true }).inputValue()).toBe("Unsaved next action");
      await page.getByRole("tab", { name: "Files", exact: true }).click();
      await page.getByRole("tab", { name: "Overview", exact: true }).click();
      expect(await why(page).getByRole("textbox").inputValue()).toBe("WHY-UI-24680 preserve the mural story");
      await why(page).getByRole("button", { name: "Save", exact: true }).click();
      await mutation(page, 2, "projects.update", { id: project.id, whyItMatters: "WHY-UI-24680 preserve the mural story" });
      await settle(page, 2);
      await why(page).getByRole("button", { name: "Edit why this matters", exact: true }).waitFor();
      expect((await snapshot(page)).storage).toEqual({});
      await assertProjectInvalidations(page); await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("retains the two context drafts across a hard reload and clears only the explicitly cancelled draft", async () => {
    const harness = await mount(); const { page } = harness;
    try {
      await why(page).getByRole("button", { name: "Add why this matters", exact: true }).click();
      await why(page).getByRole("textbox").fill("Reload-safe why draft");
      await enough(page).getByRole("button", { name: "Add good-enough", exact: true }).click();
      await enough(page).getByRole("textbox").fill("Reload-safe good-enough draft");
      await page.reload(); await page.addStyleTag({ content: styles }); await page.addScriptTag({ content: bundle });
      await page.evaluate(row => (window as any).projectUI.mount({ row }), project);
      await why(page).getByRole("textbox").waitFor();
      expect(await why(page).getByRole("textbox").inputValue()).toBe("Reload-safe why draft");
      expect(await enough(page).getByRole("textbox").inputValue()).toBe("Reload-safe good-enough draft");
      await why(page).getByRole("button", { name: "Cancel", exact: true }).click();
      await why(page).getByRole("button", { name: "Add why this matters", exact: true }).waitFor();
      expect(await enough(page).getByRole("textbox").inputValue()).toBe("Reload-safe good-enough draft");
      expect(Object.keys((await snapshot(page)).storage)).toHaveLength(1); await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("keeps a context draft on an unconfirmed save and does not close Next action editing on a status update", async () => {
    const harness = await mount(); const { page } = harness;
    try {
      await why(page).getByRole("button", { name: "Add why this matters", exact: true }).click();
      await why(page).getByRole("textbox").fill("Unconfirmed draft stays available");
      await why(page).getByRole("button", { name: "Save", exact: true }).click();
      await mutation(page, 0, "projects.update", { id: project.id, whyItMatters: "Unconfirmed draft stays available" });
      await settle(page, 0, false);
      await why(page).getByRole("alert").waitFor();
      expect(await why(page).getByRole("textbox").inputValue()).toBe("Unconfirmed draft stays available");
      expect((await snapshot(page)).data.whyItMatters).toBe("");
      await page.getByRole("button", { name: "Edit next physical action", exact: true }).click();
      await page.getByRole("textbox", { name: "Next physical action", exact: true }).fill("Keep this unrelated action draft");
      await page.getByRole("button", { name: "Active", exact: true }).click();
      await mutation(page, 1, "projects.update", { id: project.id, status: "active" });
      await settle(page, 1);
      await page.waitForFunction(() => (window as any).projectUI.snapshot().data.status === "active");
      expect(await page.getByRole("textbox", { name: "Next physical action", exact: true }).inputValue()).toBe("Keep this unrelated action draft");
      expect(await why(page).getByRole("textbox").inputValue()).toBe("Unconfirmed draft stays available");
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each(["idea", "mapped", "active", "paused", "completed"])("archives one tap and restores exact %s status using Undo after page unmount", async status => {
    const harness = await mount({ row: { ...project, status } }); const { page } = harness;
    try {
      await page.getByRole("button", { name: "Archive", exact: true }).click();
      await mutation(page, 0, "projects.archive", { id: project.id });
      expect(new URL(page.url()).pathname).toBe("/projects/24680");
      await settle(page, 0); await page.waitForURL("https://project-ui.test/projects");
      expect(await page.getByRole("heading", { name: project.title, exact: true }).count()).toBe(0);
      const undo = page.getByRole("button", { name: "Undo", exact: true }); await undo.waitFor();
      await assertProjectInvalidations(page);
      await undo.click();
      await mutation(page, 1, "projects.update", { id: project.id, status });
      expect((await snapshot(page)).data.status).toBe("archived");
      await settle(page, 1);
      await page.waitForFunction(status => (window as any).projectUI.snapshot().data.status === status, status);
      await page.getByRole("button").filter({ hasText: project.title }).waitFor();
      expect((await snapshot(page)).durable.status).toBe(status);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("keeps Archive failure on detail, supports retry, and keeps failed Undo recoverable after navigation", async () => {
    const harness = await mount(); const { page } = harness;
    try {
      await page.getByRole("button", { name: "Archive", exact: true }).click();
      await mutation(page, 0, "projects.archive", { id: project.id });
      await page.evaluate(() => (window as any).projectUI.rejectMutation(0, "Cannot archive now"));
      await page.getByRole("alert").filter({ hasText: "Cannot archive now" }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/projects/24680");
      expect((await snapshot(page)).data.status).toBe("paused");
      await page.getByRole("button", { name: "Archive", exact: true }).click();
      await mutation(page, 1, "projects.archive", { id: project.id }); await settle(page, 1);
      await page.waitForURL("https://project-ui.test/projects");
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await mutation(page, 2, "projects.update", { id: project.id, status: "paused" });
      await page.evaluate(() => (window as any).projectUI.rejectMutation(2, "Cannot restore now"));
      await page.getByRole("button", { name: "Retry Undo", exact: true }).waitFor();
      expect((await snapshot(page)).data.status).toBe("archived");
      await page.getByRole("button", { name: "Retry Undo", exact: true }).click();
      await mutation(page, 3, "projects.update", { id: project.id, status: "paused" }); await settle(page, 3);
      await page.waitForFunction(() => (window as any).projectUI.snapshot().data.status === "paused");
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it("requires named truthful Delete confirmation and keeps failures retryable before retrieving in Archived", async () => {
    const harness = await mount(); const { page } = harness;
    try {
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: `Delete “${project.title}”?`, exact: true });
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("files, notes and history are retained in Archived");
      expect(await dialog.innerText()).not.toMatch(/can't be undone|cannot be undone|permanent/i);
      expect((await snapshot(page)).mutations).toEqual([]);
      await dialog.getByRole("button", { name: "Delete project", exact: true }).click();
      await mutation(page, 0, "projects.delete", { id: project.id });
      expect(await dialog.getByRole("button", { name: "Deleting…", exact: true }).isDisabled()).toBe(true);
      expect(await dialog.getByRole("button", { name: "Cancel", exact: true }).isDisabled()).toBe(true);
      await page.evaluate(() => (window as any).projectUI.rejectMutation(0, "Delete failed"));
      await dialog.getByRole("alert").waitFor();
      expect(new URL(page.url()).pathname).toBe("/projects/24680");
      await dialog.getByRole("button", { name: "Delete project", exact: true }).click();
      await mutation(page, 1, "projects.delete", { id: project.id }); await settle(page, 1);
      await page.waitForURL("https://project-ui.test/projects");
      expect((await snapshot(page)).reads.find((read: any) => read.path === "projects.list").input).toEqual({ includeArchived: true });
      expect(await page.getByRole("button").filter({ hasText: project.title }).count()).toBe(0);
      await page.getByRole("button", { name: /^Archived/ }).click();
      await page.getByRole("button").filter({ hasText: project.title }).waitFor();
      await assertProjectInvalidations(page); await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each([320, 390])("keeps six full-label nonoverlapping tabs locally scrollable at %ipx with keyboard labels", async width => {
    const harness = await mount({ width, row: { ...project, title: "W".repeat(100) } }); const { page } = harness;
    try {
      const region = page.getByRole("region", { name: "Project sections", exact: true });
      const tabs = region.getByRole("tab");
      expect(await tabs.allTextContents()).toEqual(["Overview", "Files", "Notes", "AI Chat", "Timeline", "Clarity"]);
      const sizes = await tabs.evaluateAll(nodes => nodes.map(node => ({ left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right, width: node.clientWidth, scrollWidth: node.scrollWidth, shrink: getComputedStyle(node).flexShrink })));
      for (let i = 0; i < sizes.length; i++) {
        expect(sizes[i].shrink).toBe("0"); expect(sizes[i].scrollWidth).toBeLessThanOrEqual(sizes[i].width);
        if (i) expect(sizes[i].left).toBeGreaterThanOrEqual(sizes[i - 1].right);
      }
      expect(await region.getByRole("tablist").evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await tabs.first().focus(); await page.keyboard.press("End");
      expect(await page.getByRole("tab", { name: "Clarity", exact: true }).getAttribute("aria-selected")).toBe("true");
      expect(await region.getByRole("tablist").evaluate(node => node.scrollLeft > 0)).toBe(true);
      await page.keyboard.press("Home");
      expect(await page.getByRole("tab", { name: "Overview", exact: true }).getAttribute("aria-selected")).toBe("true");
      await assertIsolated(harness);
    } finally { await page.close(); }
  });

  it.each(["NOT_FOUND", "INTERNAL_SERVER_ERROR"])("replaces loading with an explicit %s query state", async code => {
    const harness = await mount({ deferred: true }); const { page } = harness;
    try {
      await page.getByRole("status").filter({ hasText: "Loading project" }).waitFor();
      await page.waitForFunction(() => (window as any).projectUI.snapshot().reads.some((read: { path: string }) => read.path === "projects.getById"));
      const index = (await snapshot(page)).reads.findIndex((read: any) => read.path === "projects.getById");
      await page.evaluate(({ index, code }) => (window as any).projectUI.rejectRead(index, "Read unavailable", code), { index, code });
      await page.getByRole("alert").waitFor();
      expect(await page.getByRole("status").filter({ hasText: "Loading project" }).count()).toBe(0);
      if (code !== "NOT_FOUND") expect(await page.getByRole("button", { name: "Retry loading project", exact: true }).isVisible()).toBe(true);
      await assertIsolated(harness);
    } finally { await page.close(); }
  });
});
