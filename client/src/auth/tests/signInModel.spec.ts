import { test, expect } from "@playwright/test";
import {
  canAutomaticallyClaimFoundingSeat, emailSendInput, isInstagramBrowser, normalizeAuthEmail,
  safeInternalReturnTo, secondsUntilResend,
} from "../signInModel";
import { getLoginUrl, getManusLinkUrl, getManusLoginUrl } from "../../const";

test("explicit membership is mandatory and linked sign-in cannot silently become new signup", () => {
  expect(emailSendInput(" Member@Example.test ", null, false, "/projects")).toBeNull();
  expect(emailSendInput(" Member@Example.test ", true, false, "/projects")).toEqual({ email: "member@example.test", intent: "sign-in", alreadyMember: true, returnTo: "/projects" });
  expect(emailSendInput(" New@Example.test ", false, false, "/projects")).toEqual({ email: "new@example.test", intent: "sign-in", alreadyMember: false, returnTo: "/projects" });
  expect(emailSendInput(" Link@Example.test ", null, true, "/projects")).toEqual({ email: "link@example.test", intent: "link", returnTo: "/projects" });
  expect(normalizeAuthEmail(" First.Last+Tag@Gmail.COM ")).toBe("first.last+tag@gmail.com");
});

test("safe internal destinations preserve invitation, referral, billing and MCP query/hash", () => {
  for (const path of ["/invite/ABC", "/invite-gate", "/redeem-referral?code=ABCD", "/pro/success?token=paypal-token&PayerID=payer", "/oauth/authorize/continue?client_id=mcp#consent", "/settings?tab=preferences#wren-tone"]) expect(safeInternalReturnTo(path)).toBe(path);
  for (const path of ["https://evil.test", "//evil.test", "/\\evil.test", "/%2fevil.test", "/%252fevil.test", "/%5cevil.test", "/%0aevil.test", "/signin", "/sign-in?returnTo=/projects", "javascript:alert(1)", "relative", "/bad%encoding"]) expect(safeInternalReturnTo(path)).toBeUndefined();
  expect(getLoginUrl("/pro/success?token=test")).toBe("/sign-in?returnTo=%2Fpro%2Fsuccess%3Ftoken%3Dtest");
  expect(getManusLoginUrl("/oauth/authorize/continue")).toBe("/api/continuary-auth/manus/start?returnTo=%2Foauth%2Fauthorize%2Fcontinue");
  const link = new URL(getManusLinkUrl("/projects?tag=test"), "https://app.test");
  const brandedReturn = new URL(link.searchParams.get("returnTo")!, "https://app.test");
  expect(brandedReturn.pathname).toBe("/sign-in");
  expect(brandedReturn.searchParams.get("link")).toBe("1");
  expect(brandedReturn.searchParams.get("returnTo")).toBe("/projects?tag=test");
});

test("countdown, Google webview guidance and canonical link claim guards", () => {
  expect(secondsUntilResend(61_000, 1_000)).toBe(60);
  expect(secondsUntilResend(61_000, 60_500)).toBe(1);
  expect(secondsUntilResend(61_000, 61_001)).toBe(0);
  expect(isInstagramBrowser("iPhone Instagram 321")).toBe(true);
  expect(isInstagramBrowser("Safari Chrome")).toBe(false);
  expect(canAutomaticallyClaimFoundingSeat(null)).toBe(false);
  expect(canAutomaticallyClaimFoundingSeat({ authenticated: true, linkPending: true })).toBe(false);
  expect(canAutomaticallyClaimFoundingSeat({ authenticated: false, linkPending: false })).toBe(false);
  expect(canAutomaticallyClaimFoundingSeat({ authenticated: true, linkPending: false })).toBe(true);
});
