import { createHash, randomUUID } from "crypto";
import express, { type Request, type Response } from "express";
import { Redis as UpstashRedis } from "@upstash/redis";
import {
  completeThread,
  createThread,
  findAssistantTokenByHash,
  getThreadBySlug,
  listThreads,
  markAssistantTokenUsed,
  updateThreadBySlug,
} from "./db";
import { THREAD_SLUG_PATTERN, validateOneNextAction, validateThreadWrite } from "./threads";

const TOKEN_RATE_LIMIT = 60;
const TOKEN_RATE_WINDOW_SECONDS = 60;

type TokenRecord = NonNullable<Awaited<ReturnType<typeof findAssistantTokenByHash>>>;
type RateBucket = { count: number; resetAt: number };
const localBuckets = new Map<string, RateBucket>();

const upstash = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  ? new UpstashRedis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    })
  : null;

export function hashAssistantToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function toApiThread(thread: Awaited<ReturnType<typeof getThreadBySlug>>) {
  if (!thread) return null;
  return {
    slug: thread.slug,
    title: thread.title,
    state: thread.state,
    nextAction: thread.nextAction,
    hardDate: thread.hardDate,
    hardDateLabel: thread.hardDateLabel,
    category: thread.category,
    parked: thread.parked,
    order: thread.order,
    touchedAt: thread.touchedAt.toISOString(),
    source: thread.source,
    version: thread.version,
  };
}

function error(res: Response, status: number, code: string, message: string, fields: Record<string, string> = {}) {
  return res.status(status).json({ error: { code, message, fields } });
}

function parseBearer(req: Request): string | null {
  const header = req.header("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

async function consumeRateLimit(tokenId: string): Promise<{ allowed: boolean; retryAfter: number }> {
  const key = `continuary:assistant-token:${tokenId}`;
  if (upstash) {
    try {
      const count = await upstash.incr(key);
      if (count === 1) await upstash.expire(key, TOKEN_RATE_WINDOW_SECONDS);
      if (count <= TOKEN_RATE_LIMIT) return { allowed: true, retryAfter: 0 };
      const retryAfter = Math.max(1, await upstash.ttl(key));
      return { allowed: false, retryAfter };
    } catch {
      // Preserve availability if Redis is temporarily unavailable. The bounded
      // process-local bucket is deliberately a fallback, not a replacement for
      // the shared store when it is configured.
    }
  }

  const now = Date.now();
  const current = localBuckets.get(key);
  if (!current || current.resetAt <= now) {
    localBuckets.set(key, { count: 1, resetAt: now + TOKEN_RATE_WINDOW_SECONDS * 1000 });
    return { allowed: true, retryAfter: 0 };
  }
  current.count += 1;
  return current.count <= TOKEN_RATE_LIMIT
    ? { allowed: true, retryAfter: 0 }
    : { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
}

async function authenticateToken(req: Request, res: Response): Promise<TokenRecord | null> {
  const rawToken = parseBearer(req);
  if (!rawToken) {
    error(res, 401, "unauthorized", "A personal token is required.");
    return null;
  }

  const token = await findAssistantTokenByHash(hashAssistantToken(rawToken));
  if (!token || token.revokedAt) {
    error(res, 401, "unauthorized", "This personal token is not available.");
    return null;
  }

  const limit = await consumeRateLimit(token.id);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfter));
    error(res, 429, "rate_limited", "Too many requests. Please try again shortly.");
    return null;
  }

  await markAssistantTokenUsed(token.id).catch(() => undefined);
  return token;
}

function validSlug(slug: string): boolean {
  return THREAD_SLUG_PATTERN.test(slug);
}

/**
 * A deliberately small REST boundary for personal assistant connections.
 * It is mounted beside tRPC because tRPC does not expose a REST adapter.
 */
export function registerThreadsApi(app: express.Express) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Authorization");
    next();
  });

  router.use(async (req, res, next) => {
    const token = await authenticateToken(req, res);
    if (!token) return;
    res.locals.assistantToken = token;
    next();
  });

  router.get("/", async (_req, res) => {
    const token = res.locals.assistantToken as TokenRecord;
    const rows = await listThreads(token.userId);
    return res.json({ threads: rows.map((row) => toApiThread(row)) });
  });

  router.put("/:slug", async (req, res) => {
    const token = res.locals.assistantToken as TokenRecord;
    const slug = String(req.params.slug ?? "").toLowerCase();
    if (!validSlug(slug)) {
      return error(res, 400, "validation", "Use a lowercase slug with letters, numbers, and hyphens only.", { slug: "Use lowercase letters, numbers, and hyphens (max 64)." });
    }

    const existing = await getThreadBySlug(token.userId, slug);
    const validation = validateThreadWrite(req.body, { creating: !existing });
    if (Object.keys(validation.fields).length > 0) {
      return error(res, 400, "validation", "One or more fields need attention.", validation.fields);
    }

    const header = req.header("if-match");
    const expectedVersion = header === undefined ? undefined : Number(header.replaceAll('"', ""));
    if (header !== undefined && (!Number.isInteger(expectedVersion) || (expectedVersion ?? 0) < 1)) {
      return error(res, 400, "validation", "If-Match must be a positive version number.", { version: "Use the version returned by GET." });
    }

    if (!existing) {
      const now = new Date();
      const created = await createThread({
        id: randomUUID(),
        userId: token.userId,
        slug,
        title: validation.data.title!,
        state: validation.data.state ?? "",
        nextAction: validation.data.nextAction ?? "",
        hardDate: validation.data.hardDate ?? null,
        hardDateLabel: validation.data.hardDateLabel ?? null,
        category: validation.data.category ?? "other",
        parked: validation.data.parked ?? false,
        order: validation.data.order ?? 0,
        touchedAt: now,
        source: token.label,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      return res.status(201).json(toApiThread(created));
    }

    const outcome = await updateThreadBySlug(token.userId, slug, validation.data, {
      expectedVersion,
      source: token.label,
    });
    if (outcome.kind === "not_found") return error(res, 404, "not_found", "That Resume Point was not found.");
    if (outcome.kind === "conflict") {
      return res.status(409).json({
        error: { code: "conflict", message: "This Resume Point changed before your write was applied.", fields: {} },
        thread: toApiThread(outcome.current),
      });
    }
    return res.json(toApiThread(outcome.thread));
  });

  router.post("/:slug/done", async (req, res) => {
    const token = res.locals.assistantToken as TokenRecord;
    const slug = String(req.params.slug ?? "").toLowerCase();
    if (!validSlug(slug)) return error(res, 400, "validation", "Use a valid Resume Point slug.", { slug: "Use lowercase letters, numbers, and hyphens (max 64)." });
    const nextAction = req.body?.nextAction;
    if (nextAction !== undefined && typeof nextAction !== "string") {
      return error(res, 400, "validation", "One or more fields need attention.", { nextAction: "Expected text." });
    }
    const nextActionError = validateOneNextAction(nextAction ?? "");
    if (nextActionError) return error(res, 400, "validation", "One or more fields need attention.", { nextAction: nextActionError });
    const outcome = await completeThread(token.userId, slug, nextAction ?? "", token.label);
    if (!outcome) return error(res, 404, "not_found", "That Resume Point was not found.");
    return res.json(toApiThread(outcome));
  });

  router.delete("/:slug", async (req, res) => {
    const token = res.locals.assistantToken as TokenRecord;
    const slug = String(req.params.slug ?? "").toLowerCase();
    if (!validSlug(slug)) return error(res, 400, "validation", "Use a valid Resume Point slug.", { slug: "Use lowercase letters, numbers, and hyphens (max 64)." });
    const outcome = await updateThreadBySlug(token.userId, slug, { parked: true }, {
      source: token.label,
    });
    if (outcome.kind === "not_found") return error(res, 404, "not_found", "That Resume Point was not found.");
    if (outcome.kind === "conflict") {
      return res.status(409).json({
        error: { code: "conflict", message: "This Resume Point changed before it could be archived.", fields: {} },
        thread: toApiThread(outcome.current),
      });
    }

    // A connected assistant may set aside a thread, but cannot make a
    // member-created work record disappear. The member can unpark it in the
    // Resume Point archive, while permanent account deletion stays explicit.
    return res.status(200).json({
      archived: true,
      thread: toApiThread(outcome.thread),
    });
  });

  app.use("/api/v1/threads", router);
}
