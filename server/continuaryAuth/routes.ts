import type { Express, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { users } from "../../drizzle/schema";
import { sdk } from "../_core/sdk";
import { AUTH_PREFIX, originalManusProof, validateMutation } from "./security";
import { startManus } from "./manus";
import { callbackGoogle, GOOGLE_ENABLED, startGoogle } from "./google";
import { continuaryAuthService, type createContinuaryAuthService } from "./service";

type Service = ReturnType<typeof createContinuaryAuthService>;
export function registerContinuaryAuthRoutes(app: Express, service: Service = continuaryAuthService) {
  app.use(AUTH_PREFIX, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST") {
      try { validateMutation(req); } catch { res.status(403).json({ status: "blocked", message: "Please use the Continuary sign-in page." }); return; }
    }
    next();
  });
  const handle = (action: (req: Request, res: Response) => Promise<unknown> | unknown) => async (req: Request, res: Response) => {
    try { await action(req, res); } catch {
      // Sanitized errors only. Do not pass provider/SQL/email details to shared
      // owner alerts, logging middleware, or the browser.
      if (!res.headersSent) res.status(503).json({ status: "blocked", message: "Please try again or continue with Manus." });
    }
  };
  app.get(`${AUTH_PREFIX}/config`, handle(async (req, res) => {
    const user = await sdk.authenticateRequest(req).catch(() => null);
    const emailVerifiedPending = await service.emailVerifiedPending(req);
    const linkPending = await service.isLinkPending(req);
    const proof = originalManusProof(req);
    const strongSession = await service.resolveSession(req);
    const db = proof ? await service.ready() : null;
    const proven = db && proof ? (await db.select().from(users).where(eq(users.id, proof.userId)).limit(1))[0] : null;
    const owner = process.env.OWNER_OPEN_ID;
    res.json({ emailEnabled: await service.emailEnabled(), googleEnabled: GOOGLE_ENABLED, authenticated: !!user && !user.isCron, linkPending, emailVerifiedPending, hasManusProof: !!proven, linkReady: !!proven && emailVerifiedPending, canManageEmail: !!owner && (strongSession?.openId === owner || proven?.openId === owner) });
  }));
  app.post(`${AUTH_PREFIX}/send-code`, handle(async (req, res) => { res.json(await service.send(req, res, req.body)); }));
  app.post(`${AUTH_PREFIX}/verify-code`, handle(async (req, res) => { res.json(await service.verify(req, res, req.body)); }));
  app.post(`${AUTH_PREFIX}/complete-link`, handle(async (req, res) => {
    if (!z.object({}).strict().safeParse(req.body).success) return res.status(400).json({ status: "blocked" });
    res.json(await service.completeLink(req, res));
  }));
  app.post(`${AUTH_PREFIX}/settings/email-enabled`, handle(async (req, res) => {
    const parsed = z.object({ emailEnabled: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ status: "blocked" });
    const db = await service.ready();
    if (!db) return res.status(503).json({ status: "blocked" });
    const owner = process.env.OWNER_OPEN_ID;
    const strongSession = await service.resolveSession(req);
    const proof = originalManusProof(req);
    const proven = proof ? (await db.select().from(users).where(eq(users.id, proof.userId)).limit(1))[0] : null;
    if (!owner || (strongSession?.openId !== owner && proven?.openId !== owner)) return res.status(403).json({ status: "blocked" });
    res.json({ emailEnabled: await service.setEmailEnabled(parsed.data.emailEnabled), googleEnabled: false });
  }));
  app.get(`${AUTH_PREFIX}/manus/start`, handle(startManus));
  app.get(`${AUTH_PREFIX}/google/start`, handle(startGoogle));
  app.get(`${AUTH_PREFIX}/google/callback`, handle((req, res) => callbackGoogle(req, res, service.providerVerified)));
  // No toNodeHandler, catch-all library router, sign-up endpoint or raw API.
  app.use(AUTH_PREFIX, (_req, res) => res.status(404).json({ status: "blocked" }));
}
