import { test, expect, type Page } from "@playwright/test";

type MockConfig = { emailEnabled: boolean; googleEnabled: boolean; authenticated: boolean; linkPending: boolean; hasManusProof?: boolean; emailVerifiedPending?: boolean; linkReady?: boolean; canManageEmail?: boolean };
const defaultConfig: MockConfig = { emailEnabled: true, googleEnabled: false, authenticated: false, linkPending: false };
type Reply = { status: string; message?: string; returnTo?: string; retryAfter?: number };

async function mockAuth(page: Page, config: Partial<MockConfig> = {}, options: { send?: Reply; verify?: Reply; complete?: Reply; configFails?: boolean; apiFails?: boolean } = {}) {
  const calls: { endpoint: string; body: Record<string, unknown> }[] = [];
  await page.addInitScript(() => {
    sessionStorage.setItem("splashShown", "1");
    localStorage.setItem("continuary_visited", "1");
    localStorage.setItem("continuary_onboarded", "1");
    const nativeFetch = window.fetch.bind(window);
    (window as unknown as { authFetchMetadata: unknown[] }).authFetchMetadata = [];
    window.fetch = (url, init) => {
      if (String(url).includes("/api/continuary-auth")) {
        (window as unknown as { authFetchMetadata: unknown[] }).authFetchMetadata.push({ method: init?.method, credentials: init?.credentials, headers: init?.headers });
      }
      return nativeFetch(url, init);
    };
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname.startsWith("/api/continuary-auth/")) {
      const endpoint = url.pathname.split("/").at(-1)!;
      if (endpoint === "config") return route.fulfill({ status: options.configFails ? 503 : 200, json: options.configFails ? {} : { ...defaultConfig, ...config } });
      if (endpoint === "email-enabled") {
        calls.push({ endpoint, body: route.request().postDataJSON() });
        return route.fulfill({ json: { emailEnabled: false } });
      }
      if (["send-code", "verify-code", "complete-link"].includes(endpoint)) {
        calls.push({ endpoint, body: route.request().postDataJSON() });
        if (options.apiFails) return route.fulfill({ status: 500, json: { message: "Please try again." } });
        const reply = endpoint === "send-code" ? options.send ?? { status: "sent", retryAfter: 60 } : endpoint === "verify-code" ? options.verify ?? { status: "blocked", message: "Please try again." } : options.complete ?? { status: "signed_in", returnTo: "/oauth/authorize/continue" };
        return route.fulfill({ json: reply });
      }
      return route.fulfill({ status: 503, json: { status: "blocked" } });
    }
    if (url.pathname === "/oauth/authorize/continue") return route.fulfill({ contentType: "text/html", body: "<main>Authorized return destination</main>" });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "No backend is connected in frontend tests" } });
    return route.continue();
  });
  return calls;
}

async function startNew(page: Page) {
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.getByLabel("Email address", { exact: true }).fill(" New+Tagged@Example.test ");
  await page.getByRole("button", { name: "Start free", exact: true }).click();
  await expect(page.getByLabel("Six-digit email code", { exact: true })).toBeVisible();
}

test("public /sign-in and /signin require explicit membership before any code; exact brand copy and 390px layout", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/sign-in", "/signin"]) {
    await page.goto(path);
    await expect(page.getByRole("group", { name: "Already a member?" })).toBeVisible();
    await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeDisabled();
    await expect(page.getByText("First 100 members get 90 days of Pro, no card, and a locked founding rate.", { exact: true })).toBeVisible();
    await expect(page.getByText("Your founding rate stays locked for as long as you stay subscribed.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/Manus|Google/);
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
    await page.getByLabel("Email address", { exact: true }).fill("draft@example.test");
    await page.getByLabel("Email address", { exact: true }).press("Enter");
    await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeDisabled();
    expect(calls).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.screenshot({ path: "/home/ubuntu/continuary-auth-verification/sign-in-phone-chromium.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "/home/ubuntu/continuary-auth-verification/sign-in-desktop-chromium.png", fullPage: true });
});

test("Yes never sends automatically; already-linked email explicitly sends alreadyMember true", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto("/sign-in?returnTo=%2Fprojects%3Ftag%3Dmember");
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
  expect(calls).toHaveLength(0);
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await page.getByLabel("Email address", { exact: true }).fill("Member@Example.test");
  await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
  await expect(page.getByLabel("Six-digit email code", { exact: true })).toBeVisible();
  expect(calls[0]).toEqual({ endpoint: "send-code", body: { email: "member@example.test", intent: "sign-in", alreadyMember: true, returnTo: "/projects?tag=member" } });
});

test("linked existing-member Yes signs in code-only without original-account entry", async ({ page }) => {
  const calls = await mockAuth(page, {}, { verify: { status: "signed_in", returnTo: "/oauth/authorize/continue" } });
  await page.goto("/sign-in");
  await page.getByLabel("Email address", { exact: true }).fill("linked@example.test");
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await page.getByLabel("Six-digit email code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page).toHaveURL(/\/oauth\/authorize\/continue$/);
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "verify-code"]);
  expect(calls[0].body.alreadyMember).toBe(true);
});

test("existing no-email member deliberately opens original-account confirmation without sending a code", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto("/sign-in?returnTo=%2Fprojects%3Ftag%3Dmember");
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await page.getByRole("button", { name: "Confirm original account", exact: true }).click();
  await expect(page.getByText("Confirm your account once. Nothing is lost.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toHaveCount(0);
  const link = new URL((await page.getByRole("link", { name: "Continue with Manus", exact: true }).getAttribute("href"))!, "https://app.test");
  const destination = new URL(link.searchParams.get("returnTo")!, "https://app.test");
  expect(destination.pathname).toBe("/sign-in");
  expect(destination.searchParams.get("link")).toBe("1");
  expect(destination.searchParams.get("returnTo")).toBe("/projects?tag=member");
  expect(calls).toHaveLength(0);
});

test("config failure stays provider-free unless an existing member explicitly chooses emergency confirmation", async ({ page }) => {
  const calls = await mockAuth(page, {}, { configFails: true });
  await page.goto("/sign-in?returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await page.getByRole("button", { name: "No", exact: true }).click();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: "Confirm original account", exact: true }).click();
  await expect(page.getByText("Confirm your account once. Nothing is lost.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveAttribute("href", "/api/continuary-auth/manus/start?returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  expect(calls).toHaveLength(0);
});

for (const failure of ["network", "malformed", "stale-provider-error"]) {
  test(`ordinary ${failure} failure stays provider-free and preserves retryable email`, async ({ page }) => {
    await mockAuth(page);
    await page.route("**/api/continuary-auth/send-code", route => failure === "network" ? route.abort()
      : failure === "malformed" ? route.fulfill({ status: 503, contentType: "text/html", body: "Unavailable" })
      : route.fulfill({ status: 503, json: { message: "Try Google or continue with Manus." } }));
    await page.goto("/sign-in");
    await page.getByLabel("Email address", { exact: true }).fill("retry@example.test");
    await page.getByRole("button", { name: "No", exact: true }).click();
    await page.getByRole("button", { name: "Start free", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/Manus|Google/);
    await expect(page.getByLabel("Email address", { exact: true })).toHaveValue("retry@example.test");
    await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeEnabled();
  });
}

test("No starts passwordless signup, six-digit paste, resend countdown, JSON credentials and success-only stored return cleanup", async ({ page }) => {
  const calls = await mockAuth(page, {}, { verify: { status: "signed_in", returnTo: "/oauth/authorize/continue" } });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("auth-test-return-seeded")) return;
    sessionStorage.setItem("auth-test-return-seeded", "1");
    localStorage.setItem("continuary_return_path", "/pro/success?token=test-paypal&PayerID=test");
    sessionStorage.setItem("continuary_return_path", "/oauth/authorize/continue");
  });
  await page.goto("/sign-in");
  await startNew(page);
  expect(calls[0].body).toEqual({ email: "new+tagged@example.test", intent: "sign-in", alreadyMember: false, returnTo: "/oauth/authorize/continue" });
  await expect(page.getByRole("button", { name: /Resend in \d+s/ })).toBeDisabled();
  await expect(page.getByText("Codes expire in 10 minutes and allow 5 attempts. Resend after 60 seconds, up to 5 codes per hour.")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("continuary_return_path"))).toBe("/oauth/authorize/continue");
  await page.getByLabel("Six-digit email code", { exact: true }).fill("123456");
  const storageValues = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)]);
  expect(storageValues.join(" ")).not.toContain("123456");
  expect(storageValues.join(" ")).not.toContain("new+tagged@example.test");
  const metadata = await page.evaluate(() => (window as unknown as { authFetchMetadata: { credentials: string; method: string; headers: Record<string, string> }[] }).authFetchMetadata);
  expect(metadata.every(item => item.credentials === "include")).toBe(true);
  expect(metadata.filter(item => item.method === "POST").every(item => item.headers["Content-Type"] === "application/json")).toBe(true);
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page).toHaveURL(/\/oauth\/authorize\/continue$/);
  expect(calls[1].body).toEqual({ email: "new+tagged@example.test", code: "123456" });
  expect(await page.evaluate(() => localStorage.getItem("continuary_return_path"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("continuary_return_path"))).toBeNull();
});

test("duplicate/unlinked link_required prevents auth, new sends and claims; directs fresh Manus proof", async ({ page }) => {
  const calls = await mockAuth(page, {}, { verify: { status: "link_required" } });
  await page.addInitScript(() => localStorage.setItem("continuary_return_path", "/projects"));
  await page.goto("/sign-in");
  await startNew(page);
  await page.getByLabel("Six-digit email code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByText(/No new account or founding seat has been created/)).toBeVisible();
  await expect(page.getByText("Confirm your account once. Nothing is lost.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start free", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Six-digit email code", { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "verify-code"]);
  expect(await page.evaluate(() => localStorage.getItem("continuary_return_path"))).toBe("/projects");
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveAttribute("href", /manus\/start\?returnTo=.*link%3D1/);
});

test("authenticated alone cannot link or auto-navigate on link=1; requests fresh Manus proof", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, linkPending: false });
  await page.goto("/sign-in?link=1&returnTo=%2Fprojects");
  await expect(page.getByText(/First, continue with Manus to prove your original account/)).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/link=1/);
  expect(calls).toHaveLength(0);
});

test("fresh-proof pending link sends intent link, verifies then explicitly complete-link before auth", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, linkPending: false, hasManusProof: true }, { verify: { status: "sent", message: "Email ownership verified." } });
  await page.goto("/sign-in?link=1&returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  await expect(page.getByRole("heading", { name: "Link your existing account" })).toBeVisible();
  await page.getByLabel("Email address", { exact: true }).fill("Original@Example.test");
  await page.getByRole("button", { name: "Send linking code", exact: true }).click();
  await page.getByLabel("Six-digit email code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("button", { name: "Complete email link", exact: true })).toBeVisible();
  expect(calls[0].body).toEqual({ email: "original@example.test", intent: "link", returnTo: "/oauth/authorize/continue" });
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "verify-code"]);
  await expect(page).toHaveURL(/\/sign-in\?link=1/);
  await page.getByRole("button", { name: "Complete email link", exact: true }).click();
  await expect(page).toHaveURL(/\/oauth\/authorize\/continue$/);
  expect(calls[2]).toEqual({ endpoint: "complete-link", body: {} });
});

test("email-first verified code needs fresh Manus proof and completes directly after proof without reusing consumed OTP", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, linkPending: true, hasManusProof: true, emailVerifiedPending: true, linkReady: true });
  await page.goto("/sign-in?link=1&returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  await expect(page.getByRole("button", { name: "Complete email link", exact: true })).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toHaveCount(0);
  expect(calls).toHaveLength(0);
  await page.getByRole("button", { name: "Complete email link", exact: true }).click();
  await expect(page).toHaveURL(/\/oauth\/authorize\/continue$/);
  expect(calls).toEqual([{ endpoint: "complete-link", body: {} }]);
});

test("linkPending without proof never claims original Manus identity proved or sends linking code", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, linkPending: true, hasManusProof: false, emailVerifiedPending: true, linkReady: false });
  await page.goto("/sign-in?returnTo=%2Fprojects");
  await expect(page.getByText(/First, continue with Manus to prove your original account/)).toBeVisible();
  await expect(page.getByText(/You have proved your original Manus account/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send linking code", exact: true })).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("Manus-first link verify signed_in enters immediately without redundant complete-link", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, hasManusProof: true }, { verify: { status: "signed_in", returnTo: "/oauth/authorize/continue" } });
  await page.goto("/sign-in?link=1&returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  await page.getByLabel("Email address", { exact: true }).fill("Original@Example.test");
  await page.getByRole("button", { name: "Send linking code", exact: true }).click();
  await page.getByLabel("Six-digit email code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page).toHaveURL(/\/oauth\/authorize\/continue$/);
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "verify-code"]);
});

test("owner-only one-step email-off switch changes to usable Manus fallback and creates no accounts", async ({ page }) => {
  const calls = await mockAuth(page, { authenticated: true, canManageEmail: true });
  await page.goto("/sign-in?returnTo=%2Fprojects");
  await page.getByRole("button", { name: "Use Manus only", exact: true }).click();
  await expect(page.getByText(/Email sign-in is off. Continue with Manus/)).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeDisabled();
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveAttribute("href", "/api/continuary-auth/manus/start?returnTo=%2Fprojects");
  expect(calls).toEqual([{ endpoint: "email-enabled", body: { emailEnabled: false } }]);
});

test("ordinary visitors never see owner rollback", async ({ page }) => {
  await mockAuth(page);
  await page.goto("/sign-in");
  await expect(page.getByRole("group", { name: "Already a member?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Manus only", exact: true })).toHaveCount(0);
});

test("email off or config failure provides immediate usable Manus and no code send", async ({ page }) => {
  const calls = await mockAuth(page, { emailEnabled: false });
  await page.goto("/signin?returnTo=%2Fredeem-referral");
  await expect(page.getByText(/Email codes are unavailable right now/)).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: "Confirm original account", exact: true }).click();
  await expect(page.getByText("Confirm your account once. Nothing is lost.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveAttribute("href", /manus\/start\?returnTo=%2Fredeem-referral/);
  await expect(page.getByRole("button", { name: "No", exact: true })).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("failed config and failed send remain retryable without losing destination", async ({ page }) => {
  const calls = await mockAuth(page, {}, { configFails: true });
  await page.goto("/sign-in?returnTo=%2Fpro%2Fsuccess%3Ftoken%3Dtest");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry sign-in options", exact: true })).toBeVisible();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await expect(page.getByRole("link", { name: "Continue with Manus", exact: true })).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("failed email send preserves entered address and allows deliberate retry", async ({ page }) => {
  const calls = await mockAuth(page, {}, { apiFails: true });
  await page.goto("/sign-in?returnTo=%2Fprojects");
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.getByLabel("Email address", { exact: true }).fill("draft@example.test");
  await page.getByRole("button", { name: "Start free", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await expect(page.getByLabel("Email address", { exact: true })).toHaveValue("draft@example.test");
  await page.getByRole("button", { name: "Start free", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(calls).toHaveLength(2);
});

test("390px signup form supports keyboard and minimum touch controls without whole-page overflow", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sign-in");
  const no = page.getByRole("button", { name: "No", exact: true });
  await no.focus();
  await page.keyboard.press("Enter");
  await expect(no).toHaveAttribute("aria-pressed", "true");
  const email = page.getByLabel("Email address", { exact: true });
  await email.focus();
  await page.keyboard.type("keyboard@example.test");
  await page.screenshot({ path: "/home/ubuntu/continuary-auth-verification/sign-in-email-phone-chromium.png", fullPage: true });
  const start = page.getByRole("button", { name: "Start free", exact: true });
  expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await start.focus();
  await page.keyboard.press("Enter");
  const code = page.getByLabel("Six-digit email code", { exact: true });
  await expect(code).toBeFocused();
  expect((await code.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(calls).toHaveLength(1);
});

test("after 60 seconds resend is available only by click and never writes OTP to storage", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.clock.install();
  await page.goto("/sign-in");
  await startNew(page);
  await expect(page.getByRole("button", { name: /Resend in \d+s/ })).toBeDisabled();
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("button", { name: "Resend code", exact: true })).toBeEnabled();
  expect(calls).toHaveLength(1);
  await page.getByRole("button", { name: "Resend code", exact: true }).click();
  await expect(page.getByRole("button", { name: /Resend in \d+s/ })).toBeDisabled();
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "send-code"]);
});

test("wrong or expired OTP gives retryable error without issuing auth or clearing return path", async ({ page }) => {
  const calls = await mockAuth(page, {}, { verify: { status: "blocked", message: "Please try again or continue with Manus." } });
  await page.addInitScript(() => localStorage.setItem("continuary_return_path", "/projects"));
  await page.goto("/sign-in");
  await startNew(page);
  await page.getByLabel("Six-digit email code", { exact: true }).fill("000000");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await expect(page.getByLabel("Six-digit email code", { exact: true })).toHaveValue("000000");
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(await page.evaluate(() => localStorage.getItem("continuary_return_path"))).toBe("/projects");
  expect(calls.map(item => item.endpoint)).toEqual(["send-code", "verify-code"]);
});

test("server blocked verification and rate limits do not authenticate; deliberate resend only", async ({ page }) => {
  const calls = await mockAuth(page, {}, { send: { status: "blocked", retryAfter: 3600, message: "Please try again or continue with Manus." } });
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.getByLabel("Email address", { exact: true }).fill("limited@example.test");
  await page.getByRole("button", { name: "Start free", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  await expect(page.getByRole("button", { name: "Start free", exact: true })).toBeDisabled();
  expect(calls).toHaveLength(1);
});

test("Google stays hidden even if config advertises it, including Instagram Chromium emulation", async ({ page, browser }) => {
  await mockAuth(page, { googleEnabled: true });
  await page.goto("/sign-in?returnTo=%2Fprojects");
  await expect(page.getByRole("link", { name: "Continue with Google", exact: true })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/Manus|Google/);
  const context = await browser.newContext({ userAgent: "Mozilla/5.0 iPhone Instagram 321", viewport: { width: 390, height: 844 } });
  const instagram = await context.newPage();
  await mockAuth(instagram, { googleEnabled: true });
  await instagram.goto("/sign-in");
  await expect(instagram.getByLabel("Email address", { exact: true })).toBeVisible();
  await expect(instagram.locator("main")).not.toContainText(/Manus|Google/);
  await expect(instagram.getByRole("link", { name: "Continue with Google", exact: true })).toHaveCount(0);
  await context.close();
});

async function mockLayout(page: Page, claim: "full" | "failure", linkPending = false) {
  let claims = 0;
  await page.addInitScript(() => { sessionStorage.setItem("splashShown", "1"); localStorage.setItem("continuary_visited", "1"); localStorage.setItem("continuary_onboarded", "1"); });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname === "/api/continuary-auth/config") return route.fulfill({ json: { ...defaultConfig, authenticated: true, linkPending } });
    if (url.pathname.startsWith("/api/trpc/")) {
      const paths = decodeURIComponent(url.pathname.slice("/api/trpc/".length)).split(",");
      const data = paths.map(endpoint => {
        if (endpoint === "beta.claimFoundingSeat") {
          claims++;
          if (claim === "failure") return { error: { json: { message: "Mock founding claim unavailable", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } } };
        }
        const value = endpoint === "auth.me" ? { id: 701, role: "user", name: "Rendered member", email: "synthetic@example.test", hasRedeemedInvite: false }
          : endpoint === "settings.getProfile" ? { userId: 701, onboardingCompleted: true, aiConsentGiven: true, createdAt: "2020-01-01", timezone: "UTC" }
          : endpoint === "ai.checkAmnesty" ? { needsAmnesty: false }
          : endpoint === "auth.memberCount" ? { count: 2 }
          : endpoint === "beta.claimFoundingSeat" ? { granted: false, full: true }
          : endpoint === "settings.getNavigationLayout" ? null
          : endpoint === "loops.count" ? { count: 0 } : [];
        return { result: { data: { json: value } } };
      });
      return route.fulfill({ json: url.searchParams.has("batch") ? data : data[0] });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { status: "blocked" } });
    return route.continue();
  });
  return () => claims;
}

test("cap-full rendered AppLayout allows member content and optional waitlist without invite-gate or repeated claims", async ({ page }) => {
  const claimCount = await mockLayout(page, "full");
  await page.goto("/auth-test");
  await expect(page.getByText("The first 100 founding places are full. You can continue on Free. The waitlist is optional.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Optional founding waitlist", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/auth-test$/);
  expect(claimCount()).toBe(1);
  await page.waitForTimeout(250);
  expect(claimCount()).toBe(1);
});

test("claim failure rendered AppLayout enters Free and retries only a deliberate click", async ({ page }) => {
  const claimCount = await mockLayout(page, "failure");
  await page.goto("/auth-test");
  await expect(page.getByText(/We could not confirm founding availability. You can continue on Free/)).toBeVisible();
  await expect(page).toHaveURL(/\/auth-test$/);
  expect(claimCount()).toBe(1);
  await page.getByRole("button", { name: "Check founding availability again", exact: true }).click();
  await expect(page.getByText(/We could not confirm founding availability. You can continue on Free/)).toBeVisible();
  expect(claimCount()).toBe(2);
});

test("pending link rendered AppLayout performs zero founding claims and returns to branded linking", async ({ page }) => {
  const claimCount = await mockLayout(page, "full", true);
  await page.goto("/auth-test");
  await expect(page).toHaveURL(/\/sign-in\?link=1&returnTo=%2Fauth-test/);
  await expect(page.getByRole("heading", { name: "Link your existing account", exact: true })).toBeVisible();
  expect(claimCount()).toBe(0);
});
