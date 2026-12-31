import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";
import { authCookieOptions, authSecret, CHALLENGE_COOKIE, keyedHash, MANUS_PROOF_COOKIE, originalManusProof, PUBLIC_HOSTS, requestOrigin, safeReturnTo, signedCookie, validateMutation } from "./security";
import { canClaimWithAuth } from "./eligibility";
import { startManus, consumeManusFlow } from "./manus";

afterEach(() => vi.unstubAllEnvs());
const request = (host: string, origin = `https://${host}`) => ({ headers: { host, origin }, is: (type: string) => type === "application/json" }) as Request;
describe("real Continuary security helpers", () => {
  it("derives separate purpose keys only from strong secrets; invalid explicit key disables", () => {
    vi.stubEnv("CONTINUARY_AUTH_SECRET", ""); vi.stubEnv("BETTER_AUTH_SECRET", ""); vi.stubEnv("MCP_OAUTH_SIGNING_SECRET", "short");
    expect(authSecret()).toBeNull();
    vi.stubEnv("MCP_OAUTH_SIGNING_SECRET", "a".repeat(64));
    expect(authSecret()).not.toBe("a".repeat(64));
    expect(authSecret()!.length).toBeGreaterThanOrEqual(32);
    expect(keyedHash("otp", "123456")).not.toBe(keyedHash("browser", "123456"));
    vi.stubEnv("CONTINUARY_AUTH_SECRET", "bad"); expect(authSecret()).toBeNull();
  });
  it("public hosts always use Secure None; loopback HTTP requires isolated flag", () => {
    for (const host of PUBLIC_HOSTS) expect(authCookieOptions(request(host))).toMatchObject({ secure: true, sameSite: "none", httpOnly: true });
    vi.stubEnv("CONTINUARY_AUTH_ISOLATED", ""); vi.stubEnv("MANUS_WEBDEV_TEST_ACTIVE", "");
    expect(() => requestOrigin(request("127.0.0.1:8328"))).toThrow();
    vi.stubEnv("CONTINUARY_AUTH_ISOLATED", "1");
    expect(authCookieOptions(request("127.0.0.1:8328"))).toMatchObject({ secure: false, sameSite: "lax" });
    expect(() => requestOrigin(request("localhost.evil.invalid"))).toThrow();
    expect(() => requestOrigin(request("app.continuary.app.evil.invalid"))).toThrow();
  });
  it("CSRF rejects cross-origin and absent origins even in nonproduction", () => {
    expect(() => validateMutation(request(PUBLIC_HOSTS[0]))).not.toThrow();
    expect(() => validateMutation(request(PUBLIC_HOSTS[0], "https://evil.invalid"))).toThrow();
    const absent = request(PUBLIC_HOSTS[0]); delete absent.headers.origin;
    expect(() => validateMutation(absent)).toThrow();
  });
  it("internal return paths preserve invite/referral/MCP but reject external/control encodings", () => {
    for (const path of ["/invite/tag", "/resume-point?thread=tag", "/oauth/authorize/continue", "/pricing?ref=tag"]) expect(safeReturnTo(path)).toBe(path);
    for (const path of ["https://evil.invalid", "//evil.invalid", "/\\evil.invalid", "/%2fevil.invalid", "/%5cevil.invalid", "/%0aevil", "/x\nheader"]) expect(safeReturnTo(path)).toBe("/today");
  });
  it("strong original Manus proof is bound to its browser and short expiry", () => {
    vi.stubEnv("CONTINUARY_AUTH_SECRET", "s".repeat(64));
    const token = signedCookie("manus-proof", { userId: 7, browserHash: keyedHash("browser", "first"), exp: Date.now() + 60_000 });
    const req = request(PUBLIC_HOSTS[0]);
    req.headers.cookie = `${CHALLENGE_COOKIE}=first; ${MANUS_PROOF_COOKIE}=${token}`;
    expect(originalManusProof(req)?.userId).toBe(7);
    req.headers.cookie = `${CHALLENGE_COOKIE}=second; ${MANUS_PROOF_COOKIE}=${token}`;
    expect(originalManusProof(req)).toBeNull();
    expect(canClaimWithAuth({ authSource: "continuary", canonicalResolved: false })).toBe(false);
    expect(canClaimWithAuth({ linkPending: true })).toBe(false);
    expect(canClaimWithAuth({ authSource: "manus" })).toBe(true);
  });
});
