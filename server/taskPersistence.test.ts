import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const source = (path: string) => readFileSync(join(root, path), "utf8");

describe("durable member task ledger", () => {
  it("persists canonical task state and an append-only audit event in the same task command layer", () => {
    const db = source("server/db.ts");
    const ledger = db.slice(db.indexOf("// ─── Durable task ledger"), db.indexOf("/**\n * Moves one member-authored task"));

    expect(ledger).toContain("return db.transaction");
    expect(ledger).toContain("await tx.insert(taskEvents).values");
    expect(ledger).toContain("await tx.insert(memberTasks).values");
    expect(ledger).toContain("export async function hydrateOpenTaskProjection");
    expect(ledger).toContain("export async function listTaskArchive");
    expect(ledger).toContain("export async function backfillDailyPlanTaskLedger");
    expect(ledger).toContain("Historical JSON remains");
  });

  it("keeps account deletion as the sole hard-delete lifecycle for task records", () => {
    const db = source("server/db.ts");
    const deletion = db.slice(db.indexOf("export async function deleteAllUserData"), db.indexOf("// ─── Beta Invite Helpers"));

    expect(deletion).toContain("await db.delete(taskEvents)");
    expect(deletion).toContain("await db.delete(memberTasks)");
  });

  it("hydrates the Today projection from open task records after stale or missing screen JSON", () => {
    const router = source("server/routers/dailyPlan.ts");
    const db = source("server/db.ts");
    const today = router.slice(router.indexOf("getToday: protectedProcedure"), router.indexOf("getByDate: protectedProcedure"));

    expect(today).toContain("hydrateOpenTaskProjection(ctx.user.id, date)");
    expect(today).toContain("projection_synced");
    expect(today).toContain("projectedTaskJsonWasMalformed");
    expect(today).toContain("Do not overwrite corrupted legacy JSON");
    expect(db).toContain("task.scheduledDate <= date");
    expect(db).toContain("Tomorrow task must survive if the member skips the following day too");
  });

  it("uses durable task commands for today, tomorrow, morning, evening, and Scratch task writes", () => {
    const dailyPlan = source("server/routers/dailyPlan.ts");
    const checkIns = source("server/routers/checkIns.ts");
    const scratch = source("server/routers/scratchPad.ts");

    expect(dailyPlan).toContain("saveDurableTaskProjection");
    expect(dailyPlan).toContain("addDurableTask");
    expect(dailyPlan).toContain("mutateDurableTask");
    expect(checkIns).toContain("origin: \"check_ins.submit_morning\"");
    expect(checkIns).toContain("origin: \"check_ins.add_task\"");
    expect(checkIns).toContain("origin: \"check_ins.complete_task\"");
    expect(checkIns).toContain("eventType: \"archived\"");
    expect(scratch).toContain("addDurableTask");
    expect(scratch).toContain("task: { id: `scratch-${Date.now()}`, title }");
    expect(scratch).not.toContain("text: input.content.slice");
  });

  it("does not falsely treat a remove as an irreversible disappearance and provides a restore route", () => {
    const checkIns = source("server/routers/checkIns.ts");
    const archive = source("client/src/pages/TaskArchivePage.tsx");
    const app = source("client/src/App.tsx");

    const removal = checkIns.slice(checkIns.indexOf("removeTask: protectedProcedure"), checkIns.indexOf("pushTaskToTomorrow: protectedProcedure"));
    expect(removal).toContain('eventType: "archived"');
    expect(removal).toContain('reason: "member_removed"');
    expect(archive).toContain("restoreArchivedTask.useMutation");
    expect(app).toContain('path="/tasks/archive"');
  });

  it("keeps the atomic move destination and its durable event ahead of source removal", () => {
    const db = source("server/db.ts");
    const move = db.slice(db.indexOf("export async function moveDailyPlanTaskToDate"), db.indexOf("// ─── Check-Ins"));

    expect(move).toContain('eventType: "moved"');
    expect(move.indexOf('eventType: "moved"')).toBeLessThan(move.indexOf("source.id"));
    expect(move.indexOf("destination.id")).toBeLessThan(move.indexOf("source.id"));
  });
});
