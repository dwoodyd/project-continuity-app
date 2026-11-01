import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { addDay, resolveDate } from "../utils/dateUtils";
import {
  getScratchNotes,
  createScratchNote,
  updateScratchNote,
  deleteScratchNote,
  togglePinScratchNote,
  setColourScratchNote,
  createSourceItem,
  addDurableTask,
} from "../db";

export const scratchPadRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    return getScratchNotes(ctx.user.id);
  }),

  create: protectedProcedure
    .input(z.object({ content: z.string().max(10000).default("") }))
    .mutation(async ({ ctx, input }) => {
      const id = await createScratchNote({ userId: ctx.user.id, content: input.content });
      return { id };
    }),

  update: protectedProcedure
    .input(z.object({ id: z.number(), content: z.string().max(10000) }))
    .mutation(async ({ ctx, input }) => {
      await updateScratchNote(input.id, ctx.user.id, input.content);
      return { success: true };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await deleteScratchNote(input.id, ctx.user.id);
      return { success: true };
    }),

  togglePin: protectedProcedure
    .input(z.object({ id: z.number(), pinned: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await togglePinScratchNote(input.id, ctx.user.id, input.pinned);
      return { success: true };
    }),

  sendToVault: protectedProcedure
    .input(z.object({ id: z.number(), content: z.string(), title: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const title = input.title?.trim() || input.content.slice(0, 60).split("\n")[0] || "Scratch note";
      const vaultId = await createSourceItem({
        userId: ctx.user.id,
        title,
        rawContent: input.content,
        cleanContent: input.content,
        sourceType: "text",
        state: "inbox",
        tags: JSON.stringify(["scratch"]),
      });
      // “Send” is a transfer of attention, not permission to silently erase the
      // member's original note. Keep the Scratch Pad copy until they explicitly
      // remove it themselves.
      return { vaultId, sourcePreserved: true };
    }),

  shareToVault: protectedProcedure
    .input(z.object({ id: z.number(), content: z.string(), title: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const title = input.title?.trim() || input.content.slice(0, 60).split("\n")[0] || "Scratch note";
      const vaultId = await createSourceItem({
        userId: ctx.user.id,
        title,
        rawContent: input.content,
        cleanContent: input.content,
        sourceType: "text",
        state: "inbox",
        tags: JSON.stringify(["scratch"]),
      });
      // Note is NOT deleted — it stays in the pad
      return { vaultId };
    }),

  setColour: protectedProcedure
    .input(z.object({ id: z.number(), colour: z.string().nullable() }))
    .mutation(async ({ ctx, input }) => {
      await setColourScratchNote(input.id, ctx.user.id, input.colour);
      return { success: true };
    }),

  addToTomorrowPlan: protectedProcedure
    .input(z.object({
      content: z.string(),
      // Client passes its local YYYY-MM-DD to avoid UTC/local midnight mismatch
      localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const dateStr = resolveDate(input.localDate);
      const title = input.content.trim().slice(0, 200);
      if (!title) return { success: false, taskCount: 0 };
      const task = await addDurableTask({
        userId: ctx.user.id,
        planDate: dateStr,
        scheduledDate: addDay(dateStr, 1),
        projection: "tomorrow",
        task: { id: `scratch-${Date.now()}`, title },
        origin: "scratch_pad.add_to_tomorrow",
        metadata: { source: "scratch_pad" },
      });
      if (!task) throw new Error("Scratch task was not available after saving");
      return { success: true, taskCount: 1, task };
    }),
});
