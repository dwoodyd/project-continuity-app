import "dotenv/config";
import express from "express";
import compression from "compression";
import { createServer } from "http";
import net from "net";
import { randomBytes } from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Redis as UpstashRedis } from "@upstash/redis";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerContinuaryAuthRoutes } from "../continuaryAuth/routes";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { runNotificationCronTick } from "../pushNotifications";
import { paypalRouter } from "../paypal";
import { startWeeklyDigestCron } from "../weeklyDigest";
import { startTrialReminderCron } from "../trialReminder";
import { getUserByOpenId } from "../db";
import { ENV } from "./env";
import { registerCalendarRoutes } from "../calendarRoutes";
import { notifyOwner } from "./notification";
import { sdk } from "./sdk";
import { registerThreadsApi } from "../threadsApi";
import {
  isReadOnlyTrpcRequest,
  isSignedInOwnerRequest,
  isTimezoneCaptureRequest,
  TRPC_READ_REQUESTS_PER_MINUTE,
  TRPC_WRITE_REQUESTS_PER_MINUTE,
} from "./trpcRateLimits";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

// Shared Upstash Redis client for rate-limit stores — REST API, no raw TCP/TLS.
// Falls back gracefully to in-memory if Upstash env vars are not set.
const upstashRedis = (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
  ? new UpstashRedis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    })
  : null;

// Custom express-rate-limit store backed by Upstash INCR/EXPIRE.
// Compatible with express-rate-limit v7 Store interface.
function makeUpstashStore(prefix: string, windowMs: number) {
  if (!upstashRedis) return undefined;
  return {
    async increment(key: string) {
      const k = `${prefix}${key}`;
      const count = await upstashRedis.incr(k);
      if (count === 1) await upstashRedis.expire(k, Math.ceil(windowMs / 1000));
      const resetTime = new Date(Date.now() + windowMs);
      return { totalHits: count, resetTime };
    },
    async decrement(key: string) {
      await upstashRedis.decr(`${prefix}${key}`);
    },
    async resetKey(key: string) {
      await upstashRedis.del(`${prefix}${key}`);
    },
  };
}

async function startServer() {
  const app = express();
  const server = createServer(app);

  // Trust the reverse proxy (Manus platform sits behind a load balancer that sets X-Forwarded-For)
  // This allows express-rate-limit to use the real client IP rather than the proxy IP.
  app.set("trust proxy", 1);

  // ── Domain redirect ──────────────────────────────────────────────────────────
  // Permanently redirect all traffic arriving via the manus.space domain to the
  // canonical personal domain. This ensures the Manus share card URL and any
  // old bookmarks automatically land on the correct address.
  const CANONICAL_DOMAIN = "continuary.app";
  const MANUS_DOMAINS = ["continuary.manus.space", "projcontinuity-vnvnaojz.manus.space"];
  app.use((req, res, next) => {
    const host = (req.headers["x-forwarded-host"] as string) || req.hostname;
    // Heartbeat callbacks include a platform-issued cookie scoped to this project
    // domain. Redirecting them to the public canonical site strips that identity
    // before the scheduled endpoint can verify it.
    if (req.path.startsWith("/api/scheduled/")) return next();
    if (MANUS_DOMAINS.some((d) => host === d || host.endsWith("." + d))) {
      const redirectUrl = `https://${CANONICAL_DOMAIN}${req.originalUrl}`;
      return res.redirect(301, redirectUrl);
    }
    next();
  });

  // ── CSP nonce middleware (L5 fix) ─────────────────────────────────────────────
  // Generate a fresh cryptographic nonce per request and attach it to res.locals.
  // Helmet's styleSrc reads it via the function form so every response carries a
  // unique nonce — eliminating 'unsafe-inline' from styleSrc.
  app.use((_req, res, next) => {
    res.locals.cspNonce = randomBytes(16).toString("base64url");
    next();
  });

  // CDN domain used for all uploaded static assets (icons, OG images, vault files)
  const CDN_ORIGIN = "https://d2xsxph8kpxj0f.cloudfront.net";
  // Secondary CDN domain for webdev-static-assets (Wren art, uploaded media via manus-upload-file --webdev)
  const CDN_STATIC_ORIGIN = "https://d36hbw14aib5lz.cloudfront.net";
  // Manus built-in API used for LLM, storage, and push services
  const FORGE_API_ORIGIN = process.env.BUILT_IN_FORGE_API_URL
    ? new URL(process.env.BUILT_IN_FORGE_API_URL).origin
    : "https://api.manus.im";

  // Security headers via Helmet
  app.use(
    helmet({
      // Explicit Content Security Policy — lock down to known origins only.
      // In development we allow 'unsafe-inline' and 'unsafe-eval' for Vite HMR;
      // in production every directive is tightly scoped.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // The consent page uses one nonce-bound listener solely to disable
          // its native Allow button after submission. Keep inline scripts
          // blocked in production; this permits only the per-request nonce.
          scriptSrc: [
            "'self'",
            (_req: IncomingMessage, res: ServerResponse<IncomingMessage>) =>
              `'nonce-${(res as any).locals.cspNonce}'`,
            ...(process.env.NODE_ENV === "production"
              ? [CDN_ORIGIN]
              : ["'unsafe-inline'", "'unsafe-eval'", CDN_ORIGIN]),
          ],
          // SECURITY NOTE (Fix 4): 'unsafe-inline' is present in styleSrc for BOTH
          // development and production because Tailwind CSS-in-JS and shadcn/ui inject
          // styles at runtime via <style> tags that cannot be attributed to a nonce.
          //
          // Migration path to eliminate this:
          // 1. Switch from Tailwind JIT/CSS-in-JS to a build-time CSS extraction step
          //    (e.g. Tailwind CLI with --output, or Vite's postcss plugin) so all styles
          //    are in static .css files served from 'self'.
          // 2. For any remaining inline styles injected by shadcn/ui primitives (Radix),
          //    generate a per-request nonce in Express middleware, attach it to res.locals,
          //    and pass it to Helmet's contentSecurityPolicy.directives.styleSrc via a
          //    function: (req, res) => ["'self'", `'nonce-${res.locals.cspNonce}'`].
          // 3. Until step 1 is complete, 'unsafe-inline' in styleSrc is the accepted
          //    trade-off — it allows style injection but NOT script execution, so the
          //    XSS risk surface is limited to CSS-based attacks (e.g. data exfiltration
          //    via attribute selectors), not arbitrary JS execution.
          // L5 fix: per-request nonce replaces 'unsafe-inline' in styleSrc.
          // Each element can be a string or a function(req, res) => string.
          // Radix/shadcn inline styles and Tailwind runtime injections are attributed
          // to the nonce; no unsafe-inline is needed.
          styleSrc: [
            "'self'",
            (_req: IncomingMessage, res: ServerResponse<IncomingMessage>) =>
              `'nonce-${(res as any).locals.cspNonce}'`,
            "https://fonts.googleapis.com",
          ],
          // React and the development inspector use style attributes. Nonces
          // cannot authorize attributes; do not change the production policy.
          styleSrcAttr: process.env.NODE_ENV === "production" ? null : ["'unsafe-inline'"],
          fontSrc: [
            "'self'",
            "https://fonts.gstatic.com",
            CDN_ORIGIN,
          ],
          imgSrc: [
            "'self'",
            "data:",           // Inline base64 images (canvas exports, avatars)
            "blob:",           // Canvas-generated share card blobs
            CDN_ORIGIN,
            CDN_STATIC_ORIGIN, // webdev-static-assets (Wren art, uploaded media)
          ],
          mediaSrc: [
            "'self'",
            "blob:",           // Audio blobs from voice recording
            CDN_ORIGIN,
            CDN_STATIC_ORIGIN, // webdev-static-assets
          ],
          connectSrc: [
            "'self'",
            CDN_ORIGIN,
            FORGE_API_ORIGIN,
            "https://fonts.googleapis.com",
            "https://fonts.gstatic.com",
            "https://www.paypal.com",
            "https://api-m.sandbox.paypal.com",
            "https://api-m.paypal.com",
            // Vite HMR websocket in development
            ...(process.env.NODE_ENV !== "production" ? ["ws://localhost:*", "wss://localhost:*"] : []),
          ],
          workerSrc: ["'self'", "blob:"], // Service worker + audio worklets
          childSrc: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          // Prevent this page from being embedded in iframes (belt-and-suspenders with frameguard)
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null,
        },
      },
      // Prevent clickjacking
      frameguard: { action: "deny" },
      // Disable MIME sniffing
      noSniff: true,
      // Force HTTPS (only meaningful behind a TLS-terminating proxy)
      hsts: process.env.NODE_ENV === "production"
        ? { maxAge: 31536000, includeSubDomains: true, preload: true }
        : false,
      // Prevent browsers from sending the Referer header to cross-origin destinations
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    })
  );

  // ── Permissions-Policy header ─────────────────────────────────────────────────
  // Explicitly disable browser features that Continuary never uses.
  // This prevents malicious scripts or injected iframes from accessing
  // the camera, microphone, geolocation, or payment APIs.
  // The microphone is intentionally allowed for voice dictation (Vault/Clarity Brain Dump).
  app.use((_req, res, next) => {
    res.setHeader(
      "Permissions-Policy",
      [
        "camera=()",           // Never used — disable entirely
        "geolocation=()",      // Never used — disable entirely
        "payment=()",          // PayPal JS SDK handles its own popup; no Payment Request API
        "usb=()",              // Never used
        "magnetometer=()",     // Never used
        "accelerometer=()",    // Never used
        "gyroscope=()",        // Never used
        "display-capture=()",  // Never used
        "fullscreen=(self)",   // Allowed for focus session fullscreen
        "microphone=(self)",   // Required for voice dictation (Vault / Clarity Brain Dump)
      ].join(", ")
    );
    next();
  });

  // ── Response compression ──────────────────────────────────────────────────────
  // Gzip/Brotli compress all responses >1KB — reduces bandwidth by ~70% for JSON.
  app.use(compression());

  // Default body limit: 10 MB covers all JSON payloads.
  // Voice transcription uploads (audio blobs) are scoped to a higher 50 MB limit on their specific path.
  app.use("/api/trpc/vault.uploadAudio", express.json({ limit: "50mb" }));
  app.use("/api/trpc/vault.uploadAudio", express.urlencoded({ limit: "50mb", extended: true }));
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ limit: "10mb", extended: true }));

  // ── Rate limiting ────────────────────────────────────────────────────────────
  //
  // SECURITY WARNING (Fix 2 & 5 — SINGLE-INSTANCE ONLY):
  // Both limiters below use express-rate-limit's default in-memory store.
  // This works correctly ONLY on a single-process, single-instance deployment.
  //
  // ⚠️  HORIZONTAL SCALING RISK: If this app is ever deployed behind a load balancer
  // with multiple Node.js processes or containers, each instance maintains its own
  // independent counter. The effective rate limit becomes (max * number_of_instances),
  // completely defeating the protection.
  //
  // BEFORE scaling horizontally, replace the default store with a shared Redis store:
  //   1. Install: pnpm add rate-limit-redis ioredis
  //   2. Import:  import RedisStore from "rate-limit-redis";
  //              import Redis from "ioredis";
  //   3. Replace: store: new RedisStore({ sendCommand: (...args) => redis.call(...args) })
  //      in BOTH oauthLimiter and apiLimiter configs below.
  //   4. Set REDIS_URL in environment secrets via webdev_request_secrets.
  //
  // Strict limit on the OAuth callback: 10 requests per 15 minutes per IP.
  // Uses Upstash Redis store when env vars are set (horizontal-scaling safe); falls back to in-memory.
  // NOTE: validate.xForwardedForHeader is NOT disabled — with trust proxy: 1, express-rate-limit
  // correctly reads the real client IP from X-Forwarded-For set by the Manus load balancer.
  const oauthWindowMs = 15 * 60 * 1000;
  const oauthLimiter = rateLimit({
    windowMs: oauthWindowMs,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many login attempts. Please wait 15 minutes and try again." },
    store: makeUpstashStore("rl:oauth:", oauthWindowMs),
  });
  // tRPC API reads need room for an interactive dashboard with several component
  // queries, while writes remain tight to contain abuse and accidental repeats.
  // Owner demos are verified by their signed OpenID, never a client-supplied flag.
  // The per-user LLM limiter still provides a tighter second layer on AI work.
  const apiWindowMs = 60 * 1000;
  const apiWriteLimiter = rateLimit({
    windowMs: apiWindowMs,
    max: TRPC_WRITE_REQUESTS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests. Please slow down." },
    store: makeUpstashStore("rl:api:write:", apiWindowMs),
    // Skip low-cost maintenance calls that must never consume the shared API quota
    // and starve a member-owned write such as a check-in. The timezone endpoint is
    // authenticated, validates a short IANA name, and the client sends it at most
    // once per member/browser session.
    skip: async (req) =>
      req.path === "/version" ||
      isReadOnlyTrpcRequest(req) ||
      isTimezoneCaptureRequest(req) ||
      await isSignedInOwnerRequest(req, ENV.ownerOpenId, sdk.authenticateRequest),
  });
  const apiReadLimiter = rateLimit({
    windowMs: apiWindowMs,
    max: TRPC_READ_REQUESTS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many read requests. Please wait a moment and try again." },
    store: makeUpstashStore("rl:api:read:", apiWindowMs),
    skip: async (req) =>
      !isReadOnlyTrpcRequest(req) ||
      await isSignedInOwnerRequest(req, ENV.ownerOpenId, sdk.authenticateRequest),
  });

  // Build version endpoint — lets clients detect new deploys proactively.
  // BUILD_HASH is set by the deploy pipeline; falls back to "dev" in local dev.
  app.get("/api/version", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ version: process.env.BUILD_HASH ?? "dev" });
  });

  // Public founding-slots endpoint — aggregate count only, no PII.
  // CORS * is safe: non-sensitive, no cookies. Used by continuary.app marketing site.
  app.get("/api/public/founding-slots", async (_req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Cache-Control", "public, max-age=45");
    try {
      const { getFoundingSlots } = await import("../foundingSlots");
      res.json(await getFoundingSlots());
    } catch {
      res.json({ total: 100, claimed: null, remaining: null });
    }
  });

  // PayPal webhook
  app.use("/api/paypal", paypalRouter);
  // OAuth callback under /api/oauth/callback
  app.use("/api/oauth", oauthLimiter);
  registerStorageProxy(app);
  registerContinuaryAuthRoutes(app);
  registerOAuthRoutes(app);
  // Dedicated OAuth 2.1 authorization and bearer-only MCP resource surface.
  // This is intentionally outside tRPC and exposes Resume Point tools only.
  const { registerMcpServer } = await import("../mcpServer");
  registerMcpServer(app);
  registerCalendarRoutes(app);
  // Personal assistant REST API. tRPC powers the application; this intentionally
  // separate, bearer-token boundary is for external assistant integrations.
  registerThreadsApi(app);

  // ── Scheduled task endpoints ─────────────────────────────────────────────────
  // These routes accept POST from the Manus scheduled task agent using the
  // auto-injected SCHEDULED_TASK_COOKIE. Auth is validated via the normal session
  // cookie mechanism; the platform issues a "user"-role session for scheduled tasks.
  app.post("/api/scheduled/weekly-digest", async (req, res) => {
    try {
      const user = await sdk.authenticateRequest(req).catch(() => null);
      if (!user) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      // Trigger the weekly digest send for the authenticated user's data
      const { sendWeeklyDigestForOwner } = await import("../weeklyDigest");
      await sendWeeklyDigestForOwner(user.id);
      return res.json({ ok: true, message: "Weekly digest triggered", userId: user.id });
    } catch (err: any) {
      console.error("[Scheduled] weekly-digest error:", err?.message);
      return res.status(500).json({ error: "Internal error" });
    }
  });

  // Platform-managed minute tick for check-in and booked Focus Session pushes.
  // It runs outside this process so delivery survives autoscale restarts and idle
  // shutdowns. The callback accepts only a verified scheduling-service identity.
  app.post("/api/scheduled/notification-tick", async (req, res) => {
    try {
      const user = await sdk.authenticateRequest(req);
      if (!user.isCron || !user.taskUid) {
        return res.status(403).json({ error: "cron-only" });
      }
      await runNotificationCronTick();
      return res.json({ ok: true });
    } catch (error) {
      const err = error as Error;
      console.error("[Scheduled] notification-tick error:", err.message);
      return res.status(500).json({
        error: err.message,
        stack: err.stack,
        context: { path: req.path },
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ── Origin / Referer allowlist (M3) ────────────────────────────────────────
  // Reject mutations from unknown cross-site origins to harden CSRF posture.
  // SameSite=Lax already blocks most cross-site cookie sends; this is defence-in-depth.
  app.use("/api/trpc", (req, res, next) => {
    const method = req.method;
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const origin = req.headers["origin"] as string | undefined;
      const referer = req.headers["referer"] as string | undefined;
      const source = origin ?? (referer ? new URL(referer).origin : undefined);
      if (source) {
        const isLocal = source.startsWith("http://localhost") || source.startsWith("http://127.0.0.1");
        const isKnown = [
          "continuary.manus.space",
          "continuary.app",
          "app.continuary.app",
          "projcontinuity-vnvnaojz.manus.space",
        ].some((d) => source === `https://${d}` || source.endsWith(`.${d}`));
        if (!isLocal && !isKnown && ENV.isProduction) {
          res.status(403).json({ error: "Forbidden" });
          return;
        }
      }
    }
    next();
  });

  // ── Content-Type enforcement (M4 — exact-match upload bypass) ───────────────
  // Reject POST/PUT/PATCH requests to the tRPC API that don't declare application/json.
  // This prevents content-type confusion attacks (e.g. multipart smuggling) and ensures
  // all mutation payloads are parsed by the JSON body parser above.
  // GET requests (tRPC queries) and the audio upload path are exempt.
  // IMPORTANT: use exact path equality, NOT .includes(), to prevent batch-URL bypass.
  app.use("/api/trpc", (req, res, next) => {
    const method = req.method;
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      // Audio upload paths send base64 JSON — already handled by the 50mb parser above.
      // Use exact match to prevent batched URL bypass (M4).
      const isUploadEndpoint = req.path === "/vault.uploadAudio" || req.path === "/vault.addFile";
      if (isUploadEndpoint) {
        return next();
      }
      const ct = req.headers["content-type"] ?? "";
      if (!ct.includes("application/json")) {
        res.status(415).json({ error: "Unsupported Media Type. Content-Type must be application/json." });
        return;
      }
    }
    next();
  });

  // tRPC API
  app.use(
    "/api/trpc",
    apiReadLimiter,
    apiWriteLimiter,
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // ── Global 5xx error alert ────────────────────────────────────────────────
  // Must be registered AFTER all routes and Vite/static middleware so Express
  // recognises it as an error-handling middleware (4-arg signature).
  // Fires notifyOwner for every unhandled server error so the owner is paged
  // immediately. The alert is fire-and-forget — we never delay the error
  // response to the client while waiting for the notification.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const method = req.method;
    const path = req.path;
    const status = (err as unknown as { status?: number; statusCode?: number }).status
      ?? (err as unknown as { statusCode?: number }).statusCode
      ?? 500;

    // Log every error regardless of status
    console.error(`[Error] ${method} ${path} \u2192 ${status}:`, err?.message ?? err);

    // Only page the owner for genuine 5xx errors (not 4xx client mistakes)
    if (status >= 500) {
      const title = `\uD83D\uDEA8 Server Error \u2014 ${method} ${path}`;
      const content = [
        `Status: ${status}`,
        `Route: ${method} ${path}`,
        `Error: ${err?.message ?? String(err)}`,
        err?.stack ? `\nStack (first 800 chars):\n${err.stack.slice(0, 800)}` : "",
      ].filter(Boolean).join("\n");

      // Fire-and-forget \u2014 do not await, never block the response
      notifyOwner({ title, content }).catch((notifyErr) => {
        console.warn("[Error] notifyOwner failed:", notifyErr?.message);
      });
    }

    // Respond to the client
    if (!res.headersSent) {
      res.status(status).json({
        error: ENV.isProduction ? "Internal server error" : (err?.message ?? "Internal server error"),
      });
    }
  });

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // Initialize co-working WebSocket server
  const { initCoworkingWS } = await import("../coworking-ws.js");
  initCoworkingWS(server);

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    // Notification delivery is triggered by the platform-managed heartbeat at
    // /api/scheduled/notification-tick rather than an in-process timer.
    // Start weekly digest cron — sends Monday 8 AM summary to owner
    if (ENV.ownerOpenId) {
      getUserByOpenId(ENV.ownerOpenId).then((owner) => {
        if (owner) startWeeklyDigestCron(owner.id);
      }).catch(console.error);
    }
    // Start trial reminder cron — sends day-80 email to founding members nearing trial end
    startTrialReminderCron();
  });
}

startServer().catch(console.error);
