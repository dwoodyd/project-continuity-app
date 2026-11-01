import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const source = (path: string) => readFileSync(join(root, path), "utf8");

describe("app-wide continuity charter", () => {
  it("does not put an arbitrary recency cap on unfinished daily-work recovery", () => {
    const db = source("server/db.ts");
    const block = db.slice(db.indexOf("export async function getPriorDailyPlans"), db.indexOf("export async function upsertDailyPlan"));

    expect(block).toContain("orderBy(desc(dailyPlans.date))");
    expect(block).toContain("or(isNotNull(dailyPlans.criticalTasks), isNotNull(dailyPlans.tomorrowTasks))");
    expect(block).toContain(".limit(1)");
    expect(block).not.toContain("limit = 90");
  });

  it("uses one authoritative plan per member and local date", () => {
    const schema = source("drizzle/schema.ts");
    const db = source("server/db.ts");

    expect(schema).toContain('uniqueIndex("daily_plans_user_date_unique").on(table.userId, table.date)');
    expect(db).toContain("onDuplicateKeyUpdate");
  });

  it("keeps a canonical task record and immutable event trail outside replaceable plan JSON", () => {
    const schema = source("drizzle/schema.ts");
    const db = source("server/db.ts");

    expect(schema).toContain('export const memberTasks = mysqlTable("member_tasks"');
    expect(schema).toContain('uniqueIndex("member_tasks_user_task_unique").on(table.userId, table.taskId)');
    expect(schema).toContain('export const taskEvents = mysqlTable("task_events"');
    expect(db).toContain("async function writeTaskEvent");
    expect(db).toContain("export async function saveDurableTaskProjection");
    expect(db).toContain("export async function hydrateOpenTaskProjection");
  });

  it("archives an intentional task removal and gives the member a restore surface", () => {
    const checkIns = source("server/routers/checkIns.ts");
    const taskArchive = source("client/src/pages/TaskArchivePage.tsx");
    const app = source("client/src/App.tsx");

    const removeTask = checkIns.slice(checkIns.indexOf("removeTask: protectedProcedure"), checkIns.indexOf("pushTaskToTomorrow: protectedProcedure"));
    expect(removeTask).toContain('eventType: "archived"');
    expect(removeTask).toContain('reason: "member_removed"');
    expect(taskArchive).toContain("restoreArchivedTask");
    expect(app).toContain('path="/tasks/archive"');
  });

  it("moves a task in a transaction and writes the destination before removing the source", () => {
    const db = source("server/db.ts");
    const block = db.slice(db.indexOf("export async function moveDailyPlanTaskToDate"), db.indexOf("// ─── Check-Ins"));

    expect(block).toContain("return db.transaction");
    expect(block.indexOf("destination.id")).toBeLessThan(block.indexOf("source.id"));
    expect(block).toContain('eventType: "moved"');
  });

  it("does not age-delete member-owned pattern insights", () => {
    const router = source("server/routers/intelligenceInsights.ts");
    const db = source("server/db.ts");

    expect(router).not.toContain("clearOldPatternInsights(userId)");
    expect(db).not.toContain("clearOldPatternInsights");
  });

  it("makes assistant delete requests reversible by parking the Resume Point", () => {
    const api = source("server/threadsApi.ts");
    const block = api.slice(api.indexOf('router.delete("/:slug"'), api.indexOf('app.use("/api/v1/threads"'));

    expect(block).toContain("{ parked: true }");
    expect(block).toContain("archived: true");
    expect(block).not.toContain("deleteThreadBySlug");
  });

  it("keeps the Scratch Pad original when a note is copied into Vault", () => {
    const router = source("server/routers/scratchPad.ts");
    const block = router.slice(router.indexOf("sendToVault: protectedProcedure"), router.indexOf("shareToVault: protectedProcedure"));

    expect(block).toContain("sourcePreserved: true");
    expect(block).not.toContain("deleteScratchNote");
  });

  it("keeps older captures and archive states reachable in the member UI", () => {
    const captureRouter = source("server/routers/capture.ts");
    const captureHistory = source("client/src/pages/CaptureHistoryPage.tsx");
    const projects = source("client/src/pages/ProjectsPage.tsx");
    const vault = source("client/src/pages/VaultPage.tsx");

    expect(captureRouter).toContain("nextCursor");
    expect(captureHistory).toContain("useInfiniteQuery");
    expect(captureHistory).toContain("Load older captures");
    expect(projects).toContain('"archived"] as const');
    expect(vault).toContain('"archived"] as const');
  });
});
