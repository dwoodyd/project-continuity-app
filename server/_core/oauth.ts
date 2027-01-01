import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { Express, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { users } from "../../drizzle/schema";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { sdk } from "./sdk";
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

      // Manus is original-account confirmation/recovery only. In particular,
      // neither a fresh linking flow nor an old direct callback may register an
      // unknown provider identity, even when its email matches a real member.
      const existingUser = await db.getUserByOpenId(userInfo.openId);
      if (!existingUser) {
        res.redirect(302, "/sign-in?auth_error=original_account");
        return;
      }
      const database = await db.getDb();
      if (!database) throw new Error("MANUS_ORIGINAL_UNAVAILABLE");
      // No upsert here: original proof must preserve every canonical identity,
      // including a blank saved name/email, billing and founding-rate fields.
      await database.update(users).set({ lastSignedIn: new Date() }).where(eq(users.id, existingUser.id));

      const sessionToken = await sdk.createSessionToken(existingUser.openId, {
        name: existingUser.name || userInfo.name || "Continuary member",
        expiresInMs: ONE_YEAR_MS,
      });

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: ONE_YEAR_MS });

      if (flow.fresh) finishManusProof(req, res, existingUser.id);

      // An MCP authorization request has already been validated and stored
      // server-side. Return only to this fixed first-party route after the
      // normal Manus sign-in completes; never accept arbitrary return URLs.
      if (req.headers.cookie?.includes("continuary_mcp_authorization=")) {
        res.redirect(302, "/oauth/authorize/continue");
        return;
      }
      res.redirect(302, flow.returnTo);
    } catch {
      // Never log provider request bodies, email addresses, tokens or SQL.
      console.error("[OAuth] Callback failed");
      res.redirect(302, "/sign-in?auth_error=unavailable");
    }
  });
}
