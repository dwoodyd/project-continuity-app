export const TOUR_STEPS = [
  "intro",
  "morning",
  "reentry",
  "evidence",
  "focus_sessions",
  "invite",
] as const;
export type TourStep = (typeof TOUR_STEPS)[number];

export const TOUR_COPY = {
  intro: {
    label: "Welcome",
    title: "Your thread continues here.",
    body: [
      "Continuary holds the thread of your work when life interrupts. Wren remembers where you left off, so you can return without rebuilding the whole picture.",
      "Continuity is returning. You do not have to keep a perfect rhythm. Start with one thing; the rest can wait.",
    ],
  },
  morning: {
    label: "Do one thing",
    title: "What does today need to protect?",
    body: [
      "Name one focus, add the tasks on your mind, and choose your energy. Try a morning check-in below. Wren reflects your next step back to you.",
      "This is a practice run. Your check-ins stay unchanged. It stays in this tab until you leave the tour.",
    ],
  },
  reentry: {
    label: "Coming back is allowed",
    title: "You’re allowed to come back.",
    body: [
      "After a gap, Wren brings back the thread you left. There is no catching-up requirement and no explanation to give. Choose the way in that fits today.",
    ],
    lines: [
      "Pick up the thread. Return to your last next step.",
      "Start fresh. The old work stays safely held.",
      "Just check in. Name what you need now.",
    ],
  },
  evidence: {
    label: "Wren remembers",
    title: "She remembers. She does not measure.",
    body: [
      "Wren keeps your context and holds no verdict. These are ways to find your footing when work feels distant. You choose what happens next; nothing asks you to earn your way back.",
    ],
    lines: [
      "Thread Strength is a read on your connection to the work.",
      "The Evidence Log is proof you showed up.",
      "A Threshold check helps you find a way in.",
    ],
  },
  focus_sessions: {
    label: "Work with Wren",
    title: "One intention. Quiet company.",
    body: [
      "Name an intention and choose 25, 50, or 90 minutes. Wren works alongside you, checks in, and helps you close with what moved and a next step.",
      "Single Focus Mode holds one topic across days. Return to that topic without reopening everything else. You choose the work; Wren keeps the context close.",
    ],
  },
  invite: {
    label: "Start",
    title: "Start with what is here.",
    body: [
      "Your space is ready. Open Today, name one thing, and let the thread begin. You can return to this tour whenever you want.",
      "Founding monthly rates are Pro $4.99 and Keeper $9.99. Pricing and the app guide are here when you need them; neither is a step you must take now.",
    ],
  },
} as const;

export interface TourPractice {
  focus: string;
  tasks: string;
  energy: "" | "Low" | "Moderate" | "High";
}
export const EMPTY_TOUR_PRACTICE: TourPractice = {
  focus: "",
  tasks: "",
  energy: "",
};
export const TOUR_PRACTICE_KEY = "continuary_tour_practice_v1";

type PracticeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function parsePractice(raw: string | null): TourPractice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || value?.submitted !== true) return null;
    const practice = value.practice;
    if (
      !practice ||
      typeof practice.focus !== "string" ||
      !practice.focus.trim() ||
      practice.focus.length > 500 ||
      typeof practice.tasks !== "string" ||
      practice.tasks.length > 2000 ||
      !["", "Low", "Moderate", "High"].includes(practice.energy)
    )
      return null;
    return {
      focus: practice.focus,
      tasks: practice.tasks,
      energy: practice.energy,
    };
  } catch {
    return null;
  }
}

/** Practice is never a member check-in; keep it in this tab only. */
export function readTourPractice(
  storage?: PracticeStorage
): TourPractice | null {
  try {
    return parsePractice(
      (storage ?? window.sessionStorage).getItem(TOUR_PRACTICE_KEY)
    );
  } catch {
    return null;
  }
}
export function saveTourPractice(
  practice: TourPractice,
  storage?: PracticeStorage
): boolean {
  try {
    const target = storage ?? window.sessionStorage;
    const raw = JSON.stringify({ version: 1, submitted: true, practice });
    if (!parsePractice(raw)) return false;
    target.setItem(TOUR_PRACTICE_KEY, raw);
    // Do not show a retained practice until the exact submitted snapshot reads back.
    return target.getItem(TOUR_PRACTICE_KEY) === raw;
  } catch {
    return false;
  }
}
export function clearTourPractice(storage?: PracticeStorage): void {
  try {
    (storage ?? window.sessionStorage).removeItem(TOUR_PRACTICE_KEY);
  } catch {
    /* Leaving the optional tour must never be blocked by storage. */
  }
}
