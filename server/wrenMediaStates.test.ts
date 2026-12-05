import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { compile } from "tailwindcss";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { WREN_CLIPS, WREN_STILLS, WREN_TODAY_GREETING_MEDIA } from "../client/src/lib/wrenClips";

// Real React DOM components in Chromium, without DB/auth or any application routes.
// Install Chromium with `pnpm exec playwright install chromium` if no system browser exists.
const root = resolve(import.meta.dirname, "..");
vi.setConfig({ testTimeout: 30_000 });
let browser: Browser;
let bundle: string;
let css: string;

beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { TodayGreetingWren } from './client/src/components/TodayGreetingWren';
        import { IntroWrenScene } from './client/src/components/IntroWrenScene';
        const root = createRoot(document.getElementById('root'));
        window.renderWren = (kind, props) => root.render(kind === 'today'
          ? <><div style={{width:102,height:102}}><TodayGreetingWren {...props} /></div><button id="primary" onClick={() => window.primaryClicks++}>Continue today</button></>
          : <IntroWrenScene eyebrow="Continuary" title="The work is still here" body="Keep going at your own pace." {...props}><button id="primary" onClick={() => window.primaryClicks++}>Continue today</button></IntroWrenScene>);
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
  });
  bundle = result.outputFiles[0].text;
  const require = createRequire(import.meta.url);
  const tailwindRoot = resolve(dirname(require.resolve("tailwindcss")), "..");
  const projectCss = readFileSync(resolve(root, "client/src/index.css"), "utf8").replace(/^@import .*;$/gm, "");
  const compiler = await compile(`${readFileSync(resolve(tailwindRoot, "theme.css"), "utf8")}\n${readFileSync(resolve(tailwindRoot, "preflight.css"), "utf8")}\n${projectCss}\n@tailwind utilities;`);
  const sources = ["TodayGreetingWren.tsx", "IntroWrenScene.tsx", "WrenMediaStatus.tsx"].map(file => readFileSync(resolve(root, "client/src/components", file), "utf8")).join(" ");
  css = compiler.build([...new Set(sources.split(/[\s`"'{}]+/))]);
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
}, 30_000);

afterAll(async () => { await browser?.close(); });

type Kind = "today" | "intro";
async function mount(kind: Kind, mode = "pending", props: Record<string, unknown> = {}, width = 390) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  // Prevent real media delivery so event/policy/error paths are deterministic.
  await page.route("**/api/media/**", () => {});
  await page.route("http://wren.test/", route => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><div id="root"></div></body></html>' }));
  await page.goto("http://wren.test/");
  await page.addStyleTag({ content: css });
  await page.clock.install();
  await page.evaluate((initialMode) => {
    const w = window as any;
    w.mediaMode = initialMode;
    w.playCalls = [];
    w.loadCalls = [];
    w.pendingPlays = [];
    w.primaryClicks = 0;
    HTMLMediaElement.prototype.load = function () { w.loadCalls.push(this); };
    HTMLMediaElement.prototype.play = function () {
      w.playCalls.push(this);
      if (w.mediaMode === "blocked") return Promise.reject(new DOMException("Policy blocked playback", "NotAllowedError"));
      if (w.mediaMode === "unsupported") return Promise.reject(new DOMException("Unsupported media", "NotSupportedError"));
      if (w.mediaMode === "playing") {
        queueMicrotask(() => this.dispatchEvent(new Event("playing")));
        return Promise.resolve();
      }
      if (w.mediaMode === "resolved") return Promise.resolve();
      return new Promise((resolve, reject) => w.pendingPlays.push({ resolve, reject }));
    };
  }, mode);
  await page.addScriptTag({ content: bundle });
  await render(page, kind, props);
  return page;
}

async function render(page: Page, kind: Kind, props: Record<string, unknown> = {}) {
  await page.evaluate(({ kind, props }) => {
    (window as any).renderWren(kind, kind === "today" ? { clip: "popsHead", ...props } : { src: "/api/media/intro-first.mp4", ...props });
  }, { kind, props });
  await page.waitForSelector("[data-wren-media-state]");
}

const state = (page: Page) => page.locator("[data-wren-media-state]");
const waitState = async (page: Page, next: string) => {
  await page.waitForFunction(next => document.querySelector("[data-wren-media-state]")?.getAttribute("data-wren-media-state") === next, next);
};
const event = async (page: Page, type: string, selector = "video") => {
  await page.locator(selector).evaluate((element, type) => element.dispatchEvent(new Event(type)), type);
};
const setMode = async (page: Page, mode: string) => { await page.evaluate(mode => { (window as any).mediaMode = mode; }, mode); };

for (const kind of ["today", "intro"] as const) {
  describe(`${kind} real media component`, () => {
    it("reserves its frame during branded loading and keeps the primary action usable", async () => {
      const page = await mount(kind);
      try {
        await waitState(page, "loading");
        expect(await page.getByRole("status").textContent()).toContain("Loading video");
        expect(await page.getByRole("button", { name: /Play|Retry/ }).count()).toBe(0);
        const frame = await page.locator("video").boundingBox();
        const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
        expect(frame?.height).toBe(kind === "today" ? 102 : 14 * rem);
        if (kind === "today") expect(frame?.width).toBe(102);
        else {
          const title = await page.getByRole("heading").boundingBox();
          expect(title!.y).toBeGreaterThanOrEqual(frame!.y + frame!.height);
        }
        const before = await state(page).boundingBox();
        await page.locator("#primary").click();
        expect(await page.evaluate(() => (window as any).primaryClicks)).toBe(1);
        await event(page, "playing");
        await waitState(page, "playing");
        expect(await page.getByRole("status").count()).toBe(0);
        expect(await state(page).boundingBox()).toEqual(before);
      } finally { await page.close(); }
    });

    it("shows a keyboard-accessible Lucide Play on blocked autoplay and resumes paused playback", async () => {
      const page = await mount(kind, "blocked");
      try {
        await waitState(page, "paused");
        const play = page.getByRole("button", { name: "Play Wren video" });
        expect(await play.locator("svg.lucide-play").count()).toBe(1);
        expect(await page.getByRole("button", { name: "Retry video" }).count()).toBe(0);
        await setMode(page, "playing");
        await play.focus();
        await page.keyboard.press("Enter");
        await waitState(page, "playing");
        expect(await play.count()).toBe(0);
        await event(page, "pause");
        await waitState(page, "paused");
        await play.click();
        await waitState(page, "playing");
      } finally { await page.close(); }
    });

    it("only clears loading on playing, buffers calmly, and offers a real retry on a stalled request", async () => {
      const page = await mount(kind, "resolved");
      try {
        await waitState(page, "loading");
        await event(page, "loadedmetadata");
        await event(page, "canplay");
        expect(await state(page).getAttribute("data-wren-media-state")).toBe("loading");
        await event(page, "playing");
        await waitState(page, "playing");
        await event(page, "waiting");
        await waitState(page, "loading");
        await page.clock.fastForward(15_100);
        await waitState(page, "failed");
        expect(await page.getByRole("button", { name: "Retry video" }).count()).toBe(1);
      } finally { await page.close(); }
    });

    it("remounts and reloads on Retry even if both video and poster failed", async () => {
      const page = await mount(kind);
      try {
        const original = await page.locator("video").elementHandle();
        const originalSource = await page.locator("source").getAttribute("src");
        const before = await state(page).boundingBox();
        await event(page, "error", "source");
        await waitState(page, "failed");
        const expectedPoster = kind === "today" ? WREN_STILLS.siliconeNeutral : WREN_STILLS.evidenceCleanPoster;
        expect(await page.locator("img").getAttribute("src")).toBe(expectedPoster);
        await event(page, "error", "img");
        expect(await page.locator("img").count()).toBe(0);
        await page.locator("#primary").click();
        expect(await page.evaluate(() => (window as any).primaryClicks)).toBe(1);
        await setMode(page, "playing");
        await page.getByRole("button", { name: "Retry video" }).click();
        await waitState(page, "playing");
        expect(await original!.evaluate(element => element.isConnected)).toBe(false);
        expect(await page.evaluate(() => (window as any).loadCalls.length)).toBe(2);
        expect(await page.locator("source").getAttribute("src")).toBe(originalSource);
        expect(await state(page).boundingBox()).toEqual(before);
        expect(await page.locator("video").evaluate((video: HTMLVideoElement) => ({ loop: video.loop, muted: video.muted, inline: video.playsInline, autoplay: video.autoplay }))).toEqual({ loop: true, muted: true, inline: true, autoplay: true });
      } finally { await page.close(); }
    });

    it("resets failure on source changes and ignores stale playback promise rejections", async () => {
      const page = await mount(kind);
      try {
        const original = await page.locator("video").elementHandle();
        await event(page, "error");
        await waitState(page, "failed");
        const nextProps = kind === "today" ? { clip: "holdingOrb", fallbackStill: "siliconeMemory" } : { src: "/api/media/intro-next.mp4", poster: "/api/media/intro-next.jpg" };
        await render(page, kind, nextProps);
        await waitState(page, "loading");
        expect(await original!.evaluate(element => element.isConnected)).toBe(false);
        expect(await page.locator("source").getAttribute("src")).toBe(kind === "today" ? WREN_CLIPS.holdingOrb : "/api/media/intro-next.mp4");
        await original!.evaluate(element => {
          element.dispatchEvent(new Event("playing"));
          element.dispatchEvent(new Event("pause"));
          element.dispatchEvent(new Event("error"));
          element.querySelector("source")?.dispatchEvent(new Event("error"));
        });
        await page.evaluate(() => (window as any).pendingPlays[0].reject(new DOMException("Old policy error", "NotAllowedError")));
        expect(await state(page).getAttribute("data-wren-media-state")).toBe("loading");
        await event(page, "playing");
        await waitState(page, "playing");
      } finally { await page.close(); }
    });

    it("treats an unsupported media play rejection as failure, not an autoplay block", async () => {
      const page = await mount(kind, "unsupported");
      try {
        await waitState(page, "failed");
        expect(await page.getByRole("button", { name: "Retry video" }).count()).toBe(1);
        expect(await page.getByRole("button", { name: "Play Wren video" }).count()).toBe(0);
      } finally { await page.close(); }
    });
  });
}

it("preserves all three Today identities and exact 102px dimensions during rotation", async () => {
  const page = await mount("today", "playing");
  try {
    for (const assignment of Object.values(WREN_TODAY_GREETING_MEDIA)) {
      await render(page, "today", assignment);
      await page.waitForFunction(src => document.querySelector("source")?.getAttribute("src") === src, WREN_CLIPS[assignment.clip]);
      await waitState(page, "playing");
      expect(await page.locator("video").getAttribute("poster")).toBe(WREN_STILLS[assignment.fallbackStill]);
      const box = await page.locator("video").boundingBox();
      expect({ width: box?.width, height: box?.height }).toEqual({ width: 102, height: 102 });
    }
  } finally { await page.close(); }
});

for (const variant of ["standard", "return"] as const) {
  it(`keeps ${variant} Intro desktop height unchanged and primary actions unobstructed on failure`, async () => {
    const page = await mount("intro", "pending", { variant }, 1280);
    try {
      const before = await state(page).boundingBox();
      expect(before?.height).toBeCloseTo(844 * (variant === "return" ? 0.78 : 0.72), 1);
      await event(page, "error");
      await waitState(page, "failed");
      expect(await state(page).boundingBox()).toEqual(before);
      await page.locator("#primary").click();
      expect(await page.evaluate(() => (window as any).primaryClicks)).toBe(1);
      await setMode(page, "playing");
      await page.getByRole("button", { name: "Retry video" }).click();
      await waitState(page, "playing");
      expect(await state(page).boundingBox()).toEqual(before);
    } finally { await page.close(); }
  });
}
