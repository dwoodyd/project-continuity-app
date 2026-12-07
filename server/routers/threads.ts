import { randomBytes, randomUUID, createHash } from "crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  completeThread,
  countActiveAssistantTokens,
  createAssistantToken,
  createThread,
  getFocusResumePointContext,
  getThreadBySlug,
  listAssistantTokens,
  listThreads,
  revokeAssistantToken,
  updateThreadBySlug,
} from "../db";
import {
  THREAD_CATEGORIES,
  THREAD_SLUG_PATTERN,
  slugifyThreadTitle,
  threadDoneState,
  validateOneNextAction,
  validateThreadState,
} from "../threads";
import { protectedProcedure, router } from "../_core/trpc";
import { listMcpConnectionsForUser, revokeMcpConnectionForUser } from "../mcpServer";
import { decisionHistorySchema, getDecisionHistory, startFromDecision, startFromDecisionSchema } from "../resumeDecision";

const categorySchema = z.enum(THREAD_CATEGORIES);
const writeSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  state: z.string().max(600).optional(),
  nextAction: z.string().max(200).optional(),
  hardDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  hardDateLabel: z.string().max(80).nullable().optional(),
  category: categorySchema.optional(),
  parked: z.boolean().optional(),
  order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
}).strict();

function assertSingleNextAction(nextAction: string | undefined) {
  if (nextAction === undefined) return;
  const error = validateOneNextAction(nextAction);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
}

function assertThreadState(state: string | undefined) {
  if (state === undefined) return;
  const error = validateThreadState(state);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
}

async function nextAvailableSlug(userId: number, title: string): Promise<string> {
  const base = slugifyThreadTitle(title);
  for (let suffix = 0; suffix < 500; suffix += 1) {
    const candidate = suffix === 0 ? base : `${base.slice(0, 64 - String(suffix).length - 1)}-${suffix}`;
    if (!(await getThreadBySlug(userId, candidate))) return candidate;
  }
  throw new TRPCError({ code: "CONFLICT", message: "Choose a more distinctive title for this Resume Point." });
}

function hashToken(raw: string) {
  return createHash("sha256").update(raw).digest("hex");
}

export const threadsRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => listThreads(ctx.user.id)),

  getFocusContext: protectedProcedure.query(async ({ ctx }) => getFocusResumePointContext(ctx.user.id)),

  startFromDecision: protectedProcedure
    .input(startFromDecisionSchema)
    .mutation(async ({ ctx, input }) => startFromDecision(ctx.user.id, input)),

  getDecisionHistory: protectedProcedure
    .input(decisionHistorySchema)
    .query(async ({ ctx, input }) => getDecisionHistory(ctx.user.id, input)),

  create: protectedProcedure
    .input(z.object({
      title: z.string().trim().min(1).max(80),
      state: z.string().max(600).default(""),
      nextAction: z.string().max(200).default(""),
      category: categorySchema.default("other"),
      hardDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      hardDateLabel: z.string().max(80).nullable().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      assertSingleNextAction(input.nextAction);
      assertThreadState(input.state);
      const now = new Date();
      const slug = await nextAvailableSlug(ctx.user.id, input.title);
      return createThread({
        id: randomUUID(),
        userId: ctx.user.id,
        slug,
        title: input.title,
        state: input.state.trim(),
        nextAction: input.nextAction.trim(),
        hardDate: input.hardDate ?? null,
        hardDateLabel: input.hardDateLabel ?? null,
        category: input.category,
        parked: false,
        order: 0,
        touchedAt: now,
        source: "app",
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
    }),

  update: protectedProcedure
    .input(z.object({ slug: z.string().regex(THREAD_SLUG_PATTERN), expectedVersion: z.number().int().positive().optional(), changes: writeSchema }).strict())
    .mutation(async ({ ctx, input }) => {
      assertSingleNextAction(input.changes.nextAction);
      assertThreadState(input.changes.state);
      const outcome = await updateThreadBySlug(ctx.user.id, input.slug, input.changes, { expectedVersion: input.expectedVersion, source: "app" });
      if (outcome.kind === "not_found") throw new TRPCError({ code: "NOT_FOUND" });
      if (outcome.kind === "conflict") throw new TRPCError({ code: "CONFLICT", message: "This Resume Point changed before your edit was saved." });
      return outcome.thread;
    }),

  done: protectedProcedure
    .input(z.object({ slug: z.string().regex(THREAD_SLUG_PATTERN), nextAction: z.string().max(200).default("") }).strict())
    .mutation(async ({ ctx, input }) => {
      assertSingleNextAction(input.nextAction);
      const updated = await completeThread(ctx.user.id, input.slug, input.nextAction, "app");
      if (!updated) throw new TRPCError({ code: "NOT_FOUND" });
      return updated;
    }),

  tokens: router({
    list: protectedProcedure.query(async ({ ctx }) => listAssistantTokens(ctx.user.id)),
    create: protectedProcedure
      .input(z.object({ label: z.string().trim().min(1).max(80) }).strict())
      .mutation(async ({ ctx, input }) => {
        if (await countActiveAssistantTokens(ctx.user.id) >= 10) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "You can keep up to 10 connected assistant tokens." });
        }
        const rawToken = `ctr_${randomBytes(32).toString("base64url")}`;
        const record = await createAssistantToken({
          id: randomUUID(),
          userId: ctx.user.id,
          label: input.label,
          tokenHash: hashToken(rawToken),
          createdAt: new Date(),
          lastUsedAt: null,
          revokedAt: null,
        });
        return { id: record.id, label: record.label, token: rawToken, createdAt: record.createdAt };
      }),
    revoke: protectedProcedure
      .input(z.object({ id: z.string().uuid() }).strict())
      .mutation(async ({ ctx, input }) => {
        const revoked = await revokeAssistantToken(ctx.user.id, input.id);
        if (!revoked) throw new TRPCError({ code: "NOT_FOUND" });
        return { ok: true };
      }),
  }),

  mcp: router({
    list: protectedProcedure.query(async ({ ctx }) => listMcpConnectionsForUser(ctx.user.id)),
    revoke: protectedProcedure
      .input(z.object({ clientId: z.string().uuid() }).strict())
      .mutation(async ({ ctx, input }) => {
        const revoked = await revokeMcpConnectionForUser(ctx.user.id, input.clientId);
        if (!revoked) throw new TRPCError({ code: "NOT_FOUND" });
        return { ok: true };
      }),
  }),
});

// Kept exported for focused tests of the exact completion history transformation.
export { threadDoneState };
