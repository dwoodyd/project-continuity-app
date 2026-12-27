import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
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
      import { IntroWrenScene } from './client/src/components/IntroWrenScene';
      const root = createRoot(document.getElementById('root'));
      window.calls = []; window.captureCalls = 0; window.failStart = false; window.holdStart = false;
      window.renderScene = props => root.render(<IntroWrenScene {...props} />);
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
  // A real HTML destination lets native anchors commit navigation without relying
  // on an external server or accepting Chromium's network-error page as success.
  await page.route("https://decision.test/resume-point**", route => route.fulfill({ contentType: "text/html", body: "<html><body><main>Resume Point destination</main></body></html>" }));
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

async function followThreadLink(page: Page, link: Locator, destination: string, keyboard = false) {
  expect(await link.evaluate(element => element.tagName)).toBe("A");
  expect(await link.getAttribute("href")).toBe(destination);
  expect(await calls(page)).toEqual([]);
  expect(await page.evaluate(() => (window as any).captureCalls)).toBe(0);
  // Preserve the outgoing document's counters. Reading the destination's fresh
  // globals would otherwise conceal an accidental start or capture before unload.
  await page.evaluate(() => {
    window.addEventListener("pagehide", () => {
      sessionStorage.setItem("resumeNavigationCallbacks", JSON.stringify({
        starts: (window as any).calls,
        captures: (window as any).captureCalls,
      }));
    }, { once: true });
  });
  if (keyboard) {
    await link.focus();
    expect(await link.evaluate(element => element === document.activeElement)).toBe(true);
  }
  await Promise.all([
    page.waitForURL(`https://decision.test${destination}`),
    keyboard ? page.keyboard.press("Enter") : link.click(),
  ]);
  expect(page.url()).toBe(`https://decision.test${destination}`);
  expect(await page.getByRole("main").innerText()).toBe("Resume Point destination");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("resumeNavigationCallbacks")!))).toEqual({ starts: [], captures: 0 });
}

describe("Resume Point direct thread links", () => {
  it("shows the re-entry subtitle immediately after the shared card heading", async () => {
    const page = await mount(2);
    try {
      const card = page.getByRole("region", { name: "Resume Point", exact: true });
      const subtitle = card.getByText("No catching up. Just pick it back up.", { exact: true });
      expect(await subtitle.isVisible()).toBe(true);
      expect(await card.getByRole("heading", { name: "Resume Point", exact: true }).evaluate(heading => heading.nextElementSibling?.textContent)).toBe("No catching up. Just pick it back up.");
    } finally { await page.close(); }
  });

  it("opens the compact row's own thread without starting a decision or capture", async () => {
    const page = await mount(4);
    try {
      expect(await page.locator("[data-resume-thread]").count()).toBe(1);
      const row = page.getByRole("link", { name: /Thread 0/ });
      expect(await row.innerText()).toContain("Start action 0");
      await followThreadLink(page, row, "/resume-point?thread=thread-0");
    } finally { await page.close(); }
  });

  it("expands into distinct native links and opens every row's corresponding thread", async () => {
    for (let index = 0; index < 4; index++) {
      const page = await mount(4);
      try {
        await page.getByRole("button", { name: "More threads (3)", exact: true }).click();
        const rows = page.locator("[data-resume-choices]").getByRole("link");
        expect(await rows.count()).toBe(4);
        expect(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("href")))).toEqual([
          "/resume-point?thread=thread-0", "/resume-point?thread=thread-1",
          "/resume-point?thread=thread-2", "/resume-point?thread=thread-3",
        ]);
        expect(await rows.nth(index).innerText()).toContain(`Thread ${index}`);
        await followThreadLink(page, rows.nth(index), `/resume-point?thread=thread-${index}`);
      } finally { await page.close(); }
    }
  }, 30_000);

  it.each([
    ["named", "Open the saved note", "Open the saved note"],
    ["blank", "", "No next action named yet."],
    ["whitespace-only", "   ", "No next action named yet."],
  ])("keeps %s-action rows directly openable", async (_, nextAction, displayedAction) => {
    const pool = choices.slice(0, 2).map(choice => ({ ...choice, nextAction }));
    const page = await mount(0, { context: { nearestHardDate: null, choices: pool, decisionChoices: pool } });
    try {
      const row = page.getByRole("link", { name: /Thread 0/ });
      expect(await row.innerText()).toContain(displayedAction);
      await followThreadLink(page, row, "/resume-point?thread=thread-0");
    } finally { await page.close(); }
  });

  it("preserves a special-character slug as one encoded thread query value", async () => {
    const slug = "Work / résumé?x=1&next#done +100%";
    const page = await mount(0, { context: { nearestHardDate: null, choices: [{ ...choices[0], slug }] } });
    try {
      await followThreadLink(page, page.getByRole("link", { name: /Thread 0/ }), "/resume-point?thread=Work%20%2F%20r%C3%A9sum%C3%A9%3Fx%3D1%26next%23done%20%2B100%25");
      expect(new URL(page.url()).searchParams.get("thread")).toBe(slug);
      expect([...new URL(page.url()).searchParams.keys()]).toEqual(["thread"]);
    } finally { await page.close(); }
  });

  it.each([
    ["missing", undefined], ["empty", ""], ["whitespace-only", "   "],
  ])("safely opens all threads for a %s legacy slug", async (_, slug) => {
    const page = await mount(0, { context: { nearestHardDate: null, choices: [{ ...choices[0], slug }] } });
    try {
      // The legacy missing-slug row may have no data-resume-thread attribute.
      const row = page.locator("[data-resume-choices]").getByRole("link", { name: /Thread 0/ });
      await followThreadLink(page, row, "/resume-point");
      expect(new URL(page.url()).search).toBe("");
    } finally { await page.close(); }
  });

  it("uses native keyboard Enter to open the focused row without start or capture callbacks", async () => {
    const page = await mount(4);
    try {
      await page.getByRole("button", { name: "More threads (3)", exact: true }).click();
      await followThreadLink(page, page.getByRole("link", { name: /Thread 2/ }), "/resume-point?thread=thread-2", true);
    } finally { await page.close(); }
  });

  it("retains the all-threads link and Capture callback independently of row opening", async () => {
    const page = await mount(2);
    try {
      expect(await page.getByRole("link", { name: "Edit / All threads", exact: true }).getAttribute("href")).toBe("/resume-point");
      await page.getByRole("button", { name: "Take these to Capture", exact: true }).click();
      expect(await page.evaluate(() => (window as any).captureCalls)).toBe(1);
      expect(await calls(page)).toEqual([]);
      expect(page.url()).toBe("https://decision.test/");
    } finally { await page.close(); }
  });
});

describe("IntroWrenScene subtitle rendering", () => {
  it.each([true, false])("keeps the title/body order when subtitle is supplied: %s", async withSubtitle => {
    const page = await mount(0);
    try {
      // Keep this text-only regression isolated from external media requests.
      await page.route("https://decision.test/scene-*", route => route.fulfill({ status: 204, body: "" }));
      await page.evaluate(withSubtitle => (window as any).renderScene({
        src: "/scene-video.mp4", poster: "/scene-poster.png", eyebrow: "Return brief",
        title: "You came back. The work is still here.",
        ...(withSubtitle ? { subtitle: "No catching up. Just pick it back up." } : {}),
        body: "You do not need to rebuild context before you begin. One small next step is enough.",
      }), withSubtitle);
      const heading = page.getByRole("heading", { name: "You came back. The work is still here.", exact: true });
      await heading.waitFor();
      const subtitle = page.getByText("No catching up. Just pick it back up.", { exact: true });
      expect(await subtitle.count()).toBe(withSubtitle ? 1 : 0);
      if (withSubtitle) expect(await subtitle.isVisible()).toBe(true);
      const body = page.getByText("You do not need to rebuild context before you begin. One small next step is enough.", { exact: true });
      expect(await body.isVisible()).toBe(true);
      expect(await heading.evaluate(element => {
        const next = element.nextElementSibling;
        return [next?.textContent, next?.nextElementSibling?.textContent ?? null];
      })).toEqual(withSubtitle ? [
        "No catching up. Just pick it back up.",
        "You do not need to rebuild context before you begin. One small next step is enough.",
      ] : ["You do not need to rebuild context before you begin. One small next step is enough.", null]);
    } finally { await page.close(); }
  });
});

const selectionCombinations = [
  { name: "two same-category threads", categories: ["work", "work"] },
  { name: "two mixed-category threads", categories: ["work", "home"] },
  { name: "three threads with an uneven category mix", categories: ["work", "work", "health"] },
  { name: "four mixed-category threads", categories: ["money", "creative", "home", "people"] },
  { name: "all seven categories", categories: ["work", "home", "health", "money", "creative", "people", "other"] },
  { name: "twelve same-category threads beyond the compact card", categories: Array(12).fill("work") },
  { name: "duplicate titles with different thread identities", categories: ["work", "home", "work"], duplicateTitle: true },
];

describe("Decide for Me thread combination selection", () => {
  it.each(selectionCombinations)("selects every eligible index for $name", async scenario => {
    const pool = scenario.categories.map((category, index) => ({
      id: `combination-id-${index}`, slug: `combination-thread-${index}`, category,
      title: scenario.duplicateTitle ? "Same thread name" : `Combination thread ${index}`,
      nextAction: `Distinct next action ${index}`,
    }));
    const page = await mount(1, { context: { nearestHardDate: null, choices: pool.slice(0, 1), decisionChoices: pool } });
    try {
      expect(await page.locator("[data-resume-thread]").count()).toBe(1);
      const decisionIds = new Set<string>();
      for (let index = 0; index < pool.length; index++) {
        // The first and last values inside each equal-width random bucket must
        // select that exact thread, regardless of its category or display name.
        for (const value of [index / pool.length, (index + 1) / pool.length - 1e-9]) {
          await pick(page, value);
          const suggestion = page.locator("[data-resume-pick]");
          expect(await suggestion.getAttribute("data-resume-pick")).toBe(pool[index].slug);
          expect(await suggestion.innerText()).toContain(pool[index].title);
          expect(await suggestion.innerText()).toContain(pool[index].nextAction);
          const id = (await page.locator("[data-resume-decision]").getAttribute("data-decision-id"))!;
          expect(decisionIds.has(id)).toBe(false);
          decisionIds.add(id);
          expect(await decide(page).isVisible()).toBe(true);
        }
      }
      expect(await calls(page)).toEqual([]);
      await page.getByRole("button", { name: /Actually, I'd rather/ }).click();
      const alternativeSlugs = await page.locator("[data-resume-alternative]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-resume-alternative")));
      expect(alternativeSlugs).toEqual(pool.slice(0, -1).map(thread => thread.slug));
      await page.locator(`[data-resume-alternative="${pool[0].slug}"]`).click();
      expect((await calls(page))[0]).toMatchObject({
        randomSlug: pool.at(-1)!.slug, startedSlug: pool[0].slug, path: "reached_for",
        offeredSlugs: pool.map(thread => thread.slug),
        startedSnapshot: { id: pool[0].id, title: pool[0].title, category: pool[0].category, nextAction: pool[0].nextAction },
      });
    } finally { await page.close(); }
  }, 30_000);

  it("allows a repeat of the same pick while creating a fresh suggestion identity", async () => {
    const page = await mount(2);
    try {
      await pick(page, 0.25);
      const firstId = await page.locator("[data-resume-decision]").getAttribute("data-decision-id");
      await pick(page, 0.25);
      expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe("thread-0");
      expect(await page.locator("[data-resume-decision]").getAttribute("data-decision-id")).not.toBe(firstId);
      expect(await calls(page)).toEqual([]);
    } finally { await page.close(); }
  });

  it("hides after the current actionable pool shrinks below two and returns when it grows", async () => {
    const page = await mount(2);
    try {
      await pick(page);
      await page.evaluate(context => (window as any).renderCard({ context }), { nearestHardDate: null, choices: choices.slice(0, 1), decisionChoices: choices.slice(0, 1) });
      await page.waitForFunction(() => !document.querySelector("[data-resume-decision]"));
      expect(await decide(page).count()).toBe(0);
      await page.evaluate(context => (window as any).renderCard({ context }), { nearestHardDate: null, choices: choices.slice(0, 1), decisionChoices: choices.slice(0, 3) });
      await decide(page).waitFor();
      await pick(page, 0.999999);
      expect(await page.locator("[data-resume-pick]").getAttribute("data-resume-pick")).toBe("thread-2");
    } finally { await page.close(); }
  });
});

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
    const incomplete = await mount(2, { context: { nearestHardDate: null, choices: [{ ...choices[0], id: undefined }, choices[1]] } }); try { expect(await decide(incomplete).count()).toBe(0); } finally { await incomplete.close(); }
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

describe("Decide for Me without named next actions", () => {
  it.each([
    ["all empty", ["", ""]],
    ["mixed named and empty", ["", "Open the named note"]],
    ["whitespace and empty", ["   ", ""]],
    ["large empty pool", Array(7).fill("")],
  ] as const)("keeps every open thread eligible for %s actions", async (_, actions) => {
    const pool = actions.map((nextAction, index) => ({ ...choices[index], nextAction }));
    const page = await mount(0, { context: { nearestHardDate: null, choices: [], decisionChoices: pool } });
    try {
      expect(await page.locator("[data-resume-thread]").count()).toBe(1);
      expect(await decide(page).isVisible()).toBe(true);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await pick(page, 0);
      const suggestion = page.locator("[data-resume-pick]");
      expect(await suggestion.innerText()).toContain(pool[0].title);
      expect(await suggestion.innerText()).toContain("Name a first action, or open this thread.");
      expect(await suggestion.evaluate(element => ({ animation: getComputedStyle(element).animationName, transition: getComputedStyle(element).transitionDuration }))).toEqual({ animation: "none", transition: "0s" });
      const naming = page.getByRole("button", { name: "Name the first action", exact: true });
      expect(await naming.evaluate(element => Math.min(element.getBoundingClientRect().width, element.getBoundingClientRect().height))).toBeGreaterThanOrEqual(44);
      expect(await calls(page)).toEqual([]);
      await page.getByRole("button", { name: "Yes, start this", exact: true }).click();
      expect((await calls(page))[0]).toMatchObject({ path: "random_pick", startedSlug: pool[0].slug, startedSnapshot: { nextAction: pool[0].nextAction } });
      await pick(page, 0);
      await page.getByRole("button", { name: /Actually, I'd rather/ }).click();
      expect(await page.locator("[data-resume-alternative]").count()).toBe(pool.length - 1);
      await page.locator(`[data-resume-alternative="${pool[1].slug}"]`).click();
      expect((await calls(page))[1]).toMatchObject({ path: "reached_for", startedSlug: pool[1].slug, startedSnapshot: { nextAction: pool[1].nextAction } });
    } finally { await page.close(); }
  });

  it("names the first action with a client-only intent and preserves the real blank snapshot", async () => {
    const pool = choices.slice(0, 2).map(choice => ({ ...choice, nextAction: "" }));
    const page = await mount(0, { context: { nearestHardDate: null, choices: [], decisionChoices: pool } });
    try {
      await pick(page);
      await page.getByRole("button", { name: "Name the first action", exact: true }).press("Enter");
      expect((await calls(page))[0]).toMatchObject({ nameFirstAction: true, path: "random_pick", startedSlug: pool[0].slug, startedSnapshot: { id: pool[0].id, nextAction: "" } });
    } finally { await page.close(); }
  });

  it("keeps the named-action suggestion unchanged and hides the naming invitation", async () => {
    const page = await mount(2);
    try {
      await pick(page);
      expect(await page.locator("[data-resume-pick]").innerText()).toContain(choices[0].nextAction);
      expect(await page.getByRole("button", { name: "Name the first action", exact: true }).count()).toBe(0);
    } finally { await page.close(); }
  });

  it("hides the control for one unnamed-action thread without hiding the real thread", async () => {
    const page = await mount(0, { context: { nearestHardDate: null, choices: [], decisionChoices: [{ ...choices[0], nextAction: "" }] } });
    try {
      expect(await decide(page).count()).toBe(0);
      expect(await page.locator("[data-resume-thread]").innerText()).toContain(choices[0].title);
      expect(await page.locator("[data-resume-thread]").innerText()).toContain("No next action named yet.");
    } finally { await page.close(); }
  });
});
