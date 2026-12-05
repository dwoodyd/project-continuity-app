import React, { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { groupTaskPresentation, shortTaskGroups, type PresentedTask } from "@/lib/taskPresentation";

export function TodayTaskList<T extends PresentedTask>({ tasks, projects, renderTask, highlightTaskId }: {
  tasks: T[];
  projects?: Array<{ id: number; title: string }>;
  renderTask: (task: T) => ReactNode;
  highlightTaskId?: string | null;
}) {
  const [showAll, setShowAll] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [expandedCopies, setExpandedCopies] = useState<Record<string, boolean>>({});
  const open = useMemo(() => {
    const active = tasks.filter(t => !t.done);
    if (!highlightTaskId) return active;
    const added = active.find(t => t.id === highlightTaskId);
    return added ? [added, ...active.filter(t => t.id !== highlightTaskId)] : active;
  }, [tasks, highlightTaskId]);
  const completed = useMemo(() => tasks.filter(t => t.done), [tasks]);
  const groups = useMemo(() => groupTaskPresentation(open, projects), [open, projects]);
  const completedGroups = useMemo(() => groupTaskPresentation(completed, projects), [completed, projects]);
  const rowCount = groups.reduce((n, group) => n + group.clusters.length, 0);
  const visibleGroups = showAll ? groups : shortTaskGroups(groups, 5);
  const renderGroups = (source: typeof groups) => source.map(group => (
    <section key={group.key} className="space-y-2" aria-label={group.label}>
      <h3 className="pt-1 text-xs font-semibold text-muted-foreground">{group.label}</h3>
      {group.clusters.map(cluster => (
        <div key={cluster.key} data-task-cluster={cluster.key} className="space-y-1">
          <div data-task-row={cluster.representative.id}>{renderTask(cluster.representative)}</div>
          {cluster.tasks.length > 1 && (
            <div className="pl-3">
              <button type="button" onClick={() => setExpandedCopies(prev => ({ ...prev, [cluster.key]: !prev[cluster.key] }))}
                aria-expanded={!!expandedCopies[cluster.key]} aria-controls={`copies-${cluster.representative.id}`}
                className="inline-flex min-h-8 items-center gap-1.5 text-xs font-medium text-primary hover:underline">
                {expandedCopies[cluster.key] ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {cluster.tasks.length} copies · {expandedCopies[cluster.key] ? "Hide copies" : "View copies"}
              </button>
              {expandedCopies[cluster.key] && (
                <div id={`copies-${cluster.representative.id}`} className="space-y-2 border-l border-border pl-3 pb-2">
                  <p className="text-xs leading-relaxed text-muted-foreground">Each copy is kept separately. Complete, edit or archive one without changing the others.</p>
                  {cluster.tasks.slice(1).map(task => <div key={task.id} data-task-row={task.id}>{renderTask(task)}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </section>
  ));
  return (
    <div className="space-y-3" data-testid="today-task-list">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {open.length} open task{open.length === 1 ? "" : "s"}{rowCount !== open.length ? ` in ${rowCount} distinct row${rowCount === 1 ? "" : "s"}` : ""} · {completed.length} completed
      </p>
      {open.length === 0 && <p className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">{completed.length ? "Everything here is complete. Your completed tasks are kept below." : "A small next step is enough. Add a task when you're ready."}</p>}
      {renderGroups(visibleGroups)}
      {rowCount > 5 && <button type="button" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}
        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-muted">
        {showAll ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        {showAll ? "Show fewer" : `Show all (${open.length})`}
      </button>}
      {completed.length > 0 && <div className="border-t border-border pt-2">
        <button type="button" onClick={() => setShowCompleted(!showCompleted)} aria-expanded={showCompleted}
          className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
          {showCompleted ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} Completed ({completed.length})
        </button>
        {showCompleted && <div className="space-y-3 pt-1">{renderGroups(completedGroups)}</div>}
      </div>}
    </div>
  );
}
