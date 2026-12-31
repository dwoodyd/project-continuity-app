import { describe, expect, it } from "vitest";
import { mcpConsentPolicy } from "./mcpConsentPolicy";

const baseline = "default-src 'self'; script-src 'self' 'nonce-fixture'; style-src 'self' 'nonce-fixture'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests";

describe("native MCP consent response CSP", () => {
  it("allows only the exact registered HTTPS client origin alongside self", () => {
    const policy = mcpConsentPolicy(baseline, "https://claude.ai/api/mcp/auth_callback?client=fixture");
    expect(policy).toContain("form-action 'self' https://claude.ai");
    expect(policy).not.toContain("https:;");
    expect(policy).not.toContain("*.claude.ai");
    expect(policy.match(/form-action/g)).toHaveLength(1);
  });
  it("preserves script/style nonces and all unrelated directives", () => {
    const policy = mcpConsentPolicy(baseline, "https://client.example/callback");
    for (const directive of baseline.split("; ").filter(value => !value.startsWith("form-action"))) {
      expect(policy.split("; ")).toContain(directive);
    }
  });
  it("keeps HTTPS upgrading for production and public HTTPS preview", () => {
    expect(mcpConsentPolicy(baseline, "https://client.example/callback")).toContain("upgrade-insecure-requests");
    expect(mcpConsentPolicy(baseline, "http://127.0.0.1:54321/callback")).toContain("upgrade-insecure-requests");
  });
  it("removes HTTP upgrading only when the caller proves isolated HTTP loopback", () => {
    const policy = mcpConsentPolicy(baseline, "http://127.0.0.1:54321/callback", true);
    expect(policy).toContain("form-action 'self' http://127.0.0.1:54321");
    expect(policy).not.toContain("upgrade-insecure-requests");
    expect(policy).toContain("script-src 'self' 'nonce-fixture'");
  });
  it("supports exact loopback IPv6 and localhost callbacks without wildcards", () => {
    expect(mcpConsentPolicy(baseline, "http://[::1]:54321/callback", true)).toContain("http://[::1]:54321");
    expect(mcpConsentPolicy(baseline, "http://localhost:54321/callback", true)).toContain("http://localhost:54321");
  });
  it.each([
    "http://untrusted.example/callback", "javascript:alert(1)", "https://user:password@client.example/callback",
    "https://client.example/callback#fragment", "https://*.client.example/callback", "https://client;example/callback",
  ])("rejects invalid or policy-widening callback %s", callback => {
    expect(() => mcpConsentPolicy(baseline, callback)).toThrow();
  });
});
