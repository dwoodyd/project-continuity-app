import React from "react";

export const MEMBER_SIGN_IN_NOTICE = "Sign-in is getting simpler. Soon you will sign in with a code sent to your email. The first time, you will confirm your account once. Everything stays: your threads, your plan, your founding rate.";

export function MemberSignInNotice({ emailEnabled }: { emailEnabled: boolean | undefined }) {
  if (emailEnabled !== false) return null;
  return (
    <aside
      aria-label="Sign-in update"
      role="status"
      className="mx-4 my-4 rounded-xl border px-4 py-3 text-sm leading-relaxed sm:mx-6"
      style={{ background: "var(--brand-muted)", borderColor: "var(--sidebar-border)", color: "var(--foreground)" }}
    >
      {MEMBER_SIGN_IN_NOTICE}
    </aside>
  );
}
