export type StoredTask = {
  id?: string;
  title?: string;
  done?: boolean;
  projectId?: number | null;
  energyLevel?: string;
  estimatedMinutes?: number | null;
  notes?: string;
  carryoverCount?: number;
  isUserAdded?: boolean;
  [key: string]: unknown;
};

export type TaskRecoveryPlan = {
  date: string;
  criticalTasks: string | null;
  tomorrowTasks: string | null;
};

export type TaskRecovery = {
  tasks: StoredTask[];
  sourceDates: string[];
};

function parseTaskArray(raw: string | null | undefined): StoredTask[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((task): task is StoredTask => {
      return Boolean(
        task
        && typeof task === "object"
        && typeof (task as StoredTask).title === "string"
        && (task as StoredTask).title!.trim().length > 0,
      );
    });
  } catch {
    return null;
  }
}

function taskKey(task: StoredTask): string {
  if (typeof task.id === "string" && task.id.trim()) return `id:${task.id}`;
  return `title:${task.title!.trim().toLocaleLowerCase()}`;
}

function titleKey(task: StoredTask): string {
  return task.title!.trim().toLocaleLowerCase();
}

/**
 * Resolves the current, unfinished thread from daily-plan snapshots ordered newest
 * to oldest. The newest snapshot that explicitly contains a task array is the
 * current task state—even an empty array—so older work intentionally removed from
 * that snapshot cannot be resurrected after an absence. Plans without task fields
 * are ignored because they do not express a task-list decision.
 */
export function recoverUnfinishedTasks(plans: TaskRecoveryPlan[]): TaskRecovery {
  const sourcePlan = plans.find((plan) => (
    parseTaskArray(plan.criticalTasks) !== null || parseTaskArray(plan.tomorrowTasks) !== null
  ));
  if (!sourcePlan) return { tasks: [], sourceDates: [] };

  const criticalTasks = parseTaskArray(sourcePlan.criticalTasks) ?? [];
  const tomorrowTasks = parseTaskArray(sourcePlan.tomorrowTasks) ?? [];
  const seenTaskKeys = new Set<string>();
  const includedTitles = new Set<string>();
  const tasks: StoredTask[] = [];

  const snapshot = [
    ...tomorrowTasks.map((task) => ({ ...task, done: false })),
    ...criticalTasks,
  ];

  for (const task of snapshot) {
    const key = taskKey(task);
    if (seenTaskKeys.has(key)) continue;
    seenTaskKeys.add(key);

    if (task.done) continue;
    const normalizedTitle = titleKey(task);
    if (includedTitles.has(normalizedTitle)) continue;

    includedTitles.add(normalizedTitle);
    tasks.push({
      ...task,
      done: false,
      isUserAdded: task.isUserAdded ?? true,
      carryoverCount: task.carryoverCount ?? 0,
    });
  }

  return { tasks, sourceDates: tasks.length > 0 ? [sourcePlan.date] : [] };
}
