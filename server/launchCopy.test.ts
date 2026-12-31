import { beforeEach, describe, expect, it, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { hasActiveFoundingTrial } from "../client/src/lib/foundingTrialDisplay";

const state = vi.hoisted(() => ({ slots: undefined as { remaining: number } | undefined, loading: false, user: null as any, status: undefined as any }));
vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  Link: ({ href, children, ...props }: any) => createElement("a", { href, ...props }, children),
}));
vi.mock("../client/src/lib/trpc", () => ({ trpc: {
  founding: { slots: { useQuery: () => ({ data: state.slots, isLoading: state.loading }) } },
  waitlist: { join: { useMutation: () => ({ isPending: false, mutate: vi.fn() }) } },
  paypal: { status: { useQuery: () => ({ data: state.status, isLoading: false }) }, createSubscription: { useMutation: () => ({ isPending: false }) }, cancelSubscription: { useMutation: () => ({}) } },
  useUtils: () => ({ paypal: { status: { invalidate: vi.fn() } } }),
} }));
vi.mock("../client/src/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("../client/src/components/PageMeta", () => ({ PageMeta: () => null }));
vi.mock("../server/db", () => ({ getDb: vi.fn() }));
import ApplyPage from "../client/src/pages/ApplyPage";
import WaitlistPage from "../client/src/pages/WaitlistPage";
import ProPage from "../client/src/pages/ProPage";
import { buildInviteCodeEmail, buildApplicationConfirmationEmail } from "./_core/email";
import { buildTrialReminderEmail } from "./trialReminder";

const SUPPORT = "First 100 members get 90 days of Pro, no card, and a locked founding rate.";
const RATE = "Your founding rate stays locked for as long as you stay subscribed.";
const source = (path: string) => readFileSync(path, "utf8");

beforeEach(() => { vi.stubGlobal("React", React); state.slots = undefined; state.loading = false; state.user = null; state.status = undefined; });

describe("truthful founding trial display", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  const future = "2027-01-01T12:00:00Z";
  it.each([
    ["active founder", { isFoundingMember: true, betaEndDate: future }, true],
    ["nonfounding legacy trial", { isFoundingMember: false, betaEndDate: future }, false],
    ["expired founder", { isFoundingMember: true, betaEndDate: "2026-01-01" }, false],
    ["expiry boundary", { isFoundingMember: true, betaEndDate: new Date(now) }, false],
    ["no confirmed expiry", { isFoundingMember: true }, false],
    ["invalid expiry", { isFoundingMember: true, betaEndDate: "invalid" }, false],
    ["Pro trial entitlement", { isFoundingMember: true, isPro: true, billingStatus: "trialing_no_card", betaEndDate: future }, true],
    ["active subscription", { isFoundingMember: true, billingStatus: "active", betaEndDate: future }, false],
    ["canonical trial date", { isFoundingMember: true, trialEndsAt: future }, true],
  ])("handles %s", (_name, status, expected) => {
    expect(hasActiveFoundingTrial(status as any, now)).toBe(expected);
  });
  it("uses the predicate in Home, Settings and founding invitation", () => {
    for (const path of ["client/src/pages/Home.tsx", "client/src/pages/SettingsPage.tsx", "client/src/components/FoundingRateInvite.tsx"]) expect(source(path)).toContain("hasActiveFoundingTrial");
  });
});

describe("rendered public free entry", () => {
  it.each([ ["loading", undefined, true], ["unknown", undefined, false], ["available", { remaining: 5 }, false], ["full", { remaining: 0 }, false] ])("keeps Start free in /apply when %s", (_label, slots, loading) => {
    state.slots = slots as any; state.loading = loading as boolean;
    const html = renderToStaticMarkup(createElement(ApplyPage));
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain(">Start free</a>");
    expect(html).toContain(SUPPORT);
    expect(html).toContain(RATE);
    expect(html).toContain('href="/invite-gate"');
    expect(html).toContain('href="/redeem-referral"');
    expect(html).not.toContain("Submit application");
    if (slots && (slots as any).remaining === 0) expect(html).toContain("Optional founding waitlist");
  });
  it("keeps waitlist optional with immediate free sign-in", () => {
    const html = renderToStaticMarkup(createElement(WaitlistPage));
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("Start free");
    expect(html).toContain("Joining this list is optional");
    expect(source("client/src/pages/WaitlistPage.tsx")).not.toContain("A confirmation has been sent");
  });
  it("never submits launch users into the application queue", () => {
    expect(source("client/src/pages/ApplyPage.tsx")).not.toContain("applications.submit");
    expect(source("client/src/pages/OnboardingPage.tsx")).toContain("const hasAccess = isAuthenticated;");
    expect(source("client/src/pages/InviteGatePage.tsx")).toContain('href="/sign-in"');
    expect(source("client/src/pages/InviteGatePage.tsx")).toContain("trpc.invites.redeem.useMutation");
  });
});

describe("pricing copy and paid flow separation", () => {
  it("renders free signup, exact offer and high-contrast headline on the light surface", () => {
    state.slots = { remaining: 5 };
    const html = renderToStaticMarkup(createElement(ProPage));
    expect(html).toContain(SUPPORT);
    expect(html).toContain(RATE);
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("color:var(--foreground)");
    expect(html).not.toMatch(/Apply for|invite-only|locked for life|reviewed personally/);
  });
  it("shows the retail price matching paid checkout for nonfounding members", () => {
    state.slots = { remaining: 0 }; state.user = { id: 1, isFoundingMember: false }; state.status = { isFoundingMember: false, isPro: false, billingStatus: "free_tier_founding_rate_waiting" };
    const html = renderToStaticMarkup(createElement(ProPage));
    expect(html).toContain("$7.99"); expect(html).toContain("$14.99");
    expect(html).toContain("Subscribe to Pro (paid)"); expect(html).toContain("Subscribe to Keeper (paid)");
  });
  it("preserves founder prices and paid labels", () => {
    state.user = { id: 2, isFoundingMember: true }; state.status = { isFoundingMember: true, isPro: false, billingStatus: "trialing_no_card" };
    const html = renderToStaticMarkup(createElement(ProPage));
    expect(html).toContain("$4.99"); expect(html).toContain("$9.99");
    expect(html).toContain("Subscribe to Pro (paid)");
  });
  it("routes unsigned free buttons to sign-in before any paid subscription mutation", () => {
    const pricing = source("client/src/pages/ProPage.tsx");
    expect(pricing).toContain('if (!user) { navigate("/sign-in"); return; }');
    expect(pricing).toContain('onClick={() => navigate(user ? "/" : "/sign-in")}');
    expect(pricing).toContain("createSub.mutateAsync({ origin: window.location.origin, planKey })");
    expect(pricing).toContain("window.location.assign(approvalUrl)");
  });
});

describe("email and push copy without sending", () => {
  it("retains personal redemption while using a no-approval free CTA", () => {
    const invite = buildInviteCodeEmail({ recipientName: "Test", inviteCode: "EXAMPLE", appUrl: "https://app.continuary.app" });
    expect(invite.html).toContain('href="https://app.continuary.app/sign-in"');
    expect(invite.html).toContain("https://app.continuary.app/invite/EXAMPLE");
    expect(invite.html).toContain(SUPPORT); expect(invite.html).toContain(RATE);
    const confirmation = buildApplicationConfirmationEmail({ recipientName: "Test" });
    expect(confirmation.html).toContain("No application approval is required to Start free");
    expect(confirmation.html).not.toContain("review your application");
    expect(invite.html + confirmation.html).not.toMatch(/beta|locked for life|personally/i);
  });
  it("does not threaten loss of work or promise nonexistent grace and extra reminder sends", () => {
    const { html } = buildTrialReminderEmail({ recipientName: "Test", recipientEmail: "nobody@example.invalid", daysLeft: 10, trialEndDate: "January 9, 2027", appUrl: "https://app.continuary.app" });
    expect(html).toContain(RATE); expect(html).toContain("View paid plans");
    expect(html).not.toMatch(/grace window|send one more|60 seconds|locked permanently/);
    const push = source("server/pushNotifications.ts");
    expect(push).not.toContain("Convert now to keep your thread");
    expect(push).not.toContain("Secure your rate for life");
    expect(push).toContain(RATE);
  });
});
