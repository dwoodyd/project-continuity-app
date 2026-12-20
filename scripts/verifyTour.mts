import "dotenv/config";
import { chromium, expect } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import {
  TOUR_COPY,
  TOUR_STEPS,
  TOUR_PRACTICE_KEY,
} from "../client/src/lib/tourModel";
import { COOKIE_NAME } from "../shared/const";

const base =
  process.env.VERIFY_BASE_URL ??
  process.env.MANUS_WEBDEV_TEST_BASE_URL ??
  "http://127.0.0.1:3000";
const out =
  process.env.VERIFY_OUTPUT_DIR ?? "/home/ubuntu/continuary-tour-verification";
const tag = `TOUR-ROUNDTRIP-${Date.now()}`;
mkdirSync(out, { recursive: true });
const report: Record<string, unknown> = {
  base,
  tag,
  realPhoneVerified: false,
  memberDataWrites: 0,
};
const blockedWrites: string[] = [];
const errors: string[] = [];
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    timezoneId: "America/Los_Angeles",
    colorScheme: "dark",
    serviceWorkers: "block",
  });
  // A compiled UI-only run has no database. Isolate the unchanged auth boundary,
  // not the tour/guide under test; no application bypass endpoint is installed.
  const fixtureAuth = process.env.VERIFY_FIXTURE_AUTH === "1";
  if (process.env.VERIFY_READONLY_MEMBER === "1") {
    const { getUserByOpenId } = await import("../server/db");
    const member = await getUserByOpenId(process.env.OWNER_OPEN_ID!);
    if (!member) throw new Error("Existing read-only member unavailable");
    const cookie = await new SignJWT({
      openId: member.openId,
      appId: process.env.VITE_APP_ID,
      name: member.name,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setExpirationTime("1h")
      .setJti(randomUUID())
      .sign(new TextEncoder().encode(process.env.JWT_SECRET));
    await context.addCookies([
      {
        name: COOKIE_NAME,
        value: cookie,
        url: base,
        httpOnly: true,
        secure: base.startsWith("https"),
        sameSite: "Lax",
      },
    ]);
    report.authentication =
      "existing member, read-only; browser mutations blocked";
  } else if (fixtureAuth)
    report.authentication =
      "isolated UI fixture; authentication itself not tested";
  else report.authentication = "public tour";

  await context.route("**/*", async route => {
    const request = route.request();
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
      blockedWrites.push(new URL(request.url()).pathname);
      return route.abort();
    }
    if (
      fixtureAuth &&
      new URL(request.url()).pathname.startsWith("/api/trpc/")
    ) {
      const names = decodeURIComponent(
        new URL(request.url()).pathname.slice("/api/trpc/".length)
      ).split(",");
      const responses = names.map(name => ({
        result: {
          data: {
            json:
              name === "auth.me"
                ? {
                    id: 1,
                    openId: "tour-ui-isolated",
                    name: "Tour UI",
                    role: "user",
                    hasRedeemedInvite: true,
                    createdAt: new Date().toISOString(),
                  }
                : name === "settings.getProfile"
                  ? {
                      userId: 1,
                      timezone: "America/Los_Angeles",
                      onboardingCompleted: true,
                      aiConsentGiven: true,
                      firstEngagementInviteSeen: true,
                      seenAbout: true,
                      createdAt: new Date().toISOString(),
                      dashboardPreferences: null,
                    }
                  : name === "beta.getMyStatus"
                    ? { hasAccess: true, hasRedeemedInvite: true }
                    : null,
          },
        },
      }));
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          new URL(request.url()).searchParams.has("batch")
            ? responses
            : responses[0]
        ),
      });
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    sessionStorage.setItem("splashShown", "1");
    sessionStorage.setItem("trial_banner_dismissed", "1");
    localStorage.setItem("continuary_visited", "1");
    localStorage.setItem("continuary_onboarded", "1");
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  page.on("pageerror", error => errors.push(error.message));
  const goTour = async () => {
    await page.goto(`${base}/tour`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await expect(page.locator('[data-tour-step="intro"]')).toBeVisible({
      timeout: 30_000,
    });
  };
  const choose = async (index: number) => {
    await page
      .getByRole("button", {
        name: `Go to card ${index + 1}: ${TOUR_COPY[TOUR_STEPS[index]].label}`,
        exact: true,
      })
      .click();
    await expect(
      page.locator(`[data-tour-step="${TOUR_STEPS[index]}"]`)
    ).toBeVisible();
    await expect(
      page.locator(`[data-tour-step="${TOUR_STEPS[index]}"]`).locator("..")
    ).toHaveCSS("opacity", "1");
  };
  await goTour();
  await expect(
    page.getByRole("button", { name: /^Go to card \d:/ })
  ).toHaveCount(6);
  const firstPaint: unknown[] = [];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await goTour();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("[data-tour-step]").locator("..")).toHaveCSS(
      "opacity",
      "1"
    );
    const geometry = await page
      .getByRole("button", { name: "Try one thing →", exact: true })
      .evaluate(button => {
        const rect = button.getBoundingClientRect();
        const footerTop = document
          .querySelector("[data-tour-counter]")!
          .parentElement!.getBoundingClientRect().top;
        return {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          footerTop,
          viewportHeight: innerHeight,
          scrollY,
          uncovered:
            document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2
            ) === button,
        };
      });
    if (
      geometry.scrollY !== 0 ||
      geometry.top < 0 ||
      geometry.bottom > geometry.footerTop ||
      geometry.right > width ||
      !geometry.uncovered
    )
      throw new Error(
        `First-paint CTA outside usable viewport: ${JSON.stringify({ width, ...geometry })}`
      );
    firstPaint.push({ width, ...geometry });
    await page.screenshot({
      path: resolve(out, `first-paint-${width}x844.png`),
      fullPage: false,
    });
  }
  report.firstPaintEntryCtaVisibleWithoutScroll = firstPaint;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await goTour();
  const releases: Array<() => void> = [];
  const mediaPattern = "**/api/media/*.mp4";
  await page.route(mediaPattern, async route => {
    await new Promise<void>(resolve => releases.push(resolve));
    await route.fallback();
  });
  try {
    for (const index of [1, 3]) {
      await choose(index);
      await expect.poll(() => releases.length).toBeGreaterThan(0);
      await expect(page.locator("[data-tour-step] img")).toHaveCount(0);
      await expect(page.locator("video")).toHaveAttribute("preload", "auto");
      if ((await page.locator("video").getAttribute("poster")) !== null)
        throw new Error("Tour still poster remained during buffering");
      await page.screenshot({
        path: resolve(out, `buffering-card-${index + 1}.png`),
        fullPage: true,
      });
      releases.splice(0).forEach(release => release());
      await expect
        .poll(
          () => page.locator("video").evaluate(video => video.currentTime),
          { timeout: 20_000 }
        )
        .toBeGreaterThan(0.25);
    }
    report.realBufferingHasNoStaleStillOrPoster = true;
  } finally {
    releases.splice(0).forEach(release => release());
    await page.unroute(mediaPattern);
  }
  const expectedMedia = [
    "continuary-wren-mobile-continuary-wren-letter-h264_2b65a882.mp4",
    "continuary-wren-mobile-wren_perched_doc_463f72f2_f5b7f8af.mp4",
    "continuary-wren-mobile-wren_hovers_thread_29c4964a.mp4",
    "continuary-wren-mobile-wren_hovers_journal_ef4ca92d.mp4",
    "continuary-wren-mobile-wren-weaving_b532984b.mp4",
    "continuary-wren-mobile-wren_hovering_archway_b1c86b40.mp4",
  ];
  const media: unknown[] = [];
  for (let index = 0; index < 6; index++) {
    await choose(index);
    await expect(
      page.getByRole("link", { name: "Skip tour and open Today", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      String(index + 1)
    );
    await expect(page.getByRole("progressbar")).toHaveAttribute(
      "aria-valuemax",
      "6"
    );
    await expect(page.locator("[data-tour-counter]")).toHaveText(
      `${index + 1} / 6 · ${TOUR_COPY[TOUR_STEPS[index]].label}`
    );
    await expect(
      page.getByRole("button", {
        name: `Go to card ${index + 1}: ${TOUR_COPY[TOUR_STEPS[index]].label}`,
        exact: true,
      })
    ).toHaveAttribute("aria-current", "step");
    const text = await page.locator("[data-tour-step]").innerText();
    if (text.includes("\u2014") || /practice, not|context, not/.test(text))
      throw new Error(`Tour copy regression on card ${index + 1}`);
    await expect
      .poll(() => page.locator("video").evaluate(video => video.currentTime), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0.25);
    const video = page.locator("video");
    if ((await video.getAttribute("poster")) !== null)
      throw new Error("Tour native poster remained");
    await expect(video).toHaveAttribute("preload", "auto");
    await expect(video).toHaveCSS("object-fit", "contain");
    const source = await video.evaluate(video => video.currentSrc);
    if (!source.endsWith(expectedMedia[index]))
      throw new Error(`Wrong tour scene on card ${index + 1}: ${source}`);
    const before = await video.evaluate(video => video.currentTime);
    await page.waitForTimeout(350);
    const after = await video.evaluate(video => video.currentTime);
    if (after <= before)
      throw new Error(`Tour clip did not advance on card ${index + 1}`);
    await expect(page.locator("[data-tour-step] img")).toHaveCount(0);
    media.push(
      await page.locator("video").evaluateAll(videos =>
        videos.map(video => ({
          src: video.currentSrc || video.src,
          time: video.currentTime,
          readyState: video.readyState,
        }))
      )
    );
    await page.screenshot({
      path: resolve(out, `desktop-card-${index + 1}.png`),
      fullPage: true,
    });
  }
  report.sixCardsInOrderWithSkipAndHonestProgress = true;
  report.media = media;
  report.sixDistinctContextMatchedClipsPlayingWithoutLoadingPosters = true;
  for (const key of ["Enter", "Space"]) {
    const control = page.getByRole("button", {
      name: "Go to card 3: Coming back is allowed",
      exact: true,
    });
    await choose(0);
    await control.focus();
    await control.press(key);
    await expect(page.locator('[data-tour-step="reentry"]')).toBeVisible();
  }
  await choose(4);
  await expect(
    page.getByRole("button", { name: "Start →", exact: true })
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Continue →", exact: true }).click();
  await expect(page.locator('[data-tour-step="invite"]')).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Start in Today →", exact: true })
  ).toHaveAttribute("href", "/");
  report.correctedCopyMiddotNamedKeyboardControlsAndContinue = true;
  await choose(1);
  await page
    .getByLabel("What is your primary focus today?", { exact: true })
    .fill(`${tag} focus`);
  await page
    .getByLabel("What tasks are on your mind?", { exact: true })
    .fill(`${tag} task`);
  await page.getByRole("button", { name: "Low", exact: true }).click();
  await page
    .getByRole("button", { name: "Try morning check-in", exact: true })
    .click();
  await expect(page.locator("[data-tour-practice]")).toContainText(
    `${tag} focus`
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-tour-step="intro"]')).toBeVisible();
  await choose(1);
  await expect(page.locator("[data-tour-practice]")).toContainText(
    `${tag} focus`
  );
  await expect(page.locator("[data-tour-practice]")).toContainText(
    `${tag} task`
  );
  await expect(page.locator("[data-tour-practice]")).toContainText("Low");
  await page
    .getByRole("button", { name: "Edit practice", exact: true })
    .click();
  await page
    .getByLabel("What is your primary focus today?", { exact: true })
    .fill(`${tag} amended`);
  await page
    .getByRole("button", { name: "Try morning check-in", exact: true })
    .click();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-tour-step="intro"]')).toBeVisible();
  await choose(1);
  await expect(page.locator("[data-tour-practice]")).toContainText(
    `${tag} amended`
  );
  report.taggedPracticeSubmitReloadAmendReloadReadback = true;
  await page.screenshot({
    path: resolve(out, "tagged-practice-readback.png"),
    fullPage: true,
  });

  for (let index = 0; index < 6; index++) {
    await choose(index);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-tour-step="intro"]')).toBeVisible();
    await expect(page.locator("[data-tour-counter]")).toHaveText(
      "1 / 6 · Welcome"
    );
  }
  await goTour();
  await choose(1);
  await expect(page.locator("[data-tour-practice]")).toContainText(
    `${tag} amended`
  );
  report.everyEntryAndAllSixReloadsOpenWelcomeWithPracticeRetained = true;

  for (let index = 0; index < 6; index++) {
    await goTour();
    await choose(index);
    await page
      .getByRole("link", { name: "Skip tour and open Today", exact: true })
      .click();
    await expect(page).toHaveURL(`${base}/`);
    if (
      (await page.evaluate(
        key => sessionStorage.getItem(key),
        TOUR_PRACTICE_KEY
      )) !== null
    )
      throw new Error("Skip retained practice");
  }
  report.skipAllSixDirectToTodayAndClearsPractice = true;
  await goTour();
  await choose(5);
  await expect(page.locator("main")).toContainText("$4.99");
  await expect(page.locator("main")).toContainText("$9.99");
  await page
    .getByRole("link", { name: "Start in Today →", exact: true })
    .click();
  await expect(page).toHaveURL(`${base}/`);
  report.startDirectToTodayWithBothPrices = true;
  await goTour();
  await choose(5);
  await page
    .getByRole("link", { name: "Explore the app guide", exact: true })
    .click();
  await expect(page).toHaveURL(`${base}/welcome#app-guide`);
  const existingReentry = page.getByRole("button", {
    name: "I know where I am — take me in",
    exact: true,
  });
  await expect(
    page.getByRole("heading", { name: "Your app guide", exact: true })
  ).toBeVisible({ timeout: 30_000 });
  if (await existingReentry.isVisible()) {
    await existingReentry.click();
    report.existingReentryDismissedWithItsSessionOnlyControl = true;
  }
  await expect(existingReentry).toHaveCount(0);
  const guideRect = await page.locator("#app-guide").boundingBox();
  if (!guideRect || guideRect.y < -80 || guideRect.y > 300)
    throw new Error(`Guide anchor did not come into view: ${guideRect?.y}`);
  await expect(page.locator("#app-guide")).toContainText("Knowledge Vault");
  await expect(page.locator("#app-guide")).toContainText("Knowledge Graph");
  await expect(page.locator("#app-guide")).toContainText("Restart Tax");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { name: "Your app guide", exact: true })
  ).toBeVisible();
  report.separateGuideDeepLinkAndHardReload = true;
  await page.screenshot({
    path: resolve(out, "app-guide.png"),
    fullPage: true,
  });

  const mobile: unknown[] = [];
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await goTour();
    for (let index = 0; index < 6; index++) {
      await choose(index);
      const layout = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        width: innerWidth,
        top: scrollY,
      }));
      if (layout.scroll > width || layout.top !== 0)
        throw new Error(
          `Mobile card ${index + 1} layout failure ${JSON.stringify(layout)}`
        );
      const skip = await page
        .getByRole("link", { name: "Skip tour and open Today", exact: true })
        .boundingBox();
      if (!skip || skip.y < 0 || skip.x + skip.width > width)
        throw new Error("Mobile Skip out of view");
      mobile.push({ width, card: index + 1, ...layout });
      if (width === 390)
        await page.screenshot({
          path: resolve(out, `mobile-card-${index + 1}.png`),
          fullPage: true,
        });
    }
  }
  report.mobileSixCardsNoOverflowAndTopEntry = mobile;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await choose(0);
  const animation = await page
    .locator("[data-tour-step]")
    .evaluate(
      element => getComputedStyle(element.parentElement!).animationName
    );
  if (animation !== "none")
    throw new Error(`Reduced motion animation remained: ${animation}`);
  report.reducedMotion = true;
  if (errors.length) throw new Error(`Page errors: ${errors.join("; ")}`);
  report.noPageErrors = true;
  report.blockedWrites = blockedWrites;
  writeFileSync(
    resolve(out, "result.json"),
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  report.pageErrors = errors;
  report.blockedWrites = blockedWrites;
  writeFileSync(
    resolve(out, "result.json"),
    JSON.stringify(report, null, 2) + "\n"
  );
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}

// The optional existing-member read creates a long-lived DB pool. All browser
// work and result writes are finished; terminate the CLI rather than leaving it open.
process.exit(process.exitCode || 0);
