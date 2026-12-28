import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  createProject,
  createProjectMemoryEvent,
  getActiveProjects,
  getColdProjects,
  getPausedProjects,
  getProjectById,
  getProjects,
  updateProject,
} from "../db";
import { protectedProcedure, router } from "../_core/trpc";
import type { InsertProject, Project } from "../../drizzle/schema";

const projectStatusEnum = z.enum(["idea", "mapped", "active", "paused", "completed", "archived"]);
const projectPhaseEnum = z.enum(["defining", "building", "refining", "publishing", "maintaining"]);
const priorityEnum = z.enum(["low", "medium", "high"]);

const milestoneSchema = z.object({
  id: z.string().max(100),
  title: z.string().max(200),
  done: z.boolean().default(false),
  goodEnoughThreshold: z.string().optional(),
});

// Both reads remain member-scoped. A matching row after the awaited write, not
// an affected-row count or timeline event, is the acknowledgement of persistence.
async function updateOwnedProject(id: number, userId: number, updates: Partial<InsertProject>) {
  const existing = await getProjectById(id, userId);
  if (!existing || existing.id !== id || existing.userId !== userId) {
    throw new TRPCError({ code: "NOT_FOUND" });
  }
  await updateProject(id, userId, updates);
  const saved = await getProjectById(id, userId);
  if (!saved || saved.id !== id || saved.userId !== userId) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Project save could not be verified. Please retry." });
  }
  for (const [field, expected] of Object.entries(updates)) {
    if (expected === undefined) continue;
    const actual = saved[field as keyof Project];
    // Existing MySQL TIMESTAMP columns persist seconds, not milliseconds.
    const matches = expected instanceof Date
      ? actual instanceof Date && Math.floor(actual.getTime() / 1000) === Math.floor(expected.getTime() / 1000)
      : actual === expected;
    if (!matches) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Project save could not be verified. Please retry." });
    }
  }
}

export const projectsRouter = router({
  list: protectedProcedure
    .input(z.object({ includeArchived: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => {
      return getProjects(ctx.user.id, input?.includeArchived ?? false);
    }),

  listActive: protectedProcedure.query(async ({ ctx }) => {
    return getActiveProjects(ctx.user.id);
  }),

  listCold: protectedProcedure.query(async ({ ctx }) => {
    return getColdProjects(ctx.user.id, 5);
  }),

  listPaused: protectedProcedure.query(async ({ ctx }) => {
    return getPausedProjects(ctx.user.id);
  }),

  getById: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const project = await getProjectById(input.id, ctx.user.id);
      if (!project) throw new TRPCError({ code: "NOT_FOUND" });
      return project;
    }),

  create: protectedProcedure
    .input(z.object({
      title: z.string().min(1).max(255),
      description: z.string().optional(),
      category: z.string().optional(),
      whyItMatters: z.string().optional(),
      status: projectStatusEnum.optional(),
      phase: projectPhaseEnum.optional(),
      priorityLevel: priorityEnum.optional(),
      milestones: z.array(milestoneSchema).optional(),
      goodEnoughThreshold: z.string().optional(),
      nextStep: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const id = await createProject({
        userId: ctx.user.id,
        title: input.title,
        description: input.description,
        category: input.category,
        whyItMatters: input.whyItMatters,
        status: input.status ?? "idea",
        phase: input.phase ?? "defining",
        priorityLevel: input.priorityLevel ?? "medium",
        milestones: input.milestones ? JSON.stringify(input.milestones) : null,
        goodEnoughThreshold: input.goodEnoughThreshold,
        nextStep: input.nextStep,
        lastTouchedAt: new Date(),
      });

      // Record creation event in project memory timeline
      try {
        await createProjectMemoryEvent({
          userId: ctx.user.id,
          projectId: id,
          eventType: "created",
          content: `Project created: "${input.title}"${input.description ? ` — ${input.description.substring(0, 200)}` : ""}`,
        });
        if (input.nextStep) {
          await createProjectMemoryEvent({
            userId: ctx.user.id,
            projectId: id,
            eventType: "next_step_change",
            content: `First next step set: ${input.nextStep}`,
          });
        }
      } catch (_) { /* non-blocking */ }

      return { id };
    }),

  update: protectedProcedure
    .input(z.object({
      id: z.number(),
      title: z.string().min(1).max(255).optional(),
      description: z.string().optional(),
      category: z.string().optional(),
      whyItMatters: z.string().optional(),
      status: projectStatusEnum.optional(),
      phase: projectPhaseEnum.optional(),
      priorityLevel: priorityEnum.optional(),
      milestones: z.array(milestoneSchema).optional(),
      goodEnoughThreshold: z.string().optional(),
      nextStep: z.string().optional(),
      blockers: z.string().optional(),
      contextBreadcrumb: z.string().optional(),
      archiveSummary: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { id, milestones, ...rest } = input;
      const updates: Partial<InsertProject> = { ...rest };
      if (milestones !== undefined) updates.milestones = JSON.stringify(milestones);
      if (rest.status === "completed") updates.completedAt = new Date();
      await updateOwnedProject(id, ctx.user.id, updates);

      // Record meaningful changes in project memory timeline
      try {
        if (rest.nextStep) {
          await createProjectMemoryEvent({
            userId: ctx.user.id,
            projectId: id,
            eventType: "next_step_change",
            content: `Next step updated: ${rest.nextStep}`,
          });
        }
        if (rest.status === "completed") {
          await createProjectMemoryEvent({
            userId: ctx.user.id,
            projectId: id,
            eventType: "milestone",
            content: `Project marked complete${rest.archiveSummary ? `: ${rest.archiveSummary.substring(0, 300)}` : ""}`,
          });
        }
        if (rest.blockers) {
          await createProjectMemoryEvent({
            userId: ctx.user.id,
            projectId: id,
            eventType: "blocker",
            content: `Blocker recorded: ${rest.blockers.substring(0, 300)}`,
          });
        }
      } catch (_) { /* non-blocking */ }

      return { success: true };
    }),

  updateContextBreadcrumb: protectedProcedure
    .input(z.object({
      id: z.number(),
      breadcrumb: z.string().max(500),
    }))
    .mutation(async ({ ctx, input }) => {
      await updateProject(input.id, ctx.user.id, { contextBreadcrumb: input.breadcrumb });

      // Record stopping point in project memory timeline
      try {
        await createProjectMemoryEvent({
          userId: ctx.user.id,
          projectId: input.id,
          eventType: "blocker",
          content: `Stopping point saved: ${input.breadcrumb}`,
        });
      } catch (_) { /* non-blocking */ }

      return { success: true };
    }),

  archive: protectedProcedure
    .input(z.object({
      id: z.number(),
      archiveSummary: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await updateOwnedProject(input.id, ctx.user.id, {
        status: "archived",
        archiveSummary: input.archiveSummary,
      });

      try {
        await createProjectMemoryEvent({
          userId: ctx.user.id,
          projectId: input.id,
          eventType: "milestone",
          content: `Project archived${input.archiveSummary ? `: ${input.archiveSummary.substring(0, 300)}` : ""}`,
        });
      } catch (_) { /* non-blocking */ }

      return { success: true };
    }),

  // The confirmed stronger archive action retains all project/member records,
  // attachments and history. Existing update(status) remains the restore path.
  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await updateOwnedProject(input.id, ctx.user.id, { status: "archived" });

      try {
        await createProjectMemoryEvent({
          userId: ctx.user.id,
          projectId: input.id,
          eventType: "milestone",
          content: "Project removed from active lists; retained in Archived for recovery.",
        });
      } catch (_) { /* non-blocking */ }

      return { success: true };
    }),

  // ── Project Check-In Nudge ─────────────────────────────────────────────────
  // Returns projects that haven't been touched in 15+ minutes during an active
  // session, prompting a quick context refresh ("Where did you leave off?")
  getCheckInNudges: protectedProcedure.query(async ({ ctx }) => {
    const active = await getActiveProjects(ctx.user.id);
    const nudges: Array<{
      projectId: number;
      projectTitle: string;
      lastTouchedAt: Date | null;
      minutesSinceTouch: number;
      lastContextNote: string | null;
    }> = [];

    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    for (const project of active) {
      const lastTouched = project.lastTouchedAt;
      if (!lastTouched) continue;

      // Only nudge projects touched recently (within 24h) but not in last 15 min
      // This catches "I was just working on this" scenarios
      const touchedRecently = lastTouched > oneDayAgo;
      const notTouchedIn15 = lastTouched < fifteenMinutesAgo;

      if (touchedRecently && notTouchedIn15) {
        const minutesSinceTouch = Math.floor((Date.now() - lastTouched.getTime()) / 60000);
        nudges.push({
          projectId: project.id,
          projectTitle: project.title,
          lastTouchedAt: lastTouched,
          minutesSinceTouch,
          lastContextNote: project.contextBreadcrumb ?? null,
        });
      }
    }

    // Return at most 2 nudges, sorted by most recently touched
    return nudges
      .sort((a, b) => (b.lastTouchedAt?.getTime() ?? 0) - (a.lastTouchedAt?.getTime() ?? 0))
      .slice(0, 2);
  }),
});
