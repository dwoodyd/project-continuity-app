import { and, asc, desc, eq, gte, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql2";
import { createBoundedDatabasePool } from "./_core/databasePool";
import { addDay } from "./utils/dateUtils";
import { deleteContinuaryAuthMetadata } from "./continuaryAuth/deletion";
import {
  CheckIn,
  DailyPlan,
  IdeaCapture,
  InsertCheckIn,
  InsertDailyPlan,
  InsertIdeaCapture,
  InsertProject,
  InsertReEntryCard,
  InsertSourceItem,
  InsertUser,
  InsertUserProfile,
  InsertWeeklyReview,
  Project,
  ReEntryCard,
  SourceItem,
  UserProfile,
  WeeklyReview,
  checkIns,
  dailyPlans,
  ideaCaptures,
  projects,
  reEntryCards,
  sourceItems,
  userProfiles,
  users,
  weeklyReviews,
  focusSessions,
  bookedFocusSessions,
  distractionEvents,
  projectMemoryEvents,
  weeklyCompass,
  decisions,
  DistractionEvent,
  InsertDistractionEvent,
  InsertProjectMemoryEvent,
  ProjectMemoryEvent,
  WeeklyCompass,
  InsertWeeklyCompass,
  Decision,
  InsertDecision,
  FocusSession,
  BookedFocusSession,
  pushSubscriptions,
  notificationLog,
  projectHealthScores,
  patternInsights,
  ProjectHealthScore,
  InsertProjectHealthScore,
  PatternInsight,
  InsertPatternInsight,
  betaInvites,
  BetaInvite,
  InsertBetaInvite,
  revokedSessions,
  RevokedSession,
  InsertRevokedSession,
  firstMovableSteps,
  FirstMovableStep,
  InsertFirstMovableStep,
  thresholdDiagnoses,
  ThresholdDiagnosis,
  InsertThresholdDiagnosis,
  evidenceLogSummaries,
  EvidenceLogSummary,
  InsertEvidenceLogSummary,
  feedbackSubmissions,
  FeedbackSubmission,
  InsertFeedbackSubmission,
  scratchNotes,
  ScratchNote,
  InsertScratchNote,
  waitlistRequests,
  moodLogs,
  MoodLog,
  InsertMoodLog,
  foundingApplications,
  FoundingApplication,
  coworkingRooms,
  coworkingSessions,
  taskEstimates,
  TaskEstimate,
  InsertTaskEstimate,
  surfaceEvents,
  InsertSurfaceEvent,
  unstickInvocations,
  InsertUnstickInvocation,
  threadLocks,
  ThreadLock,
  InsertThreadLock,
  wrenLetters,
  WrenLetter,
  threads,
  Thread,
  InsertThread,
  assistantTokens,
  AssistantToken,
  InsertAssistantToken,
  mcpOAuthClients,
  McpOAuthClient,
  InsertMcpOAuthClient,
  mcpOAuthGrants,
  McpOAuthGrant,
  InsertMcpOAuthGrant,
  mcpAuthorizationRequests,
  McpAuthorizationRequest,
  InsertMcpAuthorizationRequest,
  mcpAuthorizationCodes,
  McpAuthorizationCode,
  InsertMcpAuthorizationCode,
  mcpRefreshTokens,
  McpRefreshToken,
  InsertMcpRefreshToken,
  memberTasks,
  MemberTask,
  taskEvents,
} from "../drizzle/schema";

// Query helpers intentionally do not expose a driver client. This leaves the
// connection implementation swappable without widening the rest of the data layer.
type ApplicationDatabase = Omit<ReturnType<typeof drizzle>, "$client">;
let _db: ApplicationDatabase | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle({ client: createBoundedDatabasePool(process.env.DATABASE_URL) });
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ─── Users ────────────────────────────────────────────────────────────────────
export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) return;
  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  for (const field of textFields) {
    const value = user[field];
    if (value === undefined) continue;
    const normalized = value ?? null;
    values[field] = normalized;
    // Provider identity only seeds new or genuinely unnamed accounts. Decide
    // inside the duplicate-key write so a concurrent chosen-name save cannot
    // be overwritten by a stale read during sign-in. REGEXP includes tabs and
    // line breaks, which MySQL's default TRIM alone would not consider blank.
    updateSet[field] = field === "name"
      ? sql`CASE WHEN ${users.name} IS NULL OR ${users.name} REGEXP ${"^[[:space:]]*$"} THEN ${normalized} ELSE ${users.name} END`
      : normalized;
  }
  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function updateUserName(userId: number, name: string): Promise<{ name: string }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ name }).where(eq(users.id, userId));
  const [saved] = await db.select({ name: users.name }).from(users)
    .where(eq(users.id, userId)).limit(1);
  if (!saved) throw new Error("Member not found after saving name");
  if (saved.name !== name) throw new Error("Member name write could not be verified");
  return { name: saved.name };
}

export async function markWelcomeNotified(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set({ welcomeNotified: true }).where(eq(users.id, userId));
}

export async function setUserInviteCode(userId: number, code: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set({ inviteCode: code }).where(eq(users.id, userId));
}

// ─── User Profiles ────────────────────────────────────────────────────────────
export async function getUserProfile(userId: number): Promise<UserProfile | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1);
  return result[0];
}

export async function upsertUserProfile(profile: InsertUserProfile): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(userProfiles).values(profile).onDuplicateKeyUpdate({ set: profile });
}

export async function updateUserProfile(userId: number, updates: Partial<InsertUserProfile>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(userProfiles).set(updates).where(eq(userProfiles.userId, userId));
}

// ─── Projects ─────────────────────────────────────────────────────────────────
export async function getProjects(userId: number, includeArchived = false): Promise<Project[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projects)
    .where(and(eq(projects.userId, userId), includeArchived ? undefined : ne(projects.status, "archived")))
    .orderBy(desc(projects.updatedAt));
}

export async function getActiveProjects(userId: number): Promise<Project[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projects)
    .where(and(eq(projects.userId, userId), eq(projects.status, "active")))
    .orderBy(desc(projects.lastTouchedAt));
}

export async function getPausedProjects(userId: number): Promise<Project[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projects)
    .where(and(eq(projects.userId, userId), eq(projects.status, "paused")))
    .orderBy(desc(projects.updatedAt));
}

export async function getProjectById(id: number, userId: number): Promise<Project | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(projects)
    .where(and(eq(projects.id, id), eq(projects.userId, userId))).limit(1);
  return result[0];
}

export async function createProject(project: InsertProject): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(projects).values(project);
  return (result[0] as any).insertId;
}

export async function updateProject(id: number, userId: number, updates: Partial<InsertProject>): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(projects).set({ ...updates, lastTouchedAt: new Date() })
    .where(and(eq(projects.id, id), eq(projects.userId, userId)));
}

export async function getColdProjects(userId: number, thresholdDays: number): Promise<Project[]> {
  const db = await getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - thresholdDays * 24 * 60 * 60 * 1000);
  return db.select().from(projects)
    .where(and(
      eq(projects.userId, userId),
      eq(projects.status, "active"),
      lte(projects.lastTouchedAt, cutoff)
    ));
}

// ─── Source Items ─────────────────────────────────────────────────────────────
export async function getSourceItems(userId: number): Promise<SourceItem[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(sourceItems)
    .where(eq(sourceItems.userId, userId))
    .orderBy(desc(sourceItems.createdAt));
}

export async function getSourceItemsByState(userId: number, state: SourceItem["state"]): Promise<SourceItem[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(sourceItems)
    .where(and(eq(sourceItems.userId, userId), eq(sourceItems.state, state)))
    .orderBy(desc(sourceItems.createdAt));
}

export async function getSourceItemById(id: number, userId: number): Promise<SourceItem | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(sourceItems)
    .where(and(eq(sourceItems.id, id), eq(sourceItems.userId, userId))).limit(1);
  return result[0];
}

export async function createSourceItem(item: InsertSourceItem): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(sourceItems).values(item);
  return (result[0] as any).insertId;
}

export async function updateSourceItem(id: number, userId: number, updates: Partial<InsertSourceItem>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(sourceItems).set(updates)
    .where(and(eq(sourceItems.id, id), eq(sourceItems.userId, userId)));
}

export async function batchUpdateSourceItemsState(
  ids: number[],
  userId: number,
  state: SourceItem["state"]
): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  if (!db) return;
  await db.update(sourceItems)
    .set({ state })
    .where(and(eq(sourceItems.userId, userId), sql`${sourceItems.id} IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`));
}

// ─── Daily Plans ──────────────────────────────────────────────────────────────
export async function getDailyPlan(userId: number, date: string): Promise<DailyPlan | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(dailyPlans)
    .where(and(eq(dailyPlans.userId, userId), eq(dailyPlans.date, date))).limit(1);
  return result[0];
}

export async function getRecentDailyPlans(userId: number, limit = 7): Promise<DailyPlan[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(dailyPlans)
    .where(eq(dailyPlans.userId, userId))
    .orderBy(desc(dailyPlans.date))
    .limit(limit);
}

/**
 * Returns the latest prior plan that explicitly records a task-list decision.
 * This is indexed by member/date and deliberately has no rolling history window:
 * the single latest explicit snapshot, even after a long absence, defines the
 * member's durable unfinished-work thread.
 */
export async function getPriorDailyPlans(userId: number, beforeDate: string): Promise<DailyPlan[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(dailyPlans)
    .where(and(
      eq(dailyPlans.userId, userId),
      lt(dailyPlans.date, beforeDate),
      or(isNotNull(dailyPlans.criticalTasks), isNotNull(dailyPlans.tomorrowTasks)),
    ))
    .orderBy(desc(dailyPlans.date))
    .limit(1);
}

export async function upsertDailyPlan(plan: InsertDailyPlan): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // The unique (userId, date) key makes concurrent Today requests converge on a
  // single authoritative plan instead of leaving one task snapshot hidden.
  await db.insert(dailyPlans).values(plan).onDuplicateKeyUpdate({
    set: plan,
  });
  const saved = await getDailyPlan(plan.userId, plan.date!);
  if (!saved) throw new Error("Daily plan was not available after saving");
  return saved.id;
}

export async function updateDailyPlan(id: number, userId: number, updates: Partial<InsertDailyPlan>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(dailyPlans).set(updates)
    .where(and(eq(dailyPlans.id, id), eq(dailyPlans.userId, userId)));
}

type DailyPlanTask = {
  id?: string;
  title?: string;
  done?: boolean;
  carryoverCount?: number;
  [key: string]: unknown;
};

function parseDailyPlanTasks(raw: string | null): DailyPlanTask[] {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ─── Durable task ledger ─────────────────────────────────────────────────────
// `daily_plans` is retained as the fast screen projection during the transition
// away from JSON-only task storage. Every task command below writes both the
// projection and a member-scoped task record plus immutable event in the same
// transaction. A bad or stale whole-list projection can therefore never erase
// an open task: hydration restores it from the durable record on the next read.
export type DurableTaskPayload = DailyPlanTask & {
  id: string;
  title: string;
  continuityOrder?: number;
};
type TaskProjection = "today" | "tomorrow";
type TaskStatus = "open" | "completed" | "archived";

function isDurableTaskPayload(value: unknown): value is DurableTaskPayload {
  return Boolean(value)
    && typeof value === "object"
    && typeof (value as DurableTaskPayload).id === "string"
    && typeof (value as DurableTaskPayload).title === "string";
}

function parseDurableTaskPayload(raw: string): DurableTaskPayload | null {
  try {
    const parsed = JSON.parse(raw);
    return isDurableTaskPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function taskStatusFromPayload(task: DurableTaskPayload): TaskStatus {
  return task.done ? "completed" : "open";
}

function taskPayloadForStorage(task: DurableTaskPayload, order?: number): DurableTaskPayload {
  return {
    ...task,
    id: task.id.trim(),
    title: task.title.trim(),
    ...(typeof order === "number" ? { continuityOrder: order } : {}),
  };
}

async function writeTaskEvent(
  tx: any,
  input: {
    userId: number;
    taskId: string;
    eventType: string;
    fromDate?: string | null;
    toDate?: string | null;
    snapshot: DurableTaskPayload;
    metadata?: Record<string, unknown>;
  }
) {
  await tx.insert(taskEvents).values({
    userId: input.userId,
    taskId: input.taskId,
    eventType: input.eventType,
    fromDate: input.fromDate ?? null,
    toDate: input.toDate ?? null,
    snapshot: JSON.stringify(input.snapshot),
    metadata: input.metadata ? JSON.stringify(input.metadata) : null,
  });
}

async function upsertDurableTaskInTransaction(
  tx: any,
  input: {
    userId: number;
    task: DurableTaskPayload;
    scheduledDate: string;
    projection: TaskProjection;
    eventType: string;
    origin: string;
    fromDate?: string | null;
    metadata?: Record<string, unknown>;
    // Projection writers must never revive a member's intentional archive or
    // completion. Dedicated commands below are the only way to change those.
    preserveTerminalState?: boolean;
    forceStatus?: TaskStatus;
  }
): Promise<MemberTask> {
  const task = taskPayloadForStorage(input.task);
  if (!task.id || !task.title) throw new Error("A durable task needs an id and title");
  const existing = (await tx.select().from(memberTasks)
    .where(and(eq(memberTasks.userId, input.userId), eq(memberTasks.taskId, task.id)))
    .limit(1))[0] as MemberTask | undefined;

  const desiredStatus = input.forceStatus ?? taskStatusFromPayload(task);
  const status: TaskStatus = input.preserveTerminalState && existing
    && (existing.status === "archived" || existing.status === "completed")
    ? existing.status
    : desiredStatus;
  const payload = status === "completed" ? { ...task, done: true } : task;
  const payloadJson = JSON.stringify(payload);

  if (existing) {
    const unchanged = existing.title === payload.title
      && existing.payload === payloadJson
      && existing.status === status
      && existing.scheduledDate === input.scheduledDate
      && existing.projection === input.projection;
    // A member-requested restoration is meaningful audit history even if the
    // imported legacy snapshot already has the same present-day state.
    if (unchanged && input.eventType !== "restored") return existing;
    await tx.update(memberTasks).set({
      title: payload.title,
      payload: payloadJson,
      status,
      scheduledDate: input.scheduledDate,
      projection: input.projection,
      origin: input.origin,
      version: existing.version + 1,
      completedAt: status === "completed" ? new Date() : null,
      archivedAt: status === "archived" ? new Date() : null,
    }).where(and(eq(memberTasks.id, existing.id), eq(memberTasks.userId, input.userId)));
  } else {
    await tx.insert(memberTasks).values({
      userId: input.userId,
      taskId: task.id,
      title: payload.title,
      payload: payloadJson,
      status,
      scheduledDate: input.scheduledDate,
      projection: input.projection,
      origin: input.origin,
      completedAt: status === "completed" ? new Date() : null,
      archivedAt: status === "archived" ? new Date() : null,
    });
  }

  const saved = (await tx.select().from(memberTasks)
    .where(and(eq(memberTasks.userId, input.userId), eq(memberTasks.taskId, task.id)))
    .limit(1))[0] as MemberTask | undefined;
  if (!saved) throw new Error("Task was not available after saving");
  await writeTaskEvent(tx, {
    userId: input.userId,
    taskId: task.id,
    eventType: input.eventType,
    fromDate: input.fromDate,
    toDate: input.scheduledDate,
    snapshot: payload,
    metadata: { ...(input.metadata ?? {}), projection: input.projection, status },
  });
  return saved;
}

async function ensureDailyPlanInTransaction(tx: any, userId: number, date: string) {
  let plan = (await tx.select().from(dailyPlans)
    .where(and(eq(dailyPlans.userId, userId), eq(dailyPlans.date, date))).limit(1))[0];
  if (!plan) {
    await tx.insert(dailyPlans).values({ userId, date, criticalTasks: "[]" })
      .onDuplicateKeyUpdate({ set: { date } });
    plan = (await tx.select().from(dailyPlans)
      .where(and(eq(dailyPlans.userId, userId), eq(dailyPlans.date, date))).limit(1))[0];
  }
  if (!plan) throw new Error("Daily plan was not available for a task write");
  return plan;
}

/**
 * Replaces a screen projection only after every task has been preserved in the
 * ledger. Set archiveMissing only for an explicit member list edit, never for a
 * generic JSON writer or a background reconstruction.
 */
export async function saveDurableTaskProjection(input: {
  userId: number;
  planDate: string;
  scheduledDate: string;
  projection: TaskProjection;
  tasks: DurableTaskPayload[];
  eventType: string;
  origin: string;
  archiveMissing?: boolean;
  preserveTerminalState?: boolean;
  metadata?: Record<string, unknown>;
}): Promise<{ plan: DailyPlan; tasks: DurableTaskPayload[] }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const plan = await ensureDailyPlanInTransaction(tx, input.userId, input.planDate);
    const nextTasks = input.tasks.map((task, order) => taskPayloadForStorage(task, order));
    const taskIds = new Set(nextTasks.map((task) => task.id));
    for (const task of nextTasks) {
      await upsertDurableTaskInTransaction(tx, {
        userId: input.userId,
        task,
        scheduledDate: input.scheduledDate,
        projection: input.projection,
        eventType: input.eventType,
        origin: input.origin,
        metadata: input.metadata,
        preserveTerminalState: input.preserveTerminalState ?? true,
      });
    }

    if (input.archiveMissing) {
      const active = await tx.select().from(memberTasks).where(and(
        eq(memberTasks.userId, input.userId),
        eq(memberTasks.scheduledDate, input.scheduledDate),
        eq(memberTasks.projection, input.projection),
        eq(memberTasks.status, "open"),
      ));
      for (const existing of active as MemberTask[]) {
        if (taskIds.has(existing.taskId)) continue;
        const payload = parseDurableTaskPayload(existing.payload);
        if (!payload) continue;
        await upsertDurableTaskInTransaction(tx, {
          userId: input.userId,
          task: payload,
          scheduledDate: input.scheduledDate,
          projection: input.projection,
          eventType: "archived",
          origin: input.origin,
          fromDate: input.planDate,
          metadata: { intentional: true, reason: "member_removed_from_list" },
          forceStatus: "archived",
        });
      }
    }

    const field = input.projection === "today" ? "criticalTasks" : "tomorrowTasks";
    await tx.update(dailyPlans).set({ [field]: JSON.stringify(nextTasks) })
      .where(and(eq(dailyPlans.id, plan.id), eq(dailyPlans.userId, input.userId)));
    const saved = (await tx.select().from(dailyPlans)
      .where(and(eq(dailyPlans.id, plan.id), eq(dailyPlans.userId, input.userId))).limit(1))[0];
    if (!saved || saved[field] !== JSON.stringify(nextTasks)) {
      throw new Error("Task projection write could not be verified");
    }
    return { plan: saved, tasks: nextTasks };
  });
}

export async function addDurableTask(input: {
  userId: number;
  planDate: string;
  scheduledDate: string;
  projection: TaskProjection;
  task: DurableTaskPayload;
  origin: string;
  metadata?: Record<string, unknown>;
}) {
  const existingPlan = await getDailyPlan(input.userId, input.planDate);
  const field = input.projection === "today" ? existingPlan?.criticalTasks : existingPlan?.tomorrowTasks;
  const existingTasks = parseDailyPlanTasks(field ?? null).filter(isDurableTaskPayload);
  if (!existingTasks.some((task) => task.id === input.task.id)) existingTasks.push(input.task);
  const saved = await saveDurableTaskProjection({
    ...input,
    tasks: existingTasks,
    eventType: "created",
  });
  return saved.tasks.find((task) => task.id === input.task.id);
}

/**
 * Imports legacy daily-plan JSON once into the task ledger without altering the
 * original snapshots. It is idempotent: re-running only reconciles a changed
 * historical row, and preserves per-member isolation.
 */
export async function backfillDailyPlanTaskLedger(): Promise<{ plans: number; tasks: number; malformed: number }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const plans = await db.select().from(dailyPlans).orderBy(asc(dailyPlans.date), asc(dailyPlans.id));
  let taskCount = 0;
  let malformed = 0;
  for (const plan of plans) {
    for (const [projection, raw, scheduledDate] of [
      ["today", plan.criticalTasks, plan.date],
      ["tomorrow", plan.tomorrowTasks, addDay(plan.date)],
    ] as const) {
      if (!raw) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { malformed += 1; continue; }
      if (!Array.isArray(parsed)) { malformed += 1; continue; }
      const tasks = parsed.map((value, index) => {
        if (!value || typeof value !== "object") return null;
        const candidate = value as Record<string, unknown>;
        const title = typeof candidate.title === "string" ? candidate.title : typeof candidate.text === "string" ? candidate.text : null;
        const id = typeof candidate.id === "string" && candidate.id ? candidate.id : `legacy-${plan.id}-${projection}-${index}`;
        return title ? { ...candidate, id, title, done: candidate.done === true } as DurableTaskPayload : null;
      }).filter((task): task is DurableTaskPayload => Boolean(task));
      if (!tasks.length) continue;
      taskCount += tasks.length;
      // Import the canonical records and events only. Historical JSON remains
      // byte-for-byte untouched as evidence of what was originally saved.
      await db.transaction(async (tx) => {
        for (const task of tasks) {
          await upsertDurableTaskInTransaction(tx, {
            userId: plan.userId,
            task,
            scheduledDate,
            projection,
            eventType: "legacy_backfill",
            origin: "daily_plan_legacy_backfill",
            preserveTerminalState: false,
            metadata: { dailyPlanId: plan.id, imported: true },
          });
        }
      });
    }
  }
  return { plans: plans.length, tasks: taskCount, malformed };
}

export async function mutateDurableTask(input: {
  userId: number;
  taskId: string;
  eventType: "edited" | "completed" | "reopened" | "archived" | "moved" | "restored";
  title?: string;
  scheduledDate?: string;
  projection?: TaskProjection;
  planDate?: string;
  origin: string;
  metadata?: Record<string, unknown>;
}): Promise<MemberTask | undefined> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const existing = (await tx.select().from(memberTasks)
      .where(and(eq(memberTasks.userId, input.userId), eq(memberTasks.taskId, input.taskId))).limit(1))[0] as MemberTask | undefined;
    if (!existing) return undefined;
    const payload = parseDurableTaskPayload(existing.payload);
    if (!payload) throw new Error("Task payload could not be recovered");
    const targetStatus: TaskStatus = input.eventType === "completed" ? "completed"
      : input.eventType === "archived" ? "archived"
        : "open";
    const next = {
      ...payload,
      ...(input.title ? { title: input.title.trim() } : {}),
      done: targetStatus === "completed",
    };
    const saved = await upsertDurableTaskInTransaction(tx, {
      userId: input.userId,
      task: next,
      scheduledDate: input.scheduledDate ?? existing.scheduledDate,
      projection: input.projection ?? existing.projection,
      eventType: input.eventType,
      origin: input.origin,
      fromDate: existing.scheduledDate,
      metadata: input.metadata,
      forceStatus: targetStatus,
    });
    return saved;
  });
}

export async function hydrateOpenTaskProjection(
  userId: number,
  date: string,
  projection?: TaskProjection,
): Promise<DurableTaskPayload[]> {
  const db = await getDb();
  if (!db) return [];
  const open = await db.select().from(memberTasks).where(and(
    eq(memberTasks.userId, userId),
    eq(memberTasks.status, "open"),
    lte(memberTasks.scheduledDate, date),
  ));
  return (open as MemberTask[])
    // With no projection filter (Today), every open task scheduled on or before
    // this local date remains part of the member's thread. In particular, a
    // Tomorrow task must survive if the member skips the following day too.
    .filter((task) => projection ? task.projection === projection : task.scheduledDate <= date)
    .map((task) => parseDurableTaskPayload(task.payload))
    .filter((task): task is DurableTaskPayload => Boolean(task))
    .sort((a, b) => (a.continuityOrder ?? 0) - (b.continuityOrder ?? 0));
}

export async function listTaskArchive(userId: number, limit = 100): Promise<MemberTask[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(memberTasks).where(and(
    eq(memberTasks.userId, userId),
    or(eq(memberTasks.status, "archived"), eq(memberTasks.status, "completed")),
  )).orderBy(desc(memberTasks.updatedAt)).limit(limit) as Promise<MemberTask[]>;
}

/**
 * Moves one member-authored task in a single transaction. The destination is
 * written and verified before its source snapshot is changed, so a failed move
 * cannot silently drop the task between local days.
 */
export async function moveDailyPlanTaskToDate(input: {
  userId: number;
  fromDate: string;
  toDate: string;
  taskId: string;
}): Promise<{ moved: boolean; reason?: "source_missing" | "task_missing" }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return db.transaction(async (tx) => {
    const sourceRows = await tx.select().from(dailyPlans)
      .where(and(eq(dailyPlans.userId, input.userId), eq(dailyPlans.date, input.fromDate)))
      .limit(1);
    const source = sourceRows[0];
    if (!source) return { moved: false, reason: "source_missing" as const };

    const sourceTasks = parseDailyPlanTasks(source.criticalTasks);
    const task = sourceTasks.find((item) => item.id === input.taskId);
    if (!task) return { moved: false, reason: "task_missing" as const };

    let destinationRows = await tx.select().from(dailyPlans)
      .where(and(eq(dailyPlans.userId, input.userId), eq(dailyPlans.date, input.toDate)))
      .limit(1);
    let destination = destinationRows[0];
    if (!destination) {
      await tx.insert(dailyPlans).values({
        userId: input.userId,
        date: input.toDate,
        criticalTasks: "[]",
      }).onDuplicateKeyUpdate({ set: { date: input.toDate } });
      destinationRows = await tx.select().from(dailyPlans)
        .where(and(eq(dailyPlans.userId, input.userId), eq(dailyPlans.date, input.toDate)))
        .limit(1);
      destination = destinationRows[0];
    }
    if (!destination) throw new Error("Destination daily plan was not available");

    const destinationTasks = parseDailyPlanTasks(destination.criticalTasks);
    const movedTask = {
      ...task,
      done: false,
      carryoverCount: (typeof task.carryoverCount === "number" ? task.carryoverCount : 0) + 1,
    };
    const taskAlreadyThere = destinationTasks.some((item) => item.id === input.taskId);
    const nextDestinationTasks = taskAlreadyThere ? destinationTasks : [...destinationTasks, movedTask];

    if (!isDurableTaskPayload(movedTask)) throw new Error("Moved task was missing its durable identity");
    // Write the canonical destination and journal entry before removing the
    // source projection. The surrounding transaction rolls all three writes
    // back together if destination verification cannot complete.
    await upsertDurableTaskInTransaction(tx, {
      userId: input.userId,
      task: movedTask,
      scheduledDate: input.toDate,
      projection: "today",
      eventType: "moved",
      origin: "check_ins.push_task_to_tomorrow",
      fromDate: input.fromDate,
      metadata: { destinationVerifiedFirst: true },
    });

    await tx.update(dailyPlans)
      .set({ criticalTasks: JSON.stringify(nextDestinationTasks) })
      .where(and(eq(dailyPlans.id, destination.id), eq(dailyPlans.userId, input.userId)));
    await tx.update(dailyPlans)
      .set({ criticalTasks: JSON.stringify(sourceTasks.filter((item) => item.id !== input.taskId)) })
      .where(and(eq(dailyPlans.id, source.id), eq(dailyPlans.userId, input.userId)));

    return { moved: true };
  });
}

// ─── Check-Ins ────────────────────────────────────────────────────────────────
export async function getCheckIns(userId: number, date: string): Promise<CheckIn[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(checkIns)
    .where(and(eq(checkIns.userId, userId), eq(checkIns.date, date)))
    .orderBy(checkIns.createdAt);
}

export async function getRecentCheckIns(userId: number, limit = 14): Promise<CheckIn[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(checkIns)
    .where(eq(checkIns.userId, userId))
    .orderBy(desc(checkIns.createdAt))
    .limit(limit);
}

export async function createCheckIn(checkIn: InsertCheckIn): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(checkIns).values(checkIn);
  return (result[0] as any).insertId;
}

export async function getCheckInById(id: number, userId: number): Promise<CheckIn | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(checkIns)
    .where(and(eq(checkIns.id, id), eq(checkIns.userId, userId)))
    .limit(1);
  return result[0];
}

export async function updateCheckIn(id: number, userId: number, updates: Partial<InsertCheckIn>): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(checkIns).set(updates)
    .where(and(eq(checkIns.id, id), eq(checkIns.userId, userId)));
}

/**
 * The evening close is the member's durable record. Persist its raw answers and
 * tomorrow handoff together, then read the exact row back before reporting it as
 * saved. Re-submissions update the same local-day evening record instead of
 * creating duplicates when a client must retry after an uncertain response.
 */
export async function saveEveningClose(input: {
  userId: number;
  date: string;
  userInput: string;
  tomorrowTasks: string;
  checkInId?: number;
}): Promise<CheckIn> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return db.transaction(async (tx) => {
    const planRows = await tx.select().from(dailyPlans)
      .where(and(eq(dailyPlans.userId, input.userId), eq(dailyPlans.date, input.date)))
      .limit(1);
    let dailyPlanId = planRows[0]?.id;
    if (dailyPlanId) {
      await tx.update(dailyPlans)
        .set({ tomorrowTasks: input.tomorrowTasks })
        .where(and(eq(dailyPlans.id, dailyPlanId), eq(dailyPlans.userId, input.userId)));
    } else {
      const result = await tx.insert(dailyPlans).values({
        userId: input.userId,
        date: input.date,
        tomorrowTasks: input.tomorrowTasks,
      });
      dailyPlanId = Number((result[0] as { insertId?: number }).insertId);
    }

    // An evening handoff is member-authored work, not temporary UI state. Save
    // canonical task records before the close can be reported as held. Removing
    // an item from this explicit list archives it for the member; it is never
    // hard-deleted or silently restored later.
    const plannedTasks = parseDailyPlanTasks(input.tomorrowTasks).filter(isDurableTaskPayload);
    const scheduledDate = addDay(input.date, 1);
    const plannedIds = new Set(plannedTasks.map((task) => task.id));
    for (const task of plannedTasks) {
      await upsertDurableTaskInTransaction(tx, {
        userId: input.userId,
        task,
        scheduledDate,
        projection: "tomorrow",
        eventType: "evening_handoff_saved",
        origin: "check_ins.save_evening_close",
        preserveTerminalState: true,
      });
    }
    const existingHandoffTasks = await tx.select().from(memberTasks).where(and(
      eq(memberTasks.userId, input.userId),
      eq(memberTasks.scheduledDate, scheduledDate),
      eq(memberTasks.projection, "tomorrow"),
      eq(memberTasks.status, "open"),
    ));
    for (const existingTask of existingHandoffTasks as MemberTask[]) {
      if (plannedIds.has(existingTask.taskId)) continue;
      const payload = parseDurableTaskPayload(existingTask.payload);
      if (!payload) continue;
      await upsertDurableTaskInTransaction(tx, {
        userId: input.userId,
        task: payload,
        scheduledDate,
        projection: "tomorrow",
        eventType: "archived",
        origin: "check_ins.save_evening_close",
        fromDate: input.date,
        metadata: { intentional: true, reason: "member_edited_evening_handoff" },
        forceStatus: "archived",
      });
    }

    const existingRows = await tx.select().from(checkIns)
      .where(and(
        eq(checkIns.userId, input.userId),
        eq(checkIns.date, input.date),
        eq(checkIns.type, "evening"),
      ))
      .orderBy(desc(checkIns.createdAt))
      .limit(1);
    const existing = input.checkInId
      ? (await tx.select().from(checkIns)
        .where(and(
          eq(checkIns.id, input.checkInId),
          eq(checkIns.userId, input.userId),
          eq(checkIns.date, input.date),
          eq(checkIns.type, "evening"),
        ))
        .limit(1))[0]
      : existingRows[0];
    if (input.checkInId && !existing) throw new Error("Evening close not found");
    let checkInId: number;
    if (existing) {
      checkInId = existing.id;
      await tx.update(checkIns).set({
        dailyPlanId: dailyPlanId ?? null,
        userInput: input.userInput,
        completedAt: new Date(),
      }).where(and(eq(checkIns.id, checkInId), eq(checkIns.userId, input.userId)));
    } else {
      const result = await tx.insert(checkIns).values({
        userId: input.userId,
        dailyPlanId: dailyPlanId ?? null,
        date: input.date,
        type: "evening",
        userInput: input.userInput,
        completedAt: new Date(),
      });
      checkInId = Number((result[0] as { insertId?: number }).insertId);
    }

    const savedRows = await tx.select().from(checkIns)
      .where(and(eq(checkIns.id, checkInId), eq(checkIns.userId, input.userId)))
      .limit(1);
    const saved = savedRows[0];
    if (!saved?.completedAt) throw new Error("Evening close write could not be verified");
    return saved;
  });
}

// ─── Idea Captures ────────────────────────────────────────────────────────────
export async function getIdeaCaptures(userId: number): Promise<IdeaCapture[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(ideaCaptures)
    .where(and(eq(ideaCaptures.userId, userId), eq(ideaCaptures.resolvedStatus, false)))
    .orderBy(desc(ideaCaptures.createdAt));
}

export async function createIdeaCapture(idea: InsertIdeaCapture): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(ideaCaptures).values(idea);
  return (result[0] as any).insertId;
}

export async function updateIdeaCapture(id: number, userId: number, updates: Partial<InsertIdeaCapture>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(ideaCaptures).set(updates)
    .where(and(eq(ideaCaptures.id, id), eq(ideaCaptures.userId, userId)));
}
export async function deleteIdeaCapture(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(ideaCaptures).where(and(eq(ideaCaptures.id, id), eq(ideaCaptures.userId, userId)));
}

// ─── Weekly Reviews ───────────────────────────────────────────────────────────
export async function getWeeklyReview(userId: number, weekStartDate: string): Promise<WeeklyReview | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.userId, userId), eq(weeklyReviews.weekStartDate, weekStartDate))).limit(1);
  return result[0];
}

export async function upsertWeeklyReview(review: InsertWeeklyReview): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await getWeeklyReview(review.userId, review.weekStartDate);
  if (existing) {
    await db.update(weeklyReviews).set(review).where(eq(weeklyReviews.id, existing.id));
    return existing.id;
  }
  const result = await db.insert(weeklyReviews).values(review);
  return (result[0] as any).insertId;
}

// ─── Re-Entry Cards ───────────────────────────────────────────────────────────
export async function getLatestReEntryCard(userId: number, projectId: number): Promise<ReEntryCard | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(reEntryCards)
    .where(and(eq(reEntryCards.userId, userId), eq(reEntryCards.projectId, projectId)))
    .orderBy(desc(reEntryCards.generatedAt)).limit(1);
  return result[0];
}

export async function createReEntryCard(card: InsertReEntryCard): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(reEntryCards).values(card);
  return (result[0] as any).insertId;
}

export async function acknowledgeReEntryCard(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(reEntryCards).set({ acknowledgedAt: new Date() })
    .where(and(eq(reEntryCards.id, id), eq(reEntryCards.userId, userId)));
}

// ─── Weekly Check-In Presence ─────────────────────────────────────────────────
export async function getWeeklyCheckInPresence(userId: number): Promise<{ date: string; hasCheckIn: boolean }[]> {
  const db = await getDb();
  if (!db) return [];
  // Build last 7 days as YYYY-MM-DD strings
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  const results = await db
    .select({ date: checkIns.date })
    .from(checkIns)
    .where(and(eq(checkIns.userId, userId), gte(checkIns.date, days[0]!)));
  const datesWithCheckIn = new Set(results.map((r) => r.date));
  return days.map((date) => ({ date, hasCheckIn: datesWithCheckIn.has(date) }));
}

export async function getWeeklyThreadData(userId: number, daysBack = 7): Promise<{ date: string; morning: boolean; midday: boolean; evening: boolean; strength: number }[]> {
  const db = await getDb();
  if (!db) return [];
  const days: string[] = [];
  for (let i = daysBack - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  const results = await db.select({ date: checkIns.date, type: checkIns.type })
    .from(checkIns)
    .where(and(eq(checkIns.userId, userId), gte(checkIns.date, days[0]!)));
  return days.map((date) => {
    const dayRows = results.filter((r) => r.date === date);
    const morning = dayRows.some((r) => r.type === "morning");
    const midday = dayRows.some((r) => r.type === "midday");
    const evening = dayRows.some((r) => r.type === "evening");
    const strength = Math.round(((morning ? 1 : 0) + (midday ? 1 : 0) + (evening ? 1 : 0)) / 3 * 100);
    return { date, morning, midday, evening, strength };
  });
}

// ── Heatmap ──────────────────────────────────────────────────────────────────
/**
 * Returns 365 days of daily activity data for the luxury heatmap.
 * Each day: date, checkInCount (0-3), focusSessionCount.
 * Activity level 0-4 for rendering intensity.
 */
export async function getHeatmapData(
  userId: number
): Promise<{ date: string; checkInCount: number; focusCount: number; level: 0 | 1 | 2 | 3 | 4 }[]> {
  const db = await getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const cutoffStr = cutoff.toISOString().slice(0, 10);

  const [checkInRows, sessionRows] = await Promise.all([
    db.select({ date: checkIns.date, type: checkIns.type })
      .from(checkIns)
      .where(and(eq(checkIns.userId, userId), gte(checkIns.date, cutoffStr))),
    db.select({ startedAt: focusSessions.startedAt })
      .from(focusSessions)
      .where(and(eq(focusSessions.userId, userId), gte(focusSessions.startedAt, cutoff))),
  ]);

  // Build date map
  const byDate: Record<string, { checkInCount: number; focusCount: number }> = {};
  for (const row of checkInRows) {
    byDate[row.date] = byDate[row.date] ?? { checkInCount: 0, focusCount: 0 };
    byDate[row.date]!.checkInCount++;
  }
  for (const row of sessionRows) {
    const d = row.startedAt.toISOString().slice(0, 10);
    byDate[d] = byDate[d] ?? { checkInCount: 0, focusCount: 0 };
    byDate[d]!.focusCount++;
  }

  // Build 365-day array
  const result: { date: string; checkInCount: number; focusCount: number; level: 0 | 1 | 2 | 3 | 4 }[] = [];
  for (let i = 364; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const entry = byDate[dateStr] ?? { checkInCount: 0, focusCount: 0 };
    const total = entry.checkInCount + entry.focusCount;
    const level: 0 | 1 | 2 | 3 | 4 =
      total === 0 ? 0 :
      total === 1 ? 1 :
      total <= 3 ? 2 :
      total <= 5 ? 3 : 4;
    result.push({ date: dateStr, ...entry, level });
  }
  return result;
}

// ── Focus Sessions ────────────────────────────────────────────────────────────
export async function getFocusSessionsByProject(userId: number, projectId: number, limit = 10): Promise<FocusSession[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(focusSessions)
    .where(and(eq(focusSessions.userId, userId), eq(focusSessions.projectId, projectId)))
    .orderBy(desc(focusSessions.startedAt))
    .limit(limit);
}

export async function getRecentFocusSessions(userId: number, limit = 20): Promise<FocusSession[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(focusSessions)
    .where(eq(focusSessions.userId, userId))
    .orderBy(desc(focusSessions.startedAt))
    .limit(limit);
}

export async function saveFocusSession(session: {
  userId: number;
  projectId?: number | null;
  intention: string;
  startedAt: Date;
  durationSeconds: number;
  completedAt?: Date | null;
  notes?: string | null;
  wasCompleted: boolean;
}): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.insert(focusSessions).values({
    userId: session.userId,
    projectId: session.projectId ?? null,
    intention: session.intention,
    startedAt: session.startedAt,
    durationSeconds: session.durationSeconds,
    completedAt: session.completedAt ?? null,
    notes: session.notes ?? null,
    wasCompleted: session.wasCompleted ? 1 : 0,
  });
  return (result as any).insertId ?? 0;
}

// ── Booked Focus Sessions ─────────────────────────────────────────────────────
export async function createBookedFocusSession(data: {
  userId: number;
  intention?: string | null;
  durationMinutes: number;
  scheduledFor: Date;
}): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const [result] = await db.insert(bookedFocusSessions).values({
    userId: data.userId,
    intention: data.intention ?? null,
    durationMinutes: data.durationMinutes,
    scheduledFor: data.scheduledFor,
    status: "scheduled",
  });
  return (result as { insertId?: number }).insertId ?? 0;
}

export async function getUpcomingBookedFocusSessions(userId: number, limit = 20): Promise<BookedFocusSession[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(bookedFocusSessions)
    .where(and(
      eq(bookedFocusSessions.userId, userId),
      eq(bookedFocusSessions.status, "scheduled"),
    ))
    .orderBy(asc(bookedFocusSessions.scheduledFor))
    .limit(limit);
}

export async function getBookedFocusSessionForUser(bookingId: number, userId: number): Promise<BookedFocusSession | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(bookedFocusSessions)
    .where(and(eq(bookedFocusSessions.id, bookingId), eq(bookedFocusSessions.userId, userId)))
    .limit(1);
  return rows[0];
}

export async function cancelBookedFocusSession(bookingId: number, userId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db.update(bookedFocusSessions)
    .set({ status: "cancelled", cancelledAt: new Date() })
    .where(and(
      eq(bookedFocusSessions.id, bookingId),
      eq(bookedFocusSessions.userId, userId),
      eq(bookedFocusSessions.status, "scheduled"),
    ));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1;
}

export async function getDueBookedFocusSessions(userId: number, now = new Date()): Promise<BookedFocusSession[]> {
  const db = await getDb();
  if (!db) return [];
  // A short grace window allows for a late cron tick without delivering stale reminders.
  const graceFloor = new Date(now.getTime() - 5 * 60 * 1000);
  return db.select().from(bookedFocusSessions)
    .where(and(
      eq(bookedFocusSessions.userId, userId),
      eq(bookedFocusSessions.status, "scheduled"),
      isNull(bookedFocusSessions.reminderSentAt),
      gte(bookedFocusSessions.scheduledFor, graceFloor),
      lte(bookedFocusSessions.scheduledFor, now),
    ));
}

export async function claimBookedFocusSessionReminder(bookingId: number, userId: number, claimedAt = new Date()): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db.update(bookedFocusSessions)
    .set({ reminderSentAt: claimedAt })
    .where(and(
      eq(bookedFocusSessions.id, bookingId),
      eq(bookedFocusSessions.userId, userId),
      eq(bookedFocusSessions.status, "scheduled"),
      isNull(bookedFocusSessions.reminderSentAt),
    ));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1;
}

export async function markBookedFocusSessionStarted(bookingId: number, userId: number, focusSessionId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db.update(bookedFocusSessions)
    .set({ status: "started", startedAt: new Date(), focusSessionId })
    .where(and(
      eq(bookedFocusSessions.id, bookingId),
      eq(bookedFocusSessions.userId, userId),
      eq(bookedFocusSessions.status, "scheduled"),
    ));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1;
}

// ── Distraction Events ────────────────────────────────────────────────────────
export async function createDistractionEvent(event: InsertDistractionEvent): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.insert(distractionEvents).values(event);
  return (result as any).insertId ?? 0;
}

export async function getDistractionEventsByUser(userId: number, limit = 50): Promise<DistractionEvent[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(distractionEvents)
    .where(eq(distractionEvents.userId, userId))
    .orderBy(desc(distractionEvents.date))
    .limit(limit);
}

export async function getDistractionWeeklyAggregates(userId: number): Promise<{
  topCategory: string | null;
  topTimeOfDay: string | null;
  topProjectId: number | null;
  totalEvents: number;
}> {
  const db = await getDb();
  if (!db) return { topCategory: null, topTimeOfDay: null, topProjectId: null, totalEvents: 0 };
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const events = await db.select().from(distractionEvents)
    .where(and(eq(distractionEvents.userId, userId), gte(distractionEvents.date, sevenDaysAgo)));
  if (!events.length) return { topCategory: null, topTimeOfDay: null, topProjectId: null, totalEvents: 0 };
  const catCount: Record<string, number> = {};
  const todCount: Record<string, number> = {};
  const projCount: Record<number, number> = {};
  for (const e of events) {
    catCount[e.category] = (catCount[e.category] ?? 0) + 1;
    todCount[e.timeOfDay] = (todCount[e.timeOfDay] ?? 0) + 1;
    if (e.projectId) projCount[e.projectId] = (projCount[e.projectId] ?? 0) + 1;
  }
  const topCategory = Object.entries(catCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const topTimeOfDay = Object.entries(todCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const topProjectId = Object.entries(projCount).sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    topCategory,
    topTimeOfDay,
    topProjectId: topProjectId ? Number(topProjectId) : null,
    totalEvents: events.length,
  };
}

// ── Project Memory Events ─────────────────────────────────────────────────────
export async function createProjectMemoryEvent(event: InsertProjectMemoryEvent): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.insert(projectMemoryEvents).values(event);
  return (result as any).insertId ?? 0;
}

export async function batchCreateProjectMemoryEvents(events: InsertProjectMemoryEvent[]): Promise<void> {
  if (events.length === 0) return;
  const db = await getDb();
  if (!db) return;
  await db.insert(projectMemoryEvents).values(events);
}

export async function getProjectMemoryEvents(userId: number, projectId: number): Promise<ProjectMemoryEvent[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projectMemoryEvents)
    .where(and(eq(projectMemoryEvents.userId, userId), eq(projectMemoryEvents.projectId, projectId)))
    .orderBy(desc(projectMemoryEvents.occurredAt))
    .limit(100);
}

export async function getLastDecisionForProject(userId: number, projectId: number): Promise<ProjectMemoryEvent | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(projectMemoryEvents)
    .where(and(
      eq(projectMemoryEvents.userId, userId),
      eq(projectMemoryEvents.projectId, projectId),
      eq(projectMemoryEvents.eventType, "decision"),
    ))
    .orderBy(desc(projectMemoryEvents.occurredAt))
    .limit(1);
  return result[0];
}

// ── Weekly Compass ────────────────────────────────────────────────────────────
export async function getWeeklyCompass(userId: number, weekStart: Date): Promise<WeeklyCompass | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(weeklyCompass)
    .where(and(eq(weeklyCompass.userId, userId), eq(weeklyCompass.weekStart, weekStart)))
    .limit(1);
  return result[0];
}

export async function getLatestWeeklyCompass(userId: number): Promise<WeeklyCompass | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(weeklyCompass)
    .where(eq(weeklyCompass.userId, userId))
    .orderBy(desc(weeklyCompass.weekStart))
    .limit(1);
  return result[0];
}

export async function upsertWeeklyCompass(data: InsertWeeklyCompass): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const existing = await getWeeklyCompass(data.userId, data.weekStart);
  if (existing) {
    await db.update(weeklyCompass)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(weeklyCompass.id, existing.id));
    return existing.id;
  }
  const result = await db.insert(weeklyCompass).values(data);
  return (result as any).insertId ?? 0;
}

// ── Decisions ─────────────────────────────────────────────────────────────────
export async function createDecision(decision: InsertDecision): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.insert(decisions).values(decision);
  return (result as any).insertId ?? 0;
}

export async function getDecisionsByProject(userId: number, projectId: number, limit = 20): Promise<Decision[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(decisions)
    .where(and(eq(decisions.userId, userId), eq(decisions.projectId, projectId)))
    .orderBy(desc(decisions.date))
    .limit(limit);
}

export async function getRecentDecisions(userId: number, limit = 10): Promise<Decision[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(decisions)
    .where(eq(decisions.userId, userId))
    .orderBy(desc(decisions.date))
    .limit(limit);
}

export async function deleteDecision(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(decisions).where(and(eq(decisions.id, id), eq(decisions.userId, userId)));
}

// ── Push Subscriptions ────────────────────────────────────────────────────────
export async function upsertPushSubscription(data: {
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // Delete old subscription for this user+endpoint combo, then insert fresh
  await db.delete(pushSubscriptions).where(
    and(eq(pushSubscriptions.userId, data.userId), eq(pushSubscriptions.endpoint, data.endpoint))
  );
  await db.insert(pushSubscriptions).values(data);
}

export async function deletePushSubscription(userId: number, endpoint: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(pushSubscriptions).where(
    and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint))
  );
}

export async function getPushSubscriptionsForUser(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
}

export async function getAllUsersWithPushSubscriptions() {
  const db = await getDb();
  if (!db) return [];
  // Use raw SQL for distinct — Drizzle selectDistinct has a MySQL driver issue
  const result = await db.execute(sql`SELECT DISTINCT userId FROM push_subscriptions`);
  return (result[0] as unknown as Array<{ userId: number }>).map((r) => r.userId);
}

// ── Notification Log ──────────────────────────────────────────────────────────
export async function logNotificationSent(data: {
  userId: number;
  type: "morning" | "midday" | "evening" | "cold_project" | "sanctuary" | "thread_thinning" | "beta_expiry";
  projectId?: number;
  suppressedBy?: string;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(notificationLog).values(data);
}

export async function getRecentNotificationLog(
  userId: number,
  type: "morning" | "midday" | "evening" | "cold_project" | "sanctuary" | "thread_thinning" | "beta_expiry",
  sinceMs: number
): Promise<{ sentAt: Date }[]> {
  const db = await getDb();
  if (!db) return [];
  const since = new Date(Date.now() - sinceMs);
  return db.select({ sentAt: notificationLog.sentAt })
    .from(notificationLog)
    .where(
      and(
        eq(notificationLog.userId, userId),
        eq(notificationLog.type, type),
        gte(notificationLog.sentAt, since)
      )
    )
    .orderBy(desc(notificationLog.sentAt))
    .limit(1);
}

// ─── Project Health Scores ────────────────────────────────────────────────────
export async function getHealthScoresForUser(userId: number): Promise<ProjectHealthScore[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projectHealthScores)
    .where(eq(projectHealthScores.userId, userId))
    .orderBy(desc(projectHealthScores.generatedAt));
}

export async function getHealthScoreForProject(userId: number, projectId: number): Promise<ProjectHealthScore | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(projectHealthScores)
    .where(and(eq(projectHealthScores.userId, userId), eq(projectHealthScores.projectId, projectId)))
    .orderBy(desc(projectHealthScores.generatedAt))
    .limit(1);
  return result[0];
}

export async function upsertHealthScore(data: InsertProjectHealthScore): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // Delete old score for this project first, then insert fresh
  await db.delete(projectHealthScores)
    .where(and(eq(projectHealthScores.userId, data.userId), eq(projectHealthScores.projectId, data.projectId!)));
  await db.insert(projectHealthScores).values(data);
}

// ─── Pattern Insights ─────────────────────────────────────────────────────────
export async function getActivePatternInsights(userId: number): Promise<PatternInsight[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(patternInsights)
    .where(and(
      eq(patternInsights.userId, userId),
      sql`${patternInsights.dismissedAt} IS NULL`
    ))
    .orderBy(desc(patternInsights.generatedAt))
    .limit(20);
}

export async function insertPatternInsight(data: InsertPatternInsight): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(patternInsights).values(data);
  return (result[0] as any).insertId;
}

export async function dismissPatternInsight(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(patternInsights)
    .set({ dismissedAt: new Date() })
    .where(and(eq(patternInsights.id, id), eq(patternInsights.userId, userId)));
}

// ─── Account Deletion ─────────────────────────────────────────────────────────
import {
  frictionLogs,
  claritySessions,
} from "../drizzle/schema";

/**
 * Hard-delete all data owned by a user, then delete the user record itself.
 * Order matters: delete child rows before parent rows to avoid FK violations.
 */
export async function deleteAllUserData(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  // Leaf tables first (no FK children)
  await db.delete(notificationLog).where(eq(notificationLog.userId, userId));
  await db.delete(taskEvents).where(eq(taskEvents.userId, userId));
  await db.delete(memberTasks).where(eq(memberTasks.userId, userId));
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await db.delete(frictionLogs).where(eq(frictionLogs.userId, userId));
  await db.delete(patternInsights).where(eq(patternInsights.userId, userId));
  await db.delete(projectHealthScores).where(eq(projectHealthScores.userId, userId));
  await db.delete(claritySessions).where(eq(claritySessions.userId, userId));
  await db.delete(distractionEvents).where(eq(distractionEvents.userId, userId));
  await db.delete(decisions).where(eq(decisions.userId, userId));
  await db.delete(projectMemoryEvents).where(eq(projectMemoryEvents.userId, userId));
  await db.delete(focusSessions).where(eq(focusSessions.userId, userId));
  await db.delete(threadLocks).where(eq(threadLocks.userId, userId));
  await db.delete(mcpRefreshTokens).where(eq(mcpRefreshTokens.userId, userId));
  await db.delete(mcpAuthorizationCodes).where(eq(mcpAuthorizationCodes.userId, userId));
  await db.delete(mcpAuthorizationRequests).where(eq(mcpAuthorizationRequests.userId, userId));
  await db.delete(mcpOAuthGrants).where(eq(mcpOAuthGrants.userId, userId));
  await db.delete(assistantTokens).where(eq(assistantTokens.userId, userId));
  await db.delete(threads).where(eq(threads.userId, userId));
  await db.delete(wrenLetters).where(eq(wrenLetters.userId, userId));
  await db.delete(weeklyCompass).where(eq(weeklyCompass.userId, userId));
  await db.delete(reEntryCards).where(eq(reEntryCards.userId, userId));
  await db.delete(weeklyReviews).where(eq(weeklyReviews.userId, userId));
  await db.delete(ideaCaptures).where(eq(ideaCaptures.userId, userId));
  await db.delete(checkIns).where(eq(checkIns.userId, userId));
  await db.delete(dailyPlans).where(eq(dailyPlans.userId, userId));
  await db.delete(sourceItems).where(eq(sourceItems.userId, userId));
  await db.delete(projects).where(eq(projects.userId, userId));
  // Parent tables last
  await db.delete(userProfiles).where(eq(userProfiles.userId, userId));
  await deleteContinuaryAuthMetadata(db, userId, tx => tx.delete(users).where(eq(users.id, userId)));
}

// ─── Beta Invite Helpers ──────────────────────────────────────────────────────

export async function createInviteCode(
  createdByUserId: number,
  label?: string,
  expiresAt?: Date
): Promise<BetaInvite> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const { randomBytes } = await import("crypto");
  // 12 random bytes → 24 hex chars, easy to read/share
  const code = randomBytes(12).toString("hex").toUpperCase();
  await db.insert(betaInvites).values({ code, createdByUserId, label, expiresAt });
  const [row] = await db
    .select()
    .from(betaInvites)
    .where(eq(betaInvites.code, code))
    .limit(1);
  return row;
}
/**
 * Marks an invite code as a founding-member code so that redeeming it
 * automatically grants founding-member status + 90-day trial.
 */
export async function markInviteAsFoundingMember(code: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .update(betaInvites)
    .set({ isFoundingMember: true })
    .where(eq(betaInvites.code, code.toUpperCase().trim()));
}

/**
 * Grants full founding-member status to a user:
 * - Sets isFoundingMember = true
 * - Assigns cohort 1 (simple approach: no cohort gating for invite-based grants)
 * - Sets 90-day trial
 * - Generates referral code
 * - Sets isPro = true
 */
export async function grantFoundingMemberStatus(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const { randomBytes } = await import("crypto");
  const rand = randomBytes(4).toString("hex").toUpperCase();
  const referralCode = `FOUND-REF-${userId}-${rand}`;
  const now = new Date();
  const trialEndsAt = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  // Determine cohort: find the lowest cohort with < 25 members, default to 1
  let cohort = 1;
  try {
    const { count } = await import("drizzle-orm");
    for (let c = 1; c <= 4; c++) {
      const [{ value }] = await db
        .select({ value: count() })
        .from(users)
        .where(eq(users.foundingMemberCohort, c));
      if (value < 25) { cohort = c; break; }
    }
  } catch { /* fallback to cohort 1 */ }
  await db.update(users).set({
    isBeta: true,
    betaExpiresAt: trialEndsAt,
    isPro: true,
    proSince: now,
    isFoundingMember: true,
    foundingMemberCohort: cohort,
    foundingMemberJoinedAt: now,
    trialEndsAt,
    referralCode,
    foundingRateLocked: true,
  }).where(eq(users.id, userId));
}

export async function getInviteCodes(
  createdByUserId: number
): Promise<BetaInvite[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(betaInvites)
    .where(eq(betaInvites.createdByUserId, createdByUserId))
    .orderBy(desc(betaInvites.createdAt));
}

/**
 * Validates a code and returns it if it is valid and unused.
 * Returns null if the code does not exist or has already been used.
 */
export async function validateInviteCode(
  code: string
): Promise<BetaInvite | null> {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db
    .select()
    .from(betaInvites)
    .where(eq(betaInvites.code, code.toUpperCase().trim()))
    .limit(1);
  if (!row || row.usedAt !== null) return null;
  // Reject expired codes
  if (row.expiresAt !== null && row.expiresAt < new Date()) return null;
  return row;
}

/**
 * Atomically marks an invite code as used by a specific user.
 * Returns false if the code was already used (race-condition guard).
 */
export async function markInviteUsed(
  code: string,
  userId: number
): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db
    .update(betaInvites)
    .set({ usedByUserId: userId, usedAt: new Date() })
    .where(
      and(
        eq(betaInvites.code, code.toUpperCase().trim()),
        isNull(betaInvites.usedAt)
      )
    );
  // affectedRows === 1 means we won the race; 0 means already used
  return (result as any)[0]?.affectedRows === 1;
}

// ─── Session Revocation Helpers ───────────────────────────────────────────────

/**
 * Records a JWT jti as revoked. expiresAt should match the token's exp claim
 * so that a background job can prune old rows without breaking active sessions.
 */
export async function revokeSession(
  jti: string,
  userId: number,
  expiresAt: Date
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // INSERT IGNORE: if the jti is already revoked, silently skip
  await db
    .insert(revokedSessions)
    .values({ jti, userId, expiresAt })
    .onDuplicateKeyUpdate({ set: { revokedAt: new Date() } });
}

/**
 * Returns true if the given jti has been revoked.
 * Called on every authenticated request.
 */
export async function isSessionRevoked(jti: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [row] = await db
    .select({ id: revokedSessions.id })
    .from(revokedSessions)
    .where(eq(revokedSessions.jti, jti))
    .limit(1);
  return !!row;
}

// ─── First Movable Steps ──────────────────────────────────────────────────────

export async function createFirstMovableStep(
  data: InsertFirstMovableStep
): Promise<FirstMovableStep> {
  const db = await getDb();
  const [result] = await db!.insert(firstMovableSteps).values(data);
  const [row] = await db!
    .select()
    .from(firstMovableSteps)
    .where(eq(firstMovableSteps.id, (result as any).insertId))
    .limit(1);
  return row;
}

export async function markFirstMovableStepUsed(
  id: number,
  userId: number
): Promise<void> {
  const db = await getDb();
  await db!
    .update(firstMovableSteps)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(firstMovableSteps.id, id),
        eq(firstMovableSteps.userId, userId)
      )
    );
}

export async function getRecentFirstMovableSteps(
  userId: number,
  limit = 10
): Promise<FirstMovableStep[]> {
  const db = await getDb();
  return db!
    .select()
    .from(firstMovableSteps)
    .where(eq(firstMovableSteps.userId, userId))
    .orderBy(desc(firstMovableSteps.createdAt))
    .limit(limit);
}

// ─── Threshold Diagnoses ──────────────────────────────────────────────────────

export async function createThresholdDiagnosis(
  data: InsertThresholdDiagnosis
): Promise<ThresholdDiagnosis> {
  const db = await getDb();
  const [result] = await db!.insert(thresholdDiagnoses).values(data);
  const [row] = await db!
    .select()
    .from(thresholdDiagnoses)
    .where(eq(thresholdDiagnoses.id, (result as any).insertId))
    .limit(1);
  return row;
}

export async function getRecentThresholdDiagnoses(
  userId: number,
  limit = 10
): Promise<ThresholdDiagnosis[]> {
  const db = await getDb();
  return db!
    .select()
    .from(thresholdDiagnoses)
    .where(eq(thresholdDiagnoses.userId, userId))
    .orderBy(desc(thresholdDiagnoses.createdAt))
    .limit(limit);
}

// ─── Evidence Log Summaries ───────────────────────────────────────────────────
export async function upsertEvidenceSummary(
  data: InsertEvidenceLogSummary
): Promise<EvidenceLogSummary> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Try update first
  const existing = await db
    .select()
    .from(evidenceLogSummaries)
    .where(
      and(
        eq(evidenceLogSummaries.userId, data.userId),
        eq(evidenceLogSummaries.month, data.month!)
      )
    )
    .limit(1);
  if (existing[0]) {
    await db
      .update(evidenceLogSummaries)
      .set({ ...data, generatedAt: new Date() })
      .where(eq(evidenceLogSummaries.id, existing[0].id));
    const [updated] = await db
      .select()
      .from(evidenceLogSummaries)
      .where(eq(evidenceLogSummaries.id, existing[0].id))
      .limit(1);
    return updated;
  }
  const result = await db.insert(evidenceLogSummaries).values(data);
  const [row] = await db
    .select()
    .from(evidenceLogSummaries)
    .where(eq(evidenceLogSummaries.id, (result[0] as any).insertId))
    .limit(1);
  return row;
}

export async function getEvidenceSummaries(
  userId: number,
  limit = 6
): Promise<EvidenceLogSummary[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(evidenceLogSummaries)
    .where(eq(evidenceLogSummaries.userId, userId))
    .orderBy(desc(evidenceLogSummaries.month))
    .limit(limit);
}

export async function getEvidenceSummaryForMonth(
  userId: number,
  month: string
): Promise<EvidenceLogSummary | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(evidenceLogSummaries)
    .where(
      and(
        eq(evidenceLogSummaries.userId, userId),
        eq(evidenceLogSummaries.month, month)
      )
    )
    .limit(1);
  return result[0];
}

// Evidence streak data: returns focus sessions for the last 30 days
export async function getEvidenceStreakData(
  userId: number
): Promise<{ date: string; sessionsCount: number }[]> {
  const db = await getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const sessions = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        gte(focusSessions.startedAt, cutoff)
      )
    )
    .orderBy(focusSessions.startedAt);

  // Group by date
  const byDate: Record<string, number> = {};
  for (const s of sessions) {
    const d = s.startedAt.toISOString().slice(0, 10);
    byDate[d] = (byDate[d] ?? 0) + 1;
  }
  return Object.entries(byDate).map(([date, sessionsCount]) => ({ date, sessionsCount }));
}

// ── Streak ────────────────────────────────────────────────────────────────────
/** Returns the current consecutive-days streak based on daily plans. */
export async function getStreak(userId: number): Promise<{ streak: number; longestStreak: number }> {
  const db = await getDb();
  if (!db) return { streak: 0, longestStreak: 0 };
  const rows = await db
    .select({ date: dailyPlans.date })
    .from(dailyPlans)
    .where(eq(dailyPlans.userId, userId))
    .orderBy(desc(dailyPlans.date))
    .limit(365);
  if (rows.length === 0) return { streak: 0, longestStreak: 0 };
  const dates = new Set(rows.map((r) => r.date));
  // Current streak: count consecutive days ending today or yesterday
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  if (!dates.has(cursor.toISOString().slice(0, 10))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (dates.has(cursor.toISOString().slice(0, 10))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  // Longest streak over all history
  const sorted = Array.from(dates).sort();
  let longest = 0, current = 0;
  let prev: Date | null = null;
  for (const d of sorted) {
    const dt = new Date(d);
    if (prev) {
      const diff = (dt.getTime() - prev.getTime()) / 86400000;
      current = diff === 1 ? current + 1 : 1;
    } else {
      current = 1;
    }
    if (current > longest) longest = current;
    prev = dt;
  }
  return { streak, longestStreak: longest };
}



// ─── Member Count ─────────────────────────────────────────────────────────────
export async function getMemberCount(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(users);
  return Number(result[0]?.count ?? 0);
}

// ─── Feedback ─────────────────────────────────────────────────────────────────
export async function insertFeedback(data: InsertFeedbackSubmission): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(feedbackSubmissions).values(data);
}

export async function getFeedbackList(limit = 100): Promise<FeedbackSubmission[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(feedbackSubmissions).orderBy(desc(feedbackSubmissions.createdAt)).limit(limit);
}

export async function resolveFeedback(id: number, resolved: boolean): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(feedbackSubmissions)
    .set({ resolved, resolvedAt: resolved ? new Date() : null })
    .where(eq(feedbackSubmissions.id, id));
}

// ─── Scratch Pad ──────────────────────────────────────────────────────────────
export async function getScratchNotes(userId: number): Promise<ScratchNote[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(scratchNotes).where(eq(scratchNotes.userId, userId)).orderBy(desc(scratchNotes.pinned), desc(scratchNotes.updatedAt));
}

export async function createScratchNote(data: Omit<InsertScratchNote, "id" | "createdAt" | "updatedAt">): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.insert(scratchNotes).values(data);
  return (result[0] as any).insertId ?? 0;
}

export async function updateScratchNote(id: number, userId: number, content: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(scratchNotes).set({ content }).where(and(eq(scratchNotes.id, id), eq(scratchNotes.userId, userId)));
}

export async function deleteScratchNote(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(scratchNotes).where(and(eq(scratchNotes.id, id), eq(scratchNotes.userId, userId)));
}

export async function togglePinScratchNote(id: number, userId: number, pinned: boolean): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(scratchNotes).set({ pinned }).where(and(eq(scratchNotes.id, id), eq(scratchNotes.userId, userId)));
}

export async function setColourScratchNote(id: number, userId: number, colour: string | null): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(scratchNotes).set({ colour }).where(and(eq(scratchNotes.id, id), eq(scratchNotes.userId, userId)));
}

// ─── Waitlist ─────────────────────────────────────────────────────────────────
export async function createWaitlistRequest(data: { email: string; name?: string; reason?: string }) {
  const db = await getDb();
  if (!db) return;
  await db.insert(waitlistRequests).values({
    email: data.email,
    name: data.name ?? null,
    reason: data.reason ?? null,
    createdAt: Date.now(),
  });
}

export async function getWaitlistRequests() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(waitlistRequests).orderBy(desc(waitlistRequests.createdAt));
}

// ─── Security helper ─────────────────────────────────────────────────────────
// Throws TRPCError NOT_FOUND (not FORBIDDEN — avoids leaking id existence)
// if the caller does not own the project. Call before any write that accepts
// a projectId from client input.
export async function assertProjectOwnedBy(projectId: number, userId: number): Promise<void> {
  const project = await getProjectById(projectId, userId);
  if (!project) throw new TRPCError({ code: "NOT_FOUND" });
}

// ─── Mood Logs (Emotional Cycle Tracker) ─────────────────────────────────────
export async function upsertMoodLog(userId: number, date: string, score: number, note?: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  // Try update first, then insert
  const [existing] = await db
    .select({ id: moodLogs.id })
    .from(moodLogs)
    .where(and(eq(moodLogs.userId, userId), eq(moodLogs.date, date)))
    .limit(1);
  if (existing) {
    await db
      .update(moodLogs)
      .set({ score, note: note ?? null })
      .where(eq(moodLogs.id, existing.id));
    return { date, score, note };
  }
  await db.insert(moodLogs).values({ userId, date, score, note: note ?? null });
  return { date, score, note };
}

export async function getMoodHistory(userId: number, days = 90) {
  const db = await getDb();
  if (!db) return [];
  // Calculate date N days ago
  const since = new Date();
  since.setDate(since.getDate() - days);
  const sinceStr = since.toISOString().slice(0, 10);
  return db
    .select()
    .from(moodLogs)
    .where(and(eq(moodLogs.userId, userId), gte(moodLogs.date, sinceStr)))
    .orderBy(asc(moodLogs.date));
}

export async function getTodayMoodLog(userId: number, todayDate: string) {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db
    .select()
    .from(moodLogs)
    .where(and(eq(moodLogs.userId, userId), eq(moodLogs.date, todayDate)))
    .limit(1);
  return row ?? null;
}

// ─── Founding Applications ────────────────────────────────────────────────────
export async function createFoundingApplication(data: {
  name: string;
  email: string;
  relationship?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const [result] = await db
    .insert(foundingApplications)
    .values({ ...data, createdAt: Date.now() });
  return (result as any).insertId as number;
}

export type FoundingApplicationWithFM = FoundingApplication & {
  hasRedeemed: boolean;
  trialDaysLeft: number | null; // null if not redeemed or trial not set
};

export async function getFoundingApplications(
  status?: "pending" | "approved" | "rejected"
): Promise<FoundingApplicationWithFM[]> {
  const db = await getDb();
  if (!db) return [];

  const rows = await (status
    ? db.select().from(foundingApplications)
        .where(eq(foundingApplications.status, status))
        .orderBy(desc(foundingApplications.createdAt))
    : db.select().from(foundingApplications)
        .orderBy(desc(foundingApplications.createdAt)));

  // For approved rows that have a code sent, check if the code was redeemed
  const codesNeeded = rows.filter((r) => r.inviteCodeSent).map((r) => r.inviteCodeSent!);
  if (codesNeeded.length === 0) {
    return rows.map((r) => ({ ...r, hasRedeemed: false, trialDaysLeft: null }));
  }

  // Fetch redemption status for all codes in one query
  const inviteRows = await db
    .select({ code: betaInvites.code, usedByUserId: betaInvites.usedByUserId })
    .from(betaInvites)
    .where(sql`${betaInvites.code} IN (${sql.join(codesNeeded.map((c) => sql`${c}`), sql`, `)})`);

  // Fetch trialEndsAt for redeemed users
  const redeemedUserIds = inviteRows
    .filter((i) => i.usedByUserId)
    .map((i) => i.usedByUserId!);

  const userTrials: Record<number, Date | null> = {};
  if (redeemedUserIds.length > 0) {
    const trialRows = await db
      .select({ id: users.id, trialEndsAt: users.trialEndsAt })
      .from(users)
      .where(sql`${users.id} IN (${sql.join(redeemedUserIds.map((id) => sql`${id}`), sql`, `)})`);
    for (const u of trialRows) {
      userTrials[u.id] = u.trialEndsAt ?? null;
    }
  }

  // Build lookup: code -> { hasRedeemed, trialDaysLeft }
  const codeMap: Record<string, { hasRedeemed: boolean; trialDaysLeft: number | null }> = {};
  for (const inv of inviteRows) {
    const redeemed = !!inv.usedByUserId;
    let trialDaysLeft: number | null = null;
    if (redeemed && inv.usedByUserId && userTrials[inv.usedByUserId]) {
      const msLeft = userTrials[inv.usedByUserId]!.getTime() - Date.now();
      trialDaysLeft = Math.max(0, Math.ceil(msLeft / (1000 * 60 * 60 * 24)));
    }
    codeMap[inv.code] = { hasRedeemed: redeemed, trialDaysLeft };
  }

  return rows.map((r) => ({
    ...r,
    hasRedeemed: r.inviteCodeSent ? (codeMap[r.inviteCodeSent]?.hasRedeemed ?? false) : false,
    trialDaysLeft: r.inviteCodeSent ? (codeMap[r.inviteCodeSent]?.trialDaysLeft ?? null) : null,
  }));
}

export async function approveFoundingApplication(
  id: number,
  inviteCode: string
) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(foundingApplications)
    .set({ status: "approved", inviteCodeSent: inviteCode, approvedAt: Date.now() })
    .where(eq(foundingApplications.id, id));
}

export async function rejectFoundingApplication(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(foundingApplications)
    .set({ status: "rejected" })
    .where(eq(foundingApplications.id, id));
}

// ─── Co-working Rooms ─────────────────────────────────────────────────────────
export async function getCoworkingRooms() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(coworkingRooms).where(eq(coworkingRooms.isActive, true));
}

export async function createCoworkingSession(data: {
  userId: number;
  roomId: number;
  workingOn: string;
  projectId?: number;
}): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Close any open sessions first
  await db
    .update(coworkingSessions)
    .set({ leftAt: new Date(), durationMinutes: 0 })
    .where(and(eq(coworkingSessions.userId, data.userId), isNull(coworkingSessions.leftAt)));
  const result = await db.insert(coworkingSessions).values({
    userId: data.userId,
    roomId: data.roomId,
    workingOn: data.workingOn,
    projectId: data.projectId,
    status: "working",
    joinedAt: new Date(),
  });
  return (result[0] as any).insertId;
}

export async function getCoworkingSession(sessionId: number, userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(coworkingSessions)
    .where(and(eq(coworkingSessions.id, sessionId), eq(coworkingSessions.userId, userId)))
    .limit(1);
  return result[0];
}

export async function closeCoworkingSession(
  sessionId: number,
  durationMinutes: number,
  aiNextStep: string | null
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .update(coworkingSessions)
    .set({ leftAt: new Date(), durationMinutes, aiNextStep, status: "done" })
    .where(eq(coworkingSessions.id, sessionId));
}

export async function updateCoworkingSessionStatus(
  sessionId: number,
  userId: number,
  status: "working" | "stuck" | "done"
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .update(coworkingSessions)
    .set({ status })
    .where(and(eq(coworkingSessions.id, sessionId), eq(coworkingSessions.userId, userId)));
}

export async function getRecentCoworkingSessions(userId: number, limit = 5) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select({
      id: coworkingSessions.id,
      workingOn: coworkingSessions.workingOn,
      status: coworkingSessions.status,
      joinedAt: coworkingSessions.joinedAt,
      leftAt: coworkingSessions.leftAt,
      durationMinutes: coworkingSessions.durationMinutes,
      aiNextStep: coworkingSessions.aiNextStep,
      roomId: coworkingSessions.roomId,
    })
    .from(coworkingSessions)
    .where(eq(coworkingSessions.userId, userId))
    .orderBy(desc(coworkingSessions.joinedAt))
    .limit(limit);
}

// ─── Task Estimates (Time Sense) ──────────────────────────────────────────────
export async function createTaskEstimate(data: Omit<InsertTaskEstimate, "id">): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(taskEstimates).values(data);
  return (result[0] as any).insertId;
}

export async function updateTaskEstimateActual(id: number, userId: number, actualMinutes: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(taskEstimates)
    .set({ actualMinutes, completedAt: Date.now() })
    .where(and(eq(taskEstimates.id, id), eq(taskEstimates.userId, userId)));
}

export async function getTaskEstimates(userId: number, limit = 50): Promise<TaskEstimate[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(taskEstimates)
    .where(and(eq(taskEstimates.userId, userId)))
    .orderBy(desc(taskEstimates.createdAt))
    .limit(limit);
}

export async function getEstimationCalibration(userId: number): Promise<{
  sampleCount: number;
  avgMultiplier: number | null;
  recentMultiplier: number | null;
}> {
  const db = await getDb();
  if (!db) return { sampleCount: 0, avgMultiplier: null, recentMultiplier: null };
  // Fetch estimates that have both estimate and actual
  const rows = await db.select({
    estimateMinutes: taskEstimates.estimateMinutes,
    actualMinutes: taskEstimates.actualMinutes,
    createdAt: taskEstimates.createdAt,
  })
    .from(taskEstimates)
    .where(and(
      eq(taskEstimates.userId, userId),
      sql`${taskEstimates.estimateMinutes} IS NOT NULL`,
      sql`${taskEstimates.actualMinutes} IS NOT NULL`,
    ))
    .orderBy(desc(taskEstimates.createdAt))
    .limit(100);

  if (rows.length === 0) return { sampleCount: 0, avgMultiplier: null, recentMultiplier: null };

  const multipliers = rows
    .filter(r => r.estimateMinutes && r.estimateMinutes > 0 && r.actualMinutes !== null)
    .map(r => (r.actualMinutes as number) / (r.estimateMinutes as number));

  if (multipliers.length === 0) return { sampleCount: 0, avgMultiplier: null, recentMultiplier: null };

  const avgMultiplier = multipliers.reduce((a, b) => a + b, 0) / multipliers.length;
  const recentSlice = multipliers.slice(0, Math.min(5, multipliers.length));
  const recentMultiplier = recentSlice.reduce((a, b) => a + b, 0) / recentSlice.length;

  return {
    sampleCount: multipliers.length,
    avgMultiplier: Math.round(avgMultiplier * 100) / 100,
    recentMultiplier: Math.round(recentMultiplier * 100) / 100,
  };
}

// ─── Surface Events ───────────────────────────────────────────────────────────
export async function logSurfaceEvent(data: Omit<InsertSurfaceEvent, "id">): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(surfaceEvents).values(data);
}

// ─── Unstick Invocations ──────────────────────────────────────────────────────
export async function logUnstickInvocation(data: Omit<InsertUnstickInvocation, "id">): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(unstickInvocations).values(data);
}

export async function getUnstickInvocationCount(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`COUNT(*)` })
    .from(unstickInvocations)
    .where(eq(unstickInvocations.userId, userId));
  return result[0]?.count ?? 0;
}

// ─── Thread Locks ─────────────────────────────────────────────────────────────
export async function createThreadLock(data: Omit<InsertThreadLock, "id">): Promise<ThreadLock> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [result] = await db.insert(threadLocks).values(data);
  const id = (result as { insertId: number }).insertId;
  const rows = await db.select().from(threadLocks).where(eq(threadLocks.id, id));
  return rows[0];
}

/** Returns the most recent lock created within the last 4 hours that has not been recalled or dismissed. */
export async function getActiveThreadLock(userId: number): Promise<ThreadLock | null> {
  const db = await getDb();
  if (!db) return null;
  const fourHoursAgo = Date.now() - 4 * 60 * 60 * 1000;
  const rows = await db.select().from(threadLocks)
    .where(and(
      eq(threadLocks.userId, userId),
      sql`${threadLocks.createdAt} >= ${fourHoursAgo}`,
      sql`${threadLocks.recalledAt} IS NULL`,
      sql`${threadLocks.dismissedAt} IS NULL`,
    ))
    .orderBy(desc(threadLocks.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function getThreadLockHistory(userId: number, limit = 20): Promise<ThreadLock[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(threadLocks)
    .where(eq(threadLocks.userId, userId))
    .orderBy(desc(threadLocks.createdAt))
    .limit(limit);
}

export async function recallThreadLock(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(threadLocks)
    .set({ recalledAt: Date.now() })
    .where(and(eq(threadLocks.id, id), eq(threadLocks.userId, userId)));
}

export async function dismissThreadLock(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(threadLocks)
    .set({ dismissedAt: Date.now() })
    .where(and(eq(threadLocks.id, id), eq(threadLocks.userId, userId)));
}

export async function deleteAllThreadLocks(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(threadLocks).where(eq(threadLocks.userId, userId));
}

/** Hard-delete a single thread lock by id, scoped to the user. */
export async function deleteThreadLock(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(threadLocks).where(and(eq(threadLocks.id, id), eq(threadLocks.userId, userId)));
}

// ─── Resume Point ────────────────────────────────────────────────────────────

export type ThreadUpdateOutcome =
  | { kind: "updated"; thread: Thread }
  | { kind: "conflict"; current: Thread }
  | { kind: "not_found" };

export async function listThreads(userId: number): Promise<Thread[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(threads)
    .where(eq(threads.userId, userId))
    .orderBy(asc(threads.parked), asc(threads.order), asc(threads.title));
}

export async function getThreadBySlug(userId: number, slug: string): Promise<Thread | null> {
  const db = await getDb();
  if (!db) return null;
  const [thread] = await db.select().from(threads)
    .where(and(eq(threads.userId, userId), eq(threads.slug, slug)))
    .limit(1);
  return thread ?? null;
}

export async function createThread(data: InsertThread): Promise<Thread> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.insert(threads).values(data);
  const created = await getThreadBySlug(data.userId, data.slug);
  if (!created) throw new Error("Resume Point was not available after creation");
  return created;
}

function affectedRows(result: unknown): number {
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return packet?.affectedRows ?? 0;
}

export async function updateThreadBySlug(
  userId: number,
  slug: string,
  changes: Partial<Pick<Thread, "title" | "state" | "nextAction" | "hardDate" | "hardDateLabel" | "category" | "parked" | "order">>,
  options: { expectedVersion?: number; source: string },
): Promise<ThreadUpdateOutcome> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const existing = await getThreadBySlug(userId, slug);
  if (!existing) return { kind: "not_found" };
  if (options.expectedVersion !== undefined && existing.version !== options.expectedVersion) {
    return { kind: "conflict", current: existing };
  }

  const where = options.expectedVersion === undefined
    ? and(eq(threads.userId, userId), eq(threads.slug, slug))
    : and(eq(threads.userId, userId), eq(threads.slug, slug), eq(threads.version, options.expectedVersion));
  const result = await db.update(threads).set({
    ...changes,
    touchedAt: new Date(),
    source: options.source,
    version: existing.version + 1,
  }).where(where);

  if (affectedRows(result) !== 1) {
    const current = await getThreadBySlug(userId, slug);
    return current ? { kind: "conflict", current } : { kind: "not_found" };
  }
  const updated = await getThreadBySlug(userId, slug);
  if (!updated) throw new Error("Resume Point was not available after update");
  return { kind: "updated", thread: updated };
}

export async function completeThread(userId: number, slug: string, nextAction: string, source: string): Promise<Thread | null> {
  const existing = await getThreadBySlug(userId, slug);
  if (!existing) return null;
  const { threadDoneState } = await import("./threads");
  const outcome = await updateThreadBySlug(userId, slug, {
    state: threadDoneState(existing.nextAction, existing.state),
    nextAction: nextAction.trim(),
  }, { expectedVersion: existing.version, source });
  if (outcome.kind === "updated") return outcome.thread;
  if (outcome.kind === "conflict") return completeThread(userId, slug, nextAction, source);
  return null;
}

export async function deleteThreadBySlug(userId: number, slug: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db.delete(threads)
    .where(and(eq(threads.userId, userId), eq(threads.slug, slug)));
  return affectedRows(result) === 1;
}

/** Shared selection rule for the Pick one cards and Wren's read-only context. */
export async function getFocusResumePointContext(userId: number) {
  const rows = await listThreads(userId);
  const open = rows.filter((thread) => !thread.parked);
  const nearestHardDate = open
    .filter((thread) => thread.hardDate)
    .sort((a, b) => (a.hardDate ?? "").localeCompare(b.hardDate ?? ""))[0] ?? null;
  const selectedByCategory = new Map<string, Thread>();
  for (const thread of open) {
    if (!thread.nextAction.trim() || selectedByCategory.has(thread.category)) continue;
    selectedByCategory.set(thread.category, thread);
  }
  return {
    nearestHardDate: nearestHardDate
      ? { hardDate: nearestHardDate.hardDate!, hardDateLabel: nearestHardDate.hardDateLabel, title: nearestHardDate.title }
      : null,
    choices: Array.from(selectedByCategory.values()).map((thread) => ({
      id: thread.id,
      slug: thread.slug,
      category: thread.category,
      title: thread.title,
      nextAction: thread.nextAction,
    })),
    resumeThreads: open.slice(0, 5).map((thread) => ({ title: thread.title, nextAction: thread.nextAction })),
    decisionChoices: open.map((thread) => ({
      id: thread.id,
      slug: thread.slug,
      category: thread.category,
      title: thread.title,
      nextAction: thread.nextAction,
    })),
  };
}

// ─── Connected assistant tokens ──────────────────────────────────────────────

export async function listAssistantTokens(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: assistantTokens.id,
    label: assistantTokens.label,
    createdAt: assistantTokens.createdAt,
    lastUsedAt: assistantTokens.lastUsedAt,
    revokedAt: assistantTokens.revokedAt,
  }).from(assistantTokens)
    .where(eq(assistantTokens.userId, userId))
    .orderBy(desc(assistantTokens.createdAt));
}

export async function countActiveAssistantTokens(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const [row] = await db.select({ count: sql<number>`count(*)` }).from(assistantTokens)
    .where(and(eq(assistantTokens.userId, userId), isNull(assistantTokens.revokedAt)));
  return Number(row?.count ?? 0);
}

export async function createAssistantToken(data: InsertAssistantToken): Promise<AssistantToken> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.insert(assistantTokens).values(data);
  const [record] = await db.select().from(assistantTokens).where(eq(assistantTokens.id, data.id)).limit(1);
  if (!record) throw new Error("Assistant token was not available after creation");
  return record;
}

export async function findAssistantTokenByHash(tokenHash: string): Promise<AssistantToken | null> {
  const db = await getDb();
  if (!db) return null;
  const [record] = await db.select().from(assistantTokens)
    .where(eq(assistantTokens.tokenHash, tokenHash))
    .limit(1);
  return record ?? null;
}

export async function markAssistantTokenUsed(id: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(assistantTokens).set({ lastUsedAt: new Date() }).where(eq(assistantTokens.id, id));
}

export async function revokeAssistantToken(userId: number, id: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result = await db.update(assistantTokens).set({ revokedAt: new Date() })
    .where(and(eq(assistantTokens.id, id), eq(assistantTokens.userId, userId), isNull(assistantTokens.revokedAt)));
  return affectedRows(result) === 1;
}

// ─── Wren Letters ─────────────────────────────────────────────────────────────
export async function getWrenLetter(userId: number, weekKey: string): Promise<WrenLetter | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(wrenLetters)
    .where(and(eq(wrenLetters.userId, userId), eq(wrenLetters.weekKey, weekKey)))
    .limit(1);
  return rows[0] ?? null;
}

export async function saveWrenLetter(
  userId: number,
  weekKey: string,
  letterText: string,
  compassSeed?: string | null
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // Upsert: delete existing for this week then insert fresh
  await db.delete(wrenLetters).where(and(eq(wrenLetters.userId, userId), eq(wrenLetters.weekKey, weekKey)));
  await db.insert(wrenLetters).values({
    userId,
    weekKey,
    letterText,
    compassSeed: compassSeed ?? null,
    createdAt: Date.now(),
  });
}

export async function deleteAllWrenLetters(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(wrenLetters).where(eq(wrenLetters.userId, userId));
}

// ─── Founding Slots ───────────────────────────────────────────────────────────
/** Count founding seats claimed — users where isFoundingMember = true. */
export async function countFoundingSeatsClaimed(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(users)
    .where(eq(users.isFoundingMember, true));
  return Number(rows[0]?.n ?? 0);
}
