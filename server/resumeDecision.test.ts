import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContinuityEvent, Thread } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

vi.mock("./db", () => ({
  getDb: vi.fn(),
  getFocusResumePointContext: vi.fn(),
  getThreadBySlug: vi.fn(),
  listThreads: vi.fn(),
  createThread: vi.fn(),
  updateThreadBySlug: vi.fn(),
  completeThread: vi.fn(),
  countActiveAssistantTokens: vi.fn(),
  createAssistantToken: vi.fn(),
  listAssistantTokens: vi.fn(),
  revokeAssistantToken: vi.fn(),
}));
vi.mock("./mcpServer", () => ({
  listMcpConnectionsForUser: vi.fn(),
  revokeMcpConnectionForUser: vi.fn(),
}));

import { getDb, getFocusResumePointContext } from "./db";
import { threadsRouter } from "./routers/threads";
import {
  createResumeDecisionService,
  decisionDatabaseStore,
  DECISION_EVENT_LABEL,
  DECISION_EVENT_TYPE,
  startFromDecisionSchema,
  validateDecisionSnapshot,
  type DecisionCardChoice,
  type DecisionMetadata,
  type DecisionStore,
  type DecisionWriter,
  type StartFromDecisionInput,
} from "./resumeDecision";

const now = 1_796_640_123_456;
const decisionId = "00000000-0000-4000-8000-000000000001";
const otherDecisionId = "00000000-0000-4000-8000-000000000002";
function thread(
  index: number,
  slug: string,
  category: Thread["category"],
  changes: Partial<Thread> = {}
): Thread {
  return {
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    userId: 1,
    slug,
    title: `Thread ${index}`,
    category,
    nextAction: `Open document ${index}`,
    parked: false,
    state: "",
    hardDate: null,
    hardDateLabel: null,
    order: index,
    source: "app",
    touchedAt: new Date(now),
    version: 1,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    ...changes,
  };
}
const originalThreads = [
  thread(1, "proposal", "work"),
  thread(2, "laundry", "home"),
  thread(3, "sketch", "creative"),
  thread(4, "appointment", "health"),
  thread(5, "invoices", "money"),
  thread(6, "second-work", "work"),
];
function project(rows: Thread[]): DecisionCardChoice[] {
  return rows
    .filter(row => !row.parked)
    .map(({ id, slug, title, category, nextAction }) => ({
      id,
      slug,
      title,
      category,
      nextAction,
    }));
}
const input: StartFromDecisionInput = {
  decisionId,
  offeredSlugs: ["proposal", "laundry", "sketch", "appointment", "invoices", "second-work"],
  randomSlug: "proposal",
  startedSlug: "proposal",
  path: "random_pick",
};
const reachedInput: StartFromDecisionInput = {
  ...input,
  startedSlug: "sketch",
  path: "reached_for",
};
function event(
  metadata: DecisionMetadata,
  userId = 1,
  id = 17
): ContinuityEvent {
  return {
    id,
    userId,
    eventType: DECISION_EVENT_TYPE,
    label: DECISION_EVENT_LABEL,
    metadata: JSON.stringify(metadata),
    createdAt: new Date(metadata.startedAt),
  };
}
function metadataFor(value: StartFromDecisionInput = input, timestamp = now) {
  return validateDecisionSnapshot(
    1,
    value,
    project(originalThreads),
    originalThreads,
    timestamp
  );
}
function context(userId: number | null = 1): TrpcContext {
  return {
    user:
      userId === null
        ? null
        : ({
            id: userId,
            openId: `member-${userId}`,
            email: null,
            name: null,
            loginMethod: "manus",
            role: "user",
            createdAt: new Date(now),
            updatedAt: new Date(now),
            lastSignedIn: new Date(now),
          } as NonNullable<TrpcContext["user"]>),
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

function memoryStore() {
  let events: ContinuityEvent[] = [];
  let rows = originalThreads.map(row => ({ ...row }));
  let nextId = 17;
  let commitFailure = false;
  let lockTail = Promise.resolve();
  const getContext = vi.fn(async (userId: number) => ({
    choices: project(rows.filter(row => row.userId === userId)),
  }));
  const writer: DecisionWriter = {
    findDecision: vi.fn(
      async (userId, id) =>
        events.find(
          row =>
            row.userId === userId && JSON.parse(row.metadata!).decisionId === id
        ) ?? null
    ),
    getOfferedThreads: vi.fn(async (userId, slugs) =>
      rows.filter(row => row.userId === userId && slugs.includes(row.slug))
    ),
    getFocusContext: getContext,
    insertEvent: vi.fn(async (userId, data) => {
      const id = nextId++;
      events.push(event(data, userId, id));
      return id;
    }),
    readEvent: vi.fn(
      async (userId, id) =>
        events.find(row => row.userId === userId && row.id === id) ?? null
    ),
  };
  const store: DecisionStore = {
    withMemberLock: vi.fn(async (userId, work) => {
      const previous = lockTail;
      let release!: () => void;
      lockTail = new Promise<void>(resolve => {
        release = resolve;
      });
      await previous;
      const before = [...events];
      try {
        const result = await work(writer);
        if (commitFailure) throw new Error("Commit failed");
        return result;
      } catch (error) {
        events = before;
        throw error;
      } finally {
        release();
      }
    }),
    readEvent: vi.fn(
      async (userId, id) =>
        events.find(row => row.userId === userId && row.id === id) ?? null
    ),
    listHistory: vi.fn(async (userId, limit) =>
      events
        .filter(row => row.userId === userId)
        .sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id
        )
        .slice(0, limit)
    ),
  };
  return {
    store,
    writer,
    service: createResumeDecisionService(store, () => now),
    events: () => events,
    setThreads: (value: Thread[]) => {
      rows = value;
    },
    seed: (value: ContinuityEvent) => {
      events.push(value);
    },
    failCommit: () => {
      commitFailure = true;
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(getDb).mockReset();
  vi.mocked(getFocusResumePointContext).mockReset();
});

describe("Decide for me input and exact card snapshot", () => {
  it.each([input, reachedInput])(
    "accepts the two matching start paths ($path)",
    value => {
      expect(startFromDecisionSchema.parse(value)).toEqual(value);
      const data = metadataFor(value);
      expect(data.selectedThread.slug).toBe(value.startedSlug);
      expect(data.path).toBe(value.path);
      expect(data.offeredThreads).toHaveLength(6);
    }
  );

  it.each([
    ["non-UUID", { decisionId: "made-up" }],
    ["unknown field", { score: 100 }],
    ["title lookup", { startedSlug: "Thread 1" }],
    ["uppercase slug", { randomSlug: "Proposal" }],
    ["empty slug", { startedSlug: "" }],
    ["too long slug", { startedSlug: "a".repeat(65) }],
    ["too few choices", { offeredSlugs: ["proposal"] }],
    ["too many choices", { offeredSlugs: Array.from({ length: 1001 }, (_, index) => `thread-${index}`) }],
    ["duplicates", { offeredSlugs: ["proposal", "laundry", "proposal"] }],
    ["random outside offer", { randomSlug: "unknown-thread", startedSlug: "unknown-thread" }],
    ["started outside offer", { startedSlug: "unknown-thread", path: "reached_for" }],
    ["random path mismatch", { startedSlug: "sketch" }],
    ["reached-for mismatch", { path: "reached_for" }],
    ["unsupported path", { path: "random_reveal" }],
    ["random-only reveal", { startedSlug: undefined }],
  ])("rejects %s", (_, changes) => {
    expect(
      startFromDecisionSchema.safeParse({ ...input, ...changes }).success
    ).toBe(false);
  });

  it.each([
    [
      "same-category thread outside card",
      ["second-work", "laundry", "sketch", "appointment"],
      "second-work",
    ],
    [
      "fifth projected category outside displayed slice",
      ["proposal", "laundry", "sketch", "invoices"],
      "proposal",
    ],
    ["stale subset", ["proposal", "laundry", "sketch"], "proposal"],
    [
      "oversized full task list",
      ["proposal", "laundry", "sketch", "appointment", "invoices"],
      "proposal",
    ],
  ])(
    "rejects %s even for owned active threads",
    (_, offeredSlugs, randomSlug) => {
      const value: StartFromDecisionInput = {
        ...input,
        offeredSlugs,
        randomSlug,
        startedSlug: randomSlug,
      };
      expect(() => metadataFor(value)).toThrow(/choices changed/);
    }
  );

  it.each([
    ["foreign", { userId: 2 }],
    ["parked", { parked: true }],
    ["stale action changed to blank", { nextAction: "  " }],
    ["changed ID", { id: "20000000-0000-4000-8000-000000000001" }],
    ["changed title", { title: "Renamed" }],
    ["changed category", { category: "people" }],
    ["changed action", { nextAction: "A new next action" }],
  ])(
    "rejects an offered %s thread, including one not selected",
    (_, changes) => {
      const rows = originalThreads.map(row =>
        row.slug === "laundry" ? ({ ...row, ...changes } as Thread) : row
      );
      expect(() =>
        validateDecisionSnapshot(1, input, project(originalThreads), rows, now)
      ).toThrow(/choices changed/);
    }
  );

  it("rejects a missing/deleted offered thread and an unavailable choice card", () => {
    expect(() =>
      validateDecisionSnapshot(
        1,
        input,
        project(originalThreads),
        originalThreads.slice(1),
        now
      )
    ).toThrow(/choices changed/);
    expect(() =>
      validateDecisionSnapshot(1, input, [], originalThreads, now)
    ).toThrow(/choices changed/);
  });

  it("accepts every open thread, including same-category and beyond-four choices", () => {
    const data = metadataFor();
    expect(data.offeredThreads.map(thread => thread.slug)).toEqual(input.offeredSlugs);
    const dbSource = readFileSync(
      resolve(process.cwd(), "server/db.ts"),
      "utf8"
    );
    const selection = dbSource.slice(
      dbSource.indexOf("export async function getFocusResumePointContext"),
      dbSource.indexOf("// ─── Connected assistant tokens")
    );
    expect(selection).toContain("selectedByCategory.has(thread.category)");
    expect(selection).toContain("id: thread.id");
    expect(selection).toContain("slug: thread.slug");
    expect(selection).toContain(
      "resumeThreads: open.slice(0, 5).map((thread) => ({ title: thread.title, nextAction: thread.nextAction }))"
    );
    expect(selection).toContain("decisionChoices: open.map((thread) => ({");
  });
});

describe("Decide for me thread-combination service coverage", () => {
  const pools: Array<{ name: string; rows: Thread[] }> = [
    {
      name: "same-category pair",
      rows: [thread(21, "work-one", "work"), thread(22, "work-two", "work")],
    },
    {
      name: "mixed pair",
      rows: [thread(23, "mixed-work", "work"), thread(24, "mixed-home", "home")],
    },
    {
      name: "skewed-category triple",
      rows: [
        thread(25, "skew-work-one", "work"),
        thread(26, "skew-work-two", "work"),
        thread(27, "skew-health", "health"),
      ],
    },
    {
      name: "seven categories",
      rows: (["work", "home", "health", "money", "creative", "people", "other"] as const)
        .map((category, index) => thread(30 + index, `category-${category}`, category)),
    },
    {
      name: "larger same-category pool",
      rows: Array.from({ length: 12 }, (_, index) =>
        thread(40 + index, `large-work-${index + 1}`, "work")
      ),
    },
    {
      name: "all-empty next actions",
      rows: [
        thread(90, "empty-work", "work", { nextAction: "" }),
        thread(91, "empty-home", "home", { nextAction: "" }),
      ],
    },
    {
      name: "mixed named, empty and whitespace next actions",
      rows: [
        thread(92, "mixed-named", "work"),
        thread(93, "mixed-empty", "work", { nextAction: "" }),
        thread(94, "mixed-whitespace", "home", { nextAction: " \t " }),
      ],
    },
    {
      name: "all-whitespace next actions",
      rows: [
        thread(95, "spaces-work", "work", { nextAction: "  " }),
        thread(96, "whitespace-home", "home", { nextAction: "\t\n" }),
      ],
    },
    {
      name: "duplicate titles with distinct identities and actions",
      rows: [
        thread(60, "review-budget", "work", { title: "Review", nextAction: "Open the budget draft" }),
        thread(61, "review-notes", "work", { title: "Review", nextAction: "Read the meeting notes" }),
        thread(62, "review-repairs", "home", { title: "Review", nextAction: "Check the repair estimate" }),
      ],
    },
  ];
  const paths = ["random_pick", "reached_for"] as const;
  const cases = pools.flatMap(({ name, rows }) =>
    rows.flatMap((selected, index) =>
      paths.map(path => ({
        name,
        rows,
        selected,
        random: path === "random_pick" ? selected : rows[(index + 1) % rows.length],
        path,
      }))
    )
  );

  it.each(cases)(
    "$name: saves $selected.slug via $path without conflating records",
    async ({ rows, selected, random, path }) => {
      const fixture = memoryStore();
      fixture.setThreads(rows);
      const { id, title, category, nextAction } = selected;
      const value: StartFromDecisionInput = {
        decisionId,
        offeredSlugs: rows.map(row => row.slug),
        randomSlug: random.slug,
        startedSlug: selected.slug,
        path,
        startedSnapshot: { id, title, category, nextAction },
      };

      expect(await fixture.service.start(1, value)).toEqual({
        eventId: 17,
        startedSlug: selected.slug,
      });
      expect(fixture.events()).toHaveLength(1);
      expect(JSON.parse(fixture.events()[0].metadata!)).toEqual({
        schemaVersion: 1,
        decisionId,
        selectedThread: { id, slug: selected.slug, title, category, nextAction },
        randomThread: { id: random.id, slug: random.slug },
        offeredThreads: rows.map(({ id, slug }) => ({ id, slug })),
        path,
        startedAt: now,
      });
      expect(fixture.writer.getOfferedThreads).toHaveBeenCalledWith(1, value.offeredSlugs);
      expect(fixture.writer.insertEvent).toHaveBeenCalledTimes(1);
      fixture.setThreads([]);
      expect(await fixture.service.history(1)).toEqual([
        {
          eventId: 17,
          decisionId,
          threadId: id,
          slug: selected.slug,
          title,
          category,
          nextAction,
          path,
          startedAt: now,
        },
      ]);
      expect(getDb).not.toHaveBeenCalled();
    }
  );

  it("keeps all duplicate-title starts separate in one saved history", async () => {
    const fixture = memoryStore();
    const rows = pools[pools.length - 1].rows;
    fixture.setThreads(rows);
    const starts = cases.filter(value => value.rows === rows);
    const expected = [];
    for (const [index, { selected, random, path }] of starts.entries()) {
      const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      const { title, category, nextAction } = selected;
      const result = await fixture.service.start(1, {
        decisionId: id,
        offeredSlugs: rows.map(row => row.slug),
        randomSlug: random.slug,
        startedSlug: selected.slug,
        startedSnapshot: { id: selected.id, title, category, nextAction },
        path,
      });
      expect(result).toEqual({ eventId: 17 + index, startedSlug: selected.slug });
      expect(JSON.parse(fixture.events()[index].metadata!)).toMatchObject({
        decisionId: id,
        selectedThread: project([selected])[0],
        randomThread: { id: random.id, slug: random.slug },
        offeredThreads: rows.map(({ id, slug }) => ({ id, slug })),
        path,
      });
      expected.push({
        eventId: result.eventId,
        decisionId: id,
        threadId: selected.id,
        slug: selected.slug,
        title,
        category,
        nextAction,
        path,
        startedAt: now,
      });
    }
    expect(fixture.events()).toHaveLength(starts.length);
    fixture.setThreads([]);
    expect(await fixture.service.history(1)).toEqual(expected.reverse());
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(paths)(
    "uses explicit full decisionChoices rather than compact choices for %s",
    async path => {
      const fixture = memoryStore();
      const rows = originalThreads;
      const full = project(rows);
      const compact = full.slice(0, 4);
      vi.mocked(fixture.writer.getFocusContext).mockResolvedValue({
        choices: compact,
        decisionChoices: full,
      });
      const selected = full[full.length - 1];
      const random = path === "random_pick" ? selected : full[0];
      const { id, title, category, nextAction } = selected;
      const value: StartFromDecisionInput = {
        ...input,
        startedSlug: selected.slug,
        randomSlug: random.slug,
        startedSnapshot: { id, title, category, nextAction },
        path,
      };
      expect(await fixture.service.start(1, value)).toEqual({ eventId: 17, startedSlug: selected.slug });
      expect(JSON.parse(fixture.events()[0].metadata!)).toEqual({
        schemaVersion: 1,
        decisionId,
        selectedThread: selected,
        randomThread: { id: random.id, slug: random.slug },
        offeredThreads: full.map(({ id, slug }) => ({ id, slug })),
        path,
        startedAt: now,
      });
      expect(await fixture.service.history(1)).toEqual([
        { eventId: 17, decisionId, threadId: id, slug: selected.slug, title, category, nextAction, path, startedAt: now },
      ]);
      expect(getDb).not.toHaveBeenCalled();
    }
  );

  it.each(paths)("rejects a compact-only offer when full decisionChoices exist for %s", async path => {
    const fixture = memoryStore();
    const full = project(originalThreads);
    const compact = full.slice(0, 4);
    vi.mocked(fixture.writer.getFocusContext).mockResolvedValue({ choices: compact, decisionChoices: full });
    await expect(fixture.service.start(1, {
      ...input,
      offeredSlugs: compact.map(row => row.slug),
      startedSlug: path === "random_pick" ? compact[0].slug : compact[1].slug,
      path,
    })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("choices changed") });
    expect(fixture.events()).toEqual([]);
    expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
    expect(await fixture.service.history(1)).toEqual([]);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("does not fall back to compact choices when explicit decisionChoices are empty", async () => {
    const fixture = memoryStore();
    vi.mocked(fixture.writer.getFocusContext).mockResolvedValue({
      choices: project(originalThreads),
      decisionChoices: [],
    });
    await expect(fixture.service.start(1, input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.events()).toEqual([]);
    expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  const changes: Array<{ name: string; change: (rows: Thread[], selectedSlug: string) => Thread[] }> = [
    { name: "an unselected record is deleted", change: rows => rows.filter(row => row.slug !== "laundry") },
    { name: "an unselected record is parked", change: rows => rows.map(row => row.slug === "laundry" ? { ...row, parked: true } : row) },
    { name: "a same-category replacement preserves the pool size", change: rows => rows.map(row => row.slug === "laundry" ? thread(80, "replacement-home", "home") : row) },
    { name: "a new same-category record joins the pool", change: rows => [...rows, thread(81, "new-work", "work")] },
    { name: "only the selected record remains", change: (rows, selectedSlug) => rows.filter(row => row.slug === selectedSlug) },
  ];
  it.each(changes.flatMap(change => paths.map(path => ({ ...change, path }))))(
    "rejects stale $path offers when $name without saving history",
    async ({ change, path }) => {
      const fixture = memoryStore();
      const value = path === "random_pick" ? input : reachedInput;
      fixture.setThreads(change(originalThreads, value.startedSlug));
      await expect(fixture.service.start(1, value)).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("choices changed"),
      });
      expect(fixture.events()).toEqual([]);
      expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
      expect(await fixture.service.history(1)).toEqual([]);
      expect(getDb).not.toHaveBeenCalled();
    }
  );

  it.each(paths)("keeps an unselected thread eligible after its action becomes blank for %s", async path => {
    const fixture = memoryStore();
    const value = path === "random_pick" ? input : reachedInput;
    fixture.setThreads(originalThreads.map(row => row.slug === "laundry" ? { ...row, nextAction: "  " } : row));
    expect(await fixture.service.start(1, value)).toEqual({ eventId: 17, startedSlug: value.startedSlug });
    expect(JSON.parse(fixture.events()[0].metadata!).offeredThreads.map((row: { slug: string }) => row.slug)).toEqual(input.offeredSlugs);
    expect(fixture.writer.insertEvent).toHaveBeenCalledTimes(1);
    expect(await fixture.service.history(1)).toMatchObject([{ slug: value.startedSlug, path }]);
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("action-less starts preserve raw facts and protected boundaries", () => {
  const paths = ["random_pick", "reached_for"] as const;
  const blanks = ["", "  ", "\t\n"];
  const cases = blanks.flatMap(nextAction => paths.map(path => ({ nextAction, path })));

  function blankStart(nextAction: string, path: StartFromDecisionInput["path"]) {
    const rows = originalThreads.slice(0, 2).map(row => ({ ...row, nextAction }));
    const selected = rows[path === "random_pick" ? 0 : 1];
    const { id, title, category } = selected;
    const value: StartFromDecisionInput = {
      ...input,
      offeredSlugs: rows.map(row => row.slug),
      startedSlug: selected.slug,
      path,
      startedSnapshot: { id, title, category, nextAction },
    };
    return { rows, selected, value };
  }

  it.each(cases)("accepts an exact raw '$nextAction' snapshot through $path", ({ nextAction, path }) => {
    const { rows, selected, value } = blankStart(nextAction, path);
    expect(startFromDecisionSchema.parse(value)).toEqual(value);
    const data = validateDecisionSnapshot(1, value, project(rows), rows, now);
    expect(data.selectedThread).toEqual(project([selected])[0]);
    expect(data.selectedThread.nextAction).toBe(nextAction);
    expect(data.offeredThreads).toEqual(rows.map(({ id, slug }) => ({ id, slug })));
  });

  it.each([undefined, null, 0, "a".repeat(201)])("still rejects missing, non-string and oversized snapshot actions (%s)", nextAction => {
    const { value } = blankStart("", "random_pick");
    expect(startFromDecisionSchema.safeParse({
      ...value,
      startedSnapshot: { ...value.startedSnapshot, nextAction },
    }).success).toBe(false);
  });

  const invalidRows: Array<{ name: string; changes: Partial<Thread> }> = [
    { name: "foreign ownership", changes: { userId: 2 } },
    { name: "parked status", changes: { parked: true } },
    { name: "changed stable ID", changes: { id: "20000000-0000-4000-8000-000000000001" } },
    { name: "changed title", changes: { title: "Edited title" } },
    { name: "changed category", changes: { category: "people" } },
    { name: "a different raw blank action", changes: { nextAction: "  " } },
  ];
  it.each(invalidRows.flatMap(change => paths.map(path => ({ ...change, path }))))(
    "rejects $name even for an unselected action-less $path choice",
    ({ changes, path }) => {
      const { rows, selected, value } = blankStart("", path);
      const owned = rows.map(row => row.slug !== selected.slug ? { ...row, ...changes } : row);
      expect(() => validateDecisionSnapshot(1, value, project(rows), owned, now)).toThrow(/choices changed/);
    }
  );

  it.each(cases)("durably reads and retries exact '$nextAction' evidence for $path without mutating threads", async ({ nextAction, path }) => {
    const fixture = memoryStore();
    const { rows, selected, value } = blankStart(nextAction, path);
    const before = structuredClone(rows);
    fixture.setThreads(rows);
    const result = await fixture.service.start(1, value);
    const data = validateDecisionSnapshot(1, value, project(rows), rows, now);
    expect(result).toEqual({ eventId: 17, startedSlug: selected.slug });
    expect(fixture.events()[0].metadata).toBe(JSON.stringify(data));
    expect(fixture.writer.readEvent).toHaveBeenCalledWith(1, 17);
    expect(fixture.store.readEvent).toHaveBeenCalledWith(1, 17);
    expect(rows).toEqual(before);

    // Naming an action later cannot rewrite the original factual start.
    fixture.setThreads(rows.map(row => ({ ...row, nextAction: "Named after starting", title: "Edited later" })));
    expect(await fixture.service.start(1, value)).toEqual(result);
    for (const changedAction of ["", " ", "\t\n", "Named after starting"].filter(action => action !== nextAction)) {
      await expect(fixture.service.start(1, {
        ...value,
        startedSnapshot: { ...value.startedSnapshot!, nextAction: changedAction },
      })).rejects.toMatchObject({ code: "CONFLICT" });
    }
    // The earlier-client optional snapshot remains compatible on a retry.
    const { startedSnapshot: _snapshot, ...earlierClient } = value;
    fixture.setThreads([]);
    expect(await fixture.service.start(1, earlierClient)).toEqual(result);
    expect(fixture.writer.getFocusContext).toHaveBeenCalledTimes(1);
    expect(fixture.writer.insertEvent).toHaveBeenCalledTimes(1);
    expect(fixture.events()).toHaveLength(1);
    expect(fixture.events()[0].metadata).toBe(JSON.stringify(data));
    expect(await fixture.service.history(1)).toEqual([{
      eventId: 17,
      decisionId,
      threadId: selected.id,
      slug: selected.slug,
      title: selected.title,
      category: selected.category,
      nextAction,
      path,
      startedAt: now,
    }]);
    expect(await fixture.service.history(2)).toEqual([]);
    expect(getDb).not.toHaveBeenCalled();
  });

  const edits = [
    { name: "named to empty", displayed: "Originally named", current: "" },
    { name: "empty to named", displayed: "", current: "Name the first action" },
    { name: "empty to whitespace", displayed: "", current: "  " },
    { name: "whitespace to empty", displayed: "\t\n", current: "" },
  ];
  it.each(edits.flatMap(edit => paths.flatMap(path => [true, false].map(withSnapshot => ({ ...edit, path, withSnapshot }))))) (
    "$name via $path checks current edits with optional snapshot=$withSnapshot",
    async ({ displayed, current, path, withSnapshot }) => {
      const fixture = memoryStore();
      const { rows, selected, value } = blankStart(displayed, path);
      const edited = rows.map(row => row.slug === selected.slug ? { ...row, nextAction: current } : row);
      fixture.setThreads(edited);
      const { startedSnapshot: _snapshot, ...earlierClient } = value;
      if (withSnapshot) {
        await expect(fixture.service.start(1, value)).rejects.toMatchObject({ code: "CONFLICT" });
        expect(fixture.events()).toEqual([]);
        expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
      } else {
        expect(await fixture.service.start(1, earlierClient)).toEqual({ eventId: 17, startedSlug: selected.slug });
        expect(JSON.parse(fixture.events()[0].metadata!).selectedThread.nextAction).toBe(current);
        expect(await fixture.service.history(1)).toMatchObject([{ nextAction: current, path }]);
      }
      expect(getDb).not.toHaveBeenCalled();
    }
  );

  it.each(cases.flatMap(value => ["transaction", "post-commit"].map(boundary => ({ ...value, boundary }))))(
    "rejects altered raw '$nextAction' $path evidence at $boundary readback",
    async ({ nextAction, path, boundary }) => {
      const fixture = memoryStore();
      const { rows, selected, value } = blankStart(nextAction, path);
      fixture.setThreads(rows);
      const metadata = validateDecisionSnapshot(1, value, project(rows), rows, now);
      const changedAction = nextAction === "" ? " " : "";
      const altered = event({
        ...metadata,
        selectedThread: { ...metadata.selectedThread, nextAction: changedAction },
      });
      const read = boundary === "transaction" ? fixture.writer.readEvent : fixture.store.readEvent;
      vi.mocked(read).mockResolvedValueOnce(altered);
      await expect(fixture.service.start(1, value)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      if (boundary === "transaction") {
        expect(fixture.events()).toEqual([]);
        expect(fixture.store.readEvent).not.toHaveBeenCalled();
      } else {
        expect(fixture.events()).toHaveLength(1);
        fixture.setThreads([]);
        expect(await fixture.service.start(1, value)).toEqual({ eventId: 17, startedSlug: selected.slug });
        expect(fixture.writer.insertEvent).toHaveBeenCalledTimes(1);
        expect(await fixture.service.history(1)).toMatchObject([{ nextAction, path }]);
      }
      expect(getDb).not.toHaveBeenCalled();
    }
  );
});

describe("confirmed decision persistence, retries and factual history", () => {
  it("rejects an edited displayed start through the real service, without writing evidence", async () => {
    const fixture = memoryStore();
    const { id, title, category, nextAction } = originalThreads[0];
    const value = { ...input, startedSnapshot: { id, title, category, nextAction } };
    fixture.setThreads(originalThreads.map(row => row.slug === "proposal" ? { ...row, nextAction: "Changed on another device" } : row));
    await expect(fixture.service.start(1, value)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.events()).toEqual([]);
    expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
  });

  it("retries a displayed snapshot idempotently and rejects a different retry snapshot", async () => {
    const fixture = memoryStore();
    const { id, title, category, nextAction } = originalThreads[0];
    const value = { ...input, startedSnapshot: { id, title, category, nextAction } };
    const first = await fixture.service.start(1, value);
    fixture.setThreads([]);
    expect(await fixture.service.start(1, value)).toEqual(first);
    await expect(fixture.service.start(1, { ...value, startedSnapshot: { ...value.startedSnapshot, nextAction: "A different accepted action" } })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.events()).toHaveLength(1);
  });

  it.each(["random_pick", "reached_for"] as const)(
    "saves a two-thread %s start and returns it through history",
    async path => {
      const fixture = memoryStore();
      const two = originalThreads.slice(0, 2);
      fixture.setThreads(two);
      const value: StartFromDecisionInput = {
        ...input,
        offeredSlugs: two.map(row => row.slug),
        startedSlug: path === "random_pick" ? two[0].slug : two[1].slug,
        path,
      };
      expect(await fixture.service.start(1, value)).toEqual({
        eventId: 17,
        startedSlug: value.startedSlug,
      });
      expect(await fixture.service.history(1)).toMatchObject([
        { decisionId, slug: value.startedSlug, path },
      ]);
      expect(JSON.parse(fixture.events()[0].metadata!).offeredThreads).toHaveLength(2);
    }
  );

  it("keeps earlier three/four-thread evidence readable after widening the pool", async () => {
    const fixture = memoryStore();
    for (const count of [3, 4]) {
      const rows = originalThreads.slice(0, count);
      const value = {
        ...input,
        decisionId: count === 3 ? decisionId : otherDecisionId,
        offeredSlugs: rows.map(row => row.slug),
      };
      fixture.seed(event(validateDecisionSnapshot(1, value, project(rows), rows, now), 1, count));
    }
    expect(await fixture.service.history(1)).toHaveLength(2);
  });

  it("records separate actual starts for fresh repeat-pick identities, never conflating outcomes", async () => {
    const fixture = memoryStore();
    await fixture.service.start(1, input);
    await fixture.service.start(1, { ...reachedInput, decisionId: otherDecisionId });
    expect(fixture.events()).toHaveLength(2);
    expect((await fixture.service.history(1)).map(row => row.path)).toEqual(["reached_for", "random_pick"]);
  });

  it.each([input, reachedInput])(
    "durably snapshots the actually started thread for $path without side effects",
    async value => {
      const fixture = memoryStore();
      const result = await fixture.service.start(1, value);
      expect(result).toEqual({ eventId: 17, startedSlug: value.startedSlug });
      expect(Object.keys(result)).toEqual(["eventId", "startedSlug"]);
      const rows = fixture.events();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: 1,
        eventType: DECISION_EVENT_TYPE,
        label: DECISION_EVENT_LABEL,
      });
      expect(JSON.parse(rows[0].metadata!)).toEqual(metadataFor(value));
      expect(fixture.writer.getOfferedThreads).toHaveBeenCalledWith(
        1,
        input.offeredSlugs
      );
      expect(fixture.writer.getFocusContext).toHaveBeenCalledWith(1);
      expect(fixture.writer.readEvent).toHaveBeenCalledWith(1, 17);
      expect(fixture.store.readEvent).toHaveBeenCalledWith(1, 17);
      expect(
        vi.mocked(fixture.writer.insertEvent).mock.invocationCallOrder[0]
      ).toBeLessThan(
        vi.mocked(fixture.writer.readEvent).mock.invocationCallOrder[0]
      );
      expect(
        vi.mocked(fixture.writer.readEvent).mock.invocationCallOrder[0]
      ).toBeLessThan(
        vi.mocked(fixture.store.readEvent).mock.invocationCallOrder[0]
      );
    }
  );

  it("returns the same outcome for a retry, even if the card later changes", async () => {
    const fixture = memoryStore();
    const first = await fixture.service.start(1, reachedInput);
    fixture.setThreads([]);
    expect(await fixture.service.start(1, reachedInput)).toEqual(first);
    expect(fixture.events()).toHaveLength(1);
    expect(fixture.writer.getFocusContext).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...input, ...reachedInput },
    { ...input, randomSlug: "laundry", startedSlug: "laundry" },
    { ...input, offeredSlugs: [...input.offeredSlugs].reverse() },
    { ...input, offeredSlugs: input.offeredSlugs.slice(0, 3) },
  ])("rejects reusing a decision UUID for different input", async changed => {
    const fixture = memoryStore();
    await fixture.service.start(1, input);
    await expect(fixture.service.start(1, changed)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(fixture.events()).toHaveLength(1);
  });

  it("serializes concurrent retries and concurrent conflicting outcomes", async () => {
    const fixture = memoryStore();
    const results = await Promise.all([
      fixture.service.start(1, input),
      fixture.service.start(1, input),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(fixture.events()).toHaveLength(1);
    const outcomes = await Promise.allSettled([
      fixture.service.start(1, reachedInput),
      fixture.service.start(1, input),
    ]);
    expect(outcomes.map(result => result.status)).toEqual([
      "rejected",
      "fulfilled",
    ]);
    expect(fixture.events()).toHaveLength(1);
  });

  it("isolates UUID retries, ownership, and history by the authenticated member", async () => {
    const fixture = memoryStore();
    await fixture.service.start(1, input);
    await expect(fixture.service.start(2, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await fixture.service.history(2)).toEqual([]);
    fixture.setThreads(originalThreads.map(row => ({ ...row, userId: 2 })));
    const second = await fixture.service.start(2, input);
    expect(second.eventId).not.toBe(17);
    expect(fixture.events().map(row => row.userId)).toEqual([1, 2]);
    expect(await fixture.service.history(1)).toHaveLength(1);
    expect(await fixture.service.history(2)).toHaveLength(1);
  });

  it("writes nothing for a random-only reveal or invalid snapshot", async () => {
    const fixture = memoryStore();
    await expect(
      fixture.service.start(1, {
        ...input,
        startedSlug: undefined,
      } as unknown as StartFromDecisionInput)
    ).rejects.toThrow();
    fixture.setThreads(
      originalThreads.map(row =>
        row.slug === "laundry" ? { ...row, parked: true } : row
      )
    );
    await expect(fixture.service.start(1, input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(fixture.events()).toEqual([]);
    expect(fixture.writer.insertEvent).not.toHaveBeenCalled();
  });

  it("rejects insert failure, transaction readback failure, and commit failure without success", async () => {
    const insert = memoryStore();
    vi.mocked(insert.writer.insertEvent).mockRejectedValueOnce(
      new Error("Insert failed")
    );
    await expect(insert.service.start(1, input)).rejects.toThrow(
      "Insert failed"
    );
    expect(insert.events()).toEqual([]);
    const readback = memoryStore();
    vi.mocked(readback.writer.readEvent).mockResolvedValueOnce(null);
    await expect(readback.service.start(1, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(readback.events()).toEqual([]);
    const commit = memoryStore();
    commit.failCommit();
    await expect(commit.service.start(1, input)).rejects.toThrow(
      "Commit failed"
    );
    expect(commit.events()).toEqual([]);
    expect(commit.store.readEvent).not.toHaveBeenCalled();
  });

  it("does not return success without post-commit visibility; a retry recovers the durable outcome", async () => {
    const fixture = memoryStore();
    vi.mocked(fixture.store.readEvent).mockResolvedValueOnce(null);
    await expect(fixture.service.start(1, reachedInput)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(fixture.events()).toHaveLength(1);
    expect(await fixture.service.start(1, reachedInput)).toEqual({
      eventId: 17,
      startedSlug: "sketch",
    });
    expect(fixture.events()).toHaveLength(1);
  });

  it.each([
    { userId: 2 },
    { eventType: "task_completed" },
    { label: "different" },
    { metadata: "invalid-json" },
    { metadata: JSON.stringify(metadataFor(reachedInput)) },
  ])("rejects foreign, mismatched or corrupted DB readback", async changes => {
    const fixture = memoryStore();
    vi.mocked(fixture.store.readEvent).mockResolvedValueOnce({
      ...event(metadataFor()),
      ...changes,
    });
    await expect(fixture.service.start(1, input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("keeps dated factual snapshots after thread editing/deletion and orders most recent first", async () => {
    const fixture = memoryStore();
    fixture.seed(event(metadataFor(), 1, 17));
    fixture.seed(
      event(
        metadataFor(
          { ...reachedInput, decisionId: otherDecisionId },
          now + 1000
        ),
        1,
        18
      )
    );
    fixture.setThreads([]);
    const history = await fixture.service.history(1);
    expect(history).toEqual([
      {
        eventId: 18,
        decisionId: otherDecisionId,
        threadId: originalThreads[2].id,
        slug: "sketch",
        title: "Thread 3",
        category: "creative",
        nextAction: "Open document 3",
        path: "reached_for",
        startedAt: now + 1000,
      },
      {
        eventId: 17,
        decisionId,
        threadId: originalThreads[0].id,
        slug: "proposal",
        title: "Thread 1",
        category: "work",
        nextAction: "Open document 1",
        path: "random_pick",
        startedAt: now,
      },
    ]);
    expect(fixture.store.listHistory).toHaveBeenCalledWith(1, 20);
    expect(await fixture.service.history(1, { limit: 1 })).toEqual(
      history.slice(0, 1)
    );
    expect(fixture.store.listHistory).toHaveBeenLastCalledWith(1, 1);
  });

  it("skips malformed and foreign historical records, bounded by requested limit", async () => {
    const fixture = memoryStore();
    vi.mocked(fixture.store.listHistory).mockResolvedValueOnce([
      event(metadataFor(), 2),
      { ...event(metadataFor()), metadata: "not JSON" },
      { ...event(metadataFor()), eventType: "task_completed" },
      event(metadataFor()),
    ]);
    expect(await fixture.service.history(1, { limit: 4 })).toHaveLength(1);
    for (const limit of [0, 51, 1.5])
      await expect(fixture.service.history(1, { limit })).rejects.toThrow();
    expect(fixture.store.listHistory).toHaveBeenCalledTimes(1);
  });
});

describe("protected threads procedures", () => {
  it("rejects unauthenticated mutation and history", async () => {
    const caller = threadsRouter.createCaller(context(null));
    await expect(caller.startFromDecision(input)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(caller.getDecisionHistory()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("enforces strict input before persistence and rejects unavailable DB", async () => {
    const caller = threadsRouter.createCaller(context());
    await expect(
      caller.startFromDecision({
        ...input,
        title: "Forged title",
      } as StartFromDecisionInput)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.startFromDecision({
        ...input,
        startedSlug: undefined,
      } as unknown as StartFromDecisionInput)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.getDecisionHistory({ limit: 51 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
    vi.mocked(getDb).mockResolvedValueOnce(null);
    await expect(caller.startFromDecision(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it.each([input, reachedInput])(
    "routes authenticated $path starts and history through the same durable service",
    async value => {
      const fixture = memoryStore();
      vi.spyOn(decisionDatabaseStore, "withMemberLock").mockImplementation(
        fixture.store.withMemberLock
      );
      vi.spyOn(decisionDatabaseStore, "readEvent").mockImplementation(
        fixture.store.readEvent
      );
      vi.spyOn(decisionDatabaseStore, "listHistory").mockImplementation(
        fixture.store.listHistory
      );
      const caller = threadsRouter.createCaller(context());
      expect(await caller.startFromDecision(value)).toEqual({
        eventId: 17,
        startedSlug: value.startedSlug,
      });
      const records = await caller.getDecisionHistory({ limit: 5 });
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        eventId: 17,
        decisionId,
        slug: value.startedSlug,
        path: value.path,
      });
      expect(fixture.store.withMemberLock).toHaveBeenCalledWith(
        1,
        expect.any(Function)
      );
      expect(fixture.store.listHistory).toHaveBeenCalledWith(1, 5);
    }
  );

  it("reading the choice card alone records no outcome", async () => {
    vi.mocked(getFocusResumePointContext).mockResolvedValueOnce({
      nearestHardDate: null,
      choices: project(originalThreads),
      resumeThreads: [],
    });
    const lock = vi.spyOn(decisionDatabaseStore, "withMemberLock");
    const caller = threadsRouter.createCaller(context());
    expect((await caller.getFocusContext()).choices).toHaveLength(6);
    expect(lock).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
});

function queryDb(
  results: unknown[][] = [],
  insertResult = { insertId: 17, affectedRows: 1 }
) {
  const calls: Array<{
    table?: unknown;
    where?: unknown;
    limit?: number;
    lock?: string;
    order?: unknown[];
  }> = [];
  const select = vi.fn(() => {
    const call: (typeof calls)[number] = {};
    calls.push(call);
    const builder = {
      from: vi.fn((table: unknown) => {
        call.table = table;
        return builder;
      }),
      where: vi.fn((where: unknown) => {
        call.where = where;
        return builder;
      }),
      limit: vi.fn((limit: number) => {
        call.limit = limit;
        return builder;
      }),
      orderBy: vi.fn((...order: unknown[]) => {
        call.order = order;
        return builder;
      }),
      for: vi.fn((lock: string) => {
        call.lock = lock;
        return builder;
      }),
      then: (done: (rows: unknown[]) => unknown) =>
        Promise.resolve(results.shift() ?? []).then(done),
    };
    return builder;
  });
  const values = vi.fn(async () => [insertResult]);
  const insert = vi.fn(() => ({ values }));
  const db = {
    select,
    insert,
    transaction: vi.fn(async (work: (tx: unknown) => unknown) =>
      work({ select, insert })
    ),
  };
  const sqlText = (index: number) =>
    new MySqlDialect().sqlToQuery(
      calls[index].where as Parameters<MySqlDialect["sqlToQuery"]>[0]
    );
  return { db, calls, values, insert, sqlText };
}

describe("database boundary bounds and non-evaluative writes", () => {
  it("uses an existing member-row lock and SQL-filtered UUID lookup with a two-record retry bound", async () => {
    const fake = queryDb([[{ id: 1 }], [event(metadataFor())]]);
    vi.mocked(getDb).mockResolvedValue(
      fake.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    const previous = await decisionDatabaseStore.withMemberLock(1, writer =>
      writer.findDecision(1, decisionId)
    );
    expect(previous?.id).toBe(17);
    expect(fake.calls[0]).toMatchObject({ limit: 1, lock: "update" });
    expect(fake.sqlText(0).params).toEqual([1]);
    expect(fake.calls[1].limit).toBe(2);
    expect(fake.sqlText(1).sql).toContain("JSON_EXTRACT");
    expect(fake.sqlText(1).sql).toContain("JSON_VALID");
    expect(fake.sqlText(1).params).toEqual([
      1,
      DECISION_EVENT_TYPE,
      decisionId,
    ]);
    expect(fake.db.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "read committed",
    });
  });

  it("rejects missing members and ambiguous duplicate UUID records", async () => {
    const missing = queryDb([[]]);
    vi.mocked(getDb).mockResolvedValue(
      missing.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    await expect(
      decisionDatabaseStore.withMemberLock(1, writer =>
        writer.findDecision(1, decisionId)
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const duplicate = queryDb([
      [{ id: 1 }],
      [event(metadataFor()), event(metadataFor())],
    ]);
    vi.mocked(getDb).mockResolvedValue(
      duplicate.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    await expect(
      decisionDatabaseStore.withMemberLock(1, writer =>
        writer.findDecision(1, decisionId)
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(duplicate.insert).not.toHaveBeenCalled();
  });

  it("scopes and bounds offered-thread locks, inserts only the evidence event, then reads its exact member ID", async () => {
    const data = metadataFor(reachedInput);
    const fake = queryDb([
      [{ id: 1 }],
      originalThreads,
      [event(data)],
    ]);
    vi.mocked(getDb).mockResolvedValue(
      fake.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    await decisionDatabaseStore.withMemberLock(1, async writer => {
      expect(
        await writer.getOfferedThreads(1, input.offeredSlugs)
      ).toHaveLength(6);
      expect(await writer.insertEvent(1, data)).toBe(17);
      expect(await writer.readEvent(1, 17)).toEqual(event(data));
    });
    expect(fake.calls[1]).toMatchObject({ lock: "update" });
    expect(fake.calls[1].limit).toBeUndefined();
    expect(fake.sqlText(1).params).toEqual([1, ...input.offeredSlugs]);
    expect(fake.insert).toHaveBeenCalledTimes(1);
    expect(fake.values).toHaveBeenCalledWith({
      userId: 1,
      eventType: DECISION_EVENT_TYPE,
      label: DECISION_EVENT_LABEL,
      metadata: JSON.stringify(data),
      createdAt: new Date(now),
    });
    expect(fake.calls[2].limit).toBe(1);
    expect(fake.sqlText(2).params).toEqual([1, 17, DECISION_EVENT_TYPE]);
  });

  it.each([
    { insertId: 0, affectedRows: 1 },
    { insertId: 17, affectedRows: 0 },
  ])("does not accept a failed insert acknowledgement", async insertResult => {
    const fake = queryDb([[{ id: 1 }]], insertResult);
    vi.mocked(getDb).mockResolvedValue(
      fake.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    await expect(
      decisionDatabaseStore.withMemberLock(1, writer =>
        writer.insertEvent(1, metadataFor())
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it("orders bounded history in SQL and scopes visible readback", async () => {
    const fake = queryDb([[event(metadataFor())], [event(metadataFor())]]);
    vi.mocked(getDb).mockResolvedValue(
      fake.db as unknown as Awaited<ReturnType<typeof getDb>>
    );
    await decisionDatabaseStore.listHistory(1, 20);
    expect(fake.calls[0].limit).toBe(20);
    expect(fake.calls[0].order).toHaveLength(2);
    expect(fake.sqlText(0).params).toEqual([1, DECISION_EVENT_TYPE]);
    await decisionDatabaseStore.readEvent(1, 17);
    expect(fake.calls[1].limit).toBe(1);
    expect(fake.sqlText(1).params).toEqual([1, 17, DECISION_EVENT_TYPE]);
  });

  it("never writes gamification scores/strength/milestones or threads/focus/payments", () => {
    const source = readFileSync(
      resolve(process.cwd(), "server/resumeDecision.ts"),
      "utf8"
    );
    expect(source).toContain("tx.insert(continuityEvents)");
    expect(source).not.toMatch(
      /\.update\(|\.delete\(|insert\(threads\)|threadStrength|userMilestones|gamificationRouter|recordEvent|focusSessions|payment/i
    );
  });
});
