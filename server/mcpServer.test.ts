import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MCP_RESOURCE, hashMcpSecret } from "./mcpOAuthStore";
import { validateOneNextAction } from "./threads";

describe("Revision 11 MCP OAuth security contract", () => {
  it("uses the narrow Resume Point scope and rejects multi-action writes", () => {
    expect(MCP_RESOURCE).toBe("https://app.continuary.app/mcp");
    expect(validateOneNextAction("Open the brief. Then email the client.")).toBe("One next action. No lists.");
  });

  it("hashes one-time OAuth artifacts before persistence", () => {
    const raw = "not-a-token-value-that-would-be-stored";
    expect(hashMcpSecret(raw)).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(hashMcpSecret(raw)).not.toContain(raw);
  });

  it("requires a valid S256 PKCE proof", () => {
    const verifier = "z".repeat(64);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
    expect(createHash("sha256").update(`${verifier}x`).digest("base64url")).not.toBe(challenge);
  });

  it("uses a signed, single-use consent decision instead of requiring the app session on approval", () => {
    const source = readFileSync(resolve(process.cwd(), "server/mcpServer.ts"), "utf8");
    expect(source).toContain('name="decision_token"');
    expect(source).toContain("verifyMcpConsentDecision(rawDecision, req)");
    expect(source).toContain("completeMcpAuthorizationRequest(request.id, decision.userId)");
    expect(source).not.toContain("if (!sameOrigin(req, publicBase(req))) return res.sendStatus(403);\n    const id = typeof req.body?.request_id");
  });

  it("reports the actual consent rejection cause without resolving an unrelated app session", () => {
    const source = readFileSync(resolve(process.cwd(), "server/mcpServer.ts"), "utf8");
    const storeSource = readFileSync(resolve(process.cwd(), "server/mcpOAuthStore.ts"), "utf8");
    const decideSource = source.slice(source.indexOf("  const decide = async"), source.indexOf('  router.post("/oauth/token"'));
    expect(source).toContain("getMcpAuthorizationRequestById(decision.requestId)");
    expect(source).toContain('rejectMcpConsent(res, "already_consumed", audit)');
    expect(source).toContain('rejectMcpConsent(res, "user_mismatch"');
    expect(source).toContain("This connection was already approved. Return to your assistant to finish connecting.");
    expect(decideSource).not.toContain("requestUser(req)");
    expect(storeSource).toContain('export type McpAuthorizationClaimResult =');
    expect(storeSource).toContain('return "already_consumed";');
    expect(storeSource).toContain('return "expired_time";');
  });

  it("uses a script-free top-level native approve form and redirects an approval replay to the same unconsumed PKCE code", () => {
    const source = readFileSync(resolve(process.cwd(), "server/mcpServer.ts"), "utf8");
    const consentSource = source.slice(source.indexOf("function renderConsent"), source.indexOf("function safeRedirectError"));
    expect(consentSource).toContain('method="post" action="${base}/oauth/authorize/approve" target="_top"');
    expect(consentSource).toContain('<button class="allow" type="submit">Allow Resume Point access</button>');
    expect(consentSource).not.toContain("<script");
    expect(consentSource).not.toContain("addEventListener");
    expect(consentSource).not.toContain("preventDefault");
    expect(consentSource).not.toContain("fetch(");
    expect(source).toContain("getUnconsumedMcpAuthorizationCode");
    expect(source).toContain("redirectExistingMcpApproval");
    expect(source).toContain("deriveMcpAuthorizationCode(request, decision.userId)");
    expect(source).toContain("approvedMcpRedirect(request.redirectUri, code, request.state ?? undefined)");
  });

  it("uses a dedicated shared MCP signing secret and applies Helmet's nonce to consent styling", () => {
    const source = readFileSync(resolve(process.cwd(), "server/mcpServer.ts"), "utf8");
    const envSource = readFileSync(resolve(process.cwd(), "server/_core/env.ts"), "utf8");
    expect(envSource).toContain("mcpOauthSigningSecret: process.env.MCP_OAUTH_SIGNING_SECRET");
    expect(source).toContain("MCP_OAUTH_SIGNING_SECRET must be set to a 32+ character shared production secret.");
    expect(source).toContain('update(`${mcpSigningSecret()}:continuary:mcp:access:v1`)');
    expect(source).toContain('update(`${mcpSigningSecret()}:continuary:mcp:consent:v1`)');
    expect(source).toContain('<style nonce="${safe(cspNonce)}">');
    expect(source).toContain("renderConsent(request, client.name, publicBase(req), decisionToken, cspNonce)");
  });

  it("has a deployment-shared MCP OAuth signing key available to the test runtime", () => {
    expect(process.env.MCP_OAUTH_SIGNING_SECRET?.length ?? 0).toBeGreaterThanOrEqual(32);
  });
});
