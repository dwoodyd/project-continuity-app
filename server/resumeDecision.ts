import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  continuityEvents,
  threads,
  users,
  type ContinuityEvent,
  type Thread,
} from "../drizzle/schema";
import { getDb, getFocusResumePointContext } from "./db";
import { THREAD_SLUG_PATTERN, threadCategorySchema } from "./threads";

export const DECISION_EVENT_TYPE = "decide_for_me_started";
export const DECISION_EVENT_LABEL = "Started a Resume Point with Decide for me";
const slugSchema = z.string().regex(THREAD_SLUG_PATTERN);

export const startFromDecisionSchema = z
  .object({
    decisionId: z.string().uuid(),
    offeredSlugs: z.array(slugSchema).min(2).max(1000),
    randomSlug: slugSchema,
    startedSlug: slugSchema,
    path: z.enum(["random_pick", "reached_for"]),
    // Optional only for compatibility with the previously deployed client.
    // The persistent control always supplies the exact displayed start.
    startedSnapshot: z.object({
      id: z.string().uuid(),
      title: z.string().min(1).max(80),
      category: z.string().min(1).max(64),
      nextAction: z.string().min(1).max(200),
    }).strict().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (new Set(input.offeredSlugs).size !== input.offeredSlugs.length) {
      ctx.addIssue({
        code: "custom",
        path: ["offeredSlugs"],
        message: "Offer each Resume Point only once.",
      });
    }
    for (const field of ["randomSlug", "startedSlug"] as const) {
      if (!input.offeredSlugs.includes(input[field])) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "Choose a Resume Point from this card.",
        });
      }
    }
    if (
      (input.path === "random_pick") !==
      (input.startedSlug === input.randomSlug)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["path"],
        message: "The start path must match the chosen Resume Point.",
      });
    }
  });

export const decisionHistorySchema = z
  .object({
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict()
  .optional();

export type StartFromDecisionInput = z.infer<typeof startFromDecisionSchema>;
export type DecisionCardChoice = {
  id: string;
  slug: string;
  title: string;
  category: Thread["category"];
  nextAction: string;
};

const threadIdentitySchema = z
  .object({ id: z.string().uuid(), slug: slugSchema })
  .strict();
const metadataSchema = z
  .object({
    schemaVersion: z.literal(1),
    decisionId: z.string().uuid(),
    selectedThread: threadIdentitySchema
      .extend({
        title: z.string().min(1).max(80),
        category: threadCategorySchema,
        nextAction: z.string().min(1).max(200),
      })
      .strict(),
    randomThread: threadIdentitySchema,
    offeredThreads: z.array(threadIdentitySchema).min(2).max(1000),
    path: z.enum(["random_pick", "reached_for"]),
    // UTC milliseconds; presentation alone localizes this factual record.
    startedAt: z.number().int().nonnegative(),
  })
  .strict();
export type DecisionMetadata = z.infer<typeof metadataSchema>;
export type DecisionHistoryRecord = {
  eventId: number;
  decisionId: string;
  threadId: string;
  slug: string;
  title: string;
  category: Thread["category"];
  nextAction: string;
  path: StartFromDecisionInput["path"];
  startedAt: number;
};

function snapshotChanged(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message:
      "The Resume Point choices changed. Refresh the card and choose again.",
  });
}

/** Pure validation of the exact currently displayed decision pool. */
export function validateDecisionSnapshot(
  userId: number,
  input: StartFromDecisionInput,
  choices: readonly DecisionCardChoice[],
  ownedThreads: readonly Thread[],
  startedAt: number
): DecisionMetadata {
  startFromDecisionSchema.parse(input);
  const card = choices;
  const offered = new Set(input.offeredSlugs);
  // Exact set equality rejects subsets, supersets, and stale decision pools.
  if (
    card.length !== offered.size ||
    card.length < 2 ||
    new Set(card.map(choice => choice.slug)).size !== card.length
  )
    snapshotChanged();
  for (const choice of card) {
    if (!offered.has(choice.slug)) snapshotChanged();
    const thread = ownedThreads.find(row => row.slug === choice.slug);
    if (
      !thread ||
      thread.userId !== userId ||
      thread.parked ||
      !thread.nextAction.trim()
    )
      snapshotChanged();
    if (
      thread.id !== choice.id ||
      thread.title !== choice.title ||
      thread.category !== choice.category ||
      thread.nextAction !== choice.nextAction
    )
      snapshotChanged();
  }
  if (input.offeredSlugs.some(slug => !card.some(choice => choice.slug === slug)))
    snapshotChanged();
  const selected = card.find(choice => choice.slug === input.startedSlug)!;
  const random = card.find(choice => choice.slug === input.randomSlug)!;
  if (input.startedSnapshot && (
    input.startedSnapshot.id !== selected.id ||
    input.startedSnapshot.title !== selected.title ||
    input.startedSnapshot.category !== selected.category ||
    input.startedSnapshot.nextAction !== selected.nextAction
  )) snapshotChanged();
  return metadataSchema.parse({
    schemaVersion: 1,
    decisionId: input.decisionId,
    selectedThread: { ...selected },
    randomThread: { id: random.id, slug: random.slug },
    offeredThreads: input.offeredSlugs.map(slug => {
      const choice = card.find(row => row.slug === slug)!;
      return { id: choice.id, slug: choice.slug };
    }),
    path: input.path,
    startedAt,
  });
}

function parseMetadata(event: ContinuityEvent): DecisionMetadata | null {
  if (event.eventType !== DECISION_EVENT_TYPE || !event.metadata) return null;
  try {
    const parsed = metadataSchema.safeParse(JSON.parse(event.metadata));
    if (!parsed.success || !parsed.data.selectedThread.nextAction.trim())
      return null;
    const data = parsed.data;
    if (
      !startFromDecisionSchema.safeParse({
        decisionId: data.decisionId,
        offeredSlugs: data.offeredThreads.map(thread => thread.slug),
        randomSlug: data.randomThread.slug,
        startedSlug: data.selectedThread.slug,
        path: data.path,
      }).success
    )
      return null;
    if (
      !data.offeredThreads.some(
        thread =>
          thread.id === data.selectedThread.id &&
          thread.slug === data.selectedThread.slug
      ) ||
      !data.offeredThreads.some(
        thread =>
          thread.id === data.randomThread.id &&
          thread.slug === data.randomThread.slug
      )
    )
      return null;
    return data;
  } catch {
    return null;
  }
}

function matchesInput(
  data: DecisionMetadata,
  input: StartFromDecisionInput
): boolean {
  return (
    data.decisionId === input.decisionId &&
    data.path === input.path &&
    data.selectedThread.slug === input.startedSlug &&
    data.randomThread.slug === input.randomSlug &&
    (!input.startedSnapshot || (
      input.startedSnapshot.id === data.selectedThread.id &&
      input.startedSnapshot.title === data.selectedThread.title &&
      input.startedSnapshot.category === data.selectedThread.category &&
      input.startedSnapshot.nextAction === data.selectedThread.nextAction
    )) &&
    data.offeredThreads.length === input.offeredSlugs.length &&
    data.offeredThreads.every(
      (thread, index) => thread.slug === input.offeredSlugs[index]
    )
  );
}

function requireVisibleEvent(
  event: ContinuityEvent | null,
  userId: number,
  eventId: number,
  metadata: DecisionMetadata
): ContinuityEvent {
  const visible = event && parseMetadata(event);
  if (
    !event ||
    event.id !== eventId ||
    event.userId !== userId ||
    event.label !== DECISION_EVENT_LABEL ||
    !visible ||
    JSON.stringify(visible) !== JSON.stringify(metadata)
  ) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The start record could not be verified. Retry this same choice.",
    });
  }
  return event;
}

/** Injectable persistence boundary: no scores, thread mutations, or focus-session side effects. */
export interface DecisionWriter {
  findDecision(
    userId: number,
    decisionId: string
  ): Promise<ContinuityEvent | null>;
  getOfferedThreads(userId: number, slugs: string[]): Promise<Thread[]>;
  getFocusContext(userId: number): Promise<{
    choices: DecisionCardChoice[];
    decisionChoices?: DecisionCardChoice[];
  }>;
  insertEvent(userId: number, metadata: DecisionMetadata): Promise<number>;
  readEvent(userId: number, eventId: number): Promise<ContinuityEvent | null>;
}
export interface DecisionStore {
  withMemberLock<T>(
    userId: number,
    work: (writer: DecisionWriter) => Promise<T>
  ): Promise<T>;
  readEvent(userId: number, eventId: number): Promise<ContinuityEvent | null>;
  listHistory(userId: number, limit: number): Promise<ContinuityEvent[]>;
}

export function createResumeDecisionService(
  store: DecisionStore,
  now: () => number = Date.now
) {
  return {
    async start(
      userId: number,
      rawInput: StartFromDecisionInput
    ): Promise<{ eventId: number; startedSlug: string }> {
      const input = startFromDecisionSchema.parse(rawInput);
      const saved = await store.withMemberLock(userId, async writer => {
        const previous = await writer.findDecision(userId, input.decisionId);
        if (previous) {
          const data = parseMetadata(previous);
          if (
            previous.userId !== userId ||
            !data ||
            !matchesInput(data, input)
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "This decision already has a different recorded outcome.",
            });
          }
          return { eventId: previous.id, metadata: data };
        }
        const owned = await writer.getOfferedThreads(
          userId,
          input.offeredSlugs
        );
        const context = await writer.getFocusContext(userId);
        const metadata = validateDecisionSnapshot(
          userId,
          input,
          context.decisionChoices ?? context.choices,
          owned,
          now()
        );
        const eventId = await writer.insertEvent(userId, metadata);
        requireVisibleEvent(
          await writer.readEvent(userId, eventId),
          userId,
          eventId,
          metadata
        );
        return { eventId, metadata };
      });
      // Wait for commit, then prove visibility through the ordinary DB read boundary.
      requireVisibleEvent(
        await store.readEvent(userId, saved.eventId),
        userId,
        saved.eventId,
        saved.metadata
      );
      return {
        eventId: saved.eventId,
        startedSlug: saved.metadata.selectedThread.slug,
      };
    },
    async history(
      userId: number,
      rawInput?: { limit?: number }
    ): Promise<DecisionHistoryRecord[]> {
      const limit = decisionHistorySchema.parse(rawInput)?.limit ?? 20;
      const rows = await store.listHistory(userId, limit);
      return rows.slice(0, limit).flatMap(event => {
        const data = event.userId === userId ? parseMetadata(event) : null;
        if (!data) return [];
        return [
          {
            eventId: event.id,
            decisionId: data.decisionId,
            threadId: data.selectedThread.id,
            slug: data.selectedThread.slug,
            title: data.selectedThread.title,
            category: data.selectedThread.category,
            nextAction: data.selectedThread.nextAction,
            path: data.path,
            startedAt: data.startedAt,
          },
        ];
      });
    },
  };
}

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type ReadDatabase = Pick<Database, "select">;
async function requireDb(): Promise<Database> {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "The database is unavailable. Your start was not confirmed.",
    });
  return db;
}
async function readEvent(
  db: ReadDatabase,
  userId: number,
  eventId: number
): Promise<ContinuityEvent | null> {
  const [event] = await db
    .select()
    .from(continuityEvents)
    .where(
      and(
        eq(continuityEvents.userId, userId),
        eq(continuityEvents.id, eventId),
        eq(continuityEvents.eventType, DECISION_EVENT_TYPE)
      )
    )
    .limit(1);
  return event ?? null;
}

export const decisionDatabaseStore: DecisionStore = {
  async withMemberLock(userId, work) {
    const db = await requireDb();
    return db.transaction(
      async tx => {
        // Existing member row provides cross-request/process retry serialization without a migration.
        const [member] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1)
          .for("update");
        if (!member)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Member not found.",
          });
        return work({
          async findDecision(memberId, decisionId) {
            // Filter the exact UUID in SQL; never load a member's event history into JS for retry.
            const rows = await tx
              .select()
              .from(continuityEvents)
              .where(
                and(
                  eq(continuityEvents.userId, memberId),
                  eq(continuityEvents.eventType, DECISION_EVENT_TYPE),
                  sql`JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_VALID(${continuityEvents.metadata}) THEN ${continuityEvents.metadata} ELSE '{}' END, '$.decisionId')) = ${decisionId}`
                )
              )
              .orderBy(desc(continuityEvents.id))
              .limit(2);
            if (rows.length > 1)
              throw new TRPCError({
                code: "CONFLICT",
                message: "This decision has conflicting records.",
              });
            return rows[0] ?? null;
          },
          async getOfferedThreads(memberId, slugs) {
            return tx
              .select()
              .from(threads)
              .where(
                and(eq(threads.userId, memberId), inArray(threads.slug, slugs))
              )
              .orderBy(asc(threads.id))
              .for("update");
          },
          async getFocusContext(memberId) {
            return getFocusResumePointContext(memberId);
          },
          async insertEvent(memberId, metadata) {
            const [result] = await tx.insert(continuityEvents).values({
              userId: memberId,
              eventType: DECISION_EVENT_TYPE,
              label: DECISION_EVENT_LABEL,
              metadata: JSON.stringify(metadata),
              createdAt: new Date(metadata.startedAt),
            });
            const eventId = Number(result.insertId);
            if (
              result.affectedRows !== 1 ||
              !Number.isSafeInteger(eventId) ||
              eventId <= 0
            ) {
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "The start record was not saved.",
              });
            }
            return eventId;
          },
          readEvent: (memberId, eventId) => readEvent(tx, memberId, eventId),
        });
      },
      { isolationLevel: "read committed" }
    );
  },
  async readEvent(userId, eventId) {
    return readEvent(await requireDb(), userId, eventId);
  },
  async listHistory(userId, limit) {
    const db = await requireDb();
    return db
      .select()
      .from(continuityEvents)
      .where(
        and(
          eq(continuityEvents.userId, userId),
          eq(continuityEvents.eventType, DECISION_EVENT_TYPE)
        )
      )
      .orderBy(desc(continuityEvents.createdAt), desc(continuityEvents.id))
      .limit(limit);
  },
};

const resumeDecisionService = createResumeDecisionService(
  decisionDatabaseStore
);
export const startFromDecision = resumeDecisionService.start;
export const getDecisionHistory = resumeDecisionService.history;
