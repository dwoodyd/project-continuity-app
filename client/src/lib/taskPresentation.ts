export type PresentedTask = {
  id: string;
  title: string;
  done?: boolean;
  projectId?: number | null;
  threadId?: string | number | null;
  threadSlug?: string | null;
  threadTitle?: string | null;
  carryoverCount?: number;
};
export type TaskCluster<T extends PresentedTask> = { key: string; tasks: T[]; representative: T };
export type TaskGroup<T extends PresentedTask> = { key: string; label: string; clusters: TaskCluster<T>[] };

// Deliberately conservative: formatting variants are equivalent; different
// dates, numbers, verbs, project/thread associations and statuses are not.
// This is a view only. Every original ID remains separately actionable.
export function normalizeTaskTitle(title: string): string {
  return title.normalize("NFKC").toLocaleLowerCase("en-US")
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-").replace(/\s+/g, " ").trim().replace(/[.!]+$/, "").trim();
}
export function groupTaskPresentation<T extends PresentedTask>(tasks: T[], projects: Array<{ id: number; title: string }> = []): TaskGroup<T>[] {
  const groups = new Map<string, TaskGroup<T>>();
  const clusters = new Map<string, TaskCluster<T>>();
  for (const task of tasks) {
    const thread = task.threadId ?? task.threadSlug;
    const key = thread != null ? `thread:${thread}:project:${task.projectId ?? "none"}` : task.projectId != null ? `project:${task.projectId}` : "unassigned";
    let group = groups.get(key);
    if (!group) {
      const label = thread != null ? task.threadTitle || `Thread ${thread}` : task.projectId != null ? projects.find(p => p.id === task.projectId)?.title || "Saved project" : "Your tasks";
      group = { key, label, clusters: [] };
      groups.set(key, group);
    }
    const normalized = normalizeTaskTitle(task.title);
    const clusterKey = `${key}:${task.done ? "done" : "open"}:${normalized || task.id}`;
    const existing = clusters.get(clusterKey);
    if (existing) existing.tasks.push(task);
    else {
      const cluster = { key: clusterKey, tasks: [task], representative: task };
      clusters.set(clusterKey, cluster);
      group.clusters.push(cluster);
    }
  }
  return Array.from(groups.values());
}
export function shortTaskGroups<T extends PresentedTask>(groups: TaskGroup<T>[], limit = 5): TaskGroup<T>[] {
  let remaining = Math.max(0, limit);
  return groups.map(group => {
    const clusters = group.clusters.slice(0, remaining);
    remaining -= clusters.length;
    return { ...group, clusters };
  }).filter(group => group.clusters.length > 0);
}
