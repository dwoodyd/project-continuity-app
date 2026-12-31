import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { createAuthEndpoint, APIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { continuaryAuthAccount, continuaryAuthIdentity, continuaryAuthSession, continuaryAuthUser, continuaryAuthVerification } from "../../drizzle/continuaryAuthSchema";
import { authSecret, keyedHash, PUBLIC_HOSTS } from "./security";
import { getDb } from "../db";

export type AuthDatabase = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export function createLibrary(database: AuthDatabase, origin: string) {
  const secret = authSecret();
  if (!secret) throw new Error("APP_AUTH_DISABLED");
  const local = origin.startsWith("http:");
  return betterAuth({
    appName: "Continuary", secret, basePath: "/api/continuary-auth/private",
    baseURL: { allowedHosts: [...PUBLIC_HOSTS, ...(local ? [new URL(origin).host] : [])], protocol: local ? "http" : "https" },
    trustedOrigins: [...PUBLIC_HOSTS.map(h => `https://${h}`), ...(local ? [origin] : [])],
    database: drizzleAdapter(database, { provider: "mysql", transaction: false, schema: {
      user: continuaryAuthUser, session: continuaryAuthSession, account: continuaryAuthAccount, verification: continuaryAuthVerification,
    } }),
    advanced: { trustedProxyHeaders: true, useSecureCookies: !local, cookiePrefix: "continuary", defaultCookieAttributes: { httpOnly: true, sameSite: local ? "lax" : "none", secure: !local }, database: { generateId: () => crypto.randomUUID() } },
    session: { expiresIn: 30 * 24 * 60 * 60, cookieCache: { enabled: false } },
    emailAndPassword: { enabled: false, disableSignUp: true },
    emailVerification: { autoSignInAfterVerification: false },
    account: { accountLinking: { enabled: false } },
    logger: { disabled: true },
    plugins: [
      emailOTP({ otpLength: 6, expiresIn: 600, allowedAttempts: 5, disableSignUp: true, resendStrategy: "rotate", storeOTP: { hash: async otp => keyedHash("otp", otp) }, sendVerificationOTP: async () => { throw new Error("USE_GUARDED_FACADE"); } }),
      { id: "continuary-private-session", endpoints: {
        continuarySession: createAuthEndpoint.serverOnly({ method: "POST", body: z.object({ authUserId: z.string() }) }, async ctx => {
          const mapping = await database.select().from(continuaryAuthIdentity).where(eq(continuaryAuthIdentity.authUserId, ctx.body.authUserId)).limit(1);
          const user = await ctx.context.internalAdapter.findUserById(ctx.body.authUserId);
          if (!mapping[0] || !user || !user.emailVerified) throw APIError.fromStatus("FORBIDDEN");
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) throw APIError.fromStatus("INTERNAL_SERVER_ERROR");
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ success: true });
        }),
      } },
    ],
  });
}
export function requestHeaders(req: { headers: Record<string, unknown> }): Headers {
  const result = new Headers();
  for (const [key, value] of Object.entries(req.headers)) if (typeof value === "string") result.set(key, value);
  return result;
}
