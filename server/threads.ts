import { z } from "zod";

export const THREAD_CATEGORIES = [
  "work",
  "home",
  "health",
  "money",
  "creative",
  "people",
  "other",
] as const;

export type ThreadCategory = (typeof THREAD_CATEGORIES)[number];

export const threadCategorySchema = z.enum(THREAD_CATEGORIES);
export const THREAD_SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;
export const THREAD_MAX_LENGTHS = {
  title: 80,
  state: 600,
  nextAction: 200,
  hardDateLabel: 80,
  source: 80,
} as const;

export type ThreadWrite = {
  title?: string;
  state?: string;
  nextAction?: string;
  hardDate?: string | null;
  hardDateLabel?: string | null;
  category?: ThreadCategory;
  parked?: boolean;
  order?: number;
};

export type ValidationFields = Record<string, string>;

export function validateOneNextAction(value: string): string | null {
  if (value.length > THREAD_MAX_LENGTHS.nextAction) {
    return `Keep this to ${THREAD_MAX_LENGTHS.nextAction} characters or fewer.`;
  }
  if (/\r|\n|[•◦▪‣]/.test(value) || /^\s*\d+[.)]\s/m.test(value) || /\.\s+(then|and then|after that)\b/i.test(value)) {
    return "One next action. No lists.";
  }
  return null;
}

export function validateThreadState(value: string): string | null {
  const sentenceCount = value.trim().split(/[.!?]+(?:\s|$)/).filter(Boolean).length;
  return sentenceCount > 2 ? "Keep the state to one or two sentences." : null;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month ?? 1) - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === (month ?? 1) - 1 && date.getUTCDate() === day;
}

/**
 * Validate a partial thread document for both the app router and public API.
 * The result deliberately names every invalid field so assistants can correct
 * their write without guessing at an opaque server error.
 */
export function validateThreadWrite(input: unknown, options: { creating?: boolean } = {}): {
  data: ThreadWrite;
  fields: ValidationFields;
} {
  const fields: ValidationFields = {};
  const raw = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;

  if (!raw) return { data: {}, fields: { body: "Expected a JSON object." } };

  const allowed = new Set(["title", "state", "nextAction", "hardDate", "hardDateLabel", "category", "parked", "order"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fields[key] = "This field is not accepted.";
  }

  const data: ThreadWrite = {};
  const textFields: Array<keyof Pick<ThreadWrite, "title" | "state" | "nextAction" | "hardDateLabel">> = [
    "title",
    "state",
    "nextAction",
    "hardDateLabel",
  ];

  for (const field of textFields) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      fields[field] = "Expected text.";
      continue;
    }
    const max = THREAD_MAX_LENGTHS[field];
    if (value.length > max) {
      fields[field] = `Keep this to ${max} characters or fewer.`;
      continue;
    }
    data[field] = value.trim();
  }

  if (options.creating && (!data.title || data.title.length === 0)) {
    fields.title = "A title is required when creating a Resume Point.";
  }

  if (data.nextAction !== undefined) {
    const nextActionError = validateOneNextAction(data.nextAction);
    if (nextActionError) fields.nextAction = nextActionError;
  }

  if (data.state !== undefined) {
    const stateError = validateThreadState(data.state);
    if (stateError) fields.state = stateError;
  }

  if (raw.hardDate !== undefined) {
    if (raw.hardDate === null || raw.hardDate === "") {
      data.hardDate = null;
    } else if (typeof raw.hardDate !== "string" || !isIsoDate(raw.hardDate)) {
      fields.hardDate = "Use a real date in YYYY-MM-DD format.";
    } else {
      data.hardDate = raw.hardDate;
    }
  }

  if (raw.hardDateLabel !== undefined && raw.hardDateLabel === null) {
    data.hardDateLabel = null;
  }

  if (raw.category !== undefined) {
    if (typeof raw.category !== "string" || !THREAD_CATEGORIES.includes(raw.category as ThreadCategory)) {
      fields.category = "Choose work, home, health, money, creative, people, or other.";
    } else {
      data.category = raw.category as ThreadCategory;
    }
  }

  if (raw.parked !== undefined) {
    if (typeof raw.parked !== "boolean") fields.parked = "Expected true or false.";
    else data.parked = raw.parked;
  }

  if (raw.order !== undefined) {
    if (!Number.isInteger(raw.order) || !Number.isFinite(raw.order) || Math.abs(raw.order as number) > 1_000_000) {
      fields.order = "Use a whole number between -1000000 and 1000000.";
    } else {
      data.order = raw.order as number;
    }
  }

  return { data, fields };
}

export function slugifyThreadTitle(title: string): string {
  const candidate = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return candidate || "resume-point";
}

export function threadDoneState(previousNextAction: string, previousState: string): string {
  const prefix = previousNextAction.trim() ? `Done: ${previousNextAction.trim()}` : "Done.";
  return [prefix, previousState.trim()].filter(Boolean).join("\n").slice(0, THREAD_MAX_LENGTHS.state);
}
