import { getTableColumns } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { userProfiles } from "../drizzle/schema";

// Only the external database boundary is replaced. The real helpers, settings
// router, protected middleware, Zod schemas and Drizzle MySQL builders all run.
// No connection can reach a shared database, even if the runner loads an env file.
const isolated = vi.hoisted(() => ({
  createPool: vi.fn(),
  query: vi.fn(),
}));
vi.mock("./_core/databasePool", async (importOriginal) => ({
  ...await importOriginal<typeof import("./_core/databasePool")>(),
  createBoundedDatabasePool: isolated.createPool,
}));

type DriverQuery = { sql: string; rowsAsArray?: boolean };
type RecordedQuery = { sql: string; params: unknown[] };
const names = new Map<number, string | null>();
const queries: RecordedQuery[] = [];
let db: typeof import("./db");
let settingsRouter: typeof import("./routers/settings")["settingsRouter"];

const caller = (memberId: number | null) => settingsRouter.createCaller({
  user: memberId === null ? null : { id: memberId, role: "user", name: "Old app name" },
  req: {}, res: {}, sessionJti: null, sessionExp: null,
} as TrpcContext);

const onboarding = {
  workTypes: ["writing"],
  distractionPatterns: ["context switching"],
  focusHoursStart: "09:00",
  focusHoursEnd: "17:00",
  wrenGentleDirect: 42,
  wrenBriefThorough: 55,
  wrenCalmEnergizing: 37,
  wrenFollowsChallenges: 61,
  wrenDefaultMode: "reflecting" as const,
};

// Simulate explicit UPDATE/readback only. In particular this does NOT evaluate
// or reimplement the provider-upsert CASE expression: those tests inspect the
// actual SQL emitted by Drizzle; a disposable database verifies its execution.
async function driverQuery(query: DriverQuery, params: unknown[]) {
  queries.push({ sql: query.sql, params });
  if (query.sql.startsWith("update `users`")) {
    const memberId = Number(params.at(-1));
    const previous = names.get(memberId);
    if (names.has(memberId)) names.set(memberId, params[0] as string);
    return [{ affectedRows: previous === params[0] || !names.has(memberId) ? 0 : 1 }, []];
  }
  if (query.sql.startsWith("select `name` from `users`")) {
    const memberId = Number(params[0]);
    return [names.has(memberId) ? [[names.get(memberId)]] : [], []];
  }
  if (query.sql.startsWith("select") && query.sql.includes("from `user_profiles`")) {
    return [[], []];
  }
  if (query.sql.startsWith("insert")) return [{ insertId: 1, affectedRows: 1 }, []];
  if (query.sql.startsWith("update `user_profiles`")) return [{ affectedRows: 1 }, []];
  throw new Error(`Unexpected isolated query: ${query.sql}`);
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "mysql://isolated-driver.invalid/member-name-tests");
  names.clear();
  names.set(71, "Old app name");
  names.set(72, "Another member's chosen name");
  queries.length = 0;
  isolated.createPool.mockReturnValue({ query: isolated.query });
  isolated.query.mockImplementation(driverQuery);
  db = await import("./db");
  ({ settingsRouter } = await import("./routers/settings"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function duplicateClause(query: RecordedQuery) {
  return query.sql.split(" on duplicate key update ")[1];
}

// Locate a bound insertion value in the SQL that Drizzle actually generated.
// Defaults have no bound parameters; this does not duplicate any name policy.
function insertedValue(query: RecordedQuery, column: string) {
  const [, columns, values] = query.sql.match(/insert into `\w+` \(([^)]+)\) values \(([^)]+)\)/) ?? [];
  if (!columns || !values) throw new Error("Expected a real Drizzle insert");
  const columnIndex = columns.split(", ").indexOf(`\`${column}\``);
  if (columnIndex < 0) throw new Error(`Missing insert column ${column}`);
  const tokens = values.split(", ");
  if (tokens[columnIndex] !== "?") return tokens[columnIndex];
  const parameterIndex = tokens.slice(0, columnIndex).filter((token) => token === "?").length;
  return query.params[parameterIndex];
}

describe("canonical name provider upsert: real Drizzle SQL", () => {
  it("seeds provider data on insertion and atomically guards every existing nonblank name", async () => {
    const signedInAt = new Date("2026-12-26T12:34:56.000Z");
    await db.upsertUser({
      openId: "isolated-member-71", name: "Different provider name", email: "provider@example.invalid",
      loginMethod: "google", lastSignedIn: signedInAt,
    });
    expect(queries).toHaveLength(1); // No read-then-write race.
    const query = queries[0];
    expect(insertedValue(query, "openId")).toBe("isolated-member-71");
    expect(insertedValue(query, "name")).toBe("Different provider name");
    expect(insertedValue(query, "email")).toBe("provider@example.invalid");
    expect(insertedValue(query, "loginMethod")).toBe("google");
    const timestamp = signedInAt.toISOString().slice(0, -1).replace("T", " ");
    expect(insertedValue(query, "lastSignedIn")).toBe(timestamp);
    expect(duplicateClause(query)).toBe(
      "`name` = CASE WHEN `users`.`name` IS NULL OR `users`.`name` REGEXP ? THEN ? ELSE `users`.`name` END, `email` = ?, `loginMethod` = ?, `lastSignedIn` = ?",
    );
    expect(query.params.slice(-5)).toEqual([
      "^[[:space:]]*$", "Different provider name", "provider@example.invalid", "google", timestamp,
    ]);
  });

  it.each([null, "", " \t\n ", "Provider 名字"])("guards the existing name even when incoming name is %j", async (name) => {
    await db.upsertUser({ openId: "isolated-member-71", name });
    expect(queries).toHaveLength(1);
    expect(insertedValue(queries[0], "name")).toBe(name);
    expect(duplicateClause(queries[0])).toBe(
      "`name` = CASE WHEN `users`.`name` IS NULL OR `users`.`name` REGEXP ? THEN ? ELSE `users`.`name` END",
    );
    expect(queries[0].params.slice(-2)).toEqual(["^[[:space:]]*$", name]);
  });

  it("leaves name out of the duplicate update when provider name is omitted", async () => {
    const signedInAt = new Date("2026-12-26T15:00:00.000Z");
    await db.upsertUser({ openId: "isolated-member-71", lastSignedIn: signedInAt });
    expect(queries).toHaveLength(1);
    expect(duplicateClause(queries[0])).toBe("`lastSignedIn` = ?");
    expect(insertedValue(queries[0], "name")).toBe("default");
  });

  it("retains explicit null email/login updates and the existing timestamp fallback", async () => {
    await db.upsertUser({ openId: "isolated-member-71", email: null, loginMethod: null });
    expect(duplicateClause(queries[0])).toBe("`email` = ?, `loginMethod` = ?");
    expect(queries[0].params.slice(-2)).toEqual([null, null]);
    await db.upsertUser({ openId: "isolated-member-71" });
    expect(duplicateClause(queries[1])).toBe("`lastSignedIn` = ?");
    expect(insertedValue(queries[1], "lastSignedIn")).toBe(queries[1].params.at(-1));
  });

  it("still requires openId before accessing the database", async () => {
    await expect(db.upsertUser({ openId: "", name: "Name" })).rejects.toThrow("User openId is required");
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(isolated.query).not.toHaveBeenCalled();
  });
});

describe("protected settings.updateName: real router and durable helper", () => {
  it("rejects anonymous updates and onboarding before database access", async () => {
    await expect(caller(null).updateName({ name: "Chosen name" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(null).completeOnboarding({ ...onboarding, name: "Chosen name" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(isolated.query).not.toHaveBeenCalled();
  });

  it.each([
    {}, { name: "" }, { name: "   " }, { name: "\t\n\r" }, { name: "\u00a0\u2003" },
    { name: "x".repeat(101) }, { name: null }, { name: 71 }, { name: { value: "Name" } },
    { name: "Name", userId: 72 }, { name: "Name", memberId: 72 }, { name: "Name", id: 72 },
    { name: "Name", email: "another@example.invalid" }, { name: "Name", extra: true },
  ])("strictly rejects invalid/retargeted input %j before writing", async (input) => {
    await expect(caller(71).updateName(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isolated.query).not.toHaveBeenCalled();
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(names.get(72)).toBe("Another member's chosen name");
  });

  it("trims only outer whitespace and durably saves the full Unicode name for this member", async () => {
    const result = await caller(71).updateName({ name: " \tÉlodie  李 Wren-test-71\n " });
    expect(result).toEqual({ name: "Élodie  李 Wren-test-71" });
    expect(names.get(71)).toBe(result.name);
    expect(names.get(72)).toBe("Another member's chosen name");
    expect(queries).toEqual([
      { sql: "update `users` set `name` = ? where `users`.`id` = ?", params: [result.name, 71] },
      { sql: "select `name` from `users` where `users`.`id` = ? limit ?", params: [71, 1] },
    ]);
    expect(await caller(72).updateName({ name: "Member two's new name" })).toEqual({ name: "Member two's new name" });
    expect(names.get(71)).toBe(result.name);
  });

  it("accepts 100 trimmed characters and an unchanged-name retry with zero affected rows", async () => {
    const name = "名".repeat(100);
    expect(await caller(71).updateName({ name: `  ${name}  ` })).toEqual({ name });
    expect(await caller(71).updateName({ name })).toEqual({ name });
    expect(queries.filter((query) => query.sql.startsWith("select"))).toHaveLength(2);
  });

  it("does not report success until the readback finishes", async () => {
    let finishRead!: (value: unknown) => void;
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => { readStarted = resolve; });
    const readback = new Promise((resolve) => { finishRead = resolve; });
    isolated.query.mockImplementation(async (query: DriverQuery, params: unknown[]) => {
      if (query.sql.startsWith("select `name`")) {
        queries.push({ sql: query.sql, params });
        readStarted();
        return readback;
      }
      return driverQuery(query, params);
    });
    let settled = false;
    const save = caller(71).updateName({ name: "Verified after read" }).then((result) => {
      settled = true;
      return result;
    });
    await started;
    expect(settled).toBe(false);
    finishRead([[["Verified after read"]], []]);
    expect(await save).toEqual({ name: "Verified after read" });
  });

  it("throws when the database is unavailable instead of silently returning success", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    await expect(db.updateUserName(71, "Unsaved name")).rejects.toThrow("Database not available");
    await expect(caller(71).updateName({ name: "Unsaved name" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(isolated.createPool).not.toHaveBeenCalled();
    expect(isolated.query).not.toHaveBeenCalled();
    expect(names.get(71)).toBe("Old app name");
  });

  it("propagates a failed connection initialization as a failed name save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    isolated.createPool.mockImplementation(() => { throw new Error("Isolated connection unavailable"); });
    await expect(caller(71).updateName({ name: "Unsaved name" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(isolated.query).not.toHaveBeenCalled();
    expect(names.get(71)).toBe("Old app name");
  });

  it("propagates a write failure, does not read back, and allows a later retry", async () => {
    isolated.query.mockRejectedValueOnce(new Error("Isolated write failure"));
    await expect(caller(71).updateName({ name: "Retry me" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(isolated.query).toHaveBeenCalledTimes(1);
    expect(names.get(71)).toBe("Old app name");
    expect(await caller(71).updateName({ name: "Retry me" })).toEqual({ name: "Retry me" });
  });

  it("rejects a missing member rather than inserting or renaming someone else", async () => {
    names.delete(71);
    await expect(db.updateUserName(71, "Missing member")).rejects.toThrow("Member not found after saving name");
    await expect(caller(71).updateName({ name: "Missing member" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(names.has(71)).toBe(false);
    expect(names.get(72)).toBe("Another member's chosen name");
    expect(queries.every((query) => !query.sql.startsWith("insert"))).toBe(true);
  });

  it("rejects a silent no-op whose readback does not match and can retry", async () => {
    isolated.query.mockResolvedValueOnce([{ affectedRows: 0 }, []]);
    await expect(caller(71).updateName({ name: "Chosen retry name" })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR", message: "Member name write could not be verified",
    });
    expect(names.get(71)).toBe("Old app name");
    expect(await caller(71).updateName({ name: "Chosen retry name" })).toEqual({ name: "Chosen retry name" });
  });

  it("rejects null readback and read failures even after the write completed", async () => {
    isolated.query.mockImplementationOnce(driverQuery).mockResolvedValueOnce([[[null]], []]);
    await expect(caller(71).updateName({ name: "Written but unverified" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    isolated.query.mockImplementationOnce(driverQuery).mockRejectedValueOnce(new Error("Isolated read failure"));
    await expect(caller(71).updateName({ name: "Read failure retry" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(await caller(71).updateName({ name: "Read failure retry" })).toEqual({ name: "Read failure retry" });
    expect(names.get(72)).toBe("Another member's chosen name");
  });
});

describe("completeOnboarding shares canonical name validation and persistence", () => {
  it.each(["", " \t\n ", "x".repeat(101)])("rejects invalid optional supplied name %j before changing profile", async (name) => {
    await expect(caller(71).completeOnboarding({ ...onboarding, name })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(isolated.query).not.toHaveBeenCalled();
    expect(names.get(71)).toBe("Old app name");
  });

  it("verifies the trimmed chosen name before retaining the existing profile creation workflow", async () => {
    const result = await caller(71).completeOnboarding({ ...onboarding, name: "  Full chosen 名字  " });
    expect(result).toEqual({ success: true });
    expect(names.get(71)).toBe("Full chosen 名字");
    expect(names.get(72)).toBe("Another member's chosen name");
    expect(queries[0].sql).toBe("update `users` set `name` = ? where `users`.`id` = ?");
    expect(queries[1].sql).toBe("select `name` from `users` where `users`.`id` = ? limit ?");
    const profileInsert = queries.find((query) => query.sql.startsWith("insert into `user_profiles`"))!;
    expect(insertedValue(profileInsert, "userId")).toBe(71);
    expect(insertedValue(profileInsert, "onboardingCompleted")).toBe(true);
    expect(insertedValue(profileInsert, "workTypes")).toBe(JSON.stringify(onboarding.workTypes));
    expect(insertedValue(profileInsert, "distractionPatterns")).toBe(JSON.stringify(onboarding.distractionPatterns));
    expect(insertedValue(profileInsert, "wrenGentleDirect")).toBe(onboarding.wrenGentleDirect);
  });

  it("still allows omitted name and retains the existing profile update workflow", async () => {
    const profileRow = Object.values(getTableColumns(userProfiles)).map((column) =>
      column.name === "id" ? 1701 : column.name === "userId" ? 71 : null,
    );
    isolated.query.mockResolvedValueOnce([[profileRow], []]);
    expect(await caller(71).completeOnboarding(onboarding)).toEqual({ success: true });
    expect(names.get(71)).toBe("Old app name");
    expect(queries).toHaveLength(1); // The initial profile read is the queued response above.
    expect(queries[0].sql).toMatch(/^update `user_profiles`/);
    expect(queries[0].params.at(-1)).toBe(71);
    expect(queries[0].sql).toContain("`onboardingCompleted` = ?");
    expect(isolated.query.mock.calls.some(([query]) => query.sql.includes("`users`"))).toBe(false);
  });

  it.each(["unavailable", "missing", "write", "no-op", "read"])("cannot succeed or mark onboarding complete after a %s name failure", async (failure) => {
    if (failure === "unavailable") vi.stubEnv("DATABASE_URL", undefined);
    if (failure === "missing") names.delete(71);
    if (failure === "write") isolated.query.mockRejectedValueOnce(new Error("Isolated write failure"));
    if (failure === "no-op") isolated.query.mockResolvedValueOnce([{ affectedRows: 0 }, []]);
    if (failure === "read") isolated.query.mockImplementationOnce(driverQuery).mockRejectedValueOnce(new Error("Isolated read failure"));
    await expect(caller(71).completeOnboarding({ ...onboarding, name: "Must be verified" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(isolated.query.mock.calls.some(([query]) => query.sql.includes("`user_profiles`"))).toBe(false);
    expect(names.get(72)).toBe("Another member's chosen name");
  });
});
