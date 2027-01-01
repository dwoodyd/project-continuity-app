import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MEMBER_SIGN_IN_NOTICE, MemberSignInNotice } from "../client/src/components/MemberSignInNotice";

describe("member sign-in notice", () => {
  it("renders the exact supplied notice before email activation", () => {
    const html = renderToStaticMarkup(createElement(MemberSignInNotice, { emailEnabled: false }));
    expect(html).toContain(MEMBER_SIGN_IN_NOTICE);
    expect(html).toContain('aria-label="Sign-in update"');
    expect(html).not.toContain("Manus");
    expect(MEMBER_SIGN_IN_NOTICE).toBe("Sign-in is getting simpler. Soon you will sign in with a code sent to your email. The first time, you will confirm your account once. Everything stays: your threads, your plan, your founding rate.");
  });
  it("does not keep saying soon after activation", () => {
    expect(renderToStaticMarkup(createElement(MemberSignInNotice, { emailEnabled: true }))).toBe("");
  });
  it("does not infer an off state from missing configuration", () => {
    expect(renderToStaticMarkup(createElement(MemberSignInNotice, { emailEnabled: undefined }))).toBe("");
  });
});
