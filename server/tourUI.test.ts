import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  chromium,
  expect as browserExpect,
  type Browser,
  type Page,
  type Route,
} from "@playwright/test";
import { build } from "esbuild";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  TOUR_COPY,
  TOUR_STEPS,
  TOUR_PRACTICE_KEY,
} from "../client/src/lib/tourModel";
import { WREN_CLIPS, WREN_STILLS } from "../client/src/lib/wrenClips";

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
    plugins: [{
      name: "signed-in-tour-fixture",
      setup(builder) {
        builder.onResolve({ filter: /_core\/hooks\/useAuth$/ }, () => ({ path: "signed-in-auth", namespace: "tour-fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "tour-fixture" }, () => ({ contents: "export const useAuth = () => ({ user: { id: 1 } });", loader: "js" }));
      },
    }],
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
// These expectations intentionally do not come from TourPage's assignment map.
const expectedTourSources = {
  intro: WREN_CLIPS.tourLetter,
  morning: WREN_CLIPS.perchedDoc,
  reentry: WREN_CLIPS.hoversThread,
  evidence: WREN_CLIPS.hoversJournal,
  focus_sessions: WREN_CLIPS.weaving,
  invite: WREN_CLIPS.hoveringArchway,
} satisfies Record<(typeof TOUR_STEPS)[number], string>;
const expectedTourStills = {
  intro: WREN_STILLS.evidenceCleanPoster,
  morning: WREN_STILLS.siliconeLookingDown,
  reentry: WREN_STILLS.siliconeThread,
  evidence: WREN_STILLS.siliconeJournal,
  focus_sessions: WREN_STILLS.siliconeWatching,
  invite: WREN_STILLS.luminousFront,
} satisfies Record<(typeof TOUR_STEPS)[number], string>;

function createMediaGate() {
  const pending = new Map<
    Route,
    { unblock: () => void; done: Promise<void> }
  >();
  let released = false;
  async function hold(route: Route) {
    if (released) return route.abort().catch(() => {});
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => {
      unblock = resolve;
    });
    // A failed assertion or interrupted test must not leave a media route hung.
    const deadline = setTimeout(unblock, 15_000);
    deadline.unref();
    const done = blocked.then(async () => {
      clearTimeout(deadline);
      // Requests can already be cancelled when a card unmounts or a page closes.
      await route.abort().catch(() => {});
      pending.delete(route);
    });
    pending.set(route, { unblock, done });
    await done;
  }
  async function abort(path?: string) {
    const selected = [...pending].filter(
      ([route]) => !path || new URL(route.request().url()).pathname === path
    );
    for (const [, request] of selected) request.unblock();
    await Promise.all(selected.map(([, request]) => request.done));
  }
  return {
    hold,
    abort,
    async waitFor(path: string) {
      await browserExpect
        .poll(
          () =>
            [...pending.keys()].map(
              route => new URL(route.request().url()).pathname
            ),
          { timeout: 5_000 }
        )
        .toContain(path);
    },
    async release() {
      released = true;
      await abort();
    },
  };
}

async function mount(
  options: {
    mediaGate?: ReturnType<typeof createMediaGate>;
    reducedMotion?: "reduce" | "no-preference";
  } = {}
) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: options.reducedMotion ?? "no-preference",
  });
  // Also unblock on unexpected closure; callers release in finally before close.
  page.on("close", () => void options.mediaGate?.release());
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
    if (
      options.mediaGate &&
      new URL(route.request().url()).pathname.startsWith("/api/media/")
    )
      return options.mediaGate.hold(route);
    return route.abort();
  });
  try {
    // The load event deliberately cannot complete while native media is held.
    await page.goto("https://tour.test/tour", {
      waitUntil: options.mediaGate ? "domcontentloaded" : "load",
      timeout: 10_000,
    });
    await page.locator('[data-tour-step="intro"]').waitFor({ timeout: 5_000 });
  } catch (error) {
    await options.mediaGate?.release();
    await page.close();
    throw error;
  }
  return page;
}
async function select(page: Page, index: number) {
  await page
    .getByRole("button", {
      name: `Go to card ${index + 1}: ${TOUR_COPY[TOUR_STEPS[index]].label}`,
      exact: true,
    })
    .click();
  await page.locator(`[data-tour-step="${TOUR_STEPS[index]}"]`).waitFor();
}
const skip = (page: Page) =>
  page.getByRole("link", { name: "Skip tour and open Today", exact: true });

// This isolated component mount has no app CSS and does not verify layout.
describe("six-card tour isolated UI semantics", () => {
  it.each(TOUR_STEPS.map((step, index) => ({ step, index })))(
    "renders $step's distinct full-frame autoplay video with no loading still or native poster while media is pending",
    async ({ step, index }) => {
      const mediaGate = createMediaGate();
      const page = await mount({ mediaGate });
      try {
        expect(new Set(Object.values(expectedTourSources)).size).toBe(6);
        await select(page, index);
        const section = page.locator(`[data-tour-step="${step}"]`);
        const video = section.locator("video");
        await video.waitFor({ state: "attached", timeout: 5_000 });
        expect(await video.count()).toBe(1);
        const source = video.locator("source");
        expect(await source.count()).toBe(1);
        expect(await source.getAttribute("src")).toBe(
          expectedTourSources[step]
        );
        expect(await source.getAttribute("type")).toBe("video/mp4");
        await mediaGate.waitFor(expectedTourSources[step]);
        // Inspect a real pending HTMLVideoElement, not a mocked player or an
        // asset-abort state that would already have invoked the fallback.
        const state = await video.evaluate(element => {
          const media = element as HTMLVideoElement;
          return {
            posterAttribute: media.getAttribute("poster"),
            poster: media.poster,
            preload: media.preload,
            autoPlay: media.autoplay,
            muted: media.muted,
            playsInline: media.playsInline,
            hasAutoPlay: media.hasAttribute("autoplay"),
            hasPlaysInline: media.hasAttribute("playsinline"),
            readyState: media.readyState,
            error: media.error?.code ?? null,
            classes: [...media.classList],
          };
        });
        // showVideoPoster=false omits the attribute; the native poster property
        // is the empty string. An explicitly empty attribute is harmless too.
        expect(
          state.posterAttribute === null || state.posterAttribute === ""
        ).toBe(true);
        expect(state.poster).toBe("");
        expect(state.preload).toBe("auto");
        expect(state.autoPlay).toBe(true);
        // React sets muted as a live property, not a reflected HTML attribute.
        expect(state.muted).toBe(true);
        expect(state.playsInline).toBe(true);
        expect(state.hasAutoPlay).toBe(true);
        expect(state.hasPlaysInline).toBe(true);
        expect(state.readyState).toBe(0);
        expect(state.error).toBeNull();
        expect(state.classes).toContain("object-contain");
        expect(state.classes).not.toContain("object-cover");
        // The navigation logo is outside the section and is not a loading still.
        expect(await section.locator("img").count()).toBe(0);
      } finally {
        await mediaGate.release();
        await page.close();
      }
    }
  );
  it("retains each card's intentional still fallback under real Chromium reduced motion", async () => {
    const mediaGate = createMediaGate();
    const page = await mount({ mediaGate, reducedMotion: "reduce" });
    try {
      expect(
        await page.evaluate(
          () => matchMedia("(prefers-reduced-motion: reduce)").matches
        )
      ).toBe(true);
      for (let index = 0; index < TOUR_STEPS.length; index++) {
        const step = TOUR_STEPS[index];
        await select(page, index);
        const section = page.locator(`[data-tour-step="${step}"]`);
        const still = section.getByRole("img", { name: "Wren", exact: true });
        await still.waitFor({ state: "attached", timeout: 5_000 });
        const expectedStill = expectedTourStills[step];
        expect(await still.getAttribute("src")).toBe(expectedStill);
        await mediaGate.waitFor(expectedStill);
        expect(await section.locator("video").count()).toBe(0);
        expect(await section.locator("img").count()).toBe(1);
        expect(await skip(page).isVisible()).toBe(true);
      }
    } finally {
      await mediaGate.release();
      await page.close();
    }
  });
  it("retains each card's intentional still fallback after a genuine video request failure", async () => {
    const mediaGate = createMediaGate();
    const page = await mount({ mediaGate });
    try {
      expect(
        await page.evaluate(
          () => matchMedia("(prefers-reduced-motion: reduce)").matches
        )
      ).toBe(false);
      for (let index = 0; index < TOUR_STEPS.length; index++) {
        const step = TOUR_STEPS[index];
        await select(page, index);
        const section = page.locator(`[data-tour-step="${step}"]`);
        await section
          .locator("video")
          .waitFor({ state: "attached", timeout: 5_000 });
        const source = expectedTourSources[step];
        await mediaGate.waitFor(source);
        expect(await section.locator("img").count()).toBe(0);
        // Abort the actual browser network request; never dispatch a synthetic
        // error or claim that a pending/failed still image successfully decoded.
        const failedRequest = page.waitForEvent("requestfailed", {
          predicate: request => new URL(request.url()).pathname === source,
          timeout: 5_000,
        });
        await mediaGate.abort(source);
        expect((await failedRequest).failure()?.errorText).toContain(
          "ERR_FAILED"
        );
        const still = section.getByRole("img", { name: "Wren", exact: true });
        await still.waitFor({ state: "attached", timeout: 5_000 });
        const expectedStill = expectedTourStills[step];
        expect(await still.getAttribute("src")).toBe(expectedStill);
        await mediaGate.waitFor(expectedStill);
        expect(await section.locator("video").count()).toBe(0);
        expect(await section.locator("img").count()).toBe(1);
        expect(await skip(page).isVisible()).toBe(true);
      }
    } finally {
      await mediaGate.release();
      await page.close();
    }
  });
  it("has six named keyboard-activated cards, current state, middot progress and persistent direct Skip", async () => {
    const page = await mount();
    try {
      expect(
        await page.getByRole("button", { name: /^Go to card \d: .+/ }).count()
      ).toBe(6);
      for (let i = 0; i < 6; i++) {
        const label = TOUR_COPY[TOUR_STEPS[i]].label;
        expect(label.trim()).not.toBe("");
        const dot = page.getByRole("button", {
          name: `Go to card ${i + 1}: ${label}`,
          exact: true,
        });
        expect(await dot.getAttribute("aria-label")).toBe(
          `Go to card ${i + 1}: ${label}`
        );
        // Navigate away first so Enter and Space each prove activation,
        // including on the initially selected first card.
        for (const key of ["Enter", "Space"]) {
          await select(page, (i + 1) % TOUR_STEPS.length);
          await dot.focus();
          await dot.press(key);
          await page.locator(`[data-tour-step="${TOUR_STEPS[i]}"]`).waitFor();
          expect(await dot.getAttribute("aria-current")).toBe("step");
        }
        for (let j = 0; j < TOUR_STEPS.length; j++) {
          expect(
            await page
              .getByRole("button", {
                name: `Go to card ${j + 1}: ${TOUR_COPY[TOUR_STEPS[j]].label}`,
                exact: true,
              })
              .getAttribute("aria-current")
          ).toBe(j === i ? "step" : null);
        }
        expect(await page.locator('[aria-live="polite"]').innerText()).toBe(
          `${i + 1} / 6 · ${label}`
        );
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
  it("renders the corrected copy without em dashes or old contrast phrases", async () => {
    const page = await mount();
    try {
      for (let i = 0; i < TOUR_STEPS.length; i++) {
        await select(page, i);
        const text = await page.locator("body").innerText();
        expect(text).not.toContain("\u2014");
        expect(text).not.toMatch(
          /practice,\s*not|context,\s*not|not a saved check-in/i
        );
      }
      await select(page, 1);
      expect(await page.locator("[data-tour-body]").innerText()).toContain(
        "This is a practice run. Your check-ins stay unchanged. It stays in this tab until you leave the tour."
      );
      await select(page, 2);
      for (const line of [
        "Pick up the thread. Return to your last next step.",
        "Start fresh. The old work stays safely held.",
        "Just check in. Name what you need now.",
      ]) {
        expect(await page.getByText(line, { exact: true }).isVisible()).toBe(
          true
        );
      }
      await select(page, 3);
      expect(
        await page
          .getByRole("heading", {
            name: "She remembers. She does not measure.",
            exact: true,
          })
          .isVisible()
      ).toBe(true);
      expect(await page.locator("[data-tour-body]").innerText()).toContain(
        "Wren keeps your context and holds no verdict."
      );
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
      await page.locator('[data-tour-step="intro"]').waitFor();
      expect(await page.locator("[data-tour-practice]").count()).toBe(0);
      await select(page, 1);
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
      await page.locator('[data-tour-step="intro"]').waitFor();
      await select(page, 1);
      await page.locator("[data-tour-practice]").waitFor();
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        tag + " amended"
      );
      expect(await page.locator("main").innerText()).toContain(
        "This is a practice run. Your check-ins stay unchanged. It stays in this tab until you leave the tour."
      );
    } finally {
      await page.close();
    }
  });
  it("opens Welcome after reloading every card and reopening from another route, with retained practice", async () => {
    const page = await mount();
    try {
      await page.evaluate(key => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            submitted: true,
            practice: {
              focus: "TOUR-ENTRY-retained",
              tasks: "",
              energy: "Low",
            },
          })
        );
      }, TOUR_PRACTICE_KEY);
      for (let index = 0; index < TOUR_STEPS.length; index++) {
        await select(page, index);
        await page.reload();
        await page.locator('[data-tour-step="intro"]').waitFor();
        expect(await page.locator("[data-tour-counter]").innerText()).toBe(
          "1 / 6 · Welcome"
        );
      }
      await select(page, 5);
      await page
        .getByRole("link", { name: "Explore the app guide", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Other app route", exact: true })
        .waitFor();
      await page.goBack();
      await page.locator('[data-tour-step="intro"]').waitFor();
      await select(page, 1);
      expect(await page.locator("[data-tour-practice]").innerText()).toContain(
        "TOUR-ENTRY-retained"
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
  it("continues from card five to the invite, then Starts in Today with both prices and a separate guide", async () => {
    const page = await mount();
    try {
      await select(page, 4);
      expect(
        await page.getByRole("button", { name: "Start →", exact: true }).count()
      ).toBe(0);
      expect(
        await page
          .getByRole("link", { name: "Start in Today →", exact: true })
          .count()
      ).toBe(0);
      await page
        .getByRole("button", { name: "Continue →", exact: true })
        .click();
      await page.locator('[data-tour-step="invite"]').waitFor();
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
