import { z } from "zod";
import {
  getDailyPlan,
  getPriorDailyPlans,
  getRecentDailyPlans,
  upsertDailyPlan,
  getActiveProjects,
  getUserProfile,
  addDurableTask,
  hydrateOpenTaskProjection,
  listTaskArchive,
  mutateDurableTask,
  saveDurableTaskProjection,
} from "../db";
import { protectedProcedure, router } from "../_core/trpc";
import { addDay, getNowInTimezone, resolveDate, subtractDay } from "../utils/dateUtils";
import { recoverUnfinishedTasks } from "../utils/taskContinuity";

// Tomorrow task schema (lighter — no done flag, no carryover tracking)
const tomorrowTaskSchema = z.object({
  id: z.string().max(100),
  title: z.string().max(500),
  projectId: z.number().nullable().optional(),
  energyLevel: z.enum(["high", "low", "any"]).optional(),
  estimatedMinutes: z.number().int().min(1).max(480).optional(),
  notes: z.string().max(500).optional(),
});

// Task schema extended with energyLevel for Voltage Mode
const taskSchema = z.object({
  id: z.string().max(100),
  title: z.string().max(200),
  done: z.boolean(),
  projectId: z.number().nullable().optional(),
  energyLevel: z.enum(["high", "low", "any"]).optional(),
  estimatedMinutes: z.number().optional(),
  addedAt: z.number().optional(), // Unix ms, for staleness detection
});

export const dailyPlanRouter = router({
  getToday: protectedProcedure
    .input(z.object({ localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional() }).optional())
    .query(async ({ ctx, input }) => {
      const date = resolveDate(input?.localDate);
      let plan = await getDailyPlan(ctx.user.id, date);

      // ── Auto-carry: surface the open thread immediately, no check-in required ──
      // If today has no tasks, recover from the most recent durable snapshots—not
      // merely yesterday. A missed day must never make a member's open work vanish.
      let todayProjectionWasMalformed = false;
      const todayTasks: any[] = (() => {
        try { return JSON.parse(plan?.criticalTasks ?? "[]"); } catch { todayProjectionWasMalformed = true; return []; }
      })();

      if (todayTasks.length === 0 && !todayProjectionWasMalformed) {
        const priorPlans = await getPriorDailyPlans(ctx.user.id, date);
        const recovery = recoverUnfinishedTasks(priorPlans);
        const carried = recovery.tasks
          .filter((task): task is typeof task & { title: string } => typeof task.title === "string" && task.title.trim().length > 0)
          .map((task) => ({
            ...task,
            title: task.title.trim(),
            id: task.id ?? `carry-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            done: false,
            projectId: task.projectId ?? null,
            carryoverCount: (task.carryoverCount ?? 0) + 1,
            isUserAdded: true,
            continuitySourceDate: recovery.sourceDates[0] ?? null,
          }));

        if (carried.length > 0) {
          const saved = await saveDurableTaskProjection({
            userId: ctx.user.id,
            planDate: date,
            scheduledDate: date,
            projection: "today",
            tasks: carried,
            eventType: "reconstructed",
            origin: "daily_plan.long_gap_recovery",
            metadata: { sourceDates: recovery.sourceDates },
          });
          plan = saved.plan;
        }
      }

      // A plan is only a screen projection. Bring every already-open member task
      // back into that projection before returning it, so a stale client array
      // can never make a task disappear after a reload or a long absence.
      let projectedTaskJsonWasMalformed = false;
      const projectedTasks: any[] = (() => {
        try { return JSON.parse(plan?.criticalTasks ?? "[]"); } catch { projectedTaskJsonWasMalformed = true; return []; }
      })();
      const durableOpen = await hydrateOpenTaskProjection(ctx.user.id, date);
      const byId = new Map(projectedTasks.filter((task: any) => typeof task?.id === "string").map((task: any) => [task.id, task]));
      for (const task of durableOpen) if (!byId.has(task.id)) byId.set(task.id, task);
      const mergedTasks = Array.from(byId.values());
      if (plan && !projectedTaskJsonWasMalformed && (mergedTasks.length !== projectedTasks.length || durableOpen.length === 0)) {
        const saved = await saveDurableTaskProjection({
          userId: ctx.user.id,
          planDate: date,
          scheduledDate: date,
          projection: "today",
          tasks: mergedTasks,
          eventType: "projection_synced",
          origin: "daily_plan.get_today",
        });
        plan = saved.plan;
      }

      // Do not overwrite corrupted legacy JSON on a read. The ledger still
      // gives the member their open tasks immediately, while the original
      // payload remains available for support/recovery inspection.
      if (plan && projectedTaskJsonWasMalformed && durableOpen.length > 0) {
        return { ...plan, criticalTasks: JSON.stringify(durableOpen) };
      }

      return plan ?? null;
    }),

  getByDate: protectedProcedure
    .input(z.object({ date: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format") }))
    .query(async ({ ctx, input }) => {
      const plan = await getDailyPlan(ctx.user.id, input.date);
      return plan ?? null;
    }),

  getRecent: protectedProcedure.query(async ({ ctx }) => {
    return getRecentDailyPlans(ctx.user.id, 7);
  }),

  // Accepts localDate so yesterday is computed in the user's timezone, not UTC.
  getTomorrowBrief: protectedProcedure
    .input(z.object({ localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional() }).optional())
    .query(async ({ ctx, input }) => {
      const today = resolveDate(input?.localDate);
      const yesterdayStr = subtractDay(today, 1);
      const plan = await getDailyPlan(ctx.user.id, yesterdayStr);
      return plan?.tomorrowBrief ?? null;
    }),

  updateTasks: protectedProcedure
    .input(z.object({
      date: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
      criticalTasks: z.array(taskSchema),
    }))
    .mutation(async ({ ctx, input }) => {
      const date = resolveDate(input.date);
      const saved = await saveDurableTaskProjection({
        userId: ctx.user.id,
        planDate: date,
        scheduledDate: date,
        projection: "today",
        tasks: input.criticalTasks,
        eventType: "projection_synced",
        origin: "daily_plan.update_tasks",
      });
      return { success: true, criticalTasks: saved.tasks };
    }),

  // ── Tomorrow's Plan ────────────────────────────────────────────────────────
  // Saves the list of planned tasks for tomorrow (stored on today's daily plan)
  saveTomorrowPlan: protectedProcedure
    .input(z.object({
      tasks: z.array(tomorrowTaskSchema).max(20),
      // Client passes its local YYYY-MM-DD so the plan is stored under the correct local date
      localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const date = resolveDate(input.localDate);
      const saved = await saveDurableTaskProjection({
        userId: ctx.user.id,
        planDate: date,
        scheduledDate: addDay(date, 1),
        projection: "tomorrow",
        tasks: input.tasks,
        eventType: "tomorrow_plan_saved",
        origin: "daily_plan.save_tomorrow_plan",
        archiveMissing: true,
      });
      return { success: true, tasks: saved.tasks };
    }),

  // Returns tomorrow's planned tasks from yesterday's daily plan.
  // Accepts localDate (today's local YYYY-MM-DD) so we can compute yesterday correctly.
  getTomorrowPlan: protectedProcedure
    .input(z.object({ localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const today = resolveDate(input?.localDate);
      const yesterdayStr = subtractDay(today, 1);
      const plan = await getDailyPlan(ctx.user.id, yesterdayStr);
      const projected = (() => {
        try { return JSON.parse(plan?.tomorrowTasks ?? "[]") as Array<{ id: string; title: string }>; } catch { return []; }
      })();
      // Tomorrow tasks are scheduled for this local day. The ledger fills any
      // missing screen projection without resurrecting archived member removals.
      const planned = await hydrateOpenTaskProjection(ctx.user.id, today, "tomorrow");
      const byId = new Map(projected.map((task) => [task.id, task]));
      for (const task of planned) if (!byId.has(task.id)) byId.set(task.id, task);
      return Array.from(byId.values());
    }),

  // ── Add a single task to tomorrow's plan ────────────────────────────────────
  // Called when the user adds a task after the day is closed (or any time).
  // Appends to today's tomorrowTasks JSON array so it shows in tomorrow's handoff card.
  addTomorrowTask: protectedProcedure
    .input(z.object({
      title: z.string().min(1).max(300),
      localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const date = resolveDate(input.localDate);
      const newTask = {
        id: `user-tmrw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: input.title.trim(),
      };
      const task = await addDurableTask({
        userId: ctx.user.id,
        planDate: date,
        scheduledDate: addDay(date, 1),
        projection: "tomorrow",
        task: newTask,
        origin: "daily_plan.add_tomorrow_task",
      });
      if (!task) throw new Error("Tomorrow task was not available after saving");
      return { success: true, task };
    }),

  // ── Edit a task in tomorrow's plan ──────────────────────────────────────────────────
  // Updates the title of a task in today's tomorrowTasks JSON array by ID.
  editTomorrowTask: protectedProcedure
    .input(z.object({
      taskId: z.string().max(100),
      title: z.string().min(1).max(300),
      localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const date = resolveDate(input.localDate);
      const plan = await getDailyPlan(ctx.user.id, date);
      if (!plan) return { success: false };
      const saved = await mutateDurableTask({
        userId: ctx.user.id,
        taskId: input.taskId,
        eventType: "edited",
        title: input.title,
        scheduledDate: addDay(date, 1),
        projection: "tomorrow",
        origin: "daily_plan.edit_tomorrow_task",
      });
      if (!saved) return { success: false };
      const tasks: Array<{ id: string; title: string; [key: string]: unknown }> =
        (() => { try { return JSON.parse(plan.tomorrowTasks ?? "[]"); } catch { return []; } })();
      const updated = tasks.map((task) => task.id === input.taskId ? { ...task, title: input.title.trim() } : task);
      const projection = await saveDurableTaskProjection({
        userId: ctx.user.id,
        planDate: date,
        scheduledDate: addDay(date, 1),
        projection: "tomorrow",
        tasks: updated,
        eventType: "projection_synced",
        origin: "daily_plan.edit_tomorrow_task",
      });
      return { success: true, task: projection.tasks.find((task) => task.id === input.taskId) ?? null };
    }),

  getTaskArchive: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const entries = await listTaskArchive(ctx.user.id, input?.limit ?? 100);
      return entries.map((entry) => ({
        ...entry,
        task: (() => { try { return JSON.parse(entry.payload); } catch { return null; } })(),
      }));
    }),

  restoreArchivedTask: protectedProcedure
    .input(z.object({
      taskId: z.string().max(120),
      localDate: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const date = resolveDate(input.localDate);
      const restored = await mutateDurableTask({
        userId: ctx.user.id,
        taskId: input.taskId,
        eventType: "restored",
        scheduledDate: date,
        projection: "today",
        origin: "task_archive.restore",
        metadata: { restoredByMember: true },
      });
      if (!restored) return { success: false };
      const task = (() => { try { return JSON.parse(restored.payload); } catch { return null; } })();
      if (!task || typeof task.id !== "string" || typeof task.title !== "string") return { success: false };
      const saved = await addDurableTask({
        userId: ctx.user.id,
        planDate: date,
        scheduledDate: date,
        projection: "today",
        task: { ...task, done: false },
        origin: "task_archive.restore",
        metadata: { restoredByMember: true },
      });
      return { success: Boolean(saved), task: saved ?? null };
    }),

  // ── Next Best Step engine ──────────────────────────────────────────────────
  // Returns the single best task to do right now based on:
  // 1. High-energy tasks first in the morning (before noon)
  // 2. Shortest estimated time (quick wins reduce overwhelm)
  // 3. Stalled tasks (added > 2 days ago, not done) get a bump
  getNextBestStep: protectedProcedure
    .input(z.object({
      date: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format").optional(),
      currentEnergyLevel: z.enum(["high", "low", "any"]).optional(),
    }))
    .query(async ({ ctx, input }) => {
      const date = resolveDate(input.date);
      const plan = await getDailyPlan(ctx.user.id, date);
      if (!plan?.criticalTasks) return null;

      let tasks: Array<{
        id: string;
        title: string;
        done: boolean;
        projectId?: number | null;
        energyLevel?: "high" | "low" | "any";
        estimatedMinutes?: number;
        addedAt?: number;
      }> = [];
      try {
        tasks = JSON.parse(plan.criticalTasks);
      } catch {
        return null;
      }

      const pending = tasks.filter(t => !t.done);
      if (pending.length === 0) return null;

      const profile = await getUserProfile(ctx.user.id);
      const nowHour = getNowInTimezone(profile?.timezone ?? "UTC").hour;
      const isMorning = nowHour < 12;
      const energyFilter = input.currentEnergyLevel ?? (isMorning ? "high" : "low");
      const nowMs = Date.now();
      const staleCutoff = nowMs - 2 * 24 * 60 * 60 * 1000; // 2 days ago

      // Score each task
      const scored = pending.map(task => {
        let score = 0;
        // Energy match bonus
        if (task.energyLevel === energyFilter || task.energyLevel === "any" || !task.energyLevel) {
          score += 10;
        }
        // Shorter tasks score higher (max 5 points for tasks ≤ 5 min)
        if (task.estimatedMinutes) {
          score += Math.max(0, 5 - Math.floor(task.estimatedMinutes / 5));
        }
        // Stale task bump (hasn't been done in 2+ days)
        if (task.addedAt && task.addedAt < staleCutoff) {
          score += 3;
        }
        return { ...task, score };
      });

      // Sort by score descending
      scored.sort((a, b) => b.score - a.score);
      const best = scored[0];
      if (!best) return null;

      return {
        id: best.id,
        title: best.title,
        projectId: best.projectId ?? null,
        energyLevel: best.energyLevel ?? "any",
        estimatedMinutes: best.estimatedMinutes ?? null,
        isStale: best.addedAt ? best.addedAt < staleCutoff : false,
        reason: best.energyLevel === energyFilter
          ? (isMorning ? "High-energy task — good time to tackle this." : "Matches your current energy level.")
          : (best.addedAt && best.addedAt < staleCutoff
            ? "This has been waiting a while. One small move."
            : "Shortest path to momentum."),
      };
    }),
});
