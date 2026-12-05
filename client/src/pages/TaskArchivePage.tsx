import { ArchiveRestore, CheckCircle2, Clock3, Loader2, RotateCcw } from "lucide-react";
import { format } from "date-fns";
import { trpc } from "@/lib/trpc";
import notify from "@/lib/notify";
import { Button } from "@/components/ui/button";
import { PageMeta } from "@/components/PageMeta";
import { getBrowserTimezone, getNowInTimezone } from "@/lib/memberTime";

type ArchivedTask = {
  id: string;
  title: string;
  done?: boolean;
};

function readTask(payload: unknown): ArchivedTask | null {
  if (!payload || typeof payload !== "object") return null;
  const task = payload as Record<string, unknown>;
  return typeof task.id === "string" && typeof task.title === "string"
    ? { id: task.id, title: task.title, done: task.done === true }
    : null;
}

export default function TaskArchivePage() {
  const utils = trpc.useUtils();
  const archive = trpc.dailyPlan.getTaskArchive.useQuery(undefined, { staleTime: 30_000 });
  const restore = trpc.dailyPlan.restoreArchivedTask.useMutation({
    onSuccess: async (result) => {
      if (!result.success) {
        notify.error("That task could not be restored. It is still safely in your archive.");
        return;
      }
      await Promise.all([
        utils.dailyPlan.getTaskArchive.invalidate(),
        utils.dailyPlan.getToday.invalidate(),
      ]);
      notify.saved("Restored to Today.", { description: "Your task is back in the open list." });
    },
    onError: () => notify.error("That task could not be restored. It is still safely in your archive."),
  });

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-7 sm:px-6" id="main-content">
      <PageMeta
        title="Task Archive"
        description="Completed and intentionally removed Continuary tasks remain available to review or restore."
        path="/tasks/archive"
      />
      <header className="mb-7">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-amber-700/75 dark:text-amber-300/75">Continuity</p>
        <h1 className="font-serif text-3xl text-foreground">Task Archive</h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
          Completed and intentionally removed tasks stay here instead of being erased. Restore only what you want to bring back.
        </p>
      </header>

      {archive.isLoading && (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your task history…
        </div>
      )}

      {archive.isError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-muted-foreground">
          Task history could not load just now. Your task records remain safely stored; try again in a moment.
        </div>
      )}

      {!archive.isLoading && !archive.isError && (archive.data?.length ?? 0) === 0 && (
        <div className="rounded-2xl border border-border/70 bg-card/60 p-7 text-center">
          <ArchiveRestore className="mx-auto h-7 w-7 text-muted-foreground/45" />
          <p className="mt-3 text-sm font-medium text-foreground">Nothing is archived yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">When you complete or intentionally remove a task, its thread stays available here.</p>
        </div>
      )}

      <div className="space-y-3">
        {archive.data?.map((entry) => {
          const task = readTask(entry.task);
          if (!task) return null;
          const archived = entry.status === "archived";
          const date = entry.updatedAt ? format(new Date(entry.updatedAt), "MMM d, yyyy") : "Saved";
          return (
            <article key={entry.id} className="rounded-2xl border border-border/70 bg-card/60 p-4 shadow-sm">
              <div className="flex gap-3">
                <div className="mt-0.5 shrink-0">
                  {archived ? <ArchiveRestore className="h-4 w-4 text-amber-600 dark:text-amber-300" /> : <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium leading-snug text-foreground">{task.title}</p>
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock3 className="h-3 w-3" />
                    {archived ? "Removed by you" : "Completed"} · {date}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0 gap-1.5"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate({ taskId: entry.taskId, localDate: getNowInTimezone(getBrowserTimezone()).dateStr })}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Restore
                </Button>
              </div>
            </article>
          );
        })}
      </div>
    </main>
  );
}
