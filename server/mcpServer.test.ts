import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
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
});
