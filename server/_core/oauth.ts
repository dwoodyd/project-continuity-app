import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { sdk } from "./sdk";
import { notifyOwner } from "./notification";
import { consumeManusFlow, finishManusProof } from "../continuaryAuth/manus";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

export function registerOAuthRoutes(app: Express) {
  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");

    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    try {
      const flow = consumeManusFlow(req, res, state);
      const tokenResponse = await sdk.exchangeCodeForToken(code, flow.exchangeState);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }

      // Check if this is a brand-new user (no row yet)
      const existingUser = await db.getUserByOpenId(userInfo.openId);
      const isNewUser = !existingUser;

      await db.upsertUser({
        openId: userInfo.openId,
        name: userInfo.name || null,
        // Fresh linking proof must not replace the canonical saved email (or
        // turn a deliberate no-email member into a provider-email account).
        email: flow.fresh && existingUser ? existingUser.email : userInfo.email ?? null,
        loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
        lastSignedIn: new Date(),
      });

      // Fire a one-time welcome notification to the owner when a new user signs up
      if (isNewUser) {
        const freshUser = await db.getUserByOpenId(userInfo.openId);
        if (freshUser && !freshUser.welcomeNotified) {
          try {
            await notifyOwner({
              title: "New Continuary user joined",
              content: `${userInfo.name || "Someone"} (${userInfo.email || userInfo.openId}) just signed in for the first time via ${userInfo.loginMethod ?? userInfo.platform ?? "OAuth"}.`,
            });
            await db.markWelcomeNotified(freshUser.id);
          } catch (notifErr) {
            // Non-fatal: log but don't block the login
            console.warn("[OAuth] Welcome notification failed:", notifErr);
          }
        }
      }

      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "",
        expiresInMs: ONE_YEAR_MS,
      });

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: ONE_YEAR_MS });

      if (flow.fresh) {
        const original = await db.getUserByOpenId(userInfo.openId);
        if (!original) throw new Error("MANUS_ORIGINAL_MISSING");
        finishManusProof(req, res, original.id);
      }

      // An MCP authorization request has already been validated and stored
      // server-side. Return only to this fixed first-party route after the
      // normal Manus sign-in completes; never accept arbitrary return URLs.
      if (req.headers.cookie?.includes("continuary_mcp_authorization=")) {
        res.redirect(302, "/oauth/authorize/continue");
        return;
      }
      res.redirect(302, flow.returnTo);
    } catch (error: any) {
      // Never log provider request bodies, email addresses, tokens or SQL.
      console.error("[OAuth] Callback failed");
      // Redirect to a user-friendly error page instead of showing raw JSON
      res.redirect(302, `/?auth_error=${encodeURIComponent("Sign-in failed. Please try again.")}`);
    }
  });
}
