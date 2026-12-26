import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

let browser: Browser;
let bundle: string;
const root = resolve(import.meta.dirname, "..");
const choices = Array.from({ length: 7 }, (_, index) => ({ id: `id-${index}`, slug: `thread-${index}`, category: index < 4 ? "work" : "home", title: `Thread ${index}`, nextAction: `Start action ${index}` }));

beforeAll(async () => {
  const built = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ResumePointCards } from './client/src/components/ResumePointCards';
      const root = createRoot(document.getElementById('root'));
      window.calls = []; window.captureCalls = 0; window.failStart = false; window.holdStart = false;
      window.renderCard = props => root.render(<ResumePointCards context={props.context} onMoveToCapture={() => window.captureCalls++} onStartDecision={props.noStart ? undefined : async input => {
        window.calls.push(input);
        if(window.holdStart) await new Promise(resolve => {window.releaseStart = resolve;});
        if(window.failStart) throw new Error('Not recorded — tap your choice to retry.');
      }} />);
    `, resolveDir: root, loader: "tsx" }, bundle: true, write: false, format: "iife", jsx: "automatic", alias: { "@": resolve(root, "client/src") }, define: { "process.env.NODE_ENV": '"test"' },
  });
  bundle = built.outputFiles[0].text;
  browser = await chromium.launch({ executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined, args: ["--no-sandbox"] });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function mount(count = 4, props: Record<string, unknown> = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.route("https://decision.test/", route => route.fulfill({ contentType: "text/html", body: "<html><body><div id=\"root\"></div></body></html>" }));
  await page.goto("https://decision.test/");
  await page.addStyleTag({ content: readFileSync(resolve(root, "client/src/index.css"), "utf8").replace(/^@import .*;$/gm, "") });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(({ context, ...rest }) => (window as any).renderCard({ context, ...rest }), { context: { nearestHardDate: null, choices: choices.slice(0, count) }, ...props });
  await page.getByRole("region", { name: "Resume Point", exact: true }).waitFor();
  return page;
}
const decide = (page: Page) => page.getByRole("button", { name: "Can't pick? Decide for me.", exact: true });
async function pick(page: Page, random = 0) { await page.evaluate(value => { Math.random = () => value; }, random); await decide(page).click(); }
const calls = (page: Page) => page.evaluate(() => (window as any).calls);

 describe("Resume Point Decide for Me real UI", () => {
  it("preserves compact one-thread presentation and hides the chooser for zero or one eligible thread", async () => {
    for (const count of [0, 1]) { const page = await mount(count); try { expect(await decide(page).count()).toBe(0); expect(await page.locator("[data-resume-thread]").count()).toBe(count); expect(await calls(page)).toEqual([]); } finally { await page.close(); } }
  });

  it("shows the persistent chooser collapsed with exactly two eligible threads, including without expansion", async () => {
    const page = await mount(2); try { expect(await page.locator("[data-resume-thread]").count()).toBe(1); expect(await decide(page).isVisible()).toBe(true); expect(await decide(page).evaluate(el => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height))).toBeGreaterThanOrEqual(44); } finally { await page.close(); }
  });

  it("draws from the unsliced decisionChoices pool, including same-category and beyond compact four", async () => {
    const page = await mount(4, { context: { nearestHardDate: null, choices: choices.slice(0, 4), decisionChoices: choices } });
    try { await pick(page, 0.999); expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe("thread-6"); expect(await calls(page)).toEqual([]); await page.getByRole("button", { name: "Yes, start this", exact: true }).click(); expect((await calls(page))[0]).toMatchObject({ offeredSlugs: choices.map(c => c.slug), randomSlug: "thread-6", startedSlug: "thread-6", path: "random_pick" }); } finally { await page.close(); }
  });

  it("keeps the control available after a pick and alternatives, and gives every tap a fresh identity", async () => {
    const page = await mount(2); try { await pick(page, 0); const first = await page.locator("[data-resume-decision]").getAttribute("data-decision-id"); expect(await decide(page).isVisible()).toBe(true); await page.getByRole("button", { name: /Actually, I'd rather/ }).click(); expect(await page.getByRole("group", { name: "Other open threads" }).count()).toBe(0); expect(await page.getByLabel("Other open threads").count()).toBe(1); await decide(page).click(); const second = await page.locator("[data-resume-decision]").getAttribute("data-decision-id"); expect(second).not.toBe(first); expect(await calls(page)).toEqual([]); } finally { await page.close(); }
  });

  it("can re-pick a different thread and remains available on every new visit", async () => {
    for (const visit of [1, 2, 3]) {
      const page = await mount(2);
      try {
        expect(await decide(page).isVisible()).toBe(true);
        await pick(page, 0);
        expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe("thread-0");
        await pick(page, 0.999);
        expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe("thread-1");
        expect(await calls(page)).toEqual([]);
      } finally { await page.close(); }
    }
  });

  it("supports keyboard activation and records the reached-for alternative only on its start", async () => {
    const page = await mount(3); try { await page.evaluate(() => { Math.random = () => 0; }); await decide(page).focus(); await page.keyboard.press("Enter"); expect(await page.locator("[data-resume-pick]").count()).toBe(1); await page.getByRole("button", { name: /Actually, I'd rather/ }).press("Enter"); const alternative = page.locator('[data-resume-alternative="thread-1"]'); expect(await alternative.isVisible()).toBe(true); await alternative.press("Enter"); expect((await calls(page))[0]).toMatchObject({ path: "reached_for", startedSlug: "thread-1" }); } finally { await page.close(); }
  });

  it("fails closed for incomplete identities and missing start handlers", async () => {
    const page = await mount(2, { noStart: true, context: { nearestHardDate: null, choices: choices.slice(0, 2).map(({ id, ...choice }) => choice) } }); try { expect(await decide(page).count()).toBe(0); } finally { await page.close(); }
    const incomplete = await mount(2, { context: { nearestHardDate: null, choices: [{ ...choices[0], nextAction: " " }, choices[1]] } }); try { expect(await decide(incomplete).count()).toBe(0); } finally { await incomplete.close(); }
  });

  it("preserves the suggestion and decision id after failure, locks competing controls while pending, and retries", async () => {
    const page = await mount(2); try { await pick(page); const id = await page.locator("[data-resume-decision]").getAttribute("data-decision-id"); await page.evaluate(() => { (window as any).failStart = true; }); await page.getByRole("button", { name: "Yes, start this", exact: true }).click(); await page.getByRole("alert").waitFor(); expect(await page.locator("[data-resume-decision]").getAttribute("data-decision-id")).toBe(id); await page.evaluate(() => { (window as any).failStart = false; (window as any).holdStart = true; }); await page.getByRole("button", { name: "Yes, start this", exact: true }).click(); expect(await page.getByRole("button", { name: "Yes, start this", exact: true }).isDisabled()).toBe(true); await page.evaluate(() => { (window as any).releaseStart(); }); } finally { await page.close(); }
  });

  it("resets a stale suggestion when the decision pool snapshot changes and honors reduced motion", async () => {
    const page = await mount(2);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await pick(page);
      const pickSlug = await page.locator("[data-resume-pick]").getAttribute("data-resume-pick");
      expect(pickSlug).toBeTruthy();
      expect(await page.locator("[data-resume-pick]").evaluate(element => ({
        animation: getComputedStyle(element).animationName,
        transition: getComputedStyle(element).transitionDuration,
      }))).toEqual({ animation: "none", transition: "0s" });
      const changed = choices.slice(0, 2).map(choice => ({ ...choice, nextAction: `${choice.nextAction} changed` }));
      await page.evaluate(context => (window as any).renderCard({ context }), { nearestHardDate: null, choices: changed });
      await page.waitForFunction(() => !document.querySelector("[data-resume-pick]"));
      expect(await decide(page).isVisible()).toBe(true);
    } finally { await page.close(); }
  });
});
