import { describe, expect, it } from "vitest";
import { nonceViteHtml } from "./_core/previewHtmlNonce";

describe("development-only CSP nonce stamping", () => {
  it("authorizes trusted script/style tags and gives Vite HMR the request nonce", () => {
    const result = nonceViteHtml(
      '<html><head><script type="module">refresh()</script><style>.app{color:red}</style></head><body><script src="/src/main.tsx"></script></body></html>',
      "valid_nonce-123"
    );
    expect(result).toContain(
      '<meta property="csp-nonce" nonce="valid_nonce-123">'
    );
    expect(result).toContain('<script nonce="valid_nonce-123" type="module">');
    expect(result).toContain('<style nonce="valid_nonce-123">');
    expect(result).toContain(
      '<script nonce="valid_nonce-123" src="/src/main.tsx">'
    );
  });
  it("does not corrupt markup literals inside a trusted inline script", () => {
    const code = 'const style = "<style>body{color:red}</style>";';
    const result = nonceViteHtml(
      `<head><script>${code}</script></head>`,
      "request_nonce"
    );
    expect(result).toContain(`<script nonce="request_nonce">${code}</script>`);
  });
  it("preserves already-stamped tags and rejects nonce injection", () => {
    expect(
      nonceViteHtml(
        '<head><script nonce="existing">ok()</script></head>',
        "request_nonce"
      )
    ).toContain('<script nonce="existing">');
    expect(() => nonceViteHtml("<head></head>", 'bad" onclick="bad')).toThrow(
      "Invalid preview CSP nonce"
    );
  });
});
