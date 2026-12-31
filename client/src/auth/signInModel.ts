export const AUTH_RETURN_STORAGE_KEY = "continuary_return_path";
export const AUTH_SUPPORT_COPY = "First 100 members get 90 days of Pro, no card, and a locked founding rate.";
export const AUTH_RATE_COPY = "Your founding rate stays locked for as long as you stay subscribed.";
export const OTP_HELP_COPY = "Codes expire in 10 minutes and allow 5 attempts. Resend after 60 seconds, up to 5 codes per hour.";

/** Keep only same-origin absolute paths, including their query/hash destinations. */
export function safeInternalReturnTo(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return undefined;
  let decoded = value;
  try {
    for (let i = 0; i < 3; i++) {
      if (/[\\\u0000-\u0020\u007f]/.test(decoded) || decoded.startsWith("//")) return undefined;
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    if (/[\\\u0000-\u0020\u007f]/.test(decoded) || decoded.startsWith("//")) return undefined;
    const url = new URL(value, "https://continuary.invalid");
    if (url.origin !== "https://continuary.invalid") return undefined;
    if (["/sign-in", "/signin"].includes(url.pathname.replace(/\/$/, ""))) return undefined;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

function storedReturnTo(): string | undefined {
  if (typeof window === "undefined") return undefined;
  for (const storageName of ["sessionStorage", "localStorage"] as const) {
    try {
      const path = safeInternalReturnTo(window[storageName].getItem(AUTH_RETURN_STORAGE_KEY));
      if (path) return path;
    } catch { /* Restricted browser storage must not prevent sign-in. */ }
  }
  return undefined;
}

export function resolveAuthReturnTo(explicit?: string): string {
  if (typeof window === "undefined") return safeInternalReturnTo(explicit) ?? "/";
  const queryPath = new URLSearchParams(window.location.search).get("returnTo");
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return safeInternalReturnTo(explicit) ?? safeInternalReturnTo(queryPath) ?? storedReturnTo() ??
    (window.location.pathname === "/landing" ? undefined : safeInternalReturnTo(currentPath)) ?? "/";
}

/** Invoke only after signed_in or a resolved canonical authenticated session. */
export function clearSuccessfulAuthReturnTo(): void {
  if (typeof window === "undefined") return;
  for (const storageName of ["sessionStorage", "localStorage"] as const) {
    try { window[storageName].removeItem(AUTH_RETURN_STORAGE_KEY); } catch { /* optional storage */ }
  }
}

export function normalizeAuthEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type EmailIntent = "sign-in" | "link";
export type EmailSendInput = { email: string; intent: EmailIntent; alreadyMember?: boolean; returnTo?: string };

export function emailSendInput(email: string, alreadyMember: boolean | null, linking: boolean, returnTo: string): EmailSendInput | null {
  if (!linking && alreadyMember === null) return null;
  return {
    email: normalizeAuthEmail(email),
    intent: linking ? "link" : "sign-in",
    ...(!linking ? { alreadyMember: alreadyMember! } : {}),
    returnTo: safeInternalReturnTo(returnTo) ?? "/",
  };
}

export function secondsUntilResend(resendAt: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((resendAt - now) / 1000));
}

export function isInstagramBrowser(userAgent: string): boolean {
  return /Instagram/i.test(userAgent);
}

export function canAutomaticallyClaimFoundingSeat(config: { authenticated: boolean; linkPending: boolean } | null): boolean {
  return !!config?.authenticated && !config.linkPending;
}
