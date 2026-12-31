import { describe, expect, it } from "vitest";
import {
  TOUR_STEPS,
  TOUR_COPY,
  TOUR_PRACTICE_KEY,
  readTourPractice,
  saveTourPractice,
  clearTourPractice,
} from "../client/src/lib/tourModel";

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("six-card optional tour model", () => {
  it("puts the hands-on moment second and merges the signature ideas in the requested order", () => {
    expect(TOUR_STEPS).toEqual([
      "intro",
      "morning",
      "reentry",
      "evidence",
      "focus_sessions",
      "invite",
    ]);
    expect(TOUR_COPY.intro.body.join(" ")).toContain(
      "Continuity is returning."
    );
    expect(TOUR_COPY.reentry.lines).toHaveLength(3);
    expect(TOUR_COPY.evidence.lines).toHaveLength(3);
    expect(TOUR_COPY.focus_sessions.body.join(" ")).toContain(
      "Single Focus Mode"
    );
    expect(TOUR_COPY.invite.body.join(" ")).toContain(
      "First 100 members get 90 days of Pro, no card, and a locked founding rate."
    );
  });
  it("keeps the requested reentry lines, evidence title and tab-only practice caveat", () => {
    expect(TOUR_COPY.reentry.lines).toEqual([
      "Pick up the thread. Return to your last next step.",
      "Start fresh. The old work stays safely held.",
      "Just check in. Name what you need now.",
    ]);
    expect(TOUR_COPY.evidence.title).toBe(
      "She remembers. She does not measure."
    );
    expect(TOUR_COPY.evidence.body[0]).toMatch(
      /^Wren keeps your context and holds no verdict\./
    );
    const evidenceWords = [
      ...TOUR_COPY.evidence.body,
      ...TOUR_COPY.evidence.lines,
    ]
      .join(" ")
      .trim()
      .split(/\s+/);
    expect(evidenceWords.length).toBeLessThanOrEqual(60);
    expect(TOUR_COPY.morning.body).toContain(
      "This is a practice run. Your check-ins stay unchanged. It stays in this tab until you leave the tour."
    );
  });
  it("has no em dashes or the old practice and verdict contrast phrases in model copy", () => {
    const copy = JSON.stringify(TOUR_COPY);
    expect(copy).not.toContain("\u2014");
    expect(copy).not.toMatch(
      /practice,\s*not|context,\s*not|not a saved check-in/i
    );
  });
  it("keeps each card near the 40–60 word body cap and removes the feature catalog and sub-state lists", () => {
    for (const step of TOUR_STEPS) {
      const card = TOUR_COPY[step];
      const body = [...card.body, ...("lines" in card ? card.lines : [])].join(
        " "
      );
      const words = body.split(/\s+/).length;
      expect(words, step).toBeGreaterThanOrEqual(40);
      expect(words, step).toBeLessThanOrEqual(60);
      expect(body).not.toMatch(
        /Knowledge Vault|Knowledge Graph|Restart Tax|Burst Penalty|Open Tab Spiral|Lost Week|Gathering|Weaving|Holding|Overwhelmed/
      );
    }
  });
  it("stores, reads back, amends and clears a uniquely tagged practice without a member-data API", () => {
    const target = storage();
    const practice = {
      focus: "TOUR-ROUNDTRIP-unique focus",
      tasks: "TOUR-ROUNDTRIP-unique task",
      energy: "Low" as const,
    };
    expect(readTourPractice(target)).toBeNull();
    expect(saveTourPractice(practice, target)).toBe(true);
    expect(readTourPractice(target)).toEqual(practice);
    expect(
      saveTourPractice(
        { ...practice, focus: practice.focus + " amended" },
        target
      )
    ).toBe(true);
    expect(readTourPractice(target)?.focus).toBe(practice.focus + " amended");
    clearTourPractice(target);
    expect(readTourPractice(target)).toBeNull();
  });
  it("rejects malformed, stale-version, blank, oversized and unexpected-energy snapshots", () => {
    const target = storage();
    for (const raw of [
      "broken",
      "null",
      JSON.stringify({
        version: 0,
        submitted: true,
        practice: { focus: "old", tasks: "", energy: "" },
      }),
      JSON.stringify({ version: 1, submitted: false }),
      JSON.stringify({
        version: 1,
        submitted: true,
        practice: { focus: " ", tasks: "", energy: "" },
      }),
      JSON.stringify({
        version: 1,
        submitted: true,
        practice: { focus: "x".repeat(501), tasks: "", energy: "Low" },
      }),
      JSON.stringify({
        version: 1,
        submitted: true,
        practice: { focus: "valid", tasks: "", energy: "Judged" },
      }),
    ]) {
      target.setItem(TOUR_PRACTICE_KEY, raw);
      expect(readTourPractice(target)).toBeNull();
    }
  });
  it("does not confirm a practice when storage throws or returns a different value; leaving still works", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const ignored = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    const practice = {
      focus: "TOUR-ROUNDTRIP",
      tasks: "",
      energy: "" as const,
    };
    expect(saveTourPractice(practice, blocked)).toBe(false);
    expect(saveTourPractice(practice, ignored)).toBe(false);
    expect(readTourPractice(blocked)).toBeNull();
    expect(() => clearTourPractice(blocked)).not.toThrow();
  });
});
