import { describe, expect, it } from "vitest";
import { slugifyThreadTitle, threadDoneState, validateOneNextAction, validateThreadState, validateThreadWrite } from "./threads";

describe("Resume Point validation", () => {
  it("enforces one next action without bullets, newlines, or numbered lists", () => {
    expect(validateOneNextAction("Call Linda.")).toBeNull();
    expect(validateOneNextAction("Call Linda. Then email the board.")).toBe("One next action. No lists.");
    expect(validateOneNextAction("Call Linda.\nThen email the board.")).toBe("One next action. No lists.");
    expect(validateOneNextAction("• Call Linda")).toBe("One next action. No lists.");
    expect(validateOneNextAction("1. Call Linda")).toBe("One next action. No lists.");
  });

  it("returns named fields for invalid API writes", () => {
    const result = validateThreadWrite({ title: "Housing", nextAction: "Call Linda. Then email the board.", surprise: true }, { creating: true });
    expect(result.fields).toEqual({ surprise: "This field is not accepted.", nextAction: "One next action. No lists." });
  });

  it("creates safe stable slugs", () => {
    expect(slugifyThreadTitle("Housing, leaving #429")).toBe("housing-leaving-429");
    expect(slugifyThreadTitle("!!!")).toBe("resume-point");
  });

  it("keeps a completed next action visible in thread state", () => {
    expect(threadDoneState("Call Linda", "Waiting on a callback.")).toBe("Done: Call Linda\nWaiting on a callback.");
  });

  it("keeps a Resume Point state to one or two sentences", () => {
    expect(validateThreadState("One. Two.")).toBeNull();
    expect(validateThreadState("One. Two. Three.")).toContain("one or two");
  });
});
