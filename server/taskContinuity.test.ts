import { describe, expect, it } from "vitest";
import { recoverUnfinishedTasks } from "./utils/taskContinuity";

describe("recoverUnfinishedTasks", () => {
  it("restores an unfinished task after multiple skipped local days", () => {
    const recovery = recoverUnfinishedTasks([
      {
        date: "2026-10-23",
        criticalTasks: JSON.stringify([
          { id: "task-video", title: "Turn the main page into a video presentation", done: false, isUserAdded: true },
        ]),
        tomorrowTasks: null,
      },
      {
        date: "2026-10-16",
        criticalTasks: JSON.stringify([{ id: "older", title: "Older task", done: false }]),
        tomorrowTasks: null,
      },
    ]);

    expect(recovery.sourceDates).toEqual(["2026-10-23"]);
    expect(recovery.tasks).toEqual([
      expect.objectContaining({
        id: "task-video",
        title: "Turn the main page into a video presentation",
        done: false,
        isUserAdded: true,
      }),
    ]);
  });

  it("does not revive an item completed in the newest task snapshot", () => {
    const recovery = recoverUnfinishedTasks([
      {
        date: "2026-10-23",
        criticalTasks: JSON.stringify([{ id: "task-a", title: "Send the note", done: true }]),
        tomorrowTasks: null,
      },
      {
        date: "2026-10-20",
        criticalTasks: JSON.stringify([{ id: "task-a", title: "Send the note", done: false }]),
        tomorrowTasks: null,
      },
    ]);

    expect(recovery.tasks).toEqual([]);
  });

  it("treats a newest explicit empty task array as an intentional clear", () => {
    const recovery = recoverUnfinishedTasks([
      { date: "2026-10-23", criticalTasks: "[]", tomorrowTasks: null },
      {
        date: "2026-10-20",
        criticalTasks: JSON.stringify([{ id: "task-a", title: "Do not restore", done: false }]),
        tomorrowTasks: null,
      },
    ]);

    expect(recovery.tasks).toEqual([]);
    expect(recovery.sourceDates).toEqual([]);
  });

  it("carries a member-authored tomorrow task from the last task snapshot", () => {
    const recovery = recoverUnfinishedTasks([
      {
        date: "2026-10-23",
        criticalTasks: null,
        tomorrowTasks: JSON.stringify([{ id: "tomorrow-a", title: "Call the contractor" }]),
      },
    ]);

    expect(recovery.tasks).toEqual([
      expect.objectContaining({ id: "tomorrow-a", title: "Call the contractor", done: false }),
    ]);
  });
});
