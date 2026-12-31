import type { EmailSendInput } from "./signInModel";

export type AuthConfig = {
  emailEnabled: boolean;
  googleEnabled: boolean;
  authenticated: boolean;
  linkPending: boolean;
  hasManusProof?: boolean;
  emailVerifiedPending?: boolean;
  linkReady?: boolean;
  canManageEmail?: boolean;
};
export type AuthReply = {
  status: "sent" | "signed_in" | "link_required" | "blocked";
  message?: string;
  returnTo?: string;
  retryAfter?: number;
};

export class AuthRequestError extends Error {
  constructor(message: string, public retryAfter?: number) {
    super(message);
    this.name = "AuthRequestError";
  }
}

const BASE = "/api/continuary-auth";
async function request(path: string, body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${BASE}${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "include",
      headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
      cache: "no-store",
    });
    let result: unknown;
    try { result = await response.json(); } catch {
      throw new AuthRequestError("Email sign-in is unavailable right now. Try again or continue with Manus.");
    }
    if (!response.ok) {
      const error = result as Partial<AuthReply>;
      // Business guards must remain actionable even when returned with a 4xx.
      if (error?.status === "link_required" || error?.status === "blocked") return result;
      const headerRetry = Number(response.headers.get("Retry-After"));
      throw new AuthRequestError(
        typeof error?.message === "string" ? error.message : "We could not complete that request. Try again or continue with Manus.",
        typeof error?.retryAfter === "number" ? error.retryAfter : headerRetry > 0 ? headerRetry : undefined,
      );
    }
    return result;
  } catch (error) {
    if (error instanceof AuthRequestError) throw error;
    throw new AuthRequestError("We could not connect. Check your connection and try again, or continue with Manus.");
  } finally { clearTimeout(timer); }
}

export async function getAuthConfig(): Promise<AuthConfig> {
  const result = await request("/config") as Partial<AuthConfig> | null;
  if (!result || [result.emailEnabled, result.googleEnabled, result.authenticated, result.linkPending].some(value => typeof value !== "boolean")) {
    throw new AuthRequestError("Email sign-in is unavailable right now. Continue with Manus.");
  }
  return result as AuthConfig;
}

async function replyRequest(path: string, body: unknown): Promise<AuthReply> {
  const reply = await request(path, body) as AuthReply | null;
  if (!reply || !["sent", "signed_in", "link_required", "blocked"].includes(reply.status)) {
    throw new AuthRequestError("We could not complete that request. Try again or continue with Manus.");
  }
  return reply;
}
export const sendEmailCode = (input: EmailSendInput) => replyRequest("/send-code", input);
export const verifyEmailCode = (email: string, code: string) => replyRequest("/verify-code", { email, code });
export const completeEmailLink = () => replyRequest("/complete-link", {});

export async function disableEmailSignIn(): Promise<void> {
  const result = await request("/settings/email-enabled", { emailEnabled: false }) as { emailEnabled?: boolean; status?: string } | null;
  if (!result || result.emailEnabled !== false || result.status === "blocked") {
    throw new AuthRequestError("Email sign-in was not switched off. Try again.");
  }
}
