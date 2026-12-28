import { getTableColumns } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projects, type Project } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

// Replace only the external persistence boundary. The production router, Zod,
// protected middleware, ownership/readback checks and Drizzle SQL all execute.
// This fake pool cannot contact a managed database, regardless of the env file.
const isolated = vi.hoisted(() => ({ createPool: vi.fn(), query: vi.fn() }));
vi.mock("./_core/databasePool", async (importOriginal) => ({
  ...await importOriginal<typeof import("./_core/databasePool")>(),
  createBoundedDatabasePool: isolated.createPool,
}));

type DriverQuery = { sql: string; rowsAsArray?: boolean };
type RecordedQuery = { sql: string; params: unknown[] };
const rows = new Map<number, Project>();
const queries: RecordedQuery[] = [];
const memberData = new Map<number, Record<string, unknown>>();
const childData = new Map<string, Array<Record<string, unknown>>>();
let db: typeof import("./db");
let projectsRouter: typeof import("./routers/projects")["projectsRouter"];

const caller = (memberId: number | null = 71) => projectsRouter.createCaller({
  user: memberId === null ? null : { id: memberId, role: "user" },
  req: {}, res: {}, sessionJti: null, sessionExp: null,
} as TrpcContext);

function project(id: number, userId: number, overrides: Partial<Project> = {}): Project {
  return {
    id, userId, title: `Tagged project ${id}`, description: "Retained description", category: "writing",
    whyItMatters: null, status: "active", phase: "building", priorityLevel: "medium", milestones: "[]",
    goodEnoughThreshold: null, nextStep: "Open the draft", blockers: "Retained blocker",
    contextBreadcrumb: "Retained stopping point", lastTouchedAt: new Date("2026-12-01T12:00:00Z"),
    completedAt: null, archiveSummary: "Retained archive summary",
    createdAt: new Date("2026-11-01T12:00:00Z"), updatedAt: new Date("2026-12-01T12:00:00Z"),
    ...overrides,
  };
}

function driverRow(row: Project) {
  return Object.values(getTableColumns(projects)).map((column) => {
    const value = row[column.name as keyof Project];
    return value instanceof Date ? value.toISOString().slice(0, 19).replace("T", " ") : value;
  });
}

// This is a storage adapter, not a copy of the router's validation. It applies
// parameterized SQL writes and scoped SELECTs emitted by the actual DB helpers.
async function driverQuery(query: DriverQuery, params: unknown[]) {
  queries.push({ sql: query.sql, params });
  if (query.sql.startsWith("select") && query.sql.includes("from `projects`")) {
    if (query.sql.includes("`projects`.`id` = ?")) {
      const row = rows.get(Number(params[0]));
      return [row && row.userId === Number(params[1]) ? [driverRow(row)] : [], []];
    }
    const userId = Number(params[0]);
    const selected = Array.from(rows.values()).filter((row) => {
      if (row.userId !== userId) return false;
      if (query.sql.includes("`projects`.`status` <> ?")) return row.status !== params[1];
      if (query.sql.includes("`projects`.`status` = ?")) return row.status === params[1];
      return true;
    });
    return [selected.map(driverRow), []];
  }
  if (query.sql.startsWith("update `projects`")) {
    const id = Number(params.at(-2));
    const userId = Number(params.at(-1));
    const row = rows.get(id);
    if (!row || row.userId !== userId) return [{ affectedRows: 0 }, []];
    const assignments = query.sql.split(" set ")[1].split(" where ")[0];
    const fields = Array.from(assignments.matchAll(/`(\w+)` = \?/g), (match) => match[1]);
    fields.forEach((field, index) => {
      const value = params[index];
      (row as unknown as Record<string, unknown>)[field] = field.endsWith("At") && typeof value === "string"
        ? new Date(`${value.replace(" ", "T")}Z`)
        : value;
    });
    return [{ affectedRows: 1 }, []];
  }
  if (query.sql.startsWith("insert into `project_memory_events`")) {
    return [{ insertId: queries.length, affectedRows: 1 }, []];
  }
  throw new Error(`Unexpected isolated query: ${query.sql}`);
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "mysql://isolated-driver.invalid/project-management-tests");
  rows.clear();
  rows.set(101, project(101, 71));
  rows.set(102, project(102, 71, { status: "archived" }));
  rows.set(103, project(103, 71, { status: "paused" }));
  rows.set(201, project(201, 72));
  rows.set(202, project(202, 72, { status: "archived" }));
  queries.length = 0;
  memberData.clear();
  memberData.set(71, { id: 71, name: "Member one", email: "one@example.invalid" });
  memberData.set(72, { id: 72, name: "Member two", email: "two@example.invalid" });
  childData.clear();
  for (const table of [
    "project_files", "project_notes", "project_messages", "project_memory_events",
    "focus_sessions", "decisions", "re_entry_cards", "clarity_sessions", "project_health_scores",
    "source_items", "member_tasks", "task_events",
  ]) {
    childData.set(table, [{ id: `${table}-tag`, userId: 71, projectId: 101, content: `${table} retained` }]);
  }
  isolated.createPool.mockReturnValue({ query: isolated.query });
  isolated.query.mockImplementation(driverQuery);
  db = await import("./db");
  ({ projectsRouter } = await import("./routers/projects"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const mutationInputs = [
  ["update", { title: "Member's new title" }],
  ["archive", { archiveSummary: "Member's archive note" }],
  ["delete", {}],
] as const;

async function mutate(action: "update" | "archive" | "delete", id: number, extras: Record<string, unknown> = {}, memberId: number | null = 71) {
  return caller(memberId)[action]({ id, ...extras } as any);
}

const writes = () => queries.filter((query) => /^(update|insert|delete)/.test(query.sql));
const projectReads = () => queries.filter((query) => query.sql.startsWith("select") && query.sql.includes("from `projects`"));

function expectScopedWriteAndReadback(id = 101, userId = 71) {
  const update = writes().find((query) => query.sql.startsWith("update `projects`"))!;
  expect(update.sql).toContain("where (`projects`.`id` = ? and `projects`.`userId` = ?)");
  expect(update.params.slice(-2)).toEqual([id, userId]);
  const reads = projectReads();
  expect(reads).toHaveLength(2);
  for (const read of reads) expect(read.params).toEqual([id, userId, 1]);
  expect(queries.indexOf(reads[0])).toBeLessThan(queries.indexOf(update));
  expect(queries.indexOf(reads[1])).toBeGreaterThan(queries.indexOf(update));
}

describe("projects.list archive opt-in: real router and database helper", () => {
  it("preserves nonarchived helper and no-input list defaults and includes archives only on opt-in", async () => {
    expect((await db.getProjects(71)).map((row) => row.id)).toEqual([101, 103]);
    expect((await caller().list()).map((row) => row.id)).toEqual([101, 103]);
    expect((await caller().list({})).map((row) => row.id)).toEqual([101, 103]);
    expect((await caller().list({ includeArchived: false })).map((row) => row.id)).toEqual([101, 103]);
    expect((await caller().list({ includeArchived: true })).map((row) => row.id)).toEqual([101, 102, 103]);
    expect((await db.getProjects(71, true)).map((row) => row.id)).toEqual([101, 102, 103]);
    expect((await caller(72).list({ includeArchived: true })).map((row) => row.id)).toEqual([201, 202]);
    expect(queries.every((query) => query.sql.includes("`projects`.`userId` = ?"))).toBe(true);
    expect(queries.slice(0, 4).every((query) => query.sql.includes("`projects`.`status` <> ?"))).toBe(true);
    expect(queries[4].sql).not.toContain("`projects`.`status` <> ?");
  });

  it("rejects anonymous access and invalid archive opt-in", async () => {
    await expect(caller(null).list({ includeArchived: true })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller().list({ includeArchived: "true" } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isolated.query).not.toHaveBeenCalled();
  });
});

describe("project mutations: protected ownership and verified persistence", () => {
  it.each(mutationInputs)("%s rejects anonymous requests before persistence", async (action, extras) => {
    await expect(mutate(action, 101, extras, null)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(isolated.query).not.toHaveBeenCalled();
  });

  it.each(mutationInputs)("%s returns indistinguishable NOT_FOUND for missing and forged ids before writes", async (action, extras) => {
    const otherMember = structuredClone(rows.get(201));
    for (const id of [999, 201]) {
      await expect(mutate(action, id, extras)).rejects.toMatchObject({ code: "NOT_FOUND", message: "NOT_FOUND" });
      expect(writes()).toHaveLength(0);
    }
    expect(projectReads().map((query) => query.params)).toEqual([[999, 71, 1], [201, 71, 1]]);
    expect(rows.get(201)).toEqual(otherMember);
  });

  it.each(mutationInputs)("%s rejects an unexpected foreign identity returned by the ownership boundary", async (action, extras) => {
    isolated.query.mockResolvedValueOnce([[driverRow(rows.get(201)!)], []]);
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "NOT_FOUND", message: "NOT_FOUND" });
    expect(writes()).toHaveLength(0);
  });

  it.each(mutationInputs)("%s rejects a foreign or different-id readback even if requested fields match", async (action, extras) => {
    const wrongIdentity = project(201, 72, { title: "Member's new title", status: "archived", archiveSummary: "Member's archive note" });
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(driverQuery).mockResolvedValueOnce([[driverRow(wrongIdentity)], []]);
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toHaveLength(1);
  });

  it.each(mutationInputs)("%s propagates write failures, skips readback/events and allows retry", async (action, extras) => {
    isolated.query.mockImplementationOnce(driverQuery).mockRejectedValueOnce(new Error("Isolated write failure"));
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(rows.get(101)?.status).toBe("active");
    expect(isolated.query).toHaveBeenCalledTimes(2);
    expect(await mutate(action, 101, extras)).toEqual({ success: true });
  });

  it.each(mutationInputs)("%s rejects a silent no-op with mismatching readback", async (action, extras) => {
    isolated.query.mockImplementationOnce(driverQuery).mockResolvedValueOnce([{ affectedRows: 0 }, []]);
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "Project save could not be verified. Please retry." });
    expect(projectReads()).toHaveLength(2);
    expect(writes()).toHaveLength(0); // No timeline write after an unverified update.
    expect(rows.get(101)?.status).toBe("active");
    expect(await mutate(action, 101, extras)).toEqual({ success: true });
  });

  it.each(mutationInputs)("%s rejects absent readback even after a successful write", async (action, extras) => {
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(driverQuery).mockResolvedValueOnce([[], []]);
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toHaveLength(1);
    expect(await mutate(action, 101, extras)).toEqual({ success: true });
  });

  it.each(mutationInputs)("%s propagates readback failures without adding timeline events", async (action, extras) => {
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(driverQuery).mockRejectedValueOnce(new Error("Isolated readback failure"));
    await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toHaveLength(1);
  });

  it.each(mutationInputs)("%s cannot acknowledge success before durable readback finishes", async (action, extras) => {
    let finishRead!: () => void;
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => { readStarted = resolve; });
    const readback = new Promise<void>((resolve) => { finishRead = resolve; });
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(driverQuery).mockImplementationOnce(async (query, params) => {
      readStarted();
      await readback;
      return driverQuery(query, params);
    });
    let settled = false;
    const pending = mutate(action, 101, extras).then((value) => { settled = true; return value; });
    await started;
    expect(settled).toBe(false);
    expect(writes()).toHaveLength(1);
    finishRead();
    expect(await pending).toEqual({ success: true });
    expectScopedWriteAndReadback();
  });

  it.each(mutationInputs)("%s succeeds when optional memory-event recording fails after verification", async (action, extras) => {
    const input = action === "update" ? { ...extras, nextStep: "Event-worthy next step" } : extras;
    isolated.query.mockImplementation(async (query, params) => {
      if (query.sql.startsWith("insert into `project_memory_events`")) throw new Error("Optional memory unavailable");
      return driverQuery(query, params);
    });
    expect(await mutate(action, 101, input)).toEqual({ success: true });
    expectScopedWriteAndReadback();
    expect(isolated.query.mock.calls.some(([query]) => query.sql.startsWith("insert into `project_memory_events`"))).toBe(true);
  });

  it("project update helper throws when the database is absent; routes cannot show success", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    await expect(db.updateProject(101, 71, { whyItMatters: "Unsaved" })).rejects.toThrow("Database not available");
    for (const [action, extras] of mutationInputs) {
      await expect(mutate(action, 101, extras)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(isolated.query).not.toHaveBeenCalled();
  });
});

describe("projects.update context fields and existing contracts", () => {
  it.each(["whyItMatters", "goodEnoughThreshold"] as const)("saves %s independently from a null initial value and fresh callers read it back", async (field) => {
    const value = `Tagged ${field} Wren-test-101 李`;
    const untouched = field === "whyItMatters" ? "goodEnoughThreshold" : "whyItMatters";
    expect(await caller().update({ id: 101, [field]: value })).toEqual({ success: true });
    expectScopedWriteAndReadback();
    expect((await caller().getById({ id: 101 }))[field]).toBe(value);
    expect(rows.get(101)?.[untouched]).toBeNull();
    expect(rows.get(201)?.[field]).toBeNull();
  });

  it.each(["whyItMatters", "goodEnoughThreshold"] as const)("explicit empty %s is durably persisted; null input remains invalid", async (field) => {
    rows.get(101)![field] = "Previous context";
    await expect(caller().update({ id: 101, [field]: null } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes()).toHaveLength(0);
    expect(await caller().update({ id: 101, [field]: "" })).toEqual({ success: true });
    expect((await caller().getById({ id: 101 }))[field]).toBe("");
    expect(await caller().update({ id: 101, [field]: "" })).toEqual({ success: true }); // Verified retry.
  });

  const suppliedFields = {
    title: "New tagged title", description: "Tagged description", category: "research", whyItMatters: "Tagged meaning",
    status: "paused", phase: "refining", priorityLevel: "high", milestones: [{ id: "one", title: "Tagged milestone", done: false }],
    goodEnoughThreshold: "Tagged threshold", nextStep: "Tagged next step", blockers: "Tagged blockers",
    contextBreadcrumb: "Tagged stopping point", archiveSummary: "Tagged summary",
  } as const;

  it("persists all supplied fields including serialized milestones without changing other member data", async () => {
    expect(await caller().update({ id: 101, ...suppliedFields, milestones: [...suppliedFields.milestones] })).toEqual({ success: true });
    expectScopedWriteAndReadback();
    expect(rows.get(101)).toMatchObject({ ...suppliedFields, milestones: JSON.stringify(suppliedFields.milestones) });
    expect(rows.get(201)?.title).toBe("Tagged project 201");
  });

  it.each(Object.entries(suppliedFields))("verifies supplied %s rather than trusting a successful write packet", async (field, value) => {
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(async (query, params) => {
      const previous = (rows.get(101) as unknown as Record<string, unknown>)[field];
      const result = await driverQuery(query, params);
      (rows.get(101) as unknown as Record<string, unknown>)[field] = previous;
      return result;
    });
    await expect(caller().update({ id: 101, [field]: value } as any)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toHaveLength(1);
  });

  it.each(["whyItMatters", "goodEnoughThreshold"] as const)("does not equate null persisted %s with a requested empty string", async (field) => {
    isolated.query.mockImplementationOnce(driverQuery).mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    await expect(caller().update({ id: 101, [field]: "" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(rows.get(101)?.[field]).toBeNull();
  });

  it("verifies completedAt at existing TIMESTAMP precision and keeps completed updates working", async () => {
    expect(await caller().update({ id: 101, status: "completed" })).toEqual({ success: true });
    expect(rows.get(101)?.completedAt).toBeInstanceOf(Date);
    expect(writes()[0].sql).toContain("`completedAt` = ?");
    expectScopedWriteAndReadback();
  });

  it("rejects a completed write whose completedAt did not persist", async () => {
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(async (query, params) => {
      const result = await driverQuery(query, params);
      rows.get(101)!.completedAt = null;
      return result;
    });
    await expect(caller().update({ id: 101, status: "completed" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  it.each([{}, { id: null }, { id: "101" }, { id: 101, title: "" }, { id: 101, status: "deleted" }])("preserves validation for invalid update input %j", async (input) => {
    await expect(caller().update(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isolated.query).not.toHaveBeenCalled();
  });
});

describe("archive and confirmed delete retain projects, children and membership for restore", () => {
  it.each(["archive", "delete"] as const)("%s removes the default/active projection, retains archive retrieval and restores through update", async (action) => {
    const retainedChildren = structuredClone(childData);
    const retainedMembers = structuredClone(memberData);
    const retainedProject = structuredClone(rows.get(101)!);
    expect(await mutate(action, 101)).toEqual({ success: true });
    expectScopedWriteAndReadback();
    expect(rows.get(101)).toMatchObject({ ...retainedProject, status: "archived", lastTouchedAt: expect.any(Date) });
    expect(rows.has(101)).toBe(true);
    expect((await caller().list()).some((row) => row.id === 101)).toBe(false);
    expect((await caller().listActive()).some((row) => row.id === 101)).toBe(false);
    expect((await caller().list({ includeArchived: true })).find((row) => row.id === 101)?.status).toBe("archived");
    expect((await caller().getById({ id: 101 })).status).toBe("archived");
    await expect(caller(72).getById({ id: 101 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(72).update({ id: 101, status: "active" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await caller().update({ id: 101, status: retainedProject.status })).toEqual({ success: true });
    expect((await caller().list()).some((row) => row.id === 101)).toBe(true);
    expect((await caller().listActive()).some((row) => row.id === 101)).toBe(true);
    expect(rows.get(101)?.userId).toBe(71);
    expect(memberData).toEqual(retainedMembers);
    expect(childData).toEqual(retainedChildren);
    expect(writes().every((query) => query.sql.startsWith("update `projects`") || query.sql.startsWith("insert into `project_memory_events`"))).toBe(true);
    expect(queries.some((query) => query.sql.startsWith("delete"))).toBe(false);
  });

  it("archive verifies its supplied summary and keeps it through Delete and restoration", async () => {
    expect(await caller().archive({ id: 101, archiveSummary: "Tagged archive summary" })).toEqual({ success: true });
    expect(rows.get(101)?.archiveSummary).toBe("Tagged archive summary");
    expect(await caller().delete({ id: 101 })).toEqual({ success: true });
    expect(rows.get(101)?.archiveSummary).toBe("Tagged archive summary");
    expect(await caller().update({ id: 101, status: "active" })).toEqual({ success: true });
    expect((await caller().getById({ id: 101 })).archiveSummary).toBe("Tagged archive summary");
  });

  it("archive rejects a successful-status readback with a mismatching supplied summary", async () => {
    isolated.query.mockImplementationOnce(driverQuery).mockImplementationOnce(async (query, params) => {
      const result = await driverQuery(query, params);
      rows.get(101)!.archiveSummary = "Different persisted summary";
      return result;
    });
    await expect(caller().archive({ id: 101, archiveSummary: "Requested summary" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toHaveLength(1);
  });

  it.each([{}, { id: null }, { id: "101" }])("delete preserves numeric-id validation for %j", async (input) => {
    await expect(caller().delete(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isolated.query).not.toHaveBeenCalled();
  });
});
