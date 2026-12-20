import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  TOUR_COPY,
  TOUR_STEPS,
  TOUR_PRACTICE_KEY,
} from "../client/src/lib/tourModel";

vi.setConfig({ testTimeout: 30_000 });
let browser: Browser;
let bundle: string;
const root = resolve(import.meta.dirname, "..");
beforeAll(async () => {
  const built = await build({
    stdin: {
      contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {HelmetProvider} from 'react-helmet-async'; import {Router,Route,Switch} from 'wouter'; import TourPage from './client/src/pages/TourPage'; createRoot(document.getElementById('root')).render(<HelmetProvider><Router><Switch><Route path='/tour' component={TourPage}/><Route path='/'><h1>Today entry</h1></Route><Route><h1>Other app route</h1></Route></Switch></Router></HelmetProvider>);`,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    alias: { "@": resolve(root, "client/src") },
    define: { "process.env.NODE_ENV": '"test"' },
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
async function mount() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("https://tour.test/**", route => {
    if (route.request().resourceType() === "document")
      return route.fulfill({
        contentType: "text/html",
        body: '<html><body><div id="root"></div><script src="/test-app.js"></script></body></html>',
      });
    if (new URL(route.request().url()).pathname === "/test-app.js")
      return route.fulfill({
        contentType: "application/javascript",
        body: bundle,
      });
    return route.abort();
  });
  await page.goto("https://tour.test/tour");
  await page.locator('[data-tour-step="intro"]').waitFor();
  return page;
}
async function select(page: Page, index: number) {
  await page
    .getByRole("button", {
      name: `Card ${index + 1}: ${TOUR_COPY[TOUR_STEPS[index]].label}`,
      exact: true,
    })
    .click();
  await page.locator(`[data-tour-step="${TOUR_STEPS[index]}"]`).waitFor();
}
const skip = (page: Page) =>
  page.getByRole("link", { name: "Skip tour and open Today", exact: true });

describe("six-card tour real UI", () => {
  it("has exactly six keyboard-accessible cards in order, honest progress and persistent direct Skip", async () => {
    const page = await mount();
    try {
      expect(
        await page.getByRole("button", { name: /^Card \d:/ }).count()
      ).toBe(6);
      for (let i = 0; i < 6; i++) {
        await select(page, i);
        expect(await skip(page).isVisible()).toBe(true);
        expect(await skip(page).getAttribute("href")).toBe("/");
        expect(
          await page.getByRole("progressbar").getAttribute("aria-valuenow")
        ).toBe(String(i + 1));
        expect(
          await page.getByRole("progressbar").getAttribute("aria-valuemax")
        ).toBe("6");
        expect(
          await page
            .getByRole("heading", {
              name: TOUR_COPY[TOUR_STEPS[i]].title,
              exact: true,
            })
            .isVisible()
        ).toBe(true);
      }
    } finally {
      await page.close();
    }
  });
  it("lets the user continue without doing practice and excludes the cut catalog and sub-state lists", async () => {
    const page = await mount();
    try {
      await page
        .getByRole("button", { name: "Try one thing →", exact: true })
        .click();
      expect(
        await page
          .getByRole("button", { name: "Try morning check-in", exact: true })
          .isDisabled()
      ).toBe(true);
      await page
        .getByRole("button", { name: "Continue →", exact: true })
        .click();
      expect(
        await page.locator("[data-tour-step]").getAttribute("data-tour-step")
      ).toBe("reentry");
      for (const i of [2, 3, 4]) {
        await select(page, i);
        const text = await page.locator("main").innerText();
        expect(text).not.toMatch(
          /Knowledge Vault|Knowledge Graph|Gathering|Weaving|Overwhelmed|Restart Tax|Burst Penalty/
        );
      }
    } finally {
      await page.close();
    }
  });
  it("round-trips tagged focus, tasks and energy through practice submission, hard reload, amendment and another reload", async () => {
    const page = await mount();
    try {
      await select(page, 1);
      const tag = "TOUR-UI-ROUNDTRIP-unique";
      await page
        .getByLabel("What is your primary focus today?", { exact: true })
        .fill(tag + " focus");
      await page
        .getByLabel("What tasks are on your mind?", { exact: true })
        .fill(tag + " task");
      await page.getByRole("button", { name: "Low", exact: true }).click();
      await page
        .getByRole("button", { name: "Try morning check-in", exact: true })
        .click();
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        tag + " focus"
      );
      await page.reload();
      await page.locator("[data-tour-practice]").waitFor();
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        tag + " task"
      );
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        "Low"
      );
      await page
        .getByRole("button", { name: "Edit practice", exact: true })
        .click();
      expect(
        await page
          .getByLabel("What is your primary focus today?", { exact: true })
          .inputValue()
      ).toBe(tag + " focus");
      await page
        .getByLabel("What is your primary focus today?", { exact: true })
        .fill(tag + " amended");
      await page
        .getByRole("button", { name: "Try morning check-in", exact: true })
        .click();
      await page.reload();
      await page.locator("[data-tour-practice]").waitFor();
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        tag + " amended"
      );
      expect(await page.locator("main").innerText()).toContain(
        "not a saved check-in"
      );
    } finally {
      await page.close();
    }
  });
  it("opens Today directly from Skip on every card and clears tab-only practice on leaving", async () => {
    const page = await mount();
    try {
      for (let i = 0; i < 6; i++) {
        if (i > 0) await page.goto("https://tour.test/tour");
        await select(page, i);
        await page.evaluate(
          key => sessionStorage.setItem(key, "fixture"),
          TOUR_PRACTICE_KEY
        );
        await skip(page).click();
        await page
          .getByRole("heading", { name: "Today entry", exact: true })
          .waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
        expect(
          await page.evaluate(
            key => sessionStorage.getItem(key),
            TOUR_PRACTICE_KEY
          )
        ).toBeNull();
      }
    } finally {
      await page.close();
    }
  });
  it("keeps both founding prices, direct Start, and a separate in-app guide instead of tour expanders", async () => {
    const page = await mount();
    try {
      await select(page, 5);
      const text = await page.locator("main").innerText();
      expect(text).toContain("$4.99");
      expect(text).toContain("$9.99");
      expect(
        await page
          .getByRole("link", { name: "Explore the app guide", exact: true })
          .getAttribute("href")
      ).toBe("/welcome#app-guide");
      expect(await page.locator("details").count()).toBe(0);
      await page
        .getByRole("link", { name: "Start in Today →", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Today entry", exact: true })
        .waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
    } finally {
      await page.close();
    }
  });
  it("surfaces storage failure without a false retained-practice state and still allows Skip", async () => {
    const page = await mount();
    try {
      await select(page, 1);
      await page.evaluate(() => {
        Storage.prototype.setItem = function () {
          throw new Error("blocked");
        };
      });
      await page
        .getByLabel("What is your primary focus today?", { exact: true })
        .fill("TOUR-UI-BLOCKED");
      await page
        .getByRole("button", { name: "Try morning check-in", exact: true })
        .click();
      await page.getByRole("alert").waitFor();
      expect(await page.locator("[data-tour-practice]").count()).toBe(0);
      expect(
        await page
          .getByLabel("What is your primary focus today?", { exact: true })
          .inputValue()
      ).toBe("TOUR-UI-BLOCKED");
      await skip(page).click();
      await page
        .getByRole("heading", { name: "Today entry", exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  });
});
